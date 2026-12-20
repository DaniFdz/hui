/**
 * The reworked Software Factory page in Node: the dormant screen, the Control Room's header with New Agent Lane button
 * and project filter pills, Pending drafts when an agent wrote one, the four sections (Review Center Decisions, Agent
 * Lanes of the lanes in hand, the Finished list of lanes to close, and always-expanded arrow-navigated Follow-ups with
 * "Start Factory task"), the Close lane confirmation, the reworked minimal Task View (with Task Decisions, Agent Loop +
 * Artifacts, and inline Leader Prompt), the collapsible/resizable Chief of Staff live session sidebar, and the
 * stylesheet guarantees (theme tokens, no `backdrop-filter`, reduced motion, and mobile widths).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { html as litHtml } from "lit";
import { test } from "vitest";
import type {
  FactoryArtifact,
  FactoryDecision,
  FactoryDraftSummary,
  FactoryFollowup,
  FactoryLane,
  FactoryLaneSummary,
  FactoryStageRun,
} from "../api/schema/factory.ts";
import { renderFactoryPage, type FactoryProps } from "./factory.ts";
import { submitLeaderPrompt, type FactoryLaneDetailProps } from "./factory-detail.ts";
import { renderTaskSuggestions } from "./chat/task-suggestion-card.ts";

/** The markup a Lit template draws, without a DOM: its parts and the values bound to them, on one line. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (typeof value === "symbol" || value === null || value === undefined || value === false) return "";
  if (typeof value !== "object") return String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  return template.values ? markup(template.values) : "";
}

const at = (minute: number) => new Date(Date.UTC(2026, 11, 17, 10, minute)).toISOString();

function summary(overrides: Partial<FactoryLaneSummary> = {}): FactoryLaneSummary {
  return {
    id: "lane-1",
    title: "Ship the inbox",
    group: "factory",
    repoDir: "/repo",
    cwd: "/repo",
    pipelineName: "default-sdlc",
    status: "waiting_decision",
    currentStageId: "verify",
    stageCount: 6,
    loopCount: 2,
    stageVisits: { plan: 1, implement: 1, verify: 2 },
    stageTimeMs: { plan: 12_000, implement: 60_000 },
    transitions: [],
    timeline: [
      { id: "r1", stageId: "implement", role: "Worker", attempt: 1, status: "passed", startedAt: at(1), endedAt: at(3), durationMs: 120_000 },
      { id: "r2", stageId: "review", role: "Reviewer", attempt: 1, status: "failed", startedAt: at(3), endedAt: at(4), durationMs: 60_000 },
      { id: "r3", stageId: "verify", role: "Verifier", attempt: 1, status: "waiting_decision", startedAt: at(4), decisionId: "d-1" },
    ],
    worker: "local",
    worktree: { path: "/worktrees/lane-1", branch: "factory/ship-the-inbox", repository: "/repo" },
    waitingDecisionId: "d-1",
    leaderSessionId: "session-1",
    createdAt: at(0),
    updatedAt: at(5),
    ...overrides,
  };
}

function decision(overrides: Partial<FactoryDecision> = {}): FactoryDecision {
  return {
    id: "d-1",
    laneId: "lane-1",
    stageId: "verify",
    loop: 2,
    kind: "escalation",
    priority: 10,
    risk: "high",
    confidence: 0.62,
    type: "Code change",
    agent: "Worker",
    model: "Claude Opus",
    reasoning: "Two migrations touch one table; the second cannot run after the first.",
    header: { project: "factory", lane: "Ship the inbox", stage: "verify", loop: 2 },
    impact: { headline: "Merging this deletes the old store.", detail: "Two migrations touch one table." },
    evidence: [],
    recommendation: "Keep the old reader one release longer.",
    options: [
      { id: "approve", label: "Approve", recommended: true },
      { id: "reject", label: "Reject" },
    ],
    status: "open",
    createdAt: at(4),
    ...overrides,
  };
}

function followup(overrides: Partial<FactoryFollowup> = {}): FactoryFollowup {
  return {
    id: "f-1",
    laneId: "lane-1",
    group: "factory",
    title: "Drop the legacy reader",
    problem: "The old reader is unreachable after this lane.",
    fix: "Delete `src/legacy-reader.ts` and remove its import.",
    severity: "nit",
    files: ["src/store.ts"],
    promoted: false,
    status: "open",
    createdAt: at(3),
    ...overrides,
  };
}

function draftSummary(overrides: Partial<FactoryDraftSummary> = {}): FactoryDraftSummary {
  return {
    id: "draft-1",
    title: "Extract the parser",
    preview: "Move the parser out of routes into its own module.",
    group: "factory",
    pipeline: "default-sdlc",
    pool: "default",
    sourceSessionId: "session-9",
    createdAt: at(2),
    ...overrides,
  };
}

function run(index: number): FactoryStageRun {
  return {
    id: `run-${index}`,
    laneId: "lane-1",
    stageId: "verify",
    skill: "factory-verify",
    role: "Verifier",
    attempt: index + 1,
    status: index % 2 === 0 ? "passed" : "failed",
    durationMs: 1_500 + index,
    summary: `Attempt ${index + 1} ran the suite`,
  };
}

function lane(overrides: Partial<FactoryLane> = {}): FactoryLane {
  return {
    id: "lane-1",
    title: "Ship the inbox",
    prompt: "Ship the inbox",
    group: "factory",
    repoDir: "/repo",
    cwd: "/repo",
    pipeline: {
      name: "default-sdlc",
      worktree: true,
      stages: ["plan", "implement", "verify", "review", "pr", "shepherd"].map((id) => ({ id, skill: `factory-${id}`, maxRetries: 2 })),
    },
    status: "waiting_decision",
    currentStageId: "verify",
    stageRuns: [run(0), run(1)],
    loopEvents: [],
    loopCounts: { verify: 2 },
    verdicts: [],
    stageVisits: { plan: 1, verify: 2 },
    stageTimeMs: { plan: 12_000, verify: 84_000 },
    transitions: [
      { id: "t1", from: "plan", to: "implement", label: "advance", count: 1 },
      { id: "t2", from: "verify", to: "implement", label: "loop-back", count: 2 },
    ],
    waitingDecisionId: "d-1",
    leaderSessionId: "session-1",
    worker: "local",
    workerPool: "default",
    worktree: { path: "/worktrees/lane-1", branch: "factory/ship-the-inbox", repository: "/repo" },
    createdAt: at(0),
    updatedAt: at(5),
    ...overrides,
  };
}

function props(overrides: Partial<FactoryProps> = {}): FactoryProps {
  const base: FactoryProps = {
    enabled: true,
    revision: 4,
    lanes: [summary()],
    decisions: [decision(), decision({ id: "d-0", status: "answered", answer: { optionId: "approve", answeredAt: at(6) } })],
    followups: [followup(), followup({ id: "f-2", title: "Tighten error retry", problem: "Retries run too eagerly." })],
    followupIndex: 0,
    followupCopiedId: "",
    jiraConfigured: true,
    drafts: [],
    stateLoaded: true,
    stateError: "",
    groupFilter: "",
    selectedLaneId: null,
    lane: undefined,
    laneDecisions: [],
    laneArtifacts: [],
    laneLoading: false,
    laneError: "",
    chiefOpen: false,
    chiefFullscreen: false,
    chief: {
      sessionId: "chief-session",
      created: false,
      context: { revision: 4, lanes: [], decisions: { open: 1, cards: [] }, memory: [], text: "" },
    },
    chiefLoading: false,
    chiefError: "",
    chiefChat: litHtml`<div data-testid="chief-embedded-chat">Live Chief chat</div>`,
    newLaneOpen: false,
    newLaneLaunching: false,
    newLaneError: "",
    newLanePrefill: undefined,
    dictation: undefined,
    dictatedChunk: undefined,
    groupInfos: [{ name: "default", cwd: "/repo" }, { name: "factory", cwd: "/repo" }],
    workerOptions: [{ value: "local", label: "local (connected)" }],
    directorySuggestions: [],
    busyLaneIds: new Set(),
    busyDecisionIds: new Set(),
    busyFollowupIds: new Set(),
    busyDraftIds: new Set(),
    actionError: "",
    actionNotice: "",
    closeDialog: undefined,
    closePending: false,
    onSelectGroup: () => undefined,
    onRefresh: () => undefined,
    onOpenLane: () => undefined,
    onAnswerDecision: () => undefined,
    onSteerLane: async () => false,
    onFollowupIndex: () => undefined,
    onStartFactoryFromFollowup: () => undefined,
    onCreateJiraFromFollowup: () => undefined,
    onCopyFollowup: () => undefined,
    onDismissFollowup: () => undefined,
    onReviewDraft: () => undefined,
    onDismissDraft: () => undefined,
    onToggleChief: () => undefined,
    onToggleChiefFullscreen: () => undefined,
    onOpenChief: () => undefined,
    onOpenSession: () => undefined,
    onOpenNewLane: () => undefined,
    onCloseNewLane: () => undefined,
    onDirectoryInput: () => undefined,
    onCreateLane: () => undefined,
    onDismissActionError: () => undefined,
    onRequestCloseLane: () => undefined,
    onConfirmCloseLane: () => undefined,
    onDismissCloseDialog: () => undefined,
  };
  return { ...base, ...overrides };
}

const draw = (overrides: Partial<FactoryProps> = {}): string =>
  markup(renderFactoryPage(props(overrides))).replace(/\s+/gu, " ").replaceAll("\"", "");

test("Pending drafts draw before the Decision Inbox when present, stay silent when empty, filter by group and disable while busy", () => {
  const empty = draw();
  assert.doesNotMatch(empty, /data-testid=factory-drafts/u, "no drafts section is drawn when there are no pending drafts");
  assert.doesNotMatch(empty, /Pending drafts/u);

  const html = draw({ drafts: [draftSummary()] });
  const draftsAt = html.indexOf("data-testid=factory-drafts");
  const inboxAt = html.indexOf("data-testid=factory-inbox");
  assert.ok(draftsAt >= 0 && inboxAt > draftsAt, "Pending drafts draw before the Decision Inbox");
  const section = html.slice(draftsAt, inboxAt);
  assert.match(section, /Pending drafts/u);
  assert.match(section, /data-testid=factory-draft data-draft-id=draft-1 data-busy=false/u);
  assert.match(section, /Extract the parser/u);
  assert.match(section, /Move the parser out of routes into its own module\./u);
  assert.match(section, /<span>factory<\/span>/u);
  assert.match(section, /Source session session-9/u);
  assert.match(section, />Review &amp; launch</u);
  assert.match(section, />Dismiss</u);

  const filteredOut = draw({ drafts: [draftSummary({ group: "ops" })], groupFilter: "factory" });
  assert.doesNotMatch(filteredOut, /data-testid=factory-drafts/u, "a group filter hides drafts from other groups");

  const busy = draw({ drafts: [draftSummary()], busyDraftIds: new Set(["draft-1"]) });
  const busySection = busy.slice(busy.indexOf("data-testid=factory-drafts"), busy.indexOf("data-testid=factory-inbox"));
  assert.match(busySection, /data-busy=true/u);
  assert.match(busySection, /\?disabled=true @click=\(\) => handlers\.onReviewDraft\(draft\.id\)>Review &amp; launch</u);
  assert.match(busySection, /\?disabled=true @click=\(\) => handlers\.onDismissDraft\(draft\.id\)>Dismiss</u);
});


test("a closed preview draws the dormant page and no factory control at all", () => {
  const html = draw({ enabled: false, lanes: [], decisions: [], followups: [] });
  assert.match(html, /data-testid=factory-dormant/u);
  assert.match(html, /Software Factory is off/u);
  assert.match(html, /href=\/labs data-testid=factory-open-labs>Open Labs/u);
  for (const absent of ["factory-control-room", "factory-inbox", "factory-new-lane", "hui-factory-review-center", "hui-factory-task-lanes"]) {
    assert.doesNotMatch(html, new RegExp(absent, "u"));
  }
});

test("the Control Room header names the preview, filters by project and mounts New Agent Lane dialog + Chief bubble", () => {
  const html = draw();
  assert.match(html, /data-testid=factory-page-head/u);
  assert.match(html, /data-testid=page-title>Software Factory</u);
  assert.match(html, /data-testid=factory-preview-badge>Preview</u);
  assert.match(html, /aria-label=Project filters/u);
  assert.match(html, /data-testid=factory-chief-fab/u);
  assert.match(html, /<hui-factory-new-lane-dialog/u);
});

test("the Control Room mounts the four sections in order: Decisions (Review Center), Agent Lanes, Finished and expanded Follow-ups", () => {
  const html = draw({ lanes: [summary(), summary({ id: "lane-done", title: "Close the old reader", status: "completed", updatedAt: at(9) })] });
  const decisionsAt = html.indexOf("<hui-factory-review-center");
  const lanesAt = html.indexOf("<hui-factory-task-lanes");
  const finishedAt = html.indexOf("data-testid=factory-finished");
  const followupsAt = html.indexOf("data-testid=factory-followups");
  assert.ok(decisionsAt > 0, "Decisions mounts Review Center");
  assert.ok(lanesAt > decisionsAt, "Agent Lanes follows Decisions");
  assert.ok(finishedAt > lanesAt, "Finished follows Agent Lanes");
  assert.ok(followupsAt > finishedAt, "Follow-ups follows Finished");
});

test("the Finished section lists the lanes to close with their status and spend, opens one, and disappears with no finished lane", () => {
  const html = draw({ lanes: [summary(), summary({ id: "lane-done", title: "Close the old reader", status: "completed", costUsd: 1.84, updatedAt: at(9) })] });
  const section = html.slice(html.indexOf("data-testid=factory-finished"), html.indexOf("data-testid=factory-followups"));
  assert.match(section, /<h2 class=factory-section__title>Finished<\/h2>/u);
  assert.match(section, /data-testid=factory-finished-count>1 to close</u);
  assert.match(section, /data-testid=factory-finished-row data-lane-id=lane-done/u);
  assert.match(section, /<span class=factory-finished__title>Close the old reader<\/span>/u);
  assert.match(section, /<span class=factory-finished__meta>factory · default-sdlc<\/span>/u);
  assert.match(section, /<span class=factory-lane__status data-tone=ok>Completed<\/span>/u);
  assert.match(section, /<span class=factory-finished__cost>\$1\.84<\/span>/u);
  assert.match(section, /data-testid=factory-finished-close aria-label=Close Close the old reader \?disabled= @click/u);
  assert.doesNotMatch(section, /Ship the inbox/u, "a lane in hand belongs to Agent Lanes, never to Finished");

  // A failed lane is finished too, and its tone is the failure's.
  const failed = draw({ lanes: [summary({ id: "lane-bad", title: "Drop the queue", status: "failed", updatedAt: at(9) })] });
  assert.match(failed, /data-testid=factory-finished-row data-lane-id=lane-bad/u);
  assert.match(failed, /<span class=factory-lane__status data-tone=danger>Failed<\/span>/u);
  assert.doesNotMatch(failed, /factory-finished__cost/u, "a lane with no recorded spend draws no cost");

  // A busy lane's Close rests, and a closed lane leaves the list for good.
  const busy = draw({ lanes: [summary({ id: "lane-done", status: "completed" })], busyLaneIds: new Set(["lane-done"]) });
  assert.match(busy, /data-testid=factory-finished-close aria-label=Close Ship the inbox \?disabled=true/u);

  for (const lanes of [
    [summary({ id: "lane-run", status: "running" })],
    [summary({ id: "lane-closed", status: "closed" })],
    [summary({ id: "lane-wait", status: "waiting_decision" })],
  ]) {
    assert.doesNotMatch(draw({ lanes }), /data-testid=factory-finished/u, "no finished lane waiting to be closed draws no Finished section");
  }

  // Another project's finished lane is hidden by the project filter.
  const otherGroup = draw({ lanes: [summary({ id: "lane-ops", group: "ops", status: "completed" })], groupFilter: "factory" });
  assert.doesNotMatch(otherGroup, /data-testid=factory-finished/u);
});

test("the Follow-ups section renders always expanded (non-collapsible) with arrow navigation and Start Factory task", () => {
  const html = draw();
  const section = html.slice(html.indexOf("data-testid=factory-followups"));
  assert.doesNotMatch(section, /<details/u, "followups on the main page are expanded, not collapsible");
  assert.match(section, /data-testid=factory-followup-position>1 \/ 2</u);
  assert.match(section, /data-testid=factory-followup-prev/u);
  assert.match(section, /data-testid=factory-followup-next/u);
  assert.match(section, /Drop the legacy reader/u);
  assert.match(section, /Proposed fix/u);
  assert.match(section, /Delete <code>src\/legacy-reader\.ts<\/code>/u);
  assert.match(section, /data-testid=factory-followup-start-factory/u);
  assert.match(section, /Start Factory task/u);
  assert.match(section, /Create Jira task/u);
});

test("the shared session followup component adds Start Factory task when labs.factory is enabled", () => {
  const html = markup(renderTaskSuggestions({
    suggestions: [{ id: "s1", title: "Split cache", cwd: "/repo", problem: "Cache too big", fix: "Partition by key", createdAt: at(2) }],
    pendingId: "",
    copiedId: "",
    expanded: new Set(["suggestion:s1"]),
    jiraConfigured: false,
    factoryEnabled: true,
    onToggle: () => undefined,
    onStart: () => undefined,
    onStartFactoryTask: () => undefined,
    onCreateJira: () => undefined,
    onCopy: () => undefined,
    onDismiss: () => undefined,
  })).replace(/\s+/gu, " ").replaceAll("\"", "");
  assert.match(html, /data-testid=suggestion-start-factory/u);
  assert.match(html, /Start Factory task/u);
});

test("the reworked Task View has a minimal header (no Pause or Take over), optional Task Decisions, Agent Loop, and Leader Prompt", () => {
  const withDecision = draw({
    selectedLaneId: "lane-1",
    lane: lane(),
    laneDecisions: [decision()],
    laneArtifacts: [
      { id: "art-1", laneId: "lane-1", stageId: "verify", kind: "test-report", label: "Suite report", content: "All green", createdAt: at(4) } as FactoryArtifact,
    ],
  });
  assert.match(withDecision, /data-testid=factory-lane-back[\s\S]{0,120}?>← Back to Factory</u);
  assert.match(withDecision, /data-testid=factory-task-decisions/u);
  assert.match(withDecision, /<hui-factory-review-center/u);
  assert.match(withDecision, /<hui-factory-agent-loop/u);
  assert.match(withDecision, /data-testid=factory-leader-prompt/u);
  assert.doesNotMatch(withDecision, /factory-lane-pause/u, "minimal Task View omits Pause");
  assert.doesNotMatch(withDecision, /data-testid=factory-lane-close /u, "a lane waiting on a decision has nothing to close");
  assert.doesNotMatch(withDecision, /factory-lane-takeover/u, "minimal Task View omits Take over");

  const withoutDecision = draw({
    selectedLaneId: "lane-1",
    lane: lane({ status: "running", waitingDecisionId: undefined }),
    laneDecisions: [],
    laneArtifacts: [],
  });
  assert.doesNotMatch(withoutDecision, /data-testid=factory-task-decisions/u, "Task Decisions hides when there are no open decisions");
});

test("the Task View offers Close lane to a finished lane only, and the Control Room hands it the same confirmation", () => {
  const view = (status: FactoryLane["status"]): string => draw({ selectedLaneId: "lane-1", lane: lane({ status }), laneDecisions: [], laneArtifacts: [] });

  const completed = view("completed");
  const header = completed.slice(completed.indexOf("factory-task__title-row"), completed.indexOf("factory-task__meta"));
  assert.match(header, /data-testid=factory-lane-close \?disabled= @click=[\s\S]{0,80}?>Close lane</u);
  assert.match(view("failed"), /data-testid=factory-lane-close/u, "a failed lane is finished as well");
  for (const status of ["queued", "running", "waiting_decision", "blocked", "paused", "closed"] as const) {
    assert.doesNotMatch(view(status), /data-testid=factory-lane-close/u, `a ${status} lane draws no Close control`);
  }
  const busy = draw({ selectedLaneId: "lane-1", lane: lane({ status: "completed" }), busyLaneIds: new Set(["lane-1"]) });
  assert.match(busy, /data-testid=factory-lane-close \?disabled=true/u);

  // The Control Room's Finished row asks the controller for the same confirmation, and its title opens the lane.
  const room = draw({ lanes: [summary({ id: "lane-done", title: "Close the old reader", status: "completed" })] });
  const row = room.slice(room.indexOf("data-testid=factory-finished-row"), room.indexOf("data-testid=factory-followups"));
  assert.match(row, /<button type=button class=factory-finished__open @click=\(\) => props\.onOpenLane\(lane\.id\)>/u);
  assert.match(row, /@click=\(\) => props\.onRequestCloseLane\(lane\.id\)>Close<\/button>/u);
});

test("a finished lane's Leader Prompt rests, since the gateway refuses a steer into any terminal status", () => {
  const view = (status: FactoryLane["status"]): string => {
    const html = draw({ selectedLaneId: "lane-1", lane: lane({ status }), laneDecisions: [], laneArtifacts: [] });
    return html.slice(html.indexOf("data-testid=factory-leader-prompt"));
  };
  for (const status of ["completed", "failed", "closed"] as const) {
    const bar = view(status);
    assert.match(bar, /placeholder=This task is finished\./u, `a ${status} lane says the task finished`);
    assert.match(bar, /data-testid=factory-leader-prompt-send \?disabled=true/u, `a ${status} lane cannot send`);
  }
  assert.doesNotMatch(view("running"), /This task is finished\./u);
});

test("the page mounts the Close lane confirmation only while one lane is being confirmed, with its risks or its pending state", () => {
  assert.doesNotMatch(draw(), /hui-factory-close-dialog/u, "no lane is being closed");
  assert.doesNotMatch(draw(), /factory-close-dialog/u);

  const asking = draw({ closeDialog: { laneId: "lane-1", title: "Ship the inbox" } });
  assert.match(asking, /<hui-factory-close-dialog/u);
  assert.match(asking, /\.title=Ship the inbox/u);
  assert.match(asking, /\.pending= /u);

  const guarded = draw({
    closeDialog: { laneId: "lane-1", title: "Ship the inbox", riskLines: ["Uncommitted changes in 1 file: src/store.ts."], error: "The lane's worktree has uncommitted or unpushed work." },
    closePending: false,
  });
  assert.match(guarded, /\.riskLines=Uncommitted changes in 1 file: src\/store\.ts\./u);
  assert.match(guarded, /\.error=The lane's worktree has uncommitted or unpushed work\./u);

  const closing = draw({ closeDialog: { laneId: "lane-1", title: "Ship the inbox" }, closePending: true });
  assert.match(closing, /\.pending=true/u);
});

test("the leader prompt bar keeps the typed text when the gateway refused it and empties the box once it took it", async () => {
  const laneOne = lane();
  const field = { value: "  Check the failing login test first.  " };
  // The composer as the submit handler reads it: the leader prompt is the only thing it queries.
  const form = { querySelector: (selector: string) => (selector === "textarea[name=leaderPrompt]" ? field : null) };
  const steers: Array<{ id: string; text: string }> = [];
  let taken = false;
  const detail: FactoryLaneDetailProps = {
    lane: laneOne,
    laneId: laneOne.id,
    decisions: [],
    artifacts: [],
    busyDecisionIds: new Set(),
    busyLaneIds: new Set(),
    loading: false,
    error: "",
    handlers: {
      onBack: () => undefined,
      onSteerLane: async (id, text) => { steers.push({ id, text }); return taken; },
      onAnswerDecision: () => undefined,
      onRequestCloseLane: () => undefined,
    },
  };
  const submit = (): Promise<void> => submitLeaderPrompt(detail, laneOne, form as unknown as HTMLFormElement);

  // A refused message (a 409 whose sentence the controller keeps in `actionError`) leaves the text in the box.
  await submit();
  assert.deepEqual(steers, [{ id: "lane-1", text: "Check the failing login test first." }]);
  assert.equal(field.value, "  Check the failing login test first.  ", "the operator's text stays for another try");

  // Taken — run at once by an idle leader or queued behind a busy one — the box is emptied for the next message.
  taken = true;
  await submit();
  assert.equal(steers.length, 2, "the same text was sent again");
  assert.equal(field.value, "", "the box empties once the gateway took the message");

  // A taken answer that lands after the operator typed the next message never wipes it.
  detail.handlers.onSteerLane = async (id, text) => { steers.push({ id, text }); field.value = "And then the profile test."; return true; };
  field.value = "Look at the tests.";
  await submit();
  assert.equal(steers.length, 3);
  assert.equal(steers[2]!.text, "Look at the tests.");
  assert.equal(field.value, "And then the profile test.", "the newer text is kept");

  // Blank text sends nothing, and neither does a press while the lane's action is still in flight.
  detail.handlers.onSteerLane = async (id, text) => { steers.push({ id, text }); return false; };
  field.value = "   ";
  await submit();
  field.value = "Look at the loops.";
  detail.busyLaneIds = new Set([laneOne.id]);
  await submit();
  assert.equal(steers.length, 3, "no request for blank text or for a lane already at work");
  assert.equal(field.value, "Look at the loops.");
});

test("the Chief of Staff floating bubble opens an elevated popover with the embedded live session chat", () => {
  const closed = draw({ chiefOpen: false });
  assert.match(closed, /data-testid=factory-chief-fab/u);
  assert.doesNotMatch(closed, /data-testid=factory-chief-popover/u);
  assert.doesNotMatch(closed, /data-testid=chief-embedded-chat/u);

  const open = draw({ chiefOpen: true });
  assert.match(open, /data-testid=factory-chief-popover/u);
  assert.match(open, /data-testid=factory-chief-fullscreen/u);
  assert.match(open, /Chief of Staff/u);
  assert.match(open, /data-testid=chief-embedded-chat/u);
  assert.doesNotMatch(open, /factory-crew/u, "Agent Crew is removed from Chief widget");
});

test("the Factory stylesheet uses the theme tokens, blurs nothing behind a card, and stays mobile-safe", () => {
  const css = readFileSync(new URL("../styles/factory.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /backdrop-filter/u, "no card blurs what is behind it");
  assert.match(css, /var\(--accent\)/u);
  assert.match(css, /prefers-reduced-motion: reduce/u);
  const fixed = [...css.matchAll(/(?<!max-|min-)width:\s*(\d{3,})px/gu)].map((match) => Number(match[1]));
  assert.deepEqual(fixed.filter((value) => value > 375), [], "no fixed column is wider than a phone");
});
