/** The ceiling on what one Captain may start: how many of its sessions may be in flight at once, and how many it may
 * start in a rolling hour. Both refusals name the limit and the count, so a Captain reads what it hit without asking. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { SessionStatus } from "../api/sessions.ts";
import { CAPTAIN_SESSIONS_PER_HOUR, CAPTAIN_SESSION_HOUR_MS, CAPTAIN_WORKING_SESSIONS, captainCeilingRefusal } from "./captain-ceiling.ts";

const NOW = Date.parse("2026-03-04T12:00:00.000Z");
const CAPTAIN = "captain-1";
const running = (): SessionStatus => "running";
const idle = (): SessionStatus => "idle";

/** Sessions a Captain started, two hours before `NOW` unless a test says otherwise: past the hour, so only the working
 * ceiling can see them. */
function started(count: number, options: { by?: string; at?: string; archived?: boolean } = {}) {
  const at = options.at ?? new Date(NOW - 2 * CAPTAIN_SESSION_HOUR_MS).toISOString();
  return Array.from({ length: count }, (_, index) => ({
    id: `${options.by ?? CAPTAIN}-${at}-${index}`,
    createdByBot: options.by ?? CAPTAIN,
    createdAt: at,
    ...(options.archived ? { archived: true as const } : {}),
  }));
}

test("a Captain's ninth working session is refused, naming the ceiling and the number working", () => {
  assert.equal(captainCeilingRefusal(started(CAPTAIN_WORKING_SESSIONS - 1), CAPTAIN, NOW, running), undefined, "the eighth still fits");
  const refusal = captainCeilingRefusal(started(CAPTAIN_WORKING_SESSIONS), CAPTAIN, NOW, running);
  assert.ok(refusal, "the ninth is refused");
  assert.match(refusal, /may have 8 sessions working at once/u);
  assert.match(refusal, /this one has 8\./u);
  assert.match(refusal, /Let one finish, reuse a running one, or wait\./u);
});

test("a session that has finished its turn frees its place, and one still starting or waiting keeps it", () => {
  const eight = started(CAPTAIN_WORKING_SESSIONS);
  assert.equal(captainCeilingRefusal(eight, CAPTAIN, NOW, () => "idle"), undefined, "eight finished sessions hold nothing");
  assert.ok(captainCeilingRefusal(eight, CAPTAIN, NOW, () => "waiting"), "waiting on an answer is still the Captain's work");
  assert.ok(captainCeilingRefusal(eight, CAPTAIN, NOW, () => "starting"), "a turn starting holds its place");
  assert.equal(captainCeilingRefusal(eight, CAPTAIN, NOW, () => "reconnecting"), undefined, "a dropped machine holds nothing");
  assert.equal(captainCeilingRefusal(eight, CAPTAIN, NOW, () => "error"), undefined, "a failed session holds nothing");
  // Seven finished and one running: the place the next call needs is free.
  const mixed = (id: string): SessionStatus => (id.endsWith("-7") ? "running" : "idle");
  assert.equal(captainCeilingRefusal(started(CAPTAIN_WORKING_SESSIONS), CAPTAIN, NOW, mixed), undefined);
});

test("a Captain's thirteenth session in an hour is refused, naming the ceiling and the number it started", () => {
  // Finished work, so the hour is the only ceiling either call can hit.
  const recent = { at: new Date(NOW - 60_000).toISOString() };
  assert.equal(captainCeilingRefusal(started(CAPTAIN_SESSIONS_PER_HOUR - 1, recent), CAPTAIN, NOW, idle), undefined, "the twelfth still fits");
  const refusal = captainCeilingRefusal(started(CAPTAIN_SESSIONS_PER_HOUR, recent), CAPTAIN, NOW, idle);
  assert.ok(refusal, "the thirteenth is refused");
  assert.match(refusal, /may start 12 sessions in an hour/u);
  assert.match(refusal, /started 12 in the last hour/u);
  assert.match(refusal, /Let one finish, reuse a running one, or wait\./u);
});

test("an archived session holds no place, and the hour counts it anyway", () => {
  const open = [...started(CAPTAIN_WORKING_SESSIONS - 1), ...started(1, { archived: true })];
  assert.equal(captainCeilingRefusal(open, CAPTAIN, NOW, running), undefined, "the archived one holds no place");
  const recent = new Date(NOW - 60_000).toISOString();
  const done = [...started(11, { at: recent }), ...started(1, { at: recent, archived: true })];
  assert.match(captainCeilingRefusal(done, CAPTAIN, NOW, idle) ?? "", /started 12 in the last hour/u, "archiving one does not give the hour back");
});

test("the hour rolls: a session started before it no longer counts", () => {
  const justOver = new Date(NOW - CAPTAIN_SESSION_HOUR_MS - 1).toISOString();
  assert.equal(captainCeilingRefusal(started(CAPTAIN_SESSIONS_PER_HOUR, { at: justOver }), CAPTAIN, NOW, idle), undefined);
});

test("another Captain's, a child's and an ordinary session's starts are nobody's here", () => {
  const others = [
    ...started(CAPTAIN_WORKING_SESSIONS, { by: "captain-2" }),
    ...Array.from({ length: CAPTAIN_WORKING_SESSIONS }, (_, index) => ({
      id: `child-${index}`,
      createdAt: new Date(NOW - 60_000).toISOString(),
      parentId: `parent-${index}`,
    })),
  ];
  assert.equal(captainCeilingRefusal(others, CAPTAIN, NOW, running), undefined, "only the sessions this Captain started count");
});
