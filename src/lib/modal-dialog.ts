/**
 * Opening and closing a modal box around Lit's rendering, so the top layer and the page's inert state are always
 * restored.
 *
 * The box is the native `<dialog>` below the SDK's overlay floor, and `components/ui-sdk/dialog.ts`'s `<hui-dialog>` above
 * it: the wrapper offers the same three members on either path, so a caller promotes whichever box it has without asking
 * which one it got, and reads `open` rather than writing it.
 */
export type ModalDialog = Pick<HTMLDialogElement, "open" | "showModal" | "close">;

/** Promote a rendered dialog into the browser's top layer exactly once. */
export function ensureModal(dialog: ModalDialog): void {
  if (!dialog.open) dialog.showModal();
}

/** Closing before Lit removes the node restores the native modal/inert state. */
export function closeModal(dialog: ModalDialog | undefined): void {
  if (dialog?.open) dialog.close();
}
