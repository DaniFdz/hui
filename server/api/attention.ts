/** What needs the operator, counted for each destination rail: Agents, Bots and the Factory. Published on
 * `GET /__hui/attention` so the shell reads the same numbers wherever it is. */
import { Type, type Static } from "typebox";

export const AttentionCounts = Type.Object({
  /** Non-bot sessions waiting on a question, or holding an ask that still wants the operator. */
  agents: Type.Number(),
  /** Bots whose chat is waiting on the operator. */
  bots: Type.Number(),
  /** Factory open decisions and pending drafts, counted only while `labs.factory` is on. */
  factory: Type.Number(),
}, { $id: "AttentionCounts" });
export type AttentionCounts = Static<typeof AttentionCounts>;

/** One newly raised needs-input item the shell's popover may show: where it belongs on the rail, what it says, and the
 * exact in-app path a click opens. */
export const AttentionEvent = Type.Object({
  /** Rising event number (milliseconds): a browser compares it to the last one it saw or dismissed. */
  seq: Type.Number(),
  at: Type.String(),
  section: Type.Union([Type.Literal("agents"), Type.Literal("bots"), Type.Literal("factory")]),
  title: Type.String(),
  subtitle: Type.String(),
  message: Type.Optional(Type.String()),
  path: Type.String(),
}, { $id: "AttentionEvent" });
export type AttentionEvent = Static<typeof AttentionEvent>;

export const AttentionResponse = Type.Object({ counts: AttentionCounts }, { $id: "AttentionResponse" });
export type AttentionResponse = Static<typeof AttentionResponse>;

export const AttentionError = Type.Object({ error: Type.String() }, { $id: "AttentionError" });
export type AttentionError = Static<typeof AttentionError>;

export const routeSchemas = [
  { method: "GET", path: "/__hui/attention", response: AttentionResponse },
  { method: "GET", path: "/__hui/attention/events", response: AttentionEvent, events: AttentionEvent },
];
