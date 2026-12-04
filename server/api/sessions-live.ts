/** Public live-voice payloads for a conversation that is not a bot's chat: the session's call start and its
 * sub-routes, which reuse the call payloads a bot's call already publishes. */
import { Type, type Static } from "typebox";
import { GptLiveVoice } from "./bots.ts";
import { CallDelegationRequest, CallDelegationResult, CallEnded, CallHeartbeat, CallLinesKept, CallLinesRequest, CallTaskResult } from "./calls.ts";

export const LiveSessionRequest = Type.Object({ sdp: Type.String() }, { $id: "LiveSessionRequest" });
export type LiveSessionRequest = Static<typeof LiveSessionRequest>;

/** The same GPT-Live call a bot's route places, for a conversation that is not a bot's chat. */
export const LiveSessionStarted = Type.Object({
  sessionId: Type.String(),
  callId: Type.String(),
  answer: Type.String(),
  model: Type.String(),
  voice: GptLiveVoice,
  account: Type.Object({ name: Type.String() }),
  /** UTF-8 bytes of the instructions the call was given, and of the conversation context inside them. */
  instructionsBytes: Type.Number(),
  contextBytes: Type.Number(),
}, { $id: "LiveSessionStarted" });
export type LiveSessionStarted = Static<typeof LiveSessionStarted>;

export const routeSchemas = [
  { method: "POST", path: "/__hui/sessions/:id/live", request: LiveSessionRequest, response: LiveSessionStarted },
  { method: "POST", path: "/__hui/sessions/:id/live/:callId/lines", request: CallLinesRequest, response: CallLinesKept },
  { method: "POST", path: "/__hui/sessions/:id/live/:callId/delegations", request: CallDelegationRequest, response: CallDelegationResult },
  { method: "POST", path: "/__hui/sessions/:id/live/:callId/tasks/:task", response: CallTaskResult },
  { method: "POST", path: "/__hui/sessions/:id/live/:callId/heartbeat", response: CallHeartbeat },
  { method: "DELETE", path: "/__hui/sessions/:id/live/:callId", response: CallEnded },
];
