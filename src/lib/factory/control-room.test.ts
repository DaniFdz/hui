/** The Control Room's pure projections: the project pills and filters (including the Finished list of lanes to close), a
 * lane's labels and tones, the readable lines a refused close draws from the guard's risks, and the Decision Inbox's
 * header, impact lines, option order and structured answer payload. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type {
  FactoryArtifact,
  FactoryDecision,
  FactoryDecisionOption,
  FactoryLane,
  FactoryLaneStatus,
  FactoryLaneSummary,
  FactoryWorktreeInspection,
} from "../../api/schema/factory.ts";
import {
  answerDecisionPayload,
  archivedLanes,
  decisionHeader,
  decisionImpactLines,
  decisionOptions,
  decisionPriorityLabel,
  factoryGroupPills,
  filterArchivedLanes,
  filterFactoryDecisions,
  filterFactoryDrafts,
  filterFactoryFinishedLanes,
  filterFactoryFollowups,
  filterFactoryLanes,
  factoryFollowupCardItems,
  followupAssignmentLabel,
  followupOpen,
  followupSeverityLabel,
  followupStatusLabel,
  groupLabel,
  laneCurrentStage,
  laneFinished,
  laneLoopCount,
  lanePullRequestHref,
  laneStageLabel,
  laneStatusLabel,
  laneStatusTone,
  laneSummaryOf,
  laneWorktreeLabel,
  worktreeRiskLines,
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
    whatChanged: "Merged the branch.", whyBlocked: "Ships the change to main.", recommendation: "Merge it.",
    questions: [{ header: "Decision", question: "Which way?", multiSelect: false, input: "options", options: [{ label: "Merge" }] }],
    options: [], status: "open", createdAt: "2026-11-04T10:00:00Z", ...patch,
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

test("the follow-up card keeps a follow-up the operator just dismissed in the slot it was dismissed from", () => {
  const entries = [
    { id: "f1", status: "open" as const },
    { id: "f2", status: "dismissed" as const },
    { id: "f3", status: "open" as const },
    { id: "f4", status: "promoted" as const },
  ];
  // Dismissed in the middle of three open ones: it stays exactly where the operator clicked, so the card keeps its height.
  assert.deepEqual(factoryFollowupCardItems(entries, "f2", 1).map((entry) => entry.id), ["f1", "f2", "f3"]);
  // The list is three long and the card was on the second: the slot is the card's own position, clamped to what is left.
  assert.deepEqual(factoryFollowupCardItems(entries, "f2", 9).map((entry) => entry.id), ["f1", "f3", "f2"]);
  // Nothing held: only the open ones the card walks, never a settled one.
  assert.deepEqual(factoryFollowupCardItems(entries, "", 1).map((entry) => entry.id), ["f1", "f3"]);
  // A hold the list no longer carries, and one that was not dismissed, drop instead of drawing a settled follow-up.
  assert.deepEqual(factoryFollowupCardItems(entries, "gone", 1).map((entry) => entry.id), ["f1", "f3"]);
  assert.deepEqual(factoryFollowupCardItems(entries, "f4", 0).map((entry) => entry.id), ["f1", "f3"]);
});

test("the Finished list holds the lanes that ended and await a close, newest first, narrowed by the project pill", () => {
  const at = (minute: number) => `2026-11-04T10:${String(minute).padStart(2, "0")}:00Z`;
  const lanes = [
    summary("l-run", "proj", { status: "running", updatedAt: at(30) }),
    summary("l-done-old", "proj", { status: "completed", updatedAt: at(5) }),
    summary("l-failed", "proj", { status: "failed", updatedAt: at(20) }),
    summary("l-closed", "proj", { status: "closed", updatedAt: at(25) }),
    summary("l-wait", "default", { status: "waiting_decision", updatedAt: at(28) }),
    summary("l-done-new", "default", { status: "completed", updatedAt: at(15) }),
    summary("l-paused", "default", { status: "paused", updatedAt: at(26) }),
  ];
  assert.deepEqual(filterFactoryFinishedLanes(lanes, "").map((lane) => lane.id), ["l-failed", "l-done-new", "l-done-old"],
    "only completed and failed lanes, newest first; a closed or in-hand lane is never listed");
  assert.deepEqual(filterFactoryFinishedLanes(lanes, "proj").map((lane) => lane.id), ["l-failed", "l-done-old"]);
  assert.deepEqual(filterFactoryFinishedLanes(lanes, "default").map((lane) => lane.id), ["l-done-new"]);
  assert.deepEqual(filterFactoryFinishedLanes([summary("l-run", "proj")], ""), [], "no finished lane lists nothing");

  // A lane whose stamp cannot be read sorts last, and lanes whose stamps tie keep the snapshot's own order.
  const unreadable = [
    summary("l-bad", "proj", { status: "failed", updatedAt: "not a date" }),
    summary("l-first", "proj", { status: "completed", updatedAt: at(10) }),
    summary("l-second", "proj", { status: "failed", updatedAt: at(10) }),
  ];
  assert.deepEqual(filterFactoryFinishedLanes(unreadable, "").map((lane) => lane.id), ["l-first", "l-second", "l-bad"]);
  assert.equal(laneFinished("completed"), true);
  assert.equal(laneFinished("failed"), true);
  for (const status of ["queued", "running", "waiting_decision", "blocked", "paused", "closed"] as const) {
    assert.equal(laneFinished(status), false, `${status} is not a finished lane`);
  }
});

test("the Archive lists every closed lane newest first by when it closed, and never a lane still in hand or merely finished", () => {
  const at = (minute: number) => `2026-11-04T10:${String(minute).padStart(2, "0")}:00Z`;
  const lanes = [
    summary("l-run", "proj", { status: "running", updatedAt: at(40) }),
    summary("l-closed-old", "proj", { status: "closed", closedAt: at(5), updatedAt: at(60) }),
    summary("l-closed-new", "default", { status: "closed", closedAt: at(20), updatedAt: at(21) }),
    summary("l-done", "proj", { status: "completed", updatedAt: at(50) }),
    summary("l-failed", "default", { status: "failed", updatedAt: at(45) }),
    // No readable `closedAt`: its last update is what orders it.
    summary("l-closed-updated", "proj", { status: "closed", updatedAt: at(10) }),
  ];
  assert.deepEqual(archivedLanes(lanes).map((lane) => lane.id), ["l-closed-new", "l-closed-updated", "l-closed-old"],
    "closed lanes only, newest close first, whichever project they belong to");
  assert.deepEqual(archivedLanes([summary("l-done", "proj", { status: "completed" })]), [], "no closed lane archives nothing");

  // A lane whose stamps are missing or unreadable sorts last, and lanes whose stamps tie keep the snapshot's order.
  const unreadable = [
    summary("l-bad", "proj", { status: "closed", closedAt: "not a date", updatedAt: "also not a date" }),
    summary("l-first", "proj", { status: "closed", closedAt: at(10) }),
    summary("l-second", "proj", { status: "closed", closedAt: at(10) }),
  ];
  assert.deepEqual(archivedLanes(unreadable).map((lane) => lane.id), ["l-first", "l-second", "l-bad"]);
});

test("the Archive search keeps the lanes whose title, group or pipeline matches, case-insensitively", () => {
  const at = "2026-11-04T10:00:00Z";
  const lanes = archivedLanes([
    summary("l1", "proj", { title: "Close the old reader", pipelineName: "default-sdlc", status: "closed", closedAt: at }),
    summary("l2", "ops", { title: "Harden the retry loop", pipelineName: "fast-fix", status: "closed", closedAt: at }),
    summary("l3", "default", { title: "Drop the legacy store", pipelineName: "default-sdlc", status: "closed", closedAt: at }),
  ]);
  assert.deepEqual(filterArchivedLanes(lanes, "").map((lane) => lane.id), ["l1", "l2", "l3"], "an empty query keeps them all");
  assert.deepEqual(filterArchivedLanes(lanes, "   \t ").map((lane) => lane.id), ["l1", "l2", "l3"], "a blank query keeps them all");
  assert.deepEqual(filterArchivedLanes(lanes, "READER").map((lane) => lane.id), ["l1"], "the title matches whatever case it was typed in");
  assert.deepEqual(filterArchivedLanes(lanes, "ops").map((lane) => lane.id), ["l2"], "the group label matches");
  assert.deepEqual(filterArchivedLanes(lanes, "default").map((lane) => lane.id), ["l1", "l3"], "the pipeline name matches too");
  assert.deepEqual(filterArchivedLanes(lanes, "  the   old  ").map((lane) => lane.id), ["l1"], "the query's own whitespace collapses");
  assert.deepEqual(filterArchivedLanes(lanes, "nothing like this"), [], "a query nothing matches keeps none");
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

test("a decision card's header and impact lines draw what the gateway wrote", () => {
  const card = decision("d1", "l1");
  assert.equal(decisionHeader(card), "hui · Lane 4 · verify · loop 2");
  assert.deepEqual(decisionImpactLines(card), ["Merges the branch", "Ships the change to main"]);
});

test("the recommended option leads, both halves keeping the gateway's order", () => {
  const option = (id: string, recommended?: boolean): FactoryDecisionOption => ({ id, label: id, recommended });
  const options = decisionOptions(decision("d1", "l1", {
    options: [option("a"), option("b"), option("c", true), option("d"), option("e", true)],
  }));
  assert.deepEqual(options.map((each) => each.id), ["c", "e", "a", "b", "d"]);
});

function inspection(patch: Partial<FactoryWorktreeInspection> = {}): FactoryWorktreeInspection {
  return {
    path: "/tmp/factory-worktree",
    branch: "factory/old-reader",
    repository: "/tmp/factory-repo",
    dirty: false,
    changedFiles: [],
    unpushedCommits: 0,
    risks: [],
    ...patch,
  };
}

test("a refused close says what it would lose, composed from the guard's codes and the checkout it inspected", () => {
  assert.deepEqual(
    worktreeRiskLines(["dirty"], inspection({ dirty: true, changedFiles: ["src/store.ts"], risks: ["dirty"] })),
    ["Uncommitted changes in 1 file: src/store.ts."],
    "one changed file reads in the singular",
  );
  assert.deepEqual(
    worktreeRiskLines(["unpushed"], inspection({ unpushedCommits: 2, risks: ["unpushed"] })),
    ["2 unpushed commits on factory/old-reader."],
  );
  assert.deepEqual(
    worktreeRiskLines(
      ["dirty", "unpushed"],
      inspection({ dirty: true, changedFiles: ["src/store.ts", "src/readers.ts"], unpushedCommits: 1, risks: ["dirty", "unpushed"] }),
    ),
    ["Uncommitted changes in 2 files: src/store.ts, src/readers.ts.", "1 unpushed commit on factory/old-reader."],
    "both risks read as two lines, the work lost first and the commits after it",
  );
  assert.deepEqual(
    worktreeRiskLines(["unpushed"], inspection({ missing: true, unpushedCommits: 3, risks: ["unpushed"] })),
    ["The checkout at /tmp/factory-worktree is gone.", "3 unpushed commits on factory/old-reader."],
    "a checkout that is gone still names the branch that outlived it",
  );
  assert.deepEqual(
    worktreeRiskLines(["dirty"], inspection({ dirty: true, changedFiles: ["a", "b", "c", "d", "e", "f", "g"], risks: ["dirty"] })),
    ["Uncommitted changes in 7 files: a, b, c, d, e, and 2 more."],
    "more than five files names the first five and counts the rest",
  );
  assert.deepEqual(
    worktreeRiskLines(["dirty"], inspection({ unpushedCommits: 1 })),
    ["1 unpushed commit on factory/old-reader."],
    "the inspection is what the lines come from, whatever the codes say",
  );

  // No inspection to read: the codes are written out, any other code as the gateway wrote it.
  assert.deepEqual(worktreeRiskLines(["dirty", "unpushed"], undefined), [
    "Uncommitted changes in the checkout.",
    "Commits the remote does not have yet.",
  ]);
  assert.deepEqual(worktreeRiskLines(["survey-failed"], undefined), ["survey-failed"], "an unknown code is drawn as it came");
  assert.deepEqual(
    worktreeRiskLines(["dirty"], inspection({ dirty: true })),
    ["Uncommitted changes in the checkout."],
    "an inspection with nothing to draw falls back to the codes",
  );
  assert.deepEqual(
    worktreeRiskLines([], undefined),
    ["The checkout carries work that would be lost."],
    "the list is never empty, so the dialog always has a line to show",
  );
});

test("an answer trims its fields, carries structured answers and needs at least one", () => {
  assert.equal(answerDecisionPayload(undefined, undefined), undefined);
  assert.equal(answerDecisionPayload("  ", "   "), undefined);
  assert.equal(answerDecisionPayload(undefined, undefined, [{ header: " ", selected: [] }]), undefined);
  assert.deepEqual(answerDecisionPayload(" approve ", "  "), { optionId: "approve" });
  assert.deepEqual(answerDecisionPayload(undefined, " do this instead "), { text: "do this instead" });
  assert.deepEqual(answerDecisionPayload("approve", " and this"), { optionId: "approve", text: "and this" });
  assert.deepEqual(
    answerDecisionPayload(undefined, undefined, [{ header: " Question ", selected: [" A ", ""], custom: " note " }, { header: "Blank", selected: [], custom: " " }]),
    { answers: [{ header: "Question", selected: ["A"], custom: "note" }] },
  );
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
