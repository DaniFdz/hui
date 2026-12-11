/** The ceiling on what one Chief of Staff may start: how many of its sessions may stay open, and how many it may start in
 * a rolling hour. Both refusals name the limit and the count, so a chief reads what it hit without asking. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { SessionGoalStatus } from "../api/sessions.ts";
import { CHIEF_OPEN_SESSIONS, CHIEF_SESSIONS_PER_HOUR, CHIEF_SESSION_HOUR_MS, chiefCeilingRefusal } from "./chief-ceiling.ts";

const NOW = Date.parse("2026-03-04T12:00:00.000Z");
const CHIEF = "chief-1";

/** Sessions started `count` times by a chief, two hours before `NOW` unless the test says otherwise: past the hour, so
 * only the open ceiling counts them. */
function started(count: number, options: { by?: string; at?: string; archived?: boolean; goal?: SessionGoalStatus } = {}) {
  const at = options.at ?? new Date(NOW - 2 * CHIEF_SESSION_HOUR_MS).toISOString();
  return Array.from({ length: count }, () => ({
    createdByBot: options.by ?? CHIEF,
    createdAt: at,
    ...(options.archived ? { archived: true as const } : {}),
    ...(options.goal ? { goal: { objective: "Ship it", status: options.goal, createdAt: at, updatedAt: at, continuations: 0 } } : {}),
  }));
}

test("a chief's ninth open session is refused, naming the ceiling and the number open", () => {
  assert.equal(chiefCeilingRefusal(started(CHIEF_OPEN_SESSIONS - 1), CHIEF, NOW), undefined, "the eighth still fits");
  const refusal = chiefCeilingRefusal(started(CHIEF_OPEN_SESSIONS), CHIEF, NOW);
  assert.ok(refusal, "the ninth is refused");
  assert.match(refusal, /may have 8 sessions open at once/u);
  assert.match(refusal, /this one has 8\./u);
  assert.match(refusal, /Let one finish, reuse a running one, or wait\./u);
});

test("a chief's thirteenth session in an hour is refused, naming the ceiling and the number it started", () => {
  // Finished work, so the hour is the only ceiling either call can hit.
  const recent = { at: new Date(NOW - 60_000).toISOString(), goal: "complete" as const };
  assert.equal(chiefCeilingRefusal(started(CHIEF_SESSIONS_PER_HOUR - 1, recent), CHIEF, NOW), undefined, "the twelfth still fits");
  const refusal = chiefCeilingRefusal(started(CHIEF_SESSIONS_PER_HOUR, recent), CHIEF, NOW);
  assert.ok(refusal, "the thirteenth is refused");
  assert.match(refusal, /may start 12 sessions in an hour/u);
  assert.match(refusal, /started 12 in the last hour/u);
  assert.match(refusal, /Let one finish, reuse a running one, or wait\./u);
});

test("an archived session and one whose goal is complete free a place, and the hour counts them anyway", () => {
  const open = [...started(7), ...started(1, { archived: true }), ...started(1, { goal: "complete" })];
  assert.equal(chiefCeilingRefusal(open, CHIEF, NOW), undefined, "only the seven unfinished, unarchived ones hold a place");
  const recent = new Date(NOW - 60_000).toISOString();
  const done = [...started(11, { at: recent, goal: "complete" }), ...started(1, { at: recent, goal: "complete", archived: true })];
  assert.match(chiefCeilingRefusal(done, CHIEF, NOW) ?? "", /started 12 in the last hour/u, "archiving one does not give the hour back");
});

test("the hour rolls: a session started before it no longer counts", () => {
  const justOver = new Date(NOW - CHIEF_SESSION_HOUR_MS - 1).toISOString();
  assert.equal(chiefCeilingRefusal(started(CHIEF_SESSIONS_PER_HOUR, { at: justOver, goal: "complete" }), CHIEF, NOW), undefined);
});

test("another chief's, a child's and an ordinary session's starts are nobody's here", () => {
  const others = [
    ...started(CHIEF_OPEN_SESSIONS, { by: "chief-2" }),
    ...Array.from({ length: CHIEF_OPEN_SESSIONS }, (_, index) => ({ createdAt: new Date(NOW - 60_000).toISOString(), parentId: `child-${index}` })),
  ];
  assert.equal(chiefCeilingRefusal(others, CHIEF, NOW), undefined, "only the sessions this chief started count");
});
