/**
 * The reworked Software Factory page in Node: the dormant screen, the Control Room's header with New Agent Lane button
 * and project filter pills, Pending drafts when an agent wrote one, the four sections (Review Center Decisions, Agent
 * Lanes of the lanes in hand, the Finished list of lanes to close, and always-expanded arrow-navigated Follow-ups with
 * "Start Factory task"), the Close lane confirmation, the reworked minimal Task View (with Task Decisions, Agent Loop +
 * Artifacts, and inline Leader Prompt), the collapsible/resizable Chief of Staff live session sidebar with the
 * window-level Escape binding its popover rides on, and the stylesheet guarantees (theme tokens, no `backdrop-filter`,
 * reduced motion, and mobile widths).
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
  FactoryOutcomesResponse,
  FactoryStageRun,
} from "../api/schema/factory.ts";
import { renderFactoryPage, type FactoryProps } from "./factory.ts";
import { AGENT_LOOP_STEP_GAP_PX, AGENT_LOOP_STEP_WIDTH_PX, agentLoopStripWidth } from "../lib/factory/agent-loop.ts";
import { submitLeaderPrompt, renderFactoryLaneDetail, type FactoryLaneDetailProps } from "./factory-detail.ts";
import {
  bindChiefEscape,
  ChiefEscapeBinding,
  dismissChiefPopover,
  renderFactoryChiefWidget,
  type ChiefEscapeOptions,
  type FactoryChiefPopoverHandlers,
  type FactoryChiefPopoverProps,
} from "./factory-sidebar.ts";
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

/** The options the Chief widget's Escape directive was drawn with, read back out of the template it produced. */
function chiefEscapeOptions(value: unknown): ChiefEscapeOptions {
  const visit = (candidate: unknown): ChiefEscapeOptions | undefined => {
    if (Array.isArray(candidate)) {
      for (const item of candidate) {
        const found = visit(item);
        if (found) return found;
      }
      return undefined;
    }
    if (!candidate || typeof candidate !== "object") return undefined;
    const drawn = candidate as { _$litDirective$?: unknown; values?: readonly unknown[] };
    if (drawn._$litDirective$ && drawn.values) return drawn.values[0] as ChiefEscapeOptions;
    return drawn.values ? visit(drawn.values) : undefined;
  };
  const options = visit(value);
  assert.ok(options, "the Chief widget binds its Escape through the window directive");
  return options;
}

/** Every click handler the template binds, in draw order. */
function clickHandlers(value: unknown): Array<() => void> {
  const handlers: Array<() => void> = [];
  const visit = (candidate: unknown): void => {
    if (Array.isArray(candidate)) {
      for (const item of candidate) visit(item);
      return;
    }
    if (!candidate || typeof candidate !== "object") return;
    const template = candidate as { strings?: readonly string[]; values?: readonly unknown[] };
    if (template.strings && template.values) {
      template.strings.forEach((part, index) => {
        const bound = template.values?.[index];
        if (/@click=$/u.test(part) && typeof bound === "function") handlers.push(bound as () => void);
        else visit(bound);
      });
      return;
    }
    if (template.values) visit(template.values);
  };
  visit(value);
  return handlers;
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
    type: "Code change",
    agent: "Worker",
    model: "Claude Opus",
    reasoning: "Two migrations touch one table; the second cannot run after the first.",
    header: { project: "factory", lane: "Ship the inbox", stage: "verify", loop: 2 },
    impact: { headline: "Merging this deletes the old store.", detail: "Two migrations touch one table." },
    whatChanged: "Merged the two migrations into one store rewrite.",
    whyBlocked: "Two migrations touch one table and cannot run one after the other.",
    recommendation: "Keep the old reader one release longer.",
    questions: [{
      header: "Decision", question: "Which way?", multiSelect: false, input: "options",
      options: [{ label: "Approve", description: "Keep the old reader one release longer." }, { label: "Reject", description: "Do not merge yet." }],
    }],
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
    followupDismissedId: "",
    followupCopiedId: "",
    focusedDecisionId: null,
    focusedDraftId: null,
    jiraConfigured: true,
    outcomes: undefined,
    outcomesError: "",
    drafts: [],
    stateLoaded: true,
    stateError: "",
    groupFilter: "",
    archiveQuery: "",
    selectedLaneId: null,
    lane: undefined,
    laneDecisions: [],
    laneArtifacts: [],
    laneWorkers: [],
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
    onArchiveQuery: () => undefined,
    onRefresh: () => undefined,
    onOpenLane: () => undefined,
    onAnswerDecision: () => undefined,
    onSteerLane: async () => false,
    onTakeOver: () => undefined,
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
  const archiveAt = html.indexOf("data-testid=factory-archive");
  assert.ok(decisionsAt > 0, "Decisions mounts Review Center");
  assert.ok(lanesAt > decisionsAt, "Agent Lanes follows Decisions");
  assert.ok(finishedAt > lanesAt, "Finished follows Agent Lanes");
  assert.ok(followupsAt > finishedAt, "Follow-ups follows Finished");
  assert.equal(archiveAt, -1, "no closed lane draws no Archive section");
});

test("the Outcomes section draws the ledger's aggregate per pipeline and stage, between Follow-ups and the Archive", () => {
  const aggregate: FactoryOutcomesResponse = {
    lanes: 2, loopBacks: 3, loopBacksPerLane: 1.5, escalations: 1, escalatedLanes: 1, escalationRate: 0.5,
    verifyAttempts: 2, verifyFailed: 1, verifyRedRate: 0.5, shepherdRounds: 1,
    arenaWinners: 1, arenaSplits: 1, timeMs: 168_000, costUsd: 2.26,
    pipelines: [
      {
        pipeline: "default-sdlc", lanes: 2, loopBacks: 3, loopBacksPerLane: 1.5, escalations: 1, escalatedLanes: 1, escalationRate: 0.5,
        verifyAttempts: 2, verifyFailed: 1, verifyRedRate: 0.5, shepherdRounds: 1, arenaWinners: 1, arenaSplits: 1,
        timeMs: 168_000, costUsd: 2.26,
        stages: [
          { stageId: "verify", attempts: 2, passed: 1, failed: 1, failedRate: 0.5, loopBacks: 3, timeMs: 96_000, costUsd: 0.13 },
          { stageId: "review", attempts: 0, passed: 0, failed: 0, loopBacks: 0, timeMs: 0, costUsd: 0 },
        ],
      },
    ],
  };
  const html = draw({ outcomes: aggregate, lanes: [summary(), summary({ id: "lane-closed", status: "closed", closedAt: at(9) })] });
  const outcomesAt = html.indexOf("data-testid=factory-outcomes>");
  assert.ok(outcomesAt > html.indexOf("data-testid=factory-followups"), "Outcomes follows Follow-ups");
  assert.ok(html.indexOf("data-testid=factory-archive") > outcomesAt, "the Archive stays the Control Room's last section");
  const section = html.slice(outcomesAt, html.indexOf("data-testid=factory-archive"));
  assert.match(section, /<h2 class=factory-section__title>Outcomes<\/h2>/u);
  assert.match(section, /data-testid=factory-outcomes-count>2 lanes</u);
  assert.match(section, /<dt>Loop-backs per lane<\/dt>/u);
  assert.match(section, /data-testid=factory-outcomes-loops>1\.5</u);
  assert.match(section, /data-testid=factory-outcomes-escalation>50%</u);
  assert.match(section, /data-testid=factory-outcomes-verify>50% \(1 of 2\)</u);
  assert.match(section, /data-testid=factory-outcomes-shepherd>1</u);
  assert.match(section, /data-testid=factory-outcomes-arena>1 won · 1 split</u);
  assert.match(section, /data-testid=factory-outcomes-time>2m 48s</u);
  assert.match(section, /data-testid=factory-outcomes-spend>\$2\.26</u);
  assert.match(section, /data-testid=factory-outcomes-pipeline data-pipeline=default-sdlc/u);
  assert.match(section, /<span class=factory-outcomes__pipeline-name>default-sdlc<\/span>/u);
  assert.match(section, /2 lanes · 1\.5 loop-backs\/lane · 50% escalated · 50% verify red · 1 shepherd round · Arena 1 won · 1 split · 2m 48s · \$2\.26/u);
  assert.match(section, /data-testid=factory-outcomes-stage data-stage=verify/u);
  assert.match(section, /2 attempts · 50% failed · 3 loop-backs · 1m 36s · \$0\.13/u);
  assert.match(section, /data-testid=factory-outcomes-stage data-stage=review/u);
  assert.match(section, /0 attempts · — failed/u, "a stage that never settled an attempt draws no rate, never 0%");

  // Nothing is drawn while no aggregate arrived, a failure says why, and a scope with no lane draws an em dash for
  // every rate it cannot compute.
  assert.doesNotMatch(draw(), /data-testid=factory-outcomes/u);
  const failed = draw({ outcomesError: "outcomes unreachable" });
  assert.match(failed, /data-testid=factory-outcomes-error[^>]*>outcomes unreachable</u);
  const stale = draw({ outcomes: aggregate, outcomesError: "outcomes unreachable" });
  assert.match(stale, /data-testid=factory-outcomes-error[^>]*>outcomes unreachable</u,
    "a failed read says why beside the aggregate the section still holds");
  assert.match(stale, /data-testid=factory-outcomes-loops>1\.5</u, "the last aggregate is still drawn under its error");
  assert.match(stale, /data-testid=factory-outcomes-count>2 lanes</u);
  const empty = draw({ outcomes: { lanes: 0, loopBacks: 0, escalations: 0, escalatedLanes: 0, verifyAttempts: 0, verifyFailed: 0, shepherdRounds: 0, arenaWinners: 0, arenaSplits: 0, timeMs: 0, costUsd: 0, pipelines: [] } });
  const emptySection = empty.slice(empty.indexOf("data-testid=factory-outcomes>"));
  assert.match(emptySection, /data-testid=factory-outcomes-count>0 lanes</u);
  assert.match(emptySection, /data-testid=factory-outcomes-loops>—</u);
  assert.match(emptySection, /data-testid=factory-outcomes-escalation>—</u);
  assert.match(emptySection, /data-testid=factory-outcomes-verify>—</u);
  assert.match(emptySection, /data-testid=factory-outcomes-time>0s</u);
  assert.match(emptySection, /data-testid=factory-outcomes-spend>\$0\.00</u);
  assert.match(emptySection, /data-testid=factory-outcomes-empty[^>]*>No lane has run yet\.</u);
  assert.doesNotMatch(emptySection, /data-testid=factory-outcomes-pipeline/u);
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

test("the Archive sits below Follow-ups, lists the closed lanes with their closed date, searches them and opens each leader session", () => {
  const closed = summary({ id: "lane-old", title: "Close the old reader", status: "closed", costUsd: 1.84, closedAt: "2026-12-17T10:20:00.000Z", leaderSessionId: "session-old" });
  const html = draw({ lanes: [summary(), closed, summary({ id: "lane-done", title: "Drop the queue", status: "completed" })] });
  const archiveAt = html.indexOf("data-testid=factory-archive");
  assert.ok(archiveAt > html.indexOf("data-testid=factory-followups"), "the Archive is the Control Room's last section");
  const section = html.slice(archiveAt, html.indexOf("factory-chief"));
  assert.match(section, /<h2 class=factory-section__title>Archive<\/h2>/u);
  assert.match(section, /data-testid=factory-archive-count>1 closed</u);
  assert.match(section, /<input class=settings-input factory-archive__search type=search placeholder=Search archived lanes aria-label=Search archived lanes autocomplete=off data-testid=factory-archive-search/u);
  assert.match(section, /data-testid=factory-archive-row data-lane-id=lane-old/u);
  assert.match(section, /<span class=factory-archive__title>Close the old reader<\/span>/u);
  assert.match(section, /<span class=factory-archive__meta>factory · default-sdlc<\/span>/u);
  assert.match(section, /<span class=factory-lane__status data-tone=muted>Closed<\/span>/u);
  assert.match(section, /<span class=factory-archive__date>2026-12-17<\/span>/u);
  assert.match(section, /<span class=factory-archive__cost>\$1\.84<\/span>/u);
  assert.match(section, /data-testid=factory-archive-session aria-label=Open the leader session for Close the old reader @click=\(\) => props\.onOpenSession\(leader\)>Open session</u);
  assert.doesNotMatch(section, /Ship the inbox/u, "a lane in hand is never archived");
  assert.doesNotMatch(section, /Drop the queue/u, "a lane that finished and still awaits a close belongs to Finished, not the Archive");

  // A closed lane with no recorded leader session offers no Open session control, and no closed date draws none.
  const noLeader = draw({ lanes: [summary({ id: "lane-bare", status: "closed", leaderSessionId: undefined, closedAt: undefined })] });
  assert.match(noLeader, /data-testid=factory-archive-row data-lane-id=lane-bare/u);
  assert.doesNotMatch(noLeader, /factory-archive-session/u);
  assert.doesNotMatch(noLeader, /factory-archive__date/u);
  assert.doesNotMatch(noLeader, /factory-archive__cost/u);
});

test("the Archive is drawn only for a closed lane, narrows its rows by the search query and says when nothing matches", () => {
  for (const lanes of [
    [summary({ id: "lane-run", status: "running" })],
    [summary({ id: "lane-done", status: "completed" })],
    [summary({ id: "lane-bad", status: "failed" })],
    [summary({ id: "lane-wait", status: "waiting_decision" })],
  ]) {
    assert.doesNotMatch(draw({ lanes }), /data-testid=factory-archive/u, "no closed lane draws no Archive section");
  }

  const lanes = [
    summary({ id: "lane-reader", title: "Close the old reader", status: "closed", closedAt: at(20) }),
    summary({ id: "lane-retry", title: "Harden the retry loop", group: "ops", pipelineName: "fast-fix", status: "closed", closedAt: at(10) }),
  ];
  const narrowed = draw({ lanes, archiveQuery: "reader" });
  assert.match(narrowed, /\.value=reader/u, "the search box carries the query it was given");
  assert.match(narrowed, /data-lane-id=lane-reader/u);
  assert.doesNotMatch(narrowed, /data-lane-id=lane-retry/u);
  assert.match(narrowed, /data-testid=factory-archive-count>2 closed</u, "the count is every closed lane the ledger holds");

  const otherProject = draw({ lanes, archiveQuery: "ops" });
  assert.match(otherProject, /data-lane-id=lane-retry/u, "the search matches a lane's group, not only its title");
  assert.doesNotMatch(otherProject, /data-lane-id=lane-reader/u);

  const nothing = draw({ lanes, archiveQuery: "nothing like this" });
  assert.match(nothing, /data-testid=factory-archive-empty/u);
  assert.doesNotMatch(nothing, /factory-archive-row/u);
  assert.match(nothing, /No archived lane matches/u);

  // The Archive lists every closed lane whatever project pill is pressed; its own search is what narrows them.
  const otherPill = draw({ lanes, groupFilter: "factory" });
  assert.match(otherPill, /data-lane-id=lane-reader/u);
  assert.match(otherPill, /data-lane-id=lane-retry/u);
});

test("the close confirmation the Control Room mounts is the one component that names the lane", () => {
  const html = draw({ lanes: [summary({ id: "lane-done", status: "completed" })], closeDialog: { laneId: "lane-done", title: "Close the old reader" } });
  assert.match(html, /<hui-factory-close-dialog \.title=Close the old reader/u);
  assert.doesNotMatch(draw({ lanes: [summary({ id: "lane-done", status: "completed" })] }), /hui-factory-close-dialog/u, "no close is asked for until one is");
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

test("the Follow-ups card keeps the follow-up the operator just dismissed in its slot, dimmed, instead of collapsing", () => {
  const open = draw();
  const openSection = open.slice(open.indexOf("data-testid=factory-followups"));
  assert.match(openSection, /data-testid=factory-followup data-followup-id=f-1 data-status=open/u);
  assert.match(openSection, /chat-suggestion__label>Follow-up</u);
  assert.match(openSection, /data-testid=factory-followups-count>2 open</u);

  // The operator clicked Dismiss on f-1: the card draws the same follow-up, in the same place, dimmed by its status,
  // with its mutating controls resting — and neither moves the rows the operator was looking at.
  const held = draw({
    followups: [followup({ id: "f-1", status: "dismissed" }), followup({ id: "f-2", title: "Tighten error retry", problem: "Retries run too eagerly." })],
    followupDismissedId: "f-1",
  });
  const section = held.slice(held.indexOf("data-testid=factory-followups"));
  assert.match(section, /data-testid=factory-followup data-followup-id=f-1 data-status=dismissed/u);
  assert.match(section, /Drop the legacy reader/u, "the dismissed follow-up is still the one on the card");
  assert.match(section, /chat-suggestion__label>Dismissed</u);
  assert.match(section, /data-testid=factory-followups-count>1 open</u, "only the ones still open are counted");
  assert.match(section, /data-testid=factory-followup-position>1 \/ 2</u);
  assert.match(section, /factory-followup-card__start-btn data-testid=factory-followup-start-factory \?disabled=true/u);
  assert.match(section, /data-testid=factory-followup-dismiss[^>]*\?disabled=true/u);
  assert.doesNotMatch(section, /factory-followups-empty/u, "the card is not collapsed to its empty state");

  // Once it leaves the card it is gone from it: nothing settled is ever walked again.
  const gone = draw({ followups: [followup({ id: "f-1", status: "dismissed" })], followupDismissedId: "" });
  assert.match(gone, /data-testid=factory-followups-empty/u);
  assert.match(gone, /data-testid=factory-followups-count>0 open</u);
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

test("the reworked Task View has a minimal header, optional Task Decisions, Agent Loop and Leader Prompt", () => {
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
  assert.match(withDecision, /data-testid=factory-lane-pause/u, "a lane waiting on a decision can be paused");
  assert.match(withDecision, /data-testid=factory-lane-close/u, "a lane waiting on a decision can also be closed");
  assert.doesNotMatch(withDecision, /data-testid=factory-lane-resume/u, "a waiting lane is not paused");

  const withoutDecision = draw({
    selectedLaneId: "lane-1",
    lane: lane({ status: "running", waitingDecisionId: undefined }),
    laneDecisions: [],
    laneArtifacts: [],
  });
  assert.doesNotMatch(withoutDecision, /data-testid=factory-task-decisions/u, "Task Decisions hides when there are no open decisions");
});

test("the Task View uses single mode only when a lane has at most one open decision, so a second card stays reachable", () => {
  const one = draw({ selectedLaneId: "lane-1", lane: lane(), laneDecisions: [decision()], laneArtifacts: [] });
  assert.match(one, /\.single=true/u, "one open card draws the single Decision needed card");
  const two = draw({
    selectedLaneId: "lane-1",
    lane: lane(),
    laneDecisions: [decision(), decision({ id: "d-2" })],
    laneArtifacts: [],
  });
  assert.doesNotMatch(two, /\.single=true/u, "two open cards keep the stepper so the second card is reachable");
  assert.match(two, /factory-task-decisions/u);
});

test("the Task View takes over the lane's leader session and each worker session it has at work", () => {
  const taken: Array<[string, string | undefined]> = [];
  const view = renderFactoryLaneDetail({
    lane: lane({ leaderSessionId: "leader-1" }),
    laneId: "lane-1",
    decisions: [],
    artifacts: [],
    workers: [{ id: "worker-1", title: "Implement the cache split", status: "running", updatedAt: at(5) }],
    busyDecisionIds: new Set(),
    focusedDecisionId: null,
    busyLaneIds: new Set(),
    loading: false,
    error: "",
    handlers: {
      onBack: () => undefined,
      onSteerLane: async () => false,
      onTakeOver: (id, sessionId) => taken.push([id, sessionId]),
      onAnswerDecision: () => undefined,
      onRequestCloseLane: () => undefined,
    },
  });
  const bar = markup(view).replace(/\s+/gu, " ").replaceAll("\"", "");
  assert.match(bar, /data-testid=factory-lane-takeover/u);
  assert.match(bar, /data-testid=factory-takeover-session/u);
  assert.match(bar, />Take over session</u);
  assert.match(bar, /data-testid=factory-lane-worker[^>]*data-session-id=worker-1/u);
  assert.match(bar, /Implement the cache split/u, "a worker row names its session's own title");
  assert.match(bar, /Working/u, "a worker row says what its session is doing");
  assert.match(bar, />Take over worker</u);
  assert.deepEqual(taken, [], "drawing the controls takes nothing over");
  for (const click of clickHandlers(view)) click();
  assert.deepEqual(taken, [["lane-1", undefined], ["lane-1", "worker-1"]], "the leader's button takes over the lane's session and the worker's names its own");
});

test("the Task View draws no takeover bar for a lane with no leader session and no worker at work", () => {
  const view = renderFactoryLaneDetail({
    lane: lane({ leaderSessionId: undefined }),
    laneId: "lane-1",
    decisions: [],
    artifacts: [],
    workers: [],
    busyDecisionIds: new Set(),
    focusedDecisionId: null,
    busyLaneIds: new Set(),
    loading: false,
    error: "",
    handlers: {
      onBack: () => undefined,
      onSteerLane: async () => false,
      onTakeOver: () => undefined,
      onAnswerDecision: () => undefined,
      onRequestCloseLane: () => undefined,
    },
  });
  assert.doesNotMatch(markup(view), /data-testid=factory-lane-takeover/u);
});

test("the Task View offers Pause and Close for live lanes, Resume and Close for paused ones, and Close only once finished", () => {
  const view = (status: FactoryLane["status"], extras: Partial<FactoryProps> = {}): string =>
    draw({ selectedLaneId: "lane-1", lane: lane({ status }), laneDecisions: [], laneArtifacts: [], ...extras });
  const headerOf = (html: string): string => html.slice(html.indexOf("factory-task__title-row"), html.indexOf("factory-task__meta"));

  for (const status of ["running", "waiting_decision"] as const) {
    const header = headerOf(view(status, { onResumeLane: () => {} }));
    assert.match(header, /data-testid=factory-lane-pause \?disabled= @click=[\s\S]{0,80}?>Pause lane</u, `a ${status} lane can be paused`);
    assert.match(header, /data-testid=factory-lane-close \?disabled= @click=[\s\S]{0,80}?>Close lane</u, `a ${status} lane can be closed`);
    assert.doesNotMatch(header, /data-testid=factory-lane-resume/u, `a ${status} lane is not paused`);
  }
  for (const status of ["blocked", "queued"] as const) {
    const header = headerOf(view(status, { onPauseLane: () => {}, onResumeLane: () => {} }));
    assert.doesNotMatch(header, /data-testid=factory-lane-pause/u, `a ${status} lane cannot be paused`);
    assert.doesNotMatch(header, /data-testid=factory-lane-resume/u, `a ${status} lane cannot be resumed`);
    assert.match(header, /data-testid=factory-lane-close \?disabled= @click=[\s\S]{0,80}?>Close lane</u, `a ${status} lane can be closed`);
  }
  const closed = headerOf(view("closed", { onPauseLane: () => {}, onResumeLane: () => {} }));
  assert.doesNotMatch(closed, /data-testid=factory-lane-(?:pause|resume|close)/u, "a closed lane offers no lane control");
  for (const status of ["completed", "failed"] as const) {
    const header = headerOf(view(status, { onPauseLane: () => {}, onResumeLane: () => {} }));
    assert.doesNotMatch(header, /data-testid=factory-lane-(?:pause|resume)/u, `a ${status} lane is ended`);
    assert.match(header, /data-testid=factory-lane-close \?disabled= @click=[\s\S]{0,80}?>Close lane</u, `a ${status} lane can be closed`);
  }
  const busy = headerOf(view("running", { busyLaneIds: new Set(["lane-1"]) }));
  assert.match(busy, /data-testid=factory-lane-pause \?disabled=true/u, "Pause rests while the lane's action is in flight");
  assert.match(busy, /data-testid=factory-lane-close \?disabled=true/u, "Close rests while the lane's action is in flight");

  // A paused lane offers Resume lane and Close lane in the header, and a recorded PR artifact renders a direct PR link.
  const pausedView = draw({
    selectedLaneId: "lane-1",
    lane: lane({ status: "paused" }),
    laneDecisions: [],
    laneArtifacts: [{
      id: "art-pr",
      laneId: "lane-1",
      stageId: "pr",
      kind: "pr",
      label: "DaniFdz/hui#782",
      href: "https://github.com/DaniFdz/hui/pull/782",
      createdAt: "2026-12-22T13:10:00.000Z",
    }],
    onPauseLane: () => {},
    onResumeLane: () => {},
  });
  const pausedHeader = headerOf(pausedView);
  assert.match(pausedHeader, /data-testid=factory-lane-resume/u);
  assert.match(pausedHeader, /data-testid=factory-lane-close/u);
  assert.doesNotMatch(pausedHeader, /data-testid=factory-lane-pause/u);
  assert.match(pausedView, /data-testid=factory-lane-pr href=https:\/\/github\.com\/DaniFdz\/hui\/pull\/782/u);
  assert.doesNotMatch(draw({ selectedLaneId: "lane-1", lane: lane({ status: "running" }), laneArtifacts: [], onResumeLane: () => {} }), /data-testid=factory-lane-resume/u);

  // The Control Room's Finished row asks the controller for the same confirmation, and its title opens the lane.
  const room = draw({ lanes: [summary({ id: "lane-done", title: "Close the old reader", status: "completed" })] });
  const row = room.slice(room.indexOf("data-testid=factory-finished-row"), room.indexOf("data-testid=factory-followups"));
  assert.match(row, /<button type=button class=factory-finished__open @click=\(\) => props\.onOpenLane\(lane\.id\)>/u);
  assert.match(row, /@click=\(\) => props\.onRequestCloseLane\(lane\.id\)>Close<\/button>/u);
});

test("the Task View header status pill follows lane truth for a quiet or watcher-waiting lane", () => {
  const headerOf = (overrides: Partial<FactoryLane>): string => {
    const html = draw({ selectedLaneId: "lane-1", lane: lane(overrides), laneDecisions: [], laneArtifacts: [] });
    return html.slice(html.indexOf("<header"), html.indexOf("factory-task__meta"));
  };

  const quiet = headerOf({ status: "running", waitingDecisionId: undefined, working: false });
  assert.match(quiet, /data-testid=factory-lane-detail data-lane-id=lane-1 data-status=running/u, "the ledger status stays on the header");
  assert.match(quiet, /<span class=factory-lane__status data-tone=muted>Nothing is running · Verify<\/span>/u, "a quiet lane says nothing is running in the muted tone");
  assert.doesNotMatch(quiet, />Running<\/span>/u);

  const waiting = headerOf({ status: "running", waitingDecisionId: undefined, working: false, waitingOn: "pull request #12" });
  assert.match(waiting, /data-status=running/u, "the ledger still reads running while a watcher holds it");
  assert.match(waiting, /<span class=factory-lane__status data-tone=accent>Waiting on pull request #12 · Verify<\/span>/u, "a waiting lane keeps the running tone and names the wait");
  assert.doesNotMatch(waiting, /Nothing is running/u);

  for (const working of [true, undefined]) {
    const live = headerOf({ status: "running", waitingDecisionId: undefined, working });
    assert.match(live, /<span class=factory-lane__status data-tone=accent>Running<\/span>/u, `a lane whose working reads ${String(working)} keeps the ordinary Running pill`);
  }
});

test("the Task View Pause lane button pauses the lane through its handler", () => {
  const paused: string[] = [];
  const view = renderFactoryLaneDetail({
    lane: lane({ status: "running" }),
    laneId: "lane-1",
    decisions: [],
    artifacts: [],
    workers: [],
    busyDecisionIds: new Set(),
    focusedDecisionId: null,
    busyLaneIds: new Set(),
    loading: false,
    error: "",
    handlers: {
      onBack: () => undefined,
      onSteerLane: async () => false,
      onTakeOver: () => undefined,
      onPauseLane: (id) => paused.push(id),
      onAnswerDecision: () => undefined,
      onRequestCloseLane: () => undefined,
    },
  });
  assert.match(markup(view).replace(/\s+/gu, " ").replaceAll("\"", ""), /data-testid=factory-lane-pause/u);
  for (const click of clickHandlers(view)) click();
  assert.deepEqual(paused, ["lane-1"]);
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
  const queued = view("queued");
  assert.match(queued, /placeholder=This task is queued\./u, "a queued lane says it has not started yet");
  assert.match(queued, /data-testid=factory-leader-prompt-send \?disabled=true/u, "a queued lane has no leader to prompt");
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
    workers: [],
    busyDecisionIds: new Set(),
    focusedDecisionId: null,
    busyLaneIds: new Set(),
    loading: false,
    error: "",
    handlers: {
      onBack: () => undefined,
      onSteerLane: async (id, text) => { steers.push({ id, text }); return taken; },
      onTakeOver: () => undefined,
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

/** One keydown press as a DOM-free test can hand it to a listener. */
type Press = {
  key: string;
  isComposing: boolean;
  defaultPrevented: boolean;
  prevented: number;
  stopped: number;
  composedPath?: () => unknown[];
  preventDefault: () => void;
  stopPropagation: () => void;
};

/** A press whose path is the elements the browser would report, in the order the event travels them. */
function press(overrides: { key?: string; isComposing?: boolean; defaultPrevented?: boolean; path?: unknown[]; withPath?: boolean } = {}): Press {
  const path = overrides.path ?? [];
  const event: Press = {
    key: overrides.key ?? "Escape",
    isComposing: overrides.isComposing ?? false,
    defaultPrevented: overrides.defaultPrevented ?? false,
    prevented: 0,
    stopped: 0,
    preventDefault() {
      event.prevented += 1;
      event.defaultPrevented = true;
    },
    stopPropagation() {
      event.stopped += 1;
    },
  };
  if (overrides.withPath !== false) event.composedPath = () => path;
  return event;
}

/** A window-shaped target that records the keydown listeners it holds, capture and bubble apart. */
function windowTarget() {
  const capture: unknown[] = [];
  const bubble: unknown[] = [];
  const flag = (options?: boolean | AddEventListenerOptions) => typeof options === "boolean" ? options : options?.capture === true;
  const target = {
    addEventListener: (type: string, listener: unknown, options?: boolean | AddEventListenerOptions) => {
      if (type !== "keydown") return;
      const listeners = flag(options) ? capture : bubble;
      assert.equal(listeners.includes(listener), false, "a keydown listener is registered once");
      listeners.push(listener);
    },
    removeEventListener: (type: string, listener: unknown, options?: boolean | EventListenerOptions) => {
      if (type !== "keydown") return;
      const listeners = flag(options) ? capture : bubble;
      const at = listeners.indexOf(listener);
      assert.notEqual(at, -1, "a listener is removed with the same capture flag it was added with");
      listeners.splice(at, 1);
    },
  };
  return { target: target as unknown as Pick<Window, "addEventListener" | "removeEventListener">, capture, bubble };
}
type WindowTarget = ReturnType<typeof windowTarget>;

/**
 * One press travelling the browser's own order: the window in capture, then whatever inside the page asks for it, then
 * the window in bubble — which a stopped press never reaches. Returns how many times each phase marked it handled.
 */
function pressThrough(window: WindowTarget, event: Press, inner?: (event: Press) => void) {
  const fired = event as unknown as KeyboardEvent;
  for (const listener of [...window.capture]) (listener as (event: KeyboardEvent) => void)(fired);
  const capture = event.prevented;
  if (event.stopped === 0) inner?.(event);
  const innerHandled = event.prevented - capture;
  if (event.stopped === 0) for (const listener of [...window.bubble]) (listener as (event: KeyboardEvent) => void)(fired);
  return { capture, inner: innerHandled, bubble: event.prevented - capture - innerHandled, prevented: event.prevented };
}

/** The page's document as far as the Escape guards read it: an active element, a dialog and the open WA popovers. */
function fakeDocument(facts: { activeElement?: unknown; dialogOpen?: boolean; openPopovers?: number } = {}): Document {
  return {
    activeElement: facts.activeElement ?? null,
    querySelector: (selector: string) => (selector === "dialog[open]" && facts.dialogOpen ? { localName: "dialog", open: true } : null),
    querySelectorAll: (selector: string) =>
      selector === "wa-popover" ? Array.from({ length: facts.openPopovers ?? 0 }, () => ({ open: true })) : [],
  } as unknown as Document;
}

test("an open Chief popover holds one window capture and one window bubble Escape listener, and closing it leaves none", () => {
  const window = windowTarget();
  let closed = 0;
  const teardown = bindChiefEscape(() => true, () => { closed += 1; }, window.target, fakeDocument());
  assert.equal(window.capture.length, 1, "one listener sees the press before the page does");
  assert.equal(window.bubble.length, 1, "and one decides once every inner handler has had it");

  teardown();
  assert.equal(window.capture.length, 0, "a closed popover leaves no capture listener behind");
  assert.equal(window.bubble.length, 0, "and no bubble listener either");
  assert.equal(closed, 0, "neither listener ran");

  // Without a window there is nothing to bind, and the teardown it hands back is still safe to call.
  const domFree = bindChiefEscape(() => true, () => { closed += 1; }, undefined, fakeDocument());
  domFree();
  assert.equal(closed, 0, "a DOM-free call binds nothing and closes nothing");
});

test("one Escape closes the open Chief popover with focus outside its subtree, at the window's bubble phase", () => {
  const window = windowTarget();
  // Focus on the page body, as it is after any click outside the widget: the widget's own subtree never hears this.
  let closed = 0;
  bindChiefEscape(() => true, () => { closed += 1; }, window.target, fakeDocument({ activeElement: { localName: "body" } }));

  const event = press({ path: [{ localName: "body" }] });
  const ran = pressThrough(window, event);
  assert.equal(closed, 1, "the binding does not ask where focus sits");
  assert.equal(ran.capture, 0, "capture only watches: it leaves the press to the page");
  assert.equal(ran.bubble, 1, "and the window's bubble phase is what marks it handled");
  assert.equal(event.stopped, 0, "a press nobody else wants is never stopped");

  // Not every press a test or a browser hands over carries `composedPath`.
  const bare = press({ withPath: false });
  pressThrough(window, bare);
  assert.equal(closed, 2, "a press without a composedPath still closes the popover");
  assert.equal(bare.prevented, 1, "and is marked handled");
  assert.equal(bare.stopped, 0, "never stopped: marking it handled is the whole of it");
});

test("an inner Escape consumer keeps the first press, whether it stops it or only handles it", () => {
  const window = windowTarget();
  let closed = 0;
  bindChiefEscape(() => true, () => { closed += 1; }, window.target, fakeDocument());

  // Dictation cancel, the composer's picker, a reasoning fold: an inner owner that stops the press where it stands.
  const stopped = press();
  pressThrough(window, stopped, (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  assert.equal(closed, 0, "the popover stays open for the next Escape");
  assert.equal(stopped.stopped, 1, "the inner handler stopped the press and our binding did not");

  // An inner handler that only marks the press handled: the bubble phase reads that and leaves it alone.
  const handled = press();
  const ran = pressThrough(window, handled, (event) => { event.preventDefault(); });
  assert.equal(ran.bubble, 0, "the window's bubble phase does not handle a press twice");
  assert.equal(closed, 0, "and the popover is still open");

  // The next Escape, with nobody else asking for it, is the popover's.
  assert.equal(pressThrough(window, press()).bubble, 1);
  assert.equal(closed, 1);
});

test("a hover card that consumes Escape in document capture still closes the Chief popover on that same press", () => {
  const window = windowTarget();
  let cardOpen = true;
  let cardSaw = 0;
  // `BadgeHovercardController.#keyDown`, installed on the document in capture (src/components/badge-hovercard.ts).
  const cardListener = (event: Press) => {
    if (event.key !== "Escape" || !cardOpen) return;
    cardSaw += 1;
    event.preventDefault();
    event.stopPropagation();
    cardOpen = false;
  };
  let closed = 0;
  bindChiefEscape(() => true, () => { closed += 1; }, window.target, fakeDocument(), () => cardOpen);

  // The card's document-capture listener is an inner consumer of that press, and it takes it by stopping it.
  const event = press();
  pressThrough(window, event, cardListener);
  assert.equal(cardSaw, 1, "the card's own listener still received that first press");
  assert.equal(cardOpen, false, "so the tooltip closed");
  assert.equal(closed, 1, "and the popover closed with it, exactly once, on the first Escape");
  assert.equal(event.prevented, 2, "the popover marks it handled and the card that consumed it does too");
  assert.equal(event.stopped, 1, "and it was the card, not the popover, that stopped it");
});

test("an open dialog or Web Awesome popup keeps the first Escape, and an open transcript fold does not", () => {
  let closed = 0;
  const through = (fakes: Parameters<typeof fakeDocument>[0], event: Press) => {
    const window = windowTarget();
    const teardown = bindChiefEscape(() => true, () => { closed += 1; }, window.target, fakeDocument(fakes));
    const ran = pressThrough(window, event);
    teardown();
    return ran;
  };

  const overlays: Array<[string, Press, Parameters<typeof fakeDocument>[0]]> = [
    ["an open native dialog in the press's path", press({ path: [{ localName: "dialog", open: true }] }), {}],
    ["an open native dialog elsewhere in the page", press(), { dialogOpen: true }],
    ["an open Web Awesome dropdown in the press's path", press({ path: [{ localName: "wa-dropdown", open: true }] }), {}],
    ["an open Web Awesome popover in the page", press(), { openPopovers: 1 }],
  ];
  for (const [label, event, fakes] of overlays) {
    const ran = through(fakes, event);
    assert.equal(closed, 0, `${label} keeps the first Escape`);
    assert.equal(ran.prevented, 0, `${label} leaves the press to that layer`);
    assert.equal(event.stopped, 0);
  }

  // The same layers closed: the press is the popover's again.
  const open = through({ dialogOpen: false, openPopovers: 0 },
    press({ path: [{ localName: "dialog", open: false }, { localName: "hui-menu", open: false }] }));
  assert.equal(closed, 1, "a closed dialog and a closed menu hold nothing");
  assert.equal(open.bubble, 1);

  // A transcript `<details>` fold owns no Escape, so it is no dead zone for the popover's.
  const fold = through({}, press({ path: [{ localName: "details", open: true }] }));
  assert.equal(closed, 2, "Escape still closes the popover while a fold is open");
  assert.equal(fold.bubble, 1, "at the window's bubble phase, where no inner handler claimed it");
});

test("Escape does nothing while the Chief popover is closed, composing, already handled or another key", () => {
  const window = windowTarget();
  let open = false;
  let closed = 0;
  bindChiefEscape(() => open, () => { closed += 1; }, window.target, fakeDocument());

  const closedPress = press();
  pressThrough(window, closedPress);
  assert.equal(closed, 0, "a closed popover has no Escape to take");
  assert.equal(closedPress.prevented, 0, "and leaves the press to whoever else wants it");
  assert.equal(closedPress.stopped, 0);

  open = true;
  assert.equal(pressThrough(window, press({ key: "a" })).prevented, 0, "only Escape closes the popover");
  assert.equal(pressThrough(window, press({ isComposing: true })).prevented, 0, "an IME's Escape is the input's");
  assert.equal(pressThrough(window, press({ defaultPrevented: true })).prevented, 0, "a press another layer already handled is not handled again");
  assert.equal(closed, 0, "no handler ran for any of those presses");
});

test("the Chief Escape binding binds once while the widget stays open, and never while it is disconnected", () => {
  const calls: string[] = [];
  const handlers: FactoryChiefPopoverHandlers = {
    onToggleOpen: () => { calls.push("open"); },
    onToggleFullscreen: () => { calls.push("fullscreen"); },
    onOpenChief: () => undefined,
    onOpenSession: () => undefined,
  };
  const options = (overrides: Partial<ChiefEscapeOptions> = {}): ChiefEscapeOptions => ({ open: true, fullscreen: false, handlers, ...overrides });

  const binds: Array<{ teardowns: number; press: () => void; isOpen: () => boolean }> = [];
  const binding = new ChiefEscapeBinding((isOpen, onEscape) => {
    const record = { teardowns: 0, press: onEscape, isOpen };
    binds.push(record);
    return () => { record.teardowns += 1; };
  });

  // Mounted but closed: nothing listens.
  binding.update(options({ open: false }), true);
  assert.equal(binds.length, 0, "a closed popover puts no listener on the window");

  // Open: one listener. A rerender moves the options and handlers under it, never a second binding.
  binding.update(options({ open: true, handlers: { ...handlers, onToggleOpen: () => { calls.push("first close"); } } }), true);
  assert.equal(binds.length, 1, "an open popover binds exactly one listener");
  assert.equal(binds[0]!.isOpen(), true, "and asks the widget whether it is still open");

  binding.update(options({ open: true, fullscreen: true, handlers: { ...handlers, onToggleFullscreen: () => { calls.push("second fullscreen"); } } }), true);
  assert.equal(binds.length, 1, "a rerender does not bind a second listener");
  binds[0]!.press();
  assert.deepEqual(calls, ["second fullscreen"], "Escape calls the handlers the widget last rendered with");

  // Closing unbinds, exactly once.
  binding.update(options({ open: false }), true);
  assert.equal(binds[0]!.isOpen(), false, "the binding reads the closed state");
  assert.equal(binds[0]!.teardowns, 1, "a closed popover takes its listener off the window once");

  // A disconnect unbinds, and an update lit delivers while disconnected never binds.
  binding.update(options({ open: true }), true);
  assert.equal(binds.length, 2, "reopening binds again");
  binding.disconnected();
  assert.equal(binds[1]!.teardowns, 1, "the listener goes when the widget leaves the page");
  binding.update(options({ open: true }), false);
  assert.equal(binds.length, 2, "an update that arrives while disconnected binds nothing");
  binding.disconnected();
  assert.equal(binds[1]!.teardowns, 1, "a second disconnect does not tear the same binding down twice");

  // Reconnecting re-syncs the listener the widget needs.
  binding.reconnected();
  assert.equal(binds.length, 3, "the open popover binds again once the widget is back on the page");
  binding.update(options({ open: false }), true);
  assert.equal(binds[2]!.teardowns, 1, "and closing it after that tears that one down once");
});

test("Escape leaves the Chief popover's fullscreen before it closes it, and the widget binds that on the window", () => {
  const calls: string[] = [];
  const handlers: FactoryChiefPopoverHandlers = {
    onToggleOpen: () => { calls.push("open"); },
    onToggleFullscreen: () => { calls.push("fullscreen"); },
    onOpenChief: () => undefined,
    onOpenSession: () => undefined,
  };
  dismissChiefPopover({ fullscreen: true, handlers });
  assert.deepEqual(calls, ["fullscreen"], "fullscreen is left first");
  dismissChiefPopover({ fullscreen: false, handlers });
  assert.deepEqual(calls, ["fullscreen", "open"], "and the next Escape closes the popover");

  const widget: FactoryChiefPopoverProps = {
    open: true,
    fullscreen: true,
    chief: undefined,
    chiefLoading: false,
    chiefError: "",
    chiefChat: litHtml`<div data-testid="chief-embedded-chat">Live Chief chat</div>`,
    handlers,
  };
  const drawn = markup(renderFactoryChiefWidget(widget)).replace(/\s+/gu, " ").replaceAll('"', "");
  assert.doesNotMatch(drawn, /@keydown/u, "the widget no longer handles Escape on its own subtree");
  const bound = chiefEscapeOptions(renderFactoryChiefWidget(widget));
  assert.equal(bound.open, true, "the binding carries the open state a rerender moves");
  assert.equal(bound.fullscreen, true, "and the fullscreen state that picks which dismissal Escape asks for");
  assert.equal(bound.handlers.onToggleOpen, handlers.onToggleOpen, "the close handler");
  assert.equal(bound.handlers.onToggleFullscreen, handlers.onToggleFullscreen, "the fullscreen handler");
});

test("the Factory stylesheet uses the theme tokens, blurs nothing behind a card, and stays mobile-safe", () => {
  const css = readFileSync(new URL("../styles/factory.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /backdrop-filter/u, "no card blurs what is behind it");
  assert.match(css, /var\(--accent\)/u);
  assert.match(css, /prefers-reduced-motion: reduce/u);
  const fixed = [...css.matchAll(/(?<!max-|min-)width:\s*(\d{3,})px/gu)].map((match) => Number(match[1]));
  assert.deepEqual(fixed.filter((value) => value > 375), [], "no fixed column is wider than a phone");
});

test("the Agent Loop strip draws cards narrow enough for six stages to fit the lane column, and long titles wrap", () => {
  const css = readFileSync(new URL("../styles/factory.css", import.meta.url), "utf8");
  // The stylesheet's card and hand-off gap are the ones the model's geometry draws the arcs and computes the reveal
  // scroll with, so the pills stay centred over their hand-offs and the strip is measured as it is drawn.
  const cards = [...css.matchAll(/\.factory-al__card \{[^}]*?\bwidth: (\d+)px;/gu)].map((match) => Number(match[1]));
  assert.deepEqual(cards, [AGENT_LOOP_STEP_WIDTH_PX, AGENT_LOOP_STEP_WIDTH_PX], "both card rules draw the strip's card width");
  const edge = /\.factory-al__edge--h \{\s*\n\s*width: (\d+)px;/u.exec(css);
  assert.equal(Number(edge?.[1]), AGENT_LOOP_STEP_GAP_PX, "the hand-off gap is the room the labels are drawn in");
  assert.ok(agentLoopStripWidth(6) + 36 <= 1126, "six stages and the scroller's 18px of padding on each side fit the 1126px scroller at a 1280px window");
  // A lane nothing is working in draws no motion, and a long unbroken title wraps instead of running off a phone.
  assert.match(css, /\.factory-al\[data-quiet\] \.factory-al__card--running/u, "a quiet stage card does not breathe");
  assert.match(css, /\.factory-al\[data-quiet\] \.factory-al__bar-fill/u, "and its progress fill does not sweep");
  assert.match(css, /\.factory-task__title \{[^}]*overflow-wrap: anywhere;/u, "a long unbroken title wraps inside the page");
  assert.match(css, /\.factory-tl__row\[data-at-rest\] \.factory-tl__block/u, "a lane at rest draws no motion, whether a watcher holds it or nothing does");
  assert.match(css, /\.factory-tl__row\[data-quiet\] \.factory-tl__avatar/u, "only a lane with nothing behind it drops the running styling");
});
