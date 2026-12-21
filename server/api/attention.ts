/** What needs the operator, counted for each destination rail: the Dashboard total, Agents, Bots and the Factory.
 * Published on `GET /__hui/attention` so the shell reads the same numbers wherever it is. */
import { Type, type Static } from "typebox";

export const AttentionCounts = Type.Object({
  /** Every item waiting on the operator: Agents plus Bots plus Factory. */
  dashboard: Type.Number(),
  /** Non-bot sessions waiting on a question, or holding an ask that still wants the operator. */
  agents: Type.Number(),
  /** Bots whose chat is waiting on the operator. */
  bots: Type.Number(),
  /** Factory open decisions and pending drafts, counted only while `labs.factory` is on. */
  factory: Type.Number(),
}, { $id: "AttentionCounts" });
export type AttentionCounts = Static<typeof AttentionCounts>;

export const AttentionResponse = Type.Object({ counts: AttentionCounts }, { $id: "AttentionResponse" });
export type AttentionResponse = Static<typeof AttentionResponse>;

export const AttentionError = Type.Object({ error: Type.String() }, { $id: "AttentionError" });
export type AttentionError = Static<typeof AttentionError>;

export const routeSchemas = [
  { method: "GET", path: "/__hui/attention", response: AttentionResponse },
];
