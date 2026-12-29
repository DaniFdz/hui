/** Why the microphone could not start, in words that say what to do. */
export function microphoneError(error: unknown): string {
  const name = error instanceof Error || error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "The microphone is not allowed: allow it for this site in the browser's settings, then try again";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone found";
  if (name === "NotReadableError") return "The microphone is in use by another app";
  if (typeof navigator !== "undefined" && navigator.mediaDevices === undefined) return "The microphone needs the page over https";
  return error instanceof Error ? error.message : String(error);
}
