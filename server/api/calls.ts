/** The historical record of a call (`hui.call`) still read from existing chats and transcript projections. New
 * local live calls write no call card; these payloads only keep old call cards readable. */
import { Type, type Static } from "typebox";

export const CallRecordLine = Type.Object({
  role: Type.Union([Type.Literal("user"), Type.Literal("assistant"), Type.Literal("helper"), Type.Literal("handoff")]),
  text: Type.String(),
  at: Type.Number(),
  request: Type.Optional(Type.String()),
}, { $id: "CallRecordLine" });
export type CallRecordLine = Static<typeof CallRecordLine>;

export const CallRecord = Type.Object({
  call: Type.String(),
  bot: Type.Optional(Type.String()),
  startedAt: Type.Number(),
  endedAt: Type.Number(),
  summary: Type.Optional(Type.String()),
  summaryUnavailable: Type.Optional(Type.Literal(true)),
  lines: Type.Array(CallRecordLine),
}, { $id: "CallRecord" });
export type CallRecord = Static<typeof CallRecord>;

export const routeSchemas = [];
