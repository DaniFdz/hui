/**
 * HUI's read-only screen tool: one picture of the machine that runs the gateway, or one that changes within a wait.
 *
 * The gateway owns the capture and this extension only forwards a validated call over the bridge. A still is one JPEG
 * in the tool's own result, so it stays in the conversation it was taken in, like any image the agent presents. The
 * tool is registered only while Settings → Tools → Screen is on, and the gateway refuses a call that arrives anyway.
 */
import { Type } from "typebox";
import { invokeHuiBridge } from "./bridge-client.mjs";

export default function screenToolExtension(pi) {
  pi.registerTool({
    name: "screen",
    label: "Screen",
    description: "Look at this gateway's own desktop, read-only: the machine the session's commands run on. {} returns one still; waitMs waits up to 30 s for the screen to change and returns the frame that differed, or the newest one with a note that nothing changed. Frames are never stored and nothing here clicks, types or moves the pointer. The tool is off unless the operator turned it on in Settings → Tools → Screen.",
    promptSnippet: "Look at the gateway host's own screen, read-only",
    promptGuidelines: [
      "Use screen when the answer is on the machine itself: a native app, a dialog, a window that no browser tab reaches. For a web page, open it with the browser tool instead.",
      "{} is one still; waitMs (100–30000) holds until the screen changes, which is cheaper than taking stills in a loop.",
      "A still stays in the conversation it was taken in. Never ask for a screen of a machine whose commands run elsewhere: this tool shows the gateway host only.",
      "Nothing here can click, type or move the operator's pointer. If the work needs input, ask the operator.",
    ],
    parameters: Type.Object({
      waitMs: Type.Optional(Type.Number({
        minimum: 100, maximum: 30_000,
        description: "Wait up to this many milliseconds for the screen to change, and return the frame that differed.",
      })),
    }),
    async execute(_toolCallId, params, signal) {
      const timeoutMs = Math.min(Number(params?.waitMs) || 0, 30_000) + 30_000;
      const result = await invokeHuiBridge("screen", params ?? {}, { timeoutMs, signal });
      const content = [{ type: "text", text: typeof result?.text === "string" ? result.text : JSON.stringify(result) }];
      if (typeof result?.image?.data === "string" && typeof result.image.mimeType === "string") {
        content.push({ type: "image", data: result.image.data, mimeType: result.image.mimeType });
      }
      return { content, details: result?.details ?? {} };
    },
  });
}
