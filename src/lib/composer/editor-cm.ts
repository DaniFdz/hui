/**
 * The composer's Slack-marked writing surface: a CodeMirror 6 view with a native caret, a native selection and
 * `@codemirror/commands` history.
 *
 * It owns the whole of that surface and nothing else: `editor.ts` mounts the plain textarea at once and swaps this one
 * in when its chunk arrives, so no boot path may import this module statically — it is reached only through the
 * `import("./editor-cm.ts")` in `editor.ts`, and `mountCodeMirrorComposer` starts from the draft, caret and focus the
 * textarea held so the operator keeps typing where they were.
 *
 * One hidden input is the form's submitted field (`name="text"` in chat, `name="prompt"` on New Session,
 * `data-testid="composer-markdown"`), holding the whole source and updated on every change. `preview.ts` decides what
 * the box draws: a Slack marker (`*`, `_`, `~`, an inline backtick) is replaced with nothing so the text it formats
 * stands in its place, except on the lines the selection touches, where it stays visible and muted because that is
 * where the operator edits it. Formatted runs carry `cm-md-bold`, `cm-md-italic`, `cm-md-strike` or `cm-md-code`; block
 * structure — fences, bullets, quotes, ordered items, tables — stays literal text, so the operator can never be trapped
 * inside a block. Sent prompts still convert once, at the send boundary (`slackToMarkdown`), from the same source.
 *
 * Keys keep the semantics the controller and the view were built on: `onBeforeKeyDown` sees every keydown first (the
 * completion menus), then `Mod+B`/`I`/`E`, `Mod+Shift+X` toggle a Slack mark, Tab indents inside a fence or list and
 * otherwise keeps native focus movement, and Enter follows the Markdown block rules before it asks
 * `composerEnterMode`, which is what `Mod+Enter` always sends or queues through. Every Enter that inserts a line break
 * is one change this module dispatches, never a native contenteditable insertion, so the same keys write the same draft
 * on every engine. Paste keeps the view's attachment hook, and a URL pasted over a selection becomes a link.
 */
import { history, historyKeymap } from "@codemirror/commands";
import { Compartment, EditorSelection, EditorState, type Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  keymap,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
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
import { composerPreview, type ComposerPreview } from "./preview.ts";
import { toggleSlackMark, type MarkKind } from "./slack-markdown.ts";
import { composerEnterMode } from "./state.ts";

/**
 * The warm surface `editor.ts` swaps in: the draft, the caret and the focus the textarea held when the chunk arrived,
 * so nothing the operator typed in that window is lost. A swap mounts this module on the host the textarea leaves.
 */
export function mountCodeMirrorComposer(
  host: HTMLElement,
  options: ComposerEditorOptions,
  carry: ComposerCarry,
): ComposerEditor {
  return new MarkdownComposerEditor(host, options, carry);
}

function coarsePointer(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(pointer: coarse)").matches === true || navigator.maxTouchPoints > 0;
}

/** The kind of a formatting chord, in the order the editor checks them. */
const MARK_CHORDS: readonly { key: string; kind: MarkKind }[] = [
  { key: "b", kind: "bold" },
  { key: "i", kind: "italic" },
  { key: "e", kind: "code" },
];

/** The runs a preview draws: replaced markers, muted markers on the edited lines, and the styles they format. */
function previewDecorations(view: EditorView): DecorationSet {
  const source = view.state.doc.toString();
  if (source === "") return Decoration.none;
  const selection = view.state.selection.main;
  const preview: ComposerPreview = composerPreview(source, {
    from: view.state.doc.lineAt(selection.from).number,
    to: view.state.doc.lineAt(selection.to).number,
  });
  const ranges: Range<Decoration>[] = [];
  for (const line of preview.codeLines) ranges.push(Decoration.line({ class: "cm-md-code-line" }).range(view.state.doc.line(line).from));
  for (const line of preview.fenceLines) ranges.push(Decoration.line({ class: "cm-md-fence-line" }).range(view.state.doc.line(line).from));
  for (const line of preview.quoteLines) ranges.push(Decoration.line({ class: "cm-md-quote-line" }).range(view.state.doc.line(line).from));
  for (const line of preview.tableLines) ranges.push(Decoration.line({ class: "cm-md-table-line" }).range(view.state.doc.line(line).from));
  // A list item draws its marker in the gutter and hangs its continuation lines under the text: the marker run stays
  // in the source and is replaced here, never rewritten.
  for (const item of preview.listItems) {
    const attributes = { style: `--cm-md-list-marker: "${item.marker}"` };
    ranges.push(Decoration.line({ class: "cm-md-list-line", attributes }).range(view.state.doc.line(item.line).from));
    ranges.push(Decoration.replace({}).range(item.from, item.to));
  }
  for (const range of preview.hidden) ranges.push(Decoration.replace({}).range(range.from, range.to));
  for (const range of preview.markers) ranges.push(Decoration.mark({ class: "cm-md-marker" }).range(range.from, range.to));
  for (const range of preview.styled) ranges.push(Decoration.mark({ class: `cm-md-${range.kind}` }).range(range.from, range.to));
  return Decoration.set(ranges, true);
}

/**
 * The marker layer. It is rebuilt when the document or the selection's lines change, and never during composition: an
 * input method's own marked text is never rewritten underneath it.
 */
const markerLayer = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = previewDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.view.composing) return;
      if (update.docChanged || update.selectionSet || update.viewportChanged) {
        this.decorations = previewDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/** A carried caret inside the carried draft: a draft that shrank must still leave a valid selection. */
function clampSelection(selection: { start: number; end: number }, length: number): { anchor: number; head: number } {
  const clamp = (offset: number): number => Math.max(0, Math.min(offset, length));
  return { anchor: clamp(selection.start), head: clamp(selection.end) };
}

class MarkdownComposerEditor implements ComposerEditor {
  readonly control: ComposerControl = {
    markdown: () => this.#source(),
    text: () => this.#source(),
    selection: () => {
      const range = this.#view.state.selection.main;
      return { start: range.from, end: range.to };
    },
    replaceRange: (from, to, insert, caret) => this.#replaceRange(from, to, insert, caret),
    focus: () => this.focus(),
    caretAtEnd: () => this.caretAtEnd(),
    editable: () => !this.#options.locked,
    isTarget: (target) => target !== null && (target === this.#view.dom || this.#view.dom.contains(target)),
  };

  readonly #host: HTMLElement;
  #view: EditorView;
  #input!: HTMLInputElement;
  #placeholder!: HTMLElement;
  #events = new AbortController();
  #options: ComposerEditorOptions;
  #destroyed = false;
  #reported: string | null = null;
  #attributes: Record<string, string> = {};
  #locked: boolean;
  readonly #editable = new Compartment();

  constructor(host: HTMLElement, options: ComposerEditorOptions, carry: ComposerCarry) {
    this.#host = host;
    this.#options = options;
    this.#locked = options.locked;
    this.#attributes = this.#contentAttributes(options);
    const selection = clampSelection(carry.selection, carry.markdown.length);
    this.#view = new EditorView({ parent: host, state: this.#createState(carry.markdown, selection) });
    this.#input = document.createElement("input");
    this.#input.type = "hidden";
    this.#input.name = options.name;
    this.#input.dataset.testid = "composer-markdown";
    // What the state holds, not the bytes it started from: `EditorState.create` splits a `\r\n` draft on every line
    // break, so the field the form submits carries exactly the text the editor draws.
    this.#input.value = this.#view.state.doc.toString();
    this.#placeholder = document.createElement("div");
    this.#placeholder.className = "agent-chat__composer-placeholder";
    this.#placeholder.setAttribute("aria-hidden", "true");
    host.append(this.#input, this.#placeholder);
    this.#listen();
    this.#syncAttributes();
    this.#syncPlaceholder();
    this.#updateScrollFades();
    // The swap happens under the operator's caret: it goes back where it was, selection and all.
    if (carry.focused) this.focus();
  }

  update(options: ComposerEditorOptions): void {
    if (this.#destroyed) return;
    this.#options = options;
    // Code-owned drafts arrive through `setMarkdown` (a send's clear, a rewind, a reply, a session switch). A render
    // must never rewrite a box the operator is typing into: its props can trail the live value by a frame.
    if (options.markdown !== this.#source() && !this.#view.hasFocus) this.setMarkdown(options.markdown);
    this.#syncAttributes();
    this.#syncEditable();
    this.#syncPlaceholder();
  }

  setMarkdown(source: string): void {
    if (this.#destroyed || source === this.#source()) return;
    this.#reported = null;
    const hadFocus = this.#view.hasFocus;
    const caret = hadFocus ? source.length : 0;
    // A fresh state, so a new draft never undoes into the one before it and the caret starts where the new text ends.
    this.#view.setState(this.#createState(source, { anchor: caret, head: caret }));
    if (hadFocus) this.#view.focus();
    this.#input.value = this.#source();
    this.#syncPlaceholder();
    this.#updateScrollFades();
  }

  focus(): void {
    if (this.#destroyed) return;
    this.#view.focus();
  }

  caretAtEnd(): void {
    if (this.#destroyed) return;
    const end = this.#view.state.doc.length;
    this.#view.dispatch({ selection: EditorSelection.cursor(end), scrollIntoView: true });
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#events.abort();
    this.#view.destroy();
    this.#input.remove();
    this.#placeholder.remove();
  }

  #source(): string {
    return this.#view.state.doc.toString();
  }

  #createState(source: string, selection: { anchor: number; head: number } = { anchor: 0, head: 0 }): EditorState {
    return EditorState.create({
      doc: source,
      selection,
      extensions: [
        history(),
        keymap.of([...historyKeymap]),
        EditorView.lineWrapping,
        markerLayer,
        // The only compartment: `editable` is the locked state, which changes at most twice in a message's life.
        this.#editable.of(EditorView.editable.of(!this.#options.locked)),
        EditorView.domEventHandlers({
          keydown: (event, view) => this.#onKeyDown(event, view),
          paste: (event, view) => this.#onPaste(event, view),
        }),
        EditorView.updateListener.of((update) => this.#onUpdate(update)),
      ],
    });
  }

  /** The attributes the visible content DOM carries: the combobox contract the completion menus and the tests read. */
  #contentAttributes(options: ComposerEditorOptions): Record<string, string> {
    const attributes: Record<string, string> = {
      role: "combobox",
      "aria-label": options.label,
      "aria-multiline": "true",
      "aria-autocomplete": "list",
      "aria-haspopup": "listbox",
      // A plain attribute the browser does nothing with: the visible placeholder is HUI's own, outside the editable
      // text, so an empty composer still reads as holding no value.
      placeholder: options.placeholder,
      dir: "auto",
    };
    if (options.id) attributes.id = options.id;
    if (options.keyShortcuts) attributes["aria-keyshortcuts"] = options.keyShortcuts;
    if (options.ariaExpanded !== undefined) attributes["aria-expanded"] = String(options.ariaExpanded);
    if (options.ariaControls) attributes["aria-controls"] = options.ariaControls;
    if (options.ariaActiveDescendant) attributes["aria-activedescendant"] = options.ariaActiveDescendant;
    // A locked composer is a disabled control to a reader and a test, and `EditorView.editable` takes typing away.
    if (options.locked) attributes["aria-disabled"] = "true";
    return attributes;
  }

  /**
   * Writes the presentation attributes (label, role, the combobox contract, placeholder, id, `dir`) straight onto the
   * content DOM. They are not document state, so a render that only changes one — a completion menu opening, a
   * directory filled in beside the box — must dispatch nothing: a transaction there re-applies CodeMirror's own
   * selection to the DOM, which moves the caret out from under a selection the operator made with the mouse.
   */
  #syncAttributes(): void {
    const content = this.#view.contentDOM;
    const attributes = this.#contentAttributes(this.#options);
    for (const [name, value] of Object.entries(attributes)) {
      if (content.getAttribute(name) !== value) content.setAttribute(name, value);
    }
    // An attribute the last render stated and this one does not — a lock released — must not linger.
    for (const name of Object.keys(this.#attributes)) {
      if (!(name in attributes)) content.removeAttribute(name);
    }
    this.#attributes = attributes;
  }

  /** The locked state is real document state (it takes typing away), so it is the one compartment, dispatched once. */
  #syncEditable(): void {
    if (this.#options.locked === this.#locked) return;
    this.#locked = this.#options.locked;
    this.#view.dispatch({ effects: this.#editable.reconfigure(EditorView.editable.of(!this.#locked)) });
  }

  #syncPlaceholder(): void {
    const empty = this.#view.state.doc.length === 0;
    this.#placeholder.textContent = this.#options.placeholder;
    this.#placeholder.toggleAttribute("hidden", !empty);
  }

  #reportSelection(force = false): void {
    const range = this.#view.state.selection.main;
    const key = `${range.from}:${range.to}`;
    if (!force && key === this.#reported) return;
    this.#reported = key;
    this.#options.onSelection();
  }

  #onUpdate(update: ViewUpdate): void {
    if (update.docChanged) {
      const source = update.state.doc.toString();
      this.#input.value = source;
      this.#syncPlaceholder();
      this.#options.onChange(source);
      this.#reportSelection(true);
    } else if (update.selectionSet) {
      this.#reportSelection();
    }
    if (update.docChanged || update.geometryChanged) this.#updateScrollFades();
    if (update.docChanged) this.#keepThreadAtEnd();
  }

  /** Applies a whole-text edit as one change, with the selection the edit names. */
  #applyEdit(edit: TextEdit): void {
    const view = this.#view;
    const current = view.state.doc.length;
    if (edit.text === view.state.doc.toString()) {
      view.dispatch({ selection: { anchor: edit.start, head: edit.end } });
      this.#reportSelection(true);
      return;
    }
    view.dispatch({
      changes: { from: 0, to: current, insert: edit.text },
      selection: { anchor: edit.start, head: edit.end },
      scrollIntoView: true,
    });
  }

  /**
   * A line break the draft owes, as one CodeMirror change and never a native contenteditable insertion: each engine
   * mutates the content DOM differently there (WebKit's paragraph break arrives as two line breaks), so a browser-made
   * newline makes the draft depend on the engine typing it. Every newline-producing Enter lands here.
   */
  #insertNewline(): void {
    const view = this.#view;
    view.dispatch(view.state.replaceSelection("\n"), { scrollIntoView: true });
  }

  #replaceRange(from: number, to: number, insert: string, caret: number): void {
    const source = this.#source();
    const head = Math.max(0, Math.min(from, source.length));
    const tail = Math.max(head, Math.min(to, source.length));
    const nextText = source.slice(0, head) + insert + source.slice(tail);
    const nextCaret = Math.max(0, Math.min(caret, nextText.length));
    this.focus();
    this.#applyEdit({ text: nextText, start: nextCaret, end: nextCaret });
  }

  #listen(): void {
    const signal = this.#events.signal;
    const content = this.#view.contentDOM;
    content.addEventListener("focus", () => {
      this.#options.onFocus?.();
      this.#reportSelection(true);
      this.#updateScrollFades();
    }, { signal });
    content.addEventListener("blur", (event) => {
      this.#options.onBlur?.(event);
    }, { signal });
    this.#view.scrollDOM.addEventListener("scroll", () => this.#updateScrollFades(), { signal, passive: true });
  }

  /**
   * The composer's own size is a CSS cap on `.cm-scroller`, so only the fades are measured here: the same 16 px rule
   * the textarea drew, and none on a box too short for two of them not to overlap.
   */
  #updateScrollFades(): void {
    const scroller = this.#view.scrollDOM;
    const scrollable = scroller.scrollHeight > scroller.clientHeight + 1;
    const canFade = scrollable && scroller.clientHeight >= 64;
    this.#view.dom.toggleAttribute("data-scroll-fade-top", canFade && scroller.scrollTop > 1);
    this.#view.dom.toggleAttribute("data-scroll-fade-bottom",
      canFade && scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1);
  }

  /** A composer that grows over a transcript at its end keeps the end in view, the way the textarea's own sizing did. */
  #keepThreadAtEnd(): void {
    const thread = this.#host.closest(".chat")?.querySelector<HTMLElement>(".chat-thread");
    if (!thread) return;
    const max = Math.max(0, thread.scrollHeight - thread.clientHeight);
    if (max - Math.min(Math.max(0, thread.scrollTop), max) > 8) return;
    requestAnimationFrame(() => {
      if (!this.#destroyed) thread.scrollTop = thread.scrollHeight;
    });
  }

  #onKeyDown(event: KeyboardEvent, view: EditorView): boolean {
    if (this.#options.locked) return false;
    this.#options.onBeforeKeyDown(event);
    if (event.defaultPrevented || event.isComposing) return event.defaultPrevented;

    const source = view.state.doc.toString();
    const range = view.state.selection.main;
    const start = range.from;
    const end = range.to;
    const mod = APPLE_PLATFORM ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    const key = event.key.toLowerCase();

    if (mod && !event.altKey && !event.shiftKey) {
      for (const chord of MARK_CHORDS) {
        if (key !== chord.key) continue;
        event.preventDefault();
        this.#applyEdit(toggleSlackMark(source, start, end, chord.kind));
        return true;
      }
    }
    if (mod && event.shiftKey && !event.altKey && key === "x") {
      event.preventDefault();
      this.#applyEdit(toggleSlackMark(source, start, end, "strike"));
      return true;
    }

    if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const indented = indentMarkdownLines(source, start, end, event.shiftKey);
      if (indented) {
        event.preventDefault();
        this.#applyEdit(indented);
        return true;
      }
      // No Markdown block here: the browser moves focus, as it always did.
      return false;
    }

    // An empty item's own delete leaves the list in one press, instead of deleting characters nobody can see.
    if ((event.key === "Backspace" || event.key === "Delete") && !event.metaKey && !event.ctrlKey && range.empty) {
      const left = leaveListOnDelete(source, range.head);
      if (left) {
        event.preventDefault();
        this.#applyEdit(left);
        return true;
      }
    }

    if (event.key !== "Enter" || event.altKey) return false;

    const submits = event.metaKey || event.ctrlKey;
    const activeOffset = range.head;
    const collapsed = range.empty;

    // Shift+Enter on a block's empty last line leaves it, the way a rich composer's block escape does.
    if (event.shiftKey && !submits && collapsed) {
      const exit = exitBlockOnShiftEnter(source, activeOffset);
      if (exit) {
        event.preventDefault();
        this.#applyEdit(exit);
        return true;
      }
    }

    // Fenced code is content, never a send: Enter closes an opening fence below the caret, adds a line in the body,
    // and leaves the block from its empty last line.
    if (!submits && collapsed) {
      const fence = fenceEnterAt(source, activeOffset);
      if (fence) {
        event.preventDefault();
        if (fence.kind === "exit" || (fence.kind === "open" && !event.shiftKey)) this.#applyEdit(fence.edit);
        else this.#insertNewline();
        return true;
      }
    }

    if (event.shiftKey && !submits && collapsed) {
      const continuation = continueBlockOnShiftEnter(source, activeOffset);
      if (continuation) {
        event.preventDefault();
        this.#applyEdit(continuation);
        return true;
      }
    }

    // Enter on a list item continues the list; on an item holding no text it ends the list. Shift+Enter reached the
    // same helper above, so the two keys write Markdown identically.
    if (!event.shiftKey && !submits && collapsed) {
      const next = continueListOnEnter(source, activeOffset);
      if (next) {
        event.preventDefault();
        this.#applyEdit(next);
        return true;
      }
      // A table's rows are typed the same way: a new row keeps the columns, an empty row ends the table.
      const row = continueTableOnEnter(source, activeOffset);
      if (row) {
        event.preventDefault();
        this.#applyEdit(row);
        return true;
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
    if (!mode) return false;

    event.preventDefault();
    if (mode === "newline") {
      this.#insertNewline();
      return true;
    }
    this.#options.onSubmit(mode);
    return true;
  }

  #onPaste(event: ClipboardEvent, view: EditorView): boolean {
    if (this.#options.locked) return false;
    if (this.#options.onPaste(event)) {
      event.preventDefault();
      return true;
    }
    const plain = event.clipboardData?.getData("text/plain");
    const range = view.state.selection.main;
    if (!range.empty && plain && isHttpUrl(plain)) {
      event.preventDefault();
      this.#applyEdit(wrapSelectionAsLink(view.state.doc.toString(), range.from, range.to, plain));
      return true;
    }
    return false;
  }
}
