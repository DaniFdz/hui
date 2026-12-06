/**
 * What the composer's editor surfaces agree on, so the two of them can be swapped without anything that holds the
 * composer noticing: the control every caller reads a draft through, the options one render hands the editor, the
 * mounted editor itself, and what a swap carries from the surface that drew until now to the one that takes over.
 *
 * It holds types only and both surfaces import it, which is why it exists apart from `editor.ts`: the facade loads
 * `editor-cm.ts` on demand, and a surface that imported the facade back would be a cycle (R10 in `docs/map.md`).
 */
import type { PromptMode } from "../../api/sessions.ts";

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

/**
 * What a swap carries from the textarea to the editor that replaces it: the live draft (not the render's `markdown`,
 * which can trail it), the caret inside it, and whether the operator was typing in it.
 */
export type ComposerCarry = {
  markdown: string;
  selection: { start: number; end: number };
  focused: boolean;
};
