/**
 * Pure rules for the in-app attention popover: whether the surface an event opens is already in front (so the popover
 * skips it and leaves the operator's screen alone), and nothing else — the controller owns the seen-event memory and
 * the gates, and the popover element owns placement.
 */
import type { AttentionEvent } from "../api/attention.ts";

export type AttentionLocation = { pathname: string; search: string };

const origin = "http://hui.local";

/** Whether the page the operator has in front already shows the item an event names: its chat, its bot, the lane (for
 * a decision, a finished or a failed lane) or the Control Room (for a pending draft). */
export function attentionEventInFront(event: Pick<AttentionEvent, "path">, location: AttentionLocation): boolean {
  let target: URL;
  let current: URL;
  try {
    target = new URL(event.path, origin);
    current = new URL(`${location.pathname}${location.search}`, origin);
  } catch {
    return false;
  }
  if (target.pathname === "/factory") {
    const lane = target.searchParams.get("lane");
    if (lane) return current.pathname === "/factory" && current.searchParams.get("lane") === lane;
    if (target.searchParams.get("draft")) return current.pathname === "/factory" && !current.searchParams.get("lane");
    return current.pathname === "/factory";
  }
  return current.pathname === target.pathname;
}
