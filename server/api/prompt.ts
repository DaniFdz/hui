/** Rewriting a draft prompt: the composer asks the utility model to deepen the text the operator is still writing,
 * beside the conversation, and gets that text back — never an answer to it. */
import { Type, type Static } from "typebox";

export const PromptImproveRequest = Type.Object({
  prompt: Type.String(),
  /** The session the draft is for: its working directory and the context it already holds sharpen the rewrite. */
  sessionId: Type.Optional(Type.String()),
}, { $id: "PromptImproveRequest" });
export type PromptImproveRequest = Static<typeof PromptImproveRequest>;

export const PromptImproveResponse = Type.Object({ prompt: Type.String(), model: Type.String() }, { $id: "PromptImproveResponse" });
export type PromptImproveResponse = Static<typeof PromptImproveResponse>;

export const PromptImproveError = Type.Object({ error: Type.String() }, { $id: "PromptImproveError" });
export type PromptImproveError = Static<typeof PromptImproveError>;

export const routeSchemas = [
  { method: "POST", path: "/__hui/prompt/improve", request: PromptImproveRequest, response: PromptImproveResponse },
];
