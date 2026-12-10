/**
 * The composer mounted into `.agent-chat__composer-combobox`: the plain Markdown `<textarea>` it boots with, and the
 * swap to the Slack-marked CodeMirror editor (`editor-cm.ts`) on the same host once that chunk has arrived.
 *
 * The textarea comes first because the chat screen is the phone's main screen and it must not wait for an editor to
 * draw. It is one native `<textarea>` that is also the form's submitted field (`name="text"` in chat, `name="prompt"`
 * on New Session, `data-testid="composer-markdown"`), with auto-grow and scroll fades from `textarea.ts`. Markdown stays
 * raw editable text while typing so the operator can never be trapped inside a block, while sent prompts render as
 * Markdown in the transcript. Typing a fence and pressing Enter closes it below the caret with the code going between
 * the two lines, Enter inside a fence adds a line instead of sending half-written code, and the block's empty last line
 * leaves it. Enter on a list item continues the list and on an empty item it ends it, while Shift+Enter writes the list
 * the same way and adds a line inside a quote. `Mod+Enter` always sends or queues. `Mod+B`, `Mod+I`, `Mod+E`,
 * `Mod+Shift+X`, paste-URL-on-selection and list/fence `Tab` work as plain Markdown edits with native browser undo;
 * `Mod+K` stays the command palette's.
 *
 * `SwappableComposerEditor` is the composer everything else holds — the view, the composer controller, dictation and the
 * app — and it hands every call, `control` included, to whichever surface draws the draft, so a holder never reaches a
 * surface the swap has already destroyed. The swap itself carries the live draft (never a render's stale one), its
 * selection, its focus and the latest options; it waits for an input method's composition to finish, because that
 * marked text lives in the DOM it would take away; and it leaves the textarea mounted for good if the chunk cannot
 * load, because the chunk is a nicety and the composer is not.
 */
import { APPLE_PLATFORM } from "../shortcut-binding.ts";
import type { ComposerCarry, ComposerControl, ComposerEditor, ComposerEditorOptions } from "./editor-contract.ts";
import {
  continueBlockOnShiftEnter,
  continueListOnEnter,
  continueTableOnEnter,
  exitBlockOnShiftEnter,
  indentMarkdownLines,
  fenceEnterAt,
  isHttpUrl,
  leaveListOnDelete,
  wrapSelectionAsLink,
  type TextEdit,
} from "./markdown-shortcuts.ts";
import { toggleSlackMark } from "./slack-markdown.ts";
import { composerEnterMode } from "./state.ts";
import {
  adjustTextareaHeight,
  disconnectTextareaOverflowObserver,
  observeTextareaOverflow,
  scheduleTextareaHeightAdjustment,
} from "./textarea.ts";

/**
 * Everything here is the composer's own contract, re-exported so its holders keep importing one module: the two
 * surfaces that draw it and what a swap carries between them live in `editor-contract.ts`.
 */
export type {
  ComposerCarry,
  ComposerControl,
  ComposerEditor,
  ComposerEditorOptions,
} from "./editor-contract.ts";

const editors = new WeakMap<HTMLElement, ComposerEditor>();

export function composerEditorFor(host: HTMLElement): ComposerEditor | undefined {
  return editors.get(host);
}

export function mountComposerEditor(host: HTMLElement, options: ComposerEditorOptions): ComposerEditor {
  const existing = editors.get(host);
  if (existing) {
    existing.update(options);
    return existing;
  }
  const editor = new SwappableComposerEditor(host, options, (surface) => new MarkdownTextareaEditor(host, surface));
  editors.set(host, editor);
  warmUp(host, editor);
  return editor;
}

/**
 * The editor everything else holds. It draws with one surface at a time and hands every call, `control` included, to
 * the surface mounted at that moment, so the controller, the view, dictation and the app can hold it across the swap
 * and never touch a surface the swap destroyed.
 */
export class SwappableComposerEditor implements ComposerEditor {
  readonly control: ComposerControl = {
    markdown: () => this.#surface.control.markdown(),
    text: () => this.#surface.control.text(),
    selection: () => this.#surface.control.selection(),
    replaceRange: (from, to, insert, caret) => this.#surface.control.replaceRange(from, to, insert, caret),
    focus: () => this.#surface.control.focus(),
    caretAtEnd: () => this.#surface.control.caretAtEnd(),
    editable: () => this.#surface.control.editable(),
    isTarget: (target) => this.#surface.control.isTarget(target),
  };

  readonly #host: HTMLElement;
  /** How the immediate surface is made, so a failed mount can fall back to it with the draft the live one held. */
  readonly #mount: (options: ComposerEditorOptions) => ComposerEditor;
  #surface: ComposerEditor;
  #options: ComposerEditorOptions;
  /** The last draft the consumer was told about, so a swap reports the carried one once and never twice. */
  #reported: string;
  #destroyed = false;

  constructor(
    host: HTMLElement,
    options: ComposerEditorOptions,
    mount: (options: ComposerEditorOptions) => ComposerEditor,
  ) {
    this.#host = host;
    this.#mount = mount;
    this.#options = options;
    // A fresh mount hands the consumer its own draft: nothing has to be reported about it.
    this.#reported = options.markdown;
    this.#surface = mount(this.#surfaceOptions(options));
  }

  update(options: ComposerEditorOptions): void {
    if (this.#destroyed) return;
    this.#options = options;
    this.#surface.update(this.#surfaceOptions(options));
  }

  setMarkdown(source: string): void {
    if (this.#destroyed) return;
    // Code owns this draft — a send's clear, a rewind, a reply, a session switch — so it already knows the value: only
    // the operator's own typing has to come back through `onChange`.
    this.#reported = source;
    this.#surface.setMarkdown(source);
  }

  focus(): void {
    if (!this.#destroyed) this.#surface.focus();
  }

  caretAtEnd(): void {
    if (!this.#destroyed) this.#surface.caretAtEnd();
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#surface.destroy();
    if (editors.get(this.#host) === this) editors.delete(this.#host);
  }

  /**
   * Draws with the surface `build` returns from now on, carrying the live draft, its caret and — when the operator was
   * typing in it — the focus into it. The mounted surface goes first, so the new one measures the box it actually draws
   * in; a `build` that throws keeps a fresh textarea holding the carried draft, because a chunk that cannot mount never
   * leaves the composer empty.
   */
  swap(focused: boolean, build: (options: ComposerEditorOptions, carry: ComposerCarry) => ComposerEditor): void {
    if (this.#destroyed) return;
    const carry: ComposerCarry = {
      markdown: this.#surface.control.markdown(),
      selection: this.#surface.control.selection(),
      focused,
    };
    this.#surface.destroy();
    try {
      this.#surface = build(this.#surfaceOptions(this.#options), carry);
    } catch (error: unknown) {
      console.warn("HUI: the composer's rich editor could not mount; the textarea keeps the draft.", error);
      this.#surface = this.#mount(this.#surfaceOptions({ ...this.#options, markdown: carry.markdown }));
    }
    // Anything typed while the chunk downloaded reached the consumer through the surface that drew it; a draft it has
    // not heard about is reported here, once, from the text the new surface starts with.
    if (carry.markdown !== this.#reported) {
      this.#reported = carry.markdown;
      this.#options.onChange(carry.markdown);
    }
  }

  /** The options a surface gets: the render's own callbacks, with `onChange` noted so a swap knows what was reported. */
  #surfaceOptions(options: ComposerEditorOptions): ComposerEditorOptions {
    return {
      ...options,
      onChange: (markdown) => {
        this.#reported = markdown;
        options.onChange(markdown);
      },
    };
  }
}

/**
 * Whether an input method owns the draft right now. Composition events bubble from whichever surface draws to the host,
 * so this hears them without holding the surface, and a swap waits for the composition to end: the marked text being
 * composed lives in the DOM the swap would take away.
 */
class Composing {
  #running = false;
  #waiting: (() => void)[] = [];

  constructor(host: HTMLElement, signal: AbortSignal) {
    host.addEventListener("compositionstart", () => {
      this.#running = true;
    }, { capture: true, signal });
    host.addEventListener("compositionend", () => {
      this.#running = false;
      const waiting = this.#waiting;
      this.#waiting = [];
      // The composition's final text lands in an `input` event right after this one, so the swap reads the draft after
      // that event has been seen rather than in the same breath as the marker going away.
      for (const end of waiting) setTimeout(end, 0);
    }, { capture: true, signal });
  }

  /** Runs `end` now, or once the draft is free: a composition in flight is never interrupted by a swap. */
  whenFree(end: () => void): void {
    if (this.#running) this.#waiting.push(end);
    else end();
  }
}

/** The chunk that draws the warm surface: one fetch for the whole page, asked for by the first composer to mount. */
let codeMirrorChunk: Promise<typeof import("./editor-cm.ts")> | undefined;
let codeMirrorWarned = false;

function codeMirrorEditor(): Promise<typeof import("./editor-cm.ts")> {
  codeMirrorChunk ??= import("./editor-cm.ts").catch((error: unknown) => {
    // Tried once, and the textarea stays for good: a composer that keeps asking for a file that is not there is worse
    // than a plain one, and losing the box over a download is not a trade this makes.
    if (!codeMirrorWarned) {
      codeMirrorWarned = true;
      console.warn("HUI: the composer's rich editor could not load; it stays a plain textarea.", error);
    }
    throw error;
  });
  return codeMirrorChunk;
}

/**
 * Whether the operator's caret is inside `host` right now. The composer draws in the page's own tree today, but a
 * shadow boundary above it would stop the document's pointer at its host element, so both are read.
 */
function caretInside(host: HTMLElement): boolean {
  let active: Element | null = host.getRootNode() instanceof ShadowRoot
    ? (host.getRootNode() as ShadowRoot).activeElement
    : document.activeElement;
  // A shadow root inside a shadow root reports its own active element, one boundary at a time.
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active !== null && host.contains(active);
}

/**
 * Fetches the warm editor while the textarea already draws, and swaps it in when it can: the host keeps the draft, the
 * caret and the focus, and a chunk that never arrives leaves the composer as the textarea drew it.
 */
function warmUp(host: HTMLElement, editor: SwappableComposerEditor): void {
  const events = new AbortController();
  const composing = new Composing(host, events.signal);
  void codeMirrorEditor().then(
    (module) => {
      composing.whenFree(() => {
        events.abort();
        editor.swap(
          caretInside(host),
          (options, carry) => module.mountCodeMirrorComposer(host, options, carry),
        );
      });
    },
    () => events.abort(),
  );
}

function coarsePointer(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(pointer: coarse)").matches === true || navigator.maxTouchPoints > 0;
}

class MarkdownTextareaEditor implements ComposerEditor {
  readonly control: ComposerControl = {
    markdown: () => this.#textarea.value,
    text: () => this.#textarea.value,
    selection: () => ({
      start: this.#textarea.selectionStart ?? this.#textarea.value.length,
      end: this.#textarea.selectionEnd ?? this.#textarea.value.length,
    }),
    replaceRange: (from, to, insert, caret) => this.#replaceRange(from, to, insert, caret),
    focus: () => this.focus(),
    caretAtEnd: () => this.caretAtEnd(),
    editable: () => !this.#options.locked,
    isTarget: (target) => target !== null && (target === this.#textarea || this.#textarea.contains(target)),
  };

  readonly #host: HTMLElement;
  #textarea!: HTMLTextAreaElement;
  #events = new AbortController();
  #options: ComposerEditorOptions;
  #destroyed = false;
  #reported: string | null = null;

  constructor(host: HTMLElement, options: ComposerEditorOptions) {
    this.#host = host;
    this.#options = options;
    this.#mountTextarea(options.markdown, false);
  }

  /** Replaces the native `<textarea>` on external draft loads/clears so each draft gets a clean browser undo stack. */
  #mountTextarea(value: string, preserveFocus: boolean): void {
    const prev = this.#textarea;
    const wasFocused = preserveFocus && prev !== undefined && document.activeElement === prev;
    if (prev) {
      this.#events.abort();
      disconnectTextareaOverflowObserver(prev);
      this.#events = new AbortController();
    }
    const el = document.createElement("textarea");
    el.name = this.#options.name;
    el.rows = 1;
    el.dir = "auto";
    el.dataset.testid = "composer-markdown";
    el.setAttribute("role", "combobox");
    el.setAttribute("aria-multiline", "true");
    el.setAttribute("aria-autocomplete", "list");
    el.setAttribute("aria-haspopup", "listbox");
    el.value = value;
    this.#textarea = el;
    this.#host.replaceChildren(el);
    this.#syncAttributes();
    this.#listen();
    observeTextareaOverflow(el);
    if (el.isConnected) adjustTextareaHeight(el);
    else scheduleTextareaHeightAdjustment(el);
    if (wasFocused && !el.disabled) {
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    }
  }

  update(options: ComposerEditorOptions): void {
    if (this.#destroyed) return;
    this.#options = options;
    // Code-owned drafts arrive through `setMarkdown` (a send's clear, a rewind, a reply, a session switch). A render
    // must never rewrite a box the operator is typing into: its props can trail the live value by a frame.
    if (options.markdown !== this.#textarea.value && document.activeElement !== this.#textarea) {
      this.setMarkdown(options.markdown);
    }
    this.#syncAttributes();
  }

  setMarkdown(source: string): void {
    if (this.#destroyed) return;
    this.#reported = null;
    this.#mountTextarea(source, true);
  }

  focus(): void {
    if (this.#destroyed) return;
    this.#textarea.focus();
  }

  caretAtEnd(): void {
    if (this.#destroyed) return;
    const end = this.#textarea.value.length;
    this.#textarea.setSelectionRange(end, end);
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#events.abort();
    disconnectTextareaOverflowObserver(this.#textarea);
    this.#textarea.remove();
    if (editors.get(this.#host) === this) editors.delete(this.#host);
  }

  #syncAttributes(): void {
    const el = this.#textarea;
    const { id, label, placeholder, locked, keyShortcuts, ariaExpanded, ariaControls, ariaActiveDescendant } = this.#options;
    if (id) el.id = id;
    else el.removeAttribute("id");
    el.disabled = locked;
    el.placeholder = placeholder;
    el.setAttribute("aria-label", label);
    if (keyShortcuts) el.setAttribute("aria-keyshortcuts", keyShortcuts);
    else el.removeAttribute("aria-keyshortcuts");
    if (ariaExpanded !== undefined) el.setAttribute("aria-expanded", String(ariaExpanded));
    else el.removeAttribute("aria-expanded");
    if (ariaControls) el.setAttribute("aria-controls", ariaControls);
    else el.removeAttribute("aria-controls");
    if (ariaActiveDescendant) el.setAttribute("aria-activedescendant", ariaActiveDescendant);
    else el.removeAttribute("aria-activedescendant");
  }

  #reportSelection(force = false): void {
    const start = this.#textarea.selectionStart ?? 0;
    const end = this.#textarea.selectionEnd ?? start;
    const key = `${start}:${end}`;
    if (!force && key === this.#reported) return;
    this.#reported = key;
    this.#options.onSelection();
  }

  /** Applies a full-text edit while keeping browser native undo/redo intact when focused. */
  #applyEdit(edit: TextEdit): void {
    const el = this.#textarea;
    const prev = el.value;
    if (edit.text === prev) {
      el.setSelectionRange(edit.start, edit.end);
      this.#reportSelection(true);
      return;
    }
    // Find minimal changed slice so `execCommand("insertText")` records a crisp native undo step.
    let prefix = 0;
    const minLen = Math.min(prev.length, edit.text.length);
    while (prefix < minLen && prev[prefix] === edit.text[prefix]) prefix += 1;
    let prevSuffix = prev.length;
    let nextSuffix = edit.text.length;
    while (prevSuffix > prefix && nextSuffix > prefix && prev[prevSuffix - 1] === edit.text[nextSuffix - 1]) {
      prevSuffix -= 1;
      nextSuffix -= 1;
    }
    const replacement = edit.text.slice(prefix, nextSuffix);
    el.focus();
    el.setSelectionRange(prefix, prevSuffix);
    const usedNativeUndo = typeof document.execCommand === "function" && document.execCommand("insertText", false, replacement);
    if (!usedNativeUndo || el.value !== edit.text) {
      el.setRangeText(replacement, prefix, prevSuffix, "end");
      if (el.value !== edit.text) el.value = edit.text;
    }
    el.setSelectionRange(edit.start, edit.end);
    adjustTextareaHeight(el);
    this.#options.onChange(el.value);
    this.#reportSelection(true);
  }

  #replaceRange(from: number, to: number, insert: string, caret: number): void {
    const el = this.#textarea;
    const value = el.value;
    const head = Math.max(0, Math.min(from, value.length));
    const tail = Math.max(head, Math.min(to, value.length));
    const nextText = value.slice(0, head) + insert + value.slice(tail);
    const nextCaret = Math.max(0, Math.min(caret, nextText.length));
    this.#applyEdit({ text: nextText, start: nextCaret, end: nextCaret });
  }

  #listen(): void {
    const el = this.#textarea;
    const signal = this.#events.signal;

    el.addEventListener("input", () => {
      adjustTextareaHeight(el);
      this.#options.onChange(el.value);
      this.#reportSelection(true);
    }, { signal });

    el.addEventListener("keydown", (event) => this.#onKeyDown(event), { signal });
    el.addEventListener("paste", (event) => this.#onPaste(event), { signal });

    el.addEventListener("focus", () => {
      adjustTextareaHeight(el);
      this.#options.onFocus?.();
      this.#reportSelection(true);
    }, { signal });

    el.addEventListener("blur", (event) => {
      this.#options.onBlur?.(event);
    }, { signal });

    for (const type of ["click", "select", "keyup"] as const) {
      el.addEventListener(type, () => this.#reportSelection(), { signal });
    }
  }

  #onKeyDown(event: KeyboardEvent): void {
    if (this.#options.locked) return;
    this.#options.onBeforeKeyDown(event);
    if (event.defaultPrevented || event.isComposing) return;

    const el = this.#textarea;
    const mod = APPLE_PLATFORM ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    const key = event.key.toLowerCase();
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;

    if (mod && !event.altKey && !event.shiftKey) {
      if (key === "b") { event.preventDefault(); this.#applyEdit(toggleSlackMark(el.value, start, end, "bold")); return; }
      if (key === "i") { event.preventDefault(); this.#applyEdit(toggleSlackMark(el.value, start, end, "italic")); return; }
      if (key === "e") { event.preventDefault(); this.#applyEdit(toggleSlackMark(el.value, start, end, "code")); return; }
    }
    if (mod && event.shiftKey && !event.altKey && key === "x") {
      event.preventDefault();
      this.#applyEdit(toggleSlackMark(el.value, start, end, "strike"));
      return;
    }

    if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const indented = indentMarkdownLines(el.value, start, end, event.shiftKey);
      if (indented) {
        event.preventDefault();
        this.#applyEdit(indented);
        return;
      }
    }

    // An empty item's own delete leaves the list in one press, instead of deleting characters nobody can see.
    if ((event.key === "Backspace" || event.key === "Delete") && !event.metaKey && !event.ctrlKey && start === end) {
      const left = leaveListOnDelete(el.value, start);
      if (left) {
        event.preventDefault();
        this.#applyEdit(left);
        return;
      }
    }

    if (event.key !== "Enter" || event.altKey) return;

    const submits = event.metaKey || event.ctrlKey;
    const activeOffset = el.selectionDirection === "backward" ? start : end;
    const collapsed = start === end;

    // Shift+Enter on a block's empty last line leaves it, the way a rich composer's block escape does.
    if (event.shiftKey && !submits && collapsed) {
      const exit = exitBlockOnShiftEnter(el.value, start);
      if (exit) {
        event.preventDefault();
        this.#applyEdit(exit);
        return;
      }
    }

    // Fenced code is content, never a send: Enter closes an opening fence below the caret, adds a line in the body,
    // and leaves the block from its empty last line.
    if (!submits && collapsed) {
      const fence = fenceEnterAt(el.value, activeOffset);
      if (fence) {
        if (fence.kind === "exit" || (fence.kind === "open" && !event.shiftKey)) {
          event.preventDefault();
          this.#applyEdit(fence.edit);
          return;
        }
        // A body line: the textarea's own insertion is the newline.
        return;
      }
    }

    if (event.shiftKey && !submits && collapsed) {
      const continuation = continueBlockOnShiftEnter(el.value, start);
      if (continuation) {
        event.preventDefault();
        this.#applyEdit(continuation);
        return;
      }
    }

    // Enter on a list item continues the list; on an item holding no text it ends the list. Shift+Enter reached the
    // same helper above, so the two keys write Markdown identically.
    if (!event.shiftKey && !submits && collapsed) {
      const next = continueListOnEnter(el.value, start);
      if (next) {
        event.preventDefault();
        this.#applyEdit(next);
        return;
      }
      // A table's rows are typed the same way: a new row keeps the columns, an empty row ends the table.
      const row = continueTableOnEnter(el.value, start);
      if (row) {
        event.preventDefault();
        this.#applyEdit(row);
        return;
      }
    }

    const mode = composerEnterMode({
      streaming: this.#options.streaming,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      isComposing: event.isComposing,
      coarsePointer: coarsePointer(),
      sendShortcut: this.#options.sendShortcut,
    });
    if (!mode || mode === "newline") return;

    event.preventDefault();
    this.#options.onSubmit(mode);
  }

  #onPaste(event: ClipboardEvent): void {
    if (this.#options.locked) return;
    if (this.#options.onPaste(event)) {
      event.preventDefault();
      return;
    }
    const plain = event.clipboardData?.getData("text/plain");
    const el = this.#textarea;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? start;
    if (start !== end && plain && isHttpUrl(plain)) {
      event.preventDefault();
      this.#applyEdit(wrapSelectionAsLink(el.value, start, end, plain));
    }
  }
}
