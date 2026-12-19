/** The Control Room's pure projections: the project pills and filters, a lane's labels and tones, and the Decision
 * Inbox's header, impact, evidence, option order and answer payload. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type {
  FactoryArtifact,
  FactoryDecision,
  FactoryDecisionEvidence,
  FactoryDecisionOption,
  FactoryLane,
  FactoryLaneStatus,
  FactoryLaneSummary,
} from "../../api/schema/factory.ts";
import {
  answerDecisionPayload,
  decisionEvidence,
  decisionHeader,
  decisionImpactLines,
  decisionOptions,
  decisionPriorityLabel,
  factoryGroupPills,
  filterFactoryDecisions,
  filterFactoryDrafts,
  filterFactoryFollowups,
  filterFactoryLanes,
  followupAssignmentLabel,
  followupOpen,
  followupSeverityLabel,
  followupStatusLabel,
  groupLabel,
  laneCurrentStage,
  laneLoopCount,
  lanePullRequestHref,
  laneStageLabel,
  laneStatusLabel,
  laneStatusTone,
  laneSummaryOf,
  laneWorktreeLabel,
} from "./control-room.ts";

function summary(id: string, group: string, patch: Partial<FactoryLaneSummary> = {}): FactoryLaneSummary {
  return {
    id, title: `Lane ${id}`, group, repoDir: "/repo", cwd: "/repo", pipelineName: "default-sdlc", status: "running",
    stageCount: 6, loopCount: 0, stageVisits: {}, stageTimeMs: {}, transitions: [],
    createdAt: "2026-11-04T10:00:00Z", updatedAt: "2026-11-04T10:00:00Z", ...patch,
  };
}

function decision(id: string, laneId: string, patch: Partial<FactoryDecision> = {}): FactoryDecision {
  return {
    id, laneId, stageId: "verify", loop: 2, kind: "approval", priority: 10,
    header: { project: "hui", lane: "Lane 4", stage: "verify", loop: 2 },
    impact: { headline: "  Merges the branch  ", detail: " Ships the change to main " },
    evidence: [], options: [], status: "open", createdAt: "2026-11-04T10:00:00Z", ...patch,
  };
}

test("the project pills count every lane, name the default group, and keep a filter the list lost", () => {
  const lanes = [summary("l1", "proj"), summary("l2", "default"), summary("l3", "proj")];
  assert.deepEqual(factoryGroupPills(lanes), [
    { value: "", label: "All projects", count: 3 },
    { value: "default", label: "Default", count: 1 },
    { value: "proj", label: "proj", count: 2 },
  ]);
  assert.deepEqual(factoryGroupPills(lanes, "gone"), [
    { value: "", label: "All projects", count: 3 },
    { value: "default", label: "Default", count: 1 },
    { value: "gone", label: "gone", count: 0 },
    { value: "proj", label: "proj", count: 2 },
  ]);
  assert.equal(groupLabel("default"), "Default");
  assert.equal(groupLabel(""), "Default");
  assert.equal(groupLabel("proj"), "proj");
});

test("the filters narrow lanes, decisions and follow-ups by project, and an empty filter keeps everything", () => {
  const lanes = [summary("l1", "proj"), summary("l2", "default")];
  assert.deepEqual(filterFactoryLanes(lanes, "").map((lane) => lane.id), ["l1", "l2"]);
  assert.deepEqual(filterFactoryLanes(lanes, "proj").map((lane) => lane.id), ["l1"]);
  const cards = [decision("d1", "l1"), decision("d2", "l2"), decision("d3", "gone")];
  assert.deepEqual(filterFactoryDecisions(cards, "", lanes).map((card) => card.id), ["d1", "d2", "d3"]);
  assert.deepEqual(filterFactoryDecisions(cards, "proj", lanes).map((card) => card.id), ["d1"],
    "a card whose lane the snapshot does not hold is dropped rather than drawn under every project");
  const followups = [{ id: "f1", group: "proj" }, { id: "f2", group: "default" }];
  assert.deepEqual(filterFactoryFollowups(followups, "default").map((followup) => followup.id), ["f2"]);
  assert.equal(filterFactoryFollowups(followups, "").length, 2);
  const drafts = [{ id: "dr1", group: "proj" }, { id: "dr2", group: "default" }];
  assert.deepEqual(filterFactoryDrafts(drafts, "proj").map((draft) => draft.id), ["dr1"]);
  assert.equal(filterFactoryDrafts(drafts, "").length, 2);
});

test("a lane's status has one word and one tone", () => {
  const expected: [FactoryLaneStatus, string, string][] = [
    ["queued", "Queued", "muted"],
    ["running", "Running", "accent"],
    ["waiting_decision", "Waiting", "warn"],
    ["blocked", "Blocked", "danger"],
    ["paused", "Paused", "muted"],
    ["completed", "Completed", "ok"],
    ["failed", "Failed", "danger"],
    ["closed", "Closed", "muted"],
  ];
  for (const [status, label, tone] of expected) {
    assert.equal(laneStatusLabel(status), label);
    assert.equal(laneStatusTone(status), tone);
  }
});

test("a lane's loop total, current stage, worktree and pull request link come from the payload", () => {
  assert.equal(laneLoopCount({ loopCounts: { "verify->implement": 2, "review->implement": 1 } }), 3);
  assert.equal(laneLoopCount({}), 0);
  assert.equal(laneCurrentStage({ currentStageId: "implement" }), "Impl");
  assert.equal(laneCurrentStage({ currentStageId: "review" }), "Review");
  assert.equal(laneCurrentStage({ currentStageId: "audit" }), "audit");
  assert.equal(laneCurrentStage({}), undefined);
  assert.equal(laneStageLabel("pr"), "PR");
  assert.equal(laneStageLabel("shepherd"), "Shepherd");

  assert.equal(laneWorktreeLabel({ worktree: { path: "/tmp/wt", branch: "factory/lane-4", repository: "/repo" } }), "factory/lane-4");
  assert.equal(laneWorktreeLabel({ worktree: { path: "/tmp/wt", branch: "", repository: "/repo" } }), "/tmp/wt");
  assert.equal(laneWorktreeLabel({}), undefined);

  const artifact = (id: string, kind: FactoryArtifact["kind"], href?: string): FactoryArtifact =>
    ({ id, laneId: "l1", kind, label: id, href, createdAt: "2026-11-04T10:00:00Z" });
  assert.equal(
    lanePullRequestHref([artifact("a1", "diff", "https://example.test/diff"), artifact("a2", "pr", "https://github.com/o/r/pull/7")]),
    "https://github.com/o/r/pull/7",
  );
  assert.equal(lanePullRequestHref([artifact("a1", "pr", "  ")]), undefined);
  assert.equal(lanePullRequestHref(undefined), undefined);
});

test("a whole lane projects to the summary the Control Room list holds", () => {
  const lane: FactoryLane = {
    id: "l1", title: "Lane", prompt: "Do it", group: "proj", repoDir: "/repo", cwd: "/repo",
    pipeline: { name: "default-sdlc", worktree: true, stages: [{ id: "plan", skill: "factory-plan", maxRetries: 2 }] },
    status: "waiting_decision", currentStageId: "plan", stageRuns: [], loopEvents: [], loopCounts: { "verify->implement": 2 },
    verdicts: [], stageVisits: { plan: 1 }, stageTimeMs: { plan: 100 }, transitions: [], waitingDecisionId: "d1",
    worktree: { path: "/tmp/wt", branch: "factory/l1", repository: "/repo" },
    createdAt: "2026-11-04T10:00:00Z", updatedAt: "2026-11-04T10:05:00Z",
  };
  assert.deepEqual(laneSummaryOf(lane), {
    id: "l1", title: "Lane", group: "proj", repoDir: "/repo", cwd: "/repo", pipelineName: "default-sdlc",
    status: "waiting_decision", currentStageId: "plan", stageCount: 1, loopCount: 2, stageVisits: { plan: 1 },
    stageTimeMs: { plan: 100 }, transitions: [], timeline: [], waitingDecisionId: "d1",
    worktree: { path: "/tmp/wt", branch: "factory/l1", repository: "/repo" },
    createdAt: "2026-11-04T10:00:00Z", updatedAt: "2026-11-04T10:05:00Z",
  });
});

test("a decision card's header, impact lines and evidence draw what the gateway wrote", () => {
  const card = decision("d1", "l1", {
    evidence: [{ kind: "diff", label: "  " }, { kind: "preview", label: " Preview ", summary: "400 kB" }],
  });
  assert.equal(decisionHeader(card), "hui · Lane 4 · verify · loop 2");
  assert.deepEqual(decisionImpactLines(card), ["Merges the branch", "Ships the change to main"]);
  const evidence: readonly FactoryDecisionEvidence[] = decisionEvidence(card);
  assert.deepEqual(evidence.map((item) => item.label), ["diff", "Preview"], "a badge with no label falls back to its kind");
});

test("the recommended option leads, both halves keeping the gateway's order", () => {
  const option = (id: string, recommended?: boolean): FactoryDecisionOption => ({ id, label: id, recommended });
  const options = decisionOptions(decision("d1", "l1", {
    options: [option("a"), option("b"), option("c", true), option("d"), option("e", true)],
  }));
  assert.deepEqual(options.map((each) => each.id), ["c", "e", "a", "b", "d"]);
});

test("an answer trims both fields, sends only what was given, and needs at least one", () => {
  assert.equal(answerDecisionPayload(undefined, undefined), undefined);
  assert.equal(answerDecisionPayload("  ", "   "), undefined);
  assert.deepEqual(answerDecisionPayload(" approve ", "  "), { optionId: "approve" });
  assert.deepEqual(answerDecisionPayload(undefined, " do this instead "), { text: "do this instead" });
  assert.deepEqual(answerDecisionPayload("approve", " and this"), { optionId: "approve", text: "and this" });
});

test("a card's priority reads as high, normal or low on the gateway's scale", () => {
  assert.equal(decisionPriorityLabel(10), "High");
  assert.equal(decisionPriorityLabel(5), "Normal");
  assert.equal(decisionPriorityLabel(1), "Low");
  assert.equal(decisionPriorityLabel(Number.NaN), "Normal");
});

test("follow-up labels name the status, the severity and the lane it was handed to", () => {
  assert.equal(followupStatusLabel("open"), "Open");
  assert.equal(followupStatusLabel("promoted"), "Promoted");
  assert.equal(followupStatusLabel("dismissed"), "Dismissed");
  assert.equal(followupSeverityLabel("blocking"), "Blocking");
  assert.equal(followupSeverityLabel("nit"), "Nit");
  assert.equal(followupSeverityLabel("suggestion"), "Suggestion");
  assert.equal(followupSeverityLabel(" severe "), "severe");
  assert.equal(followupSeverityLabel(""), "Note");
  assert.equal(followupOpen({ status: "open" }), true);
  assert.equal(followupOpen({ status: "promoted" }), false);
  assert.equal(followupAssignmentLabel({ assignedTo: " l4 " }), "Assigned to l4");
  assert.equal(followupAssignmentLabel({}), "Not assigned");
});
