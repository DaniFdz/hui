/** Who started a turn, by the message that started it: the operator or HUI itself, a routine, a trigger, another bot, a
 * session's agent, a subagent's report, or HUI's supervisor continuing an Autonomous session — which no bot's gated
 * tools may take for the operator's word. */
import assert from "node:assert/strict";
import { test } from "vitest";
import {
  SUPERVISOR_PROMPT_PREFIX, botTurnOrigin, parseRunOrigins, runTurnOrigins, type BotTurnOrigin,
} from "./turn-origins.ts";
import { operatorTurn } from "../bots/durable.ts";
import { SUBAGENT_COMPLETION_MARKER } from "../agent-tools/subagent-completion.ts";
import { botKickoffText } from "../bots-format.ts";

test("HUI's supervisor is a turn of its own, never the operator's", () => {
  assert.equal(SUPERVISOR_PROMPT_PREFIX, "[Supervisor]");
  assert.deepEqual(botTurnOrigin("[Supervisor] fix the failing test\n\nWhy: one test fails"), { kind: "supervisor" });
  assert.deepEqual(botTurnOrigin("[Supervisor]"), { kind: "supervisor" });
  // Who started it, as the gated tools judge: only the operator and HUI's kickoff may change who a bot is.
  assert.equal(operatorTurn({ kind: "supervisor" }), false);
  for (const origin of [
    { kind: "supervisor" }, { kind: "subagent" }, { kind: "routine", name: "Digest" }, { kind: "trigger", name: "Review" },
    { kind: "bot", handle: "scout" }, { kind: "agent", title: "Fix the login bug" },
  ] satisfies BotTurnOrigin[]) {
    assert.equal(operatorTurn(origin), false, JSON.stringify(origin));
  }
  assert.equal(operatorTurn({ kind: "operator" }), true);
  assert.equal(operatorTurn({ kind: "kickoff" }), true);
});

test("the older origins still read as they did, and a supervisor's run joins them", () => {
  assert.deepEqual(botTurnOrigin(undefined), { kind: "operator" });
  assert.deepEqual(botTurnOrigin("please look at the build"), { kind: "operator" });
  assert.deepEqual(botTurnOrigin(`${SUBAGENT_COMPLETION_MARKER}\ndone`), { kind: "subagent" });
  assert.deepEqual(botTurnOrigin("[routine: Morning digest] check the inbox"), { kind: "routine", name: "Morning digest" });
  assert.deepEqual(botTurnOrigin("[trigger: Review · one pull request] look"), { kind: "trigger", name: "Review" });
  assert.deepEqual(botTurnOrigin("[from @scout · hop 2] found it"), { kind: "bot", handle: "scout" });
  assert.deepEqual(botTurnOrigin(botKickoffText("Ada")), { kind: "kickoff" });
  // The supervisor's prefix is not a bot tag, a routine or a trigger, whatever follows it.
  assert.equal(botTurnOrigin("[Supervisor] [routine: dig] no").kind, "supervisor");
});

test("a run's origins are the message that started it and every input it took since", () => {
  assert.deepEqual(runTurnOrigins(undefined, undefined), [{ kind: "operator" }]);
  assert.deepEqual(runTurnOrigins("[Supervisor] go on", []), [{ kind: "supervisor" }]);
  assert.deepEqual(runTurnOrigins("a request", [{ kind: "supervisor" }, { kind: "operator" }]), [
    { kind: "operator" }, { kind: "supervisor" }, { kind: "operator" },
  ]);
});

test("a host's origins are read strictly, and one bad entry leaves the check on the run's first message", () => {
  assert.deepEqual(parseRunOrigins([{ kind: "supervisor" }, { kind: "operator" }, { kind: "bot", handle: "scout" }, { kind: "routine", name: "Dig" }]), [
    { kind: "supervisor" }, { kind: "operator" }, { kind: "bot", handle: "scout" }, { kind: "routine", name: "Dig" },
  ]);
  for (const value of [undefined, null, "supervisor", [{ kind: "explode" }]]) {
    assert.equal(parseRunOrigins(value), undefined, JSON.stringify(value));
  }
  assert.deepEqual(parseRunOrigins([{ kind: "supervisor", extra: true }]), [{ kind: "supervisor" }], "a host may send more than this reads");
  assert.deepEqual(parseRunOrigins([{ kind: "bot", handle: 7 }]), undefined);
  assert.deepEqual(parseRunOrigins(Array.from({ length: 1_001 }, () => ({ kind: "operator" }))), undefined, "a host sends each origin once");
});
