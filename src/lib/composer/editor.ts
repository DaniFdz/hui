/**
 * ChatGPT-style plain Markdown composer editor mounted into `.agent-chat__composer-combobox`.
 *
 * Uses one native `<textarea>` as both the editable surface and the form's submitted field (`name="text"` in chat,
 * `name="prompt"` on New Session, `data-testid="composer-markdown"`), with auto-grow and scroll fades from
 * `textarea.ts`. Markdown stays raw editable text while typing so the operator can never be trapped inside a block,
 * while sent prompts render as Markdown in the transcript. Plain Enter inside an unclosed fenced code block inserts a
 * newline instead of sending half-written code; inside a list it continues the list and on an empty item it ends it;
 * Shift+Enter adds a line inside a list item or a quote, and on a block's empty last line it leaves the fence or the
 * quote. `Mod+Enter` always sends or queues. `Mod+B`, `Mod+I`, `Mod+E`, `Mod+Shift+X`, `Mod+K`,
 * paste-URL-on-selection, and list/fence `Tab` work as plain Markdown edits with native browser undo.
 */
import type { PromptMode } from "../../api/sessions.ts";
import { APPLE_PLATFORM } from "../shortcut-binding.ts";
import {
  continueBlockOnShiftEnter,
  continueListOnEnter,
  exitBlockOnShiftEnter,
  indentMarkdownLines,
  isHttpUrl,
  isInsideOpenCodeFence,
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

/** The composer as the controller and the view's own glue see it. */
export type ComposerControl = {
  markdown(): string;
  text(): string;
  selection(): { start: number; end: number };
  replaceRange(from: number, to: number, insert: string, caret: number): void;
  focus(): void;
  caretAtEnd(): void;
  editable(): boolean;
  isTarget(target: Node | null): boolean;
};

/** Everything one render hands the editor. A changed `markdown` reloads the draft; anything else patches in place. */
export type ComposerEditorOptions = {
  name: "text" | "prompt";
  label: string;
  placeholder: string;
  markdown: string;
  locked: boolean;
  streaming: boolean;
  sendShortcut?: "enter" | "modifierEnter";
  keyShortcuts?: string;
  ariaExpanded?: boolean;
  ariaControls?: string;
  ariaActiveDescendant?: string;
  id?: string;
  onChange(markdown: string): void;
  onSelection(): void;
  onBeforeKeyDown(event: KeyboardEvent): void;
  onSubmit(mode: PromptMode): void;
  onPaste(event: ClipboardEvent): boolean;
  onFocus?(): void;
  onBlur?(event: FocusEvent): void;
};

/** One mounted composer. `update` is idempotent: a render may call it as often as it likes. */
export type ComposerEditor = {
  control: ComposerControl;
  update(options: ComposerEditorOptions): void;
  setMarkdown(source: string): void;
  focus(): void;
  caretAtEnd(): void;
  destroy(): void;
};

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
  const editor = new MarkdownTextareaEditor(host, options);
  editors.set(host, editor);
  return editor;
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
      if (key === "k") { event.preventDefault(); this.#applyEdit(wrapSelectionAsLink(el.value, start, end)); return; }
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

    if (event.key !== "Enter" || event.altKey) return;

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

    // Unfinished fenced code: Enter and Shift+Enter are content, never a send.
    if (!submits && isInsideOpenCodeFence(el.value, activeOffset)) return;

    if (event.shiftKey && !submits && collapsed) {
      const continuation = continueBlockOnShiftEnter(el.value, start);
      if (continuation) {
        event.preventDefault();
        this.#applyEdit(continuation);
        return;
      }
    }

    // Enter on a list item continues the list; on an item holding no text it ends the list.
    if (!event.shiftKey && !submits && collapsed) {
      const next = continueListOnEnter(el.value, start);
      if (next) {
        event.preventDefault();
        this.#applyEdit(next);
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
