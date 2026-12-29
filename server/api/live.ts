/** Public local live-call payloads: starting a live session on a conversation, its resolved voice preferences, and the
 * WebSocket path its events and input travel over. */
import { Type, type Static } from "typebox";

export const LiveStartRequest = Type.Object({}, { $id: "LiveStartRequest" });
export type LiveStartRequest = Static<typeof LiveStartRequest>;

export const LiveStarted = Type.Object({
  callId: Type.String(),
  path: Type.String(),
  name: Type.String(),
  voice: Type.String(),
  language: Type.String(),
  speed: Type.Number(),
  pause: Type.Number(),
}, { $id: "LiveStarted" });
export type LiveStarted = Static<typeof LiveStarted>;

/** One frame on the live socket either direction; `type` selects the shape (docs/api.md#live-voice). */
export const LiveEvent = Type.Object({
  type: Type.String(),
  turnId: Type.Optional(Type.String()),
  kind: Type.Optional(Type.String()),
  text: Type.Optional(Type.String()),
  question: Type.Optional(Type.String()),
  name: Type.Optional(Type.String()),
  status: Type.Optional(Type.String()),
  message: Type.Optional(Type.String()),
  spoken: Type.Optional(Type.String()),
  interrupted: Type.Optional(Type.Boolean()),
  fatal: Type.Optional(Type.Boolean()),
}, { $id: "LiveEvent" });
export type LiveEvent = Static<typeof LiveEvent>;

export const LiveError = Type.Object({ error: Type.String(), code: Type.Optional(Type.String()) }, { $id: "LiveError" });
export type LiveError = Static<typeof LiveError>;

export const routeSchemas = [
  { method: "POST", path: "/__hui/sessions/:id/live", request: LiveStartRequest, response: LiveStarted },
];
