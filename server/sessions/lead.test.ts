/**
 * The PR-lead prompt a Captain's session carries: one task end to end, its phases delegated, its artifacts kept current.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import { LEAD_PROMPT } from "./lead.ts";

test("the PR lead keeps a status artifact upserted at each phase boundary and a pr artifact once the draft opens", () => {
  assert.match(LEAD_PROMPT, /operator follows this session from the Artifacts panel/u);
  assert.match(LEAD_PROMPT, /a `status` markdown artifact \(`artifact`, `id: "status"`\) holding the goal, the plan, what is running and what the evidence says/u);
  assert.match(LEAD_PROMPT, /upserted as you start and at each phase boundary/u);
  assert.match(LEAD_PROMPT, /a `pr` artifact as soon as the draft pull request opens/u);
  // The phases and the delivery line it sits beside stay as they were.
  assert.match(LEAD_PROMPT, /5\. Deliver the outcome:/u);
  assert.match(LEAD_PROMPT, /Never create another session for a phase\./u);
});
