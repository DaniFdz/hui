/**
 * The Software Factory page in Node: the dormant page a closed preview draws, the Control Room's header, project pills,
 * Decision Inbox bundle and Arena, the Agent Lanes and Follow-ups with their actions, the Lane Detail with the Agent
 * State Machine, and the sidebar's Chief, crew, memory and Quick Task views — plus the drawing bound: a lane with a few
 * artifacts or attempts and one with hundreds draw the same elements, the safe-link rule a fallback anchor follows,
 * and the stylesheet blurs nothing behind a card.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import type {
  FactoryArtifact,
  FactoryDecision,
  FactoryFollowup,
  FactoryLane,
  FactoryLaneSummary,
  FactoryStageRun,
} from "../api/schema/factory.ts";
import { renderFactoryPage, type FactoryProps } from "./factory.ts";
import { HuiTabs, type HuiTab } from "../components/ui-sdk/tabs.ts";

/** The markup a Lit template draws, without a DOM: its parts and the values bound to them, on one line. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (typeof value === "symbol" || value === null || value === undefined || value === false) return "";
  if (typeof value !== "object") return String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  return template.values ? markup(template.values) : "";
}

const elements = (text: string): number => text.match(/<[a-z][\w-]*/gu)?.length ?? 0;

/** The tabs the sidebar hands `<hui-tabs>`, in strip order, read off the template it drew. */
function stripTabs(value: unknown): readonly HuiTab[] {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = stripTabs(item);
      if (found.length) return found;
    }
    return [];
  }
  if (!value || typeof value !== "object" || !("strings" in value && "values" in value)) return [];
  const template = value as { strings: readonly string[]; values: readonly unknown[] };
  for (const [index, part] of template.strings.entries()) {
    if (!part.includes(".tabs=")) continue;
    const bound = template.values[index];
    if (Array.isArray(bound) && bound.every((tab) => tab && typeof tab === "object" && "value" in tab)) return bound as readonly HuiTab[];
  }
  return template.values.flatMap((child) => stripTabs(child));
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
    stageVisits: { plan: 1, verify: 2 },
    stageTimeMs: { plan: 12_000 },
    transitions: [],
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
    header: { project: "factory", lane: "Ship the inbox", stage: "verify", loop: 2 },
    impact: { headline: "Merging this deletes the old store.", detail: "Two migrations touch one table; the second cannot run after the first." },
    evidence: [
      { kind: "diff", label: "store.diff", summary: "+120 -40 across 3 files" },
      { kind: "screenshot", label: "Inbox after merge", href: "/__hui/media/m1/inbox.png" },
    ],
    recommendation: "Take candidate B: it keeps the old reader one release longer.",
    options: [
      { id: "b", label: "Candidate B", description: "Keeps both readers", consequence: "One extra release", recommended: true, metrics: { "p95 ms": 41, size: "12 files" }, diffSize: "+180 -60", openRisk: "Low" },
      { id: "a", label: "Candidate A", description: "Cuts over at once", consequence: "One-way door", previewHtml: "<p>Candidate A</p>", diffSize: "+320 -210", openRisk: "High" },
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
    severity: "nit",
    files: ["src/store.ts"],
    promoted: false,
    status: "open",
    createdAt: at(3),
    ...overrides,
  };
}

function artifact(index: number): FactoryArtifact {
  return {
    id: `art-${index}`,
    laneId: "lane-1",
    stageId: "verify",
    kind: index === 0 ? "pr" : "test-report",
    label: index === 0 ? "Pull request" : `Report ${index}`,
    ...(index === 0
      ? { href: "https://github.com/owner/repo/pull/42" }
      : { path: `/artifacts/lane-1/verify/1/report-${index}.md`, content: `## Suites\n\nRun ${index} passed.` }),
    createdAt: at(1),
  };
}

function run(index: number): FactoryStageRun {
  return {
    id: `run-${index}`,
    laneId: "lane-1",
    stageId: "verify",
    skill: "factory-verify",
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
      { id: "t3", from: "verify", to: "verify", label: "retry", count: 1 },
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
    decisions: [decision(), decision({ id: "d-0", status: "answered", answer: { optionId: "a", answeredAt: at(6) } })],
    followups: [followup(), followup({ id: "f-2", status: "promoted", promoted: true })],
    stateLoaded: true,
    stateError: "",
    groupFilter: "",
    selectedLaneId: null,
    lane: undefined,
    laneDecisions: [],
    laneArtifacts: [],
    laneLoading: false,
    laneError: "",
    sidebarCollapsed: false,
    sidebarView: "chief",
    quickTaskWorktree: true,
    onQuickTaskWorktree: () => undefined,
    quickTaskError: "",
    quickTaskPending: false,
    chief: {
      sessionId: "chief-session",
      created: false,
      context: { revision: 4, lanes: [], decisions: { open: 1, cards: [] }, memory: [], text: "" },
    },
    chiefLoading: false,
    chiefError: "",
    crew: {
      lanes: [
        {
          id: "lane-1",
          title: "Ship the inbox",
          group: "factory",
          status: "running",
          leader: { id: "leader-1", laneId: "lane-1", title: "Ship the inbox", group: "factory", status: "running", stage: "verify", visits: 3, timeMs: 96_000, memory: { repo: "owner-repo", bytes: 2_400 } },
          subagents: [
            { id: "run-1", laneId: "lane-1", stage: "verify", role: "factory-verify", attempt: 1, visits: 1, route: "verifier", model: "fixture", status: "running", context: { used: 42_000, window: 200_000 }, brief: "Check the suite", returned: "" },
          ],
          memory: { repo: "owner-repo", bytes: 2_400 },
        },
      ],
      counts: { lanes: 1, subagents: 1, running: 1 },
    },
    crewError: "",
    memory: undefined,
    memoryRepo: "",
    memoryLoading: false,
    memoryError: "",
    pipelines: [{ name: "default-sdlc", worktree: true, stages: [], source: "builtin" }],
    pipelinesError: "",
    pools: [{ name: "default", workers: ["local"], strategy: "least-loaded" }],
    poolsError: "",
    selectionCheck: undefined,
    selectionError: "",
    busyLaneIds: new Set(),
    busyDecisionIds: new Set(),
    busyFollowupIds: new Set(),
    actionError: "",
    actionNotice: "",
    groups: ["default", "factory"],
    onSelectGroup: () => undefined,
    onRefresh: () => undefined,
    onOpenLane: () => undefined,
    onAnswerDecision: () => undefined,
    onPauseLane: () => undefined,
    onResumeLane: () => undefined,
    onCloseLane: () => undefined,
    onSteerLane: () => undefined,
    onTakeoverLane: () => undefined,
    onPromoteFollowup: () => undefined,
    onDismissFollowup: () => undefined,
    onAssignFollowup: () => undefined,
    onToggleSidebar: () => undefined,
    onChooseSidebarView: () => undefined,
    onShowSidebarView: () => undefined,
    onOpenChief: () => undefined,
    onOpenSession: () => undefined,
    onLoadCrew: () => undefined,
    onLoadMemory: () => undefined,
    onClearMemory: () => undefined,
    onCreateLane: async () => false,
    onClearQuickTaskError: () => undefined,
    onLoadPipelines: () => undefined,
    onLoadPools: () => undefined,
    onCheckSelection: () => undefined,
    onDismissActionError: () => undefined,
  };
  return { ...base, ...overrides };
}

const draw = (overrides: Partial<FactoryProps> = {}): string =>
  markup(renderFactoryPage(props(overrides))).replace(/\s+/gu, " ").replaceAll("\"", "");

test("a closed preview draws the dormant page and no factory control at all", () => {
  const html = draw({ enabled: false, lanes: [], decisions: [], followups: [] });
  assert.match(html, /data-testid=factory-dormant/u);
  assert.match(html, /Software Factory is off/u);
  assert.match(html, /href=\/labs data-testid=factory-open-labs>Open Labs/u, "the page points at the Labs switch that turns it on");
  for (const absent of ["factory-control-room", "factory-inbox", "factory-lane-row", "factory-quick-task", "factory-decision-card"]) {
    assert.doesNotMatch(html, new RegExp(absent, "u"), `${absent} is not drawn while the preview is off`);
  }
});

test("the Control Room header names the preview and filters by project, and the wide layout opens the sidebar from its rail", () => {
  const html = draw();
  assert.match(html, /data-testid=factory-page-head/u);
  assert.match(html, /data-testid=page-title>Software Factory</u);
  assert.match(html, /data-testid=factory-preview-badge>Preview</u);
  assert.match(html, /aria-label=Project filters/u);
  assert.match(html, /data-testid=factory-group-pill data-group= [\s\S]{0,80}?>All projects<span class=factory-pill__count>1<\/span>/u);
  assert.match(html, /data-testid=factory-group-pill data-group=factory [\s\S]{0,80}?>factory/u);
  assert.match(html, /data-testid=factory-refresh/u);
  assert.doesNotMatch(html, /data-testid=factory-sidebar-toggle/u, "an open panel needs no opener in the header");
  const collapsed = draw({ sidebarCollapsed: true });
  assert.match(collapsed, /data-testid=factory-sidebar-toggle[\s\S]{0,120}?aria-label=Show the Factory sidebar aria-expanded=false/u,
    "a collapsed panel offers the header's opener, which the narrow stylesheet shows");
  assert.doesNotMatch(collapsed, /aria-controls=factory-sidebar/u,
    "the opener points at no panel id: it is drawn only while that panel is unmounted, so the reference would dangle");
  assert.match(html, /data-testid=factory-control-room/u);
});

test("the page is one scrolling main column beside the docked sidebar, in the Control Room and in a lane's detail", () => {
  for (const [label, html] of [["the Control Room", draw()], ["a lane detail", draw({ selectedLaneId: "lane-1", lane: lane() })]] as const) {
    assert.match(html, /class=factory-page data-testid=factory-page/u, `${label}: the page fills its box`);
    const sidebarAt = html.indexOf("<aside class=hui-side-panel factory-sidebar");
    assert.ok(sidebarAt > 0, `${label}: the docked sidebar is drawn`);
    const workspace = html.slice(html.indexOf("class=factory-workspace>"), sidebarAt);
    assert.match(workspace, /class=factory-workspace__main> <header class=factory-page__head/u, `${label}: the header scrolls with the main column`);
    assert.match(workspace, /<main class=factory-main/u, `${label}: one main column`);
    assert.doesNotMatch(workspace, /<aside class=hui-side-panel factory-sidebar/u, `${label}: nothing of the sidebar sits inside the main column`);
    assert.equal(html.split("data-testid=factory-sidebar aria-label=Factory sidebar").length - 1, 1, `${label}: the sidebar is drawn once, after the column`);
    assert.ok(html.indexOf("<main class=factory-main") < sidebarAt, `${label}: the sidebar is the workspace's second column`);
    assert.doesNotMatch(html, /factory-page__grid/u, `${label}: the card grid is gone`);
  }
});

test("a Decision Inbox card is its own context: header, two impact lines, evidence, the recommended choice first and a steer", () => {
  const html = draw();
  assert.match(html, /data-testid=factory-decision-card data-decision-id=d-1 data-kind=escalation data-priority=10 data-arena=true/u);
  assert.match(html, /data-testid=factory-decision-header>factory · Ship the inbox · verify · loop 2</u);
  assert.match(html, /data-testid=factory-decision-impact>Merging this deletes the old store\.</u);
  assert.match(html, /the second cannot run after the first\./u);
  assert.match(html, /Take candidate B: it keeps the old reader one release longer\./u, "the recommendation is a sentence, not a badge");
  assert.match(html, /store\.diff/u);
  assert.match(html, /class=factory-decision__evidence-body><div class=artifacts-media>[\s\S]{0,80}?class=artifacts-media__image-btn/u,
    "a screenshot draws through the shared Artifacts body, so it opens in the media viewer");
  assert.match(html, /class=artifacts-media__image src=\/__hui\/media\/m1\/inbox\.png alt=Inbox after merge/u);
  assert.doesNotMatch(html, /factory-decision__screenshot/u, "the raw screenshot fallback is gone while the shared body draws it");
  const arena = html.slice(html.indexOf("data-testid=factory-decision-arena"));
  const first = arena.indexOf("data-option-id=b data-recommended=true");
  const second = arena.indexOf("data-option-id=a data-recommended=false");
  assert.ok(first >= 0 && second > first, "the recommended candidate is drawn first");
  assert.match(arena, /factory-arena__candidate--recommended/u);
  assert.match(arena, /hui-widget-card/u, "a candidate's rendered proof runs in the sandboxed widget frame");
  assert.match(arena, /<th scope=row>p95 ms<\/th><td>41<\/td>/u, "its measured proof is a table");
  assert.match(arena, /data-testid=factory-decision-option data-option-id=b/u, "and each candidate is a one-click choice");
  assert.match(html, /Steer this decision/u);
  assert.match(html, /Answer with steer/u);
});

test("evidence links draw through the shared Artifacts card while a summary stays the card's own Markdown", () => {
  const html = draw({
    decisions: [decision({
      id: "d-2",
      options: [],
      evidence: [
        { kind: "preview", label: "Preview build", href: "https://preview.example.com/lane-1" },
        { kind: "diff", label: "store.diff", summary: "+120 -40 across 3 files", href: "https://example.com/lane-1/store.diff" },
        { kind: "diff", label: "Path diff", href: "/artifacts/lane-1/store.diff" },
        { kind: "screenshot", label: "Log tail", href: "/artifacts/lane-1/log.png" },
        { kind: "diff", label: "Sneaky diff", href: "javascript:alert(1)" },
      ],
    })],
  });
  const evidence = html.slice(html.indexOf("class=factory-decision__evidence>"), html.indexOf("factory-decision__steer"));
  assert.match(evidence, /class=artifacts-link-card href=https:\/\/preview\.example\.com\/lane-1[\s\S]{0,60}?class=artifacts-link-card__host>preview\.example\.com</u,
    "a preview link draws through the shared link card");
  assert.doesNotMatch(evidence, />Open Preview build</u, "and not through a second plain link beside it");
  assert.match(evidence, /class=factory-decision__evidence-summary ><p>\+120 -40 across 3 files<\/p>/u, "a summary stays the card's own Markdown");
  assert.match(evidence, /class=factory-decision__evidence-link href=https:\/\/example\.com\/lane-1\/store\.diff[\s\S]{0,80}?>Open store\.diff</u,
    "a link whose summary already says what it is keeps the plain proof link instead of a shared card");
  assert.equal((evidence.match(/class=artifacts-link-card /gu) ?? []).length, 1,
    "the only shared link card is the preview's: a diff with a summary draws no second card beside its summary");
  assert.match(evidence, /class=factory-decision__evidence-link href=\/artifacts\/lane-1\/store\.diff[\s\S]{0,80}?>Open Path diff</u,
    "an evidence link the shared renderer cannot card keeps the plain link");
  assert.match(evidence, /class=factory-decision__evidence-link href=\/artifacts\/lane-1\/log\.png[\s\S]{0,80}?>Open Log tail</u,
    "a screenshot the browser cannot draw as an image keeps a plain link, never a raw thumbnail");
  assert.doesNotMatch(evidence, /factory-decision__screenshot/u, "no raw screenshot fallback is drawn at all");
  assert.match(evidence, /class=factory-decision__evidence-label>Sneaky diff</u, "an unsafe link keeps its label");
  assert.doesNotMatch(evidence, /href=javascript:/iu, "a javascript: href never becomes an anchor");
});

test("a settled card folds to one row, and the history is bounded", () => {
  const settled = Array.from({ length: 60 }, (_, index) => decision({ id: `d-${index + 10}`, status: "answered", answer: { optionId: "a", text: "", answeredAt: at(6) } }));
  const html = draw({ decisions: [...settled, decision()] });
  assert.match(html, /data-testid=factory-decision-folded data-decision-id=d-10 data-status=answered>[\s\S]{0,200}?factory · Ship the inbox · verify · loop 2<\/span> <span class=factory-decision__folded-state>Answered · Candidate A/u);
  assert.equal(html.split("data-testid=factory-decision-folded").length - 1, 20, "at most twenty settled cards are drawn");
  assert.match(html, /Recently settled \(20\)/u);
});

test("Agent Lanes name status, project, pipeline, stage, loops and the checkout, and offer the controls the lane allows", () => {
  const html = draw();
  const lanes = html.slice(html.indexOf("data-testid=factory-lanes"), html.indexOf("data-testid=factory-followups"));
  assert.match(lanes, /data-testid=factory-lane-row data-lane-id=lane-1 data-status=waiting_decision/u);
  assert.match(lanes, /Ship the inbox/u);
  assert.match(lanes, /data-tone=warn>Waiting</u);
  assert.match(lanes, /class=factory-lane__group>factory</u);
  assert.match(lanes, /class=factory-lane__pipeline>default-sdlc/u);
  assert.match(lanes, /class=factory-lane__stage>Verify/u);
  assert.match(lanes, /2 loops/u);
  assert.match(lanes, /factory\/ship-the-inbox/u);
  assert.match(lanes, />Pause</u);
  assert.match(lanes, />Close</u);
  assert.doesNotMatch(lanes, />Resume</u, "a waiting lane is paused, never resumed");

  const paused = draw({ lanes: [summary({ status: "paused", currentStageId: undefined })] });
  const pausedLanes = paused.slice(paused.indexOf("data-testid=factory-lanes"), paused.indexOf("data-testid=factory-followups"));
  assert.match(pausedLanes, />Resume</u);
  assert.doesNotMatch(pausedLanes, />Pause</u);
});

test("the Follow-ups section offers Promote, Assign and Dismiss on an open follow-up and settles nothing by itself", () => {
  const html = draw();
  const followups = html.slice(html.indexOf("data-testid=factory-followups"));
  assert.match(followups, /data-testid=factory-followup data-followup-id=f-1 data-status=open/u);
  assert.match(followups, /Drop the legacy reader/u);
  assert.match(followups, /The old reader is unreachable after this lane\./u);
  assert.match(followups, />Promote</u);
  assert.match(followups, />Assign</u);
  assert.match(followups, />Dismiss</u);
  const promoted = html.slice(html.indexOf('data-followup-id=f-2'));
  assert.doesNotMatch(promoted.slice(0, promoted.indexOf("</li>")), />Promote</u, "a promoted follow-up offers no second promotion");
});

test("the Lane Detail mounts the Agent State Machine with the lane's own ledger, and bounds its artifacts and attempts", () => {
  const small = draw({
    selectedLaneId: "lane-1",
    lane: lane({ stageRuns: Array.from({ length: 100 }, (_, index) => run(index)) }),
    laneDecisions: [decision()],
    laneArtifacts: Array.from({ length: 100 }, (_, index) => artifact(index)),
  });
  const large = draw({
    selectedLaneId: "lane-1",
    lane: lane({ stageRuns: Array.from({ length: 500 }, (_, index) => run(index)) }),
    laneDecisions: [decision()],
    laneArtifacts: Array.from({ length: 500 }, (_, index) => artifact(index)),
  });
  for (const [label, html] of [["a hundred", small], ["five hundred", large]] as const) {
    assert.match(html, /data-testid=factory-lane-detail/u, `${label}: the lane header draws`);
    assert.match(html, /<hui-factory-agent-lanes/u, `${label}: the Agent Lanes timeline is mounted`);
    assert.match(html, /<hui-factory-state-machine/u, `${label}: the state machine is mounted`);
    assert.match(html, /data-testid=factory-lane-back[\s\S]{0,120}?>← Control Room</u);
    assert.match(html, /data-testid=factory-lane-pause/u);
    assert.match(html, /data-testid=factory-lane-takeover[\s\S]{0,120}?>Take over session</u);
    assert.match(html, /Steer the lane/u);
    assert.match(html, /Force close even with uncommitted or unpushed work/u);
    assert.match(html, /factory\/ship-the-inbox/u);
    assert.match(html, /data-testid=factory-lane-lanes/u);
    assert.match(html, /data-testid=factory-lane-artifacts/u);
    assert.match(html, /data-testid=factory-lane-attempts/u);
  }
  const smallDrawn = elements(small);
  const largeDrawn = elements(large);
  assert.equal(largeDrawn, smallDrawn, `the lane panel grew with its history: a hundred attempts drew ${smallDrawn} elements, five hundred drew ${largeDrawn}`);
});

test("a lane's artifact rows keep kind, label and path while the shared Artifacts body draws what it has", () => {
  const html = draw({
    selectedLaneId: "lane-1",
    lane: lane(),
    laneDecisions: [],
    laneArtifacts: [
      { id: "art-pr", laneId: "lane-1", stageId: "pr", kind: "pr", label: "Pull request", href: "https://github.com/owner/repo/pull/42", createdAt: at(1) },
      { id: "art-shot", laneId: "lane-1", stageId: "verify", kind: "screenshot", label: "Inbox after merge", href: "/__hui/media/m1/inbox.png", createdAt: at(1) },
      { id: "art-diff", laneId: "lane-1", stageId: "implement", kind: "diff", label: "store.diff", content: "--- a/store.ts\n+++ b/store.ts\n", createdAt: at(1) },
      { id: "art-report", laneId: "lane-1", stageId: "verify", kind: "test-report", label: "Report", path: "/artifacts/lane-1/verify/1/report.md", createdAt: at(1) },
      { id: "art-evil", laneId: "lane-1", stageId: "note", kind: "note", label: "Sneaky note", href: "javascript:alert(1)", path: "/artifacts/lane-1/note.md", createdAt: at(1) },
    ],
  });
  const artifacts = html.slice(html.indexOf("data-testid=factory-lane-artifacts"), html.indexOf("data-testid=factory-lane-attempts"));
  const rows = artifacts.split("<li class=factory-detail__artifact").slice(1).map((row) => row.slice(0, row.indexOf("</li>")));
  const row = (kind: string): string => rows.find((each) => each.startsWith(` data-kind=${kind}`)) ?? "";

  assert.equal(rows.length, 5, "one row per artifact, whatever it draws inside");
  assert.match(row("pr"), /class=factory-detail__artifact-kind>pr<\/span> <span class=factory-detail__artifact-label>Pull request<\/span> <a class=factory-detail__artifact-link href=https:\/\/github\.com\/owner\/repo\/pull\/42/u,
    "a row keeps its kind, label and link");
  assert.match(row("pr"), /class=factory-detail__artifact-body><div class=artifacts-card__embed>[\s\S]{0,40}?<hui-github-embeds .text=https:\/\/github\.com\/owner\/repo\/pull\/42></u,
    "a pull request embeds under its row");
  assert.match(row("screenshot"), /class=factory-detail__artifact-label>Inbox after merge<\/span>/u, "the label stays");
  assert.match(row("screenshot"), /class=artifacts-media__image-btn/u, "a screenshot opens in the media viewer");
  assert.match(row("screenshot"), /<img class=artifacts-media__image src=\/__hui\/media\/m1\/inbox\.png alt=Inbox after merge/u);
  assert.match(row("diff"), /class=factory-detail__artifact-body><div class=artifacts-card__markdown chat-text>/u,
    "a diff's lines render through the shared Markdown body");
  assert.match(row("diff"), /<code class=language-diff>--- a\/store\.ts \+\+\+ b\/store\.ts<\/code>/u, "fenced as a diff");
  assert.match(row("test-report"), /class=factory-detail__artifact-path>\/artifacts\/lane-1\/verify\/1\/report\.md<\/code> *$/u,
    "an artifact the shared renderer has nothing to draw for keeps only its own row, with its path");
  assert.doesNotMatch(row("test-report"), /factory-detail__artifact-body/u, "and no empty body under it");
  assert.match(row("note"), /class=factory-detail__artifact-label>Sneaky note<\/span> <code class=factory-detail__artifact-path>\/artifacts\/lane-1\/note\.md<\/code>/u,
    "an artifact whose href is unsafe keeps its path and draws no anchor");
  assert.doesNotMatch(row("note"), /factory-detail__artifact-link/u, "no Open link for a javascript: href");
  assert.doesNotMatch(artifacts, /href=javascript:/iu, "no javascript: href reaches the page as an anchor");
});

test("the sidebar is a docked panel whose tabs switch between Chief & Crew and the Quick task, and draws General Chief's digest, the Agent Crew with its context bar and memory badge, and the memory viewer", () => {
  const html = draw();
  const sidebar = html.slice(html.indexOf("<aside class=hui-side-panel factory-sidebar"));
  assert.match(sidebar, /^<aside class=hui-side-panel factory-sidebar id=factory-sidebar data-testid=factory-sidebar aria-label=Factory sidebar>/u,
    "the panel wears HUI's shared side-panel chrome and names itself for a reader");
  assert.match(sidebar, /<header class=hui-side-panel__header factory-sidebar__head>/u, "its header is the shared one");
  assert.match(sidebar, /<hui-tabs class=factory-sidebar__tabs aria-label=Factory sidebar views/u, "the views are the same tab strip the Work pane draws");
  assert.match(sidebar, /data-testid=factory-sidebar-collapse[^>]*aria-expanded=true/u, "one collapse control, in the header");
  assert.doesNotMatch(sidebar, /hui-side-panel__title/u, "no second title beside the tabs");
  assert.match(sidebar, /General Chief/u);
  assert.match(sidebar, /Agent Crew/u);
  assert.match(sidebar, /data-testid=factory-open-chief/u);
  assert.match(sidebar, /0 lanes in hand|1 lane in hand/u);
  assert.match(sidebar, /Open Chief conversation/u);
  assert.match(sidebar, /data-testid=factory-crew-lane data-lane-id=lane-1/u);
  assert.match(sidebar, /data-testid=factory-crew-subagent data-status=running/u);
  assert.match(sidebar, /style=width:21%/u, "the context bar draws the percent the payload reports");
  assert.match(sidebar, /data-testid=factory-memory-badge/u);
  assert.match(sidebar, /owner-repo · 2.3 kB/u, "the badge names the file and its size");

  const viewer = draw({ memory: { repo: "owner-repo", text: "- [abcd1234] The suite runs on Node 24", bytes: 40, updatedAt: at(5) }, memoryRepo: "owner-repo" });
  assert.match(viewer, /data-testid=factory-memory-viewer/u);
  assert.match(viewer, /<pre class=factory-memory__text>- \[abcd1234\] The suite runs on Node 24<\/pre>/u);
});

test("the two views are tabs of one strip: each box carries its view, the one in front is the active tab and the only tab stop", () => {
  const chief = stripTabs(renderFactoryPage(props()));
  assert.deepEqual(chief.map((tab) => [tab.value, tab.label]), [["chief", "Chief & Crew"], ["quick", "Quick task"]], "two views, in strip order");
  assert.deepEqual(chief.map((tab) => tab.boxAttributes?.["data-view"]), ["chief", "quick"]);
  assert.deepEqual(chief.map((tab) => tab.boxClass), ["factory-sidebar__tab factory-sidebar__tab--active", "factory-sidebar__tab"],
    "the view in front wears the active class");
  assert.deepEqual(chief.map((tab) => [tab.buttonClass, tab.labelClass]), [
    ["factory-sidebar__tab-select", "factory-sidebar__tab-label"],
    ["factory-sidebar__tab-select", "factory-sidebar__tab-label"],
  ]);
  const quick = stripTabs(renderFactoryPage(props({ sidebarView: "quick" })));
  assert.deepEqual(quick.map((tab) => tab.boxClass), ["factory-sidebar__tab", "factory-sidebar__tab factory-sidebar__tab--active"]);

  // The strip HUI draws for them: one tab control per view, the selected one holding the only tab stop.
  const drawn = markup(Object.assign(new HuiTabs(), { label: "Factory sidebar views", value: "chief", tabs: chief }).render())
    .replace(/\s+/gu, " ").replaceAll("\"", "");
  assert.equal(drawn.match(/role=tab/gu)?.length, 2, "one tab control per view");
  assert.match(drawn, /factory-sidebar__tab--active [\s\S]{0,160}?role=tab aria-selected=true tabindex=0/u,
    "the view in front is selected and holds the tab stop");
  assert.match(drawn, /factory-sidebar__tab [\s\S]{0,160}?role=tab aria-selected=false tabindex=-1/u,
    "and the other is reachable with the arrows only");
  assert.match(drawn, /class=factory-sidebar__tab-label>Chief & Crew</u);
  assert.match(drawn, /class=factory-sidebar__tab-label>Quick task</u);
});

test("the Quick Task view draws one prompt, the three pickers and the worktree switch, and asks for a prompt before starting", () => {
  const html = draw({ sidebarView: "quick" });
  const sidebar = html.slice(html.indexOf("data-testid=factory-sidebar"));
  assert.match(sidebar, /data-testid=factory-quick-task/u);
  assert.match(sidebar, /Quick task prompt/u);
  assert.match(sidebar, /hui-select-picker/u, "a choice is HUI's picker");
  assert.doesNotMatch(sidebar, /<select/u);
  assert.match(sidebar, /Create a worktree/u);
  assert.match(sidebar, /hui-switch class=settings-toggle label=Create a worktree/u, "the switch draws the shared control");
  assert.match(sidebar, /Start lane/u);
  assert.match(sidebar, /class=factory-sidebar__body><form class=factory-quick/u, "the form scrolls in the panel's body");
});

test("a refused Quick Task says why once, in the form, while another action's failure stays the page's banner", () => {
  const refused = draw({ sidebarView: "quick", quickTaskError: "This group has no project directory." });
  const form = refused.slice(refused.indexOf("data-testid=factory-quick-task"));
  const alerts = [...form.matchAll(/role=alert[^>]*>([^<]*)/gu)].map((match) => match[1]!.trim()).filter((text) => text !== "");
  assert.deepEqual(alerts, ["This group has no project directory."], "one alert carries the refusal, in the form");
  assert.match(form, /data-testid=factory-quick-error>This group has no project directory\./u);
  assert.doesNotMatch(refused, /data-testid=factory-action-error/u, "the page's action banner does not repeat it");
  assert.doesNotMatch(form, /data-testid=factory-action-notice/u);

  // An action that is not the Quick Task's keeps the page's own banner, and the form says nothing of it.
  const failed = draw({ sidebarView: "quick", actionError: "The lane could not be paused.", quickTaskError: "" });
  assert.match(failed, /data-testid=factory-action-error>The lane could not be paused\./u);
  const quiet = failed.slice(failed.indexOf("data-testid=factory-quick-task"));
  assert.doesNotMatch(quiet, /factory-quick-error/u, "the form carries no sentence it did not refuse");
});

test("a Quick Task launch in flight rests the form's controls", () => {
  const html = draw({ sidebarView: "quick", quickTaskPending: true, actionNotice: "" });
  const form = html.slice(html.indexOf("data-testid=factory-quick-task"));
  assert.match(form, /<button type=submit class=btn primary \?disabled=true>Starting…<\/button>/u);
  assert.match(form, /<textarea class=input factory-quick__prompt id=factory-quick-prompt name=prompt rows=4 placeholder=One prompt[^>]*\?disabled=true>/u);
  const idleHtml = draw({ sidebarView: "quick" });
  const idle = idleHtml.slice(idleHtml.indexOf("data-testid=factory-quick-task"));
  assert.doesNotMatch(idle, /Starting…/u, "the idle form offers Start lane");
  assert.match(idle, /<button type=submit class=btn primary \?disabled=>Start lane<\/button>/u);
});

test("the Quick Task submit path awaits the launch and resets the form only once the lane started", () => {
  // No DOM in Node: the handler's rules are read from the sidebar source, the way the send dialog's are, and the
  // browser suite (`e2e/tests/factory/sidebar.e2e.ts`) proves them on the rendered form.
  const source = readFileSync(new URL("./factory-sidebar.ts", import.meta.url), "utf8");
  const submit = source.slice(source.indexOf("@submit=${"), source.indexOf("<label class=\"factory-quick__label\""));
  assert.match(submit, /event\.preventDefault\(\)/u);
  assert.match(submit, /if \(props\.busy\) return;/u, "a launch in flight takes no second submit");
  assert.match(submit, /if \(props\.busy\) return;[\s\S]*?props\.handlers\.onClearQuickTaskError\(\)[\s\S]*?const check = quickTaskPayload\(/u,
    "a new attempt drops the previous refusal before it checks the form");
  assert.match(submit, /const check = quickTaskPayload\(/u);
  assert.match(submit, /if \(!check\.ok\)[\s\S]*?return;/u, "a form the payload refuses posts nothing");
  assert.match(submit, /const started = await props\.handlers\.onCreateLane\(check\.request\)/u, "the submit awaits the launch");
  assert.match(submit, /if \(started\) form\.reset\(\);/u, "only a lane that started clears the form");
  assert.match(submit, /\.catch\(\(\) => false\)/u, "a rejected launch is a refusal, never an unhandled rejection");
  assert.equal((submit.match(/form\.reset\(\)/gu) ?? []).length, 1, "nothing else resets the form");
  assert.match(submit, /local\.textContent = "";[\s\S]*?local\.hidden = true;/u, "a passed check clears the form's own sentence");
});

test("a collapsed sidebar leaves a docked rail with the control that opens it again and one jump per view, the view it would reopen marked current", () => {
  const html = draw({ sidebarCollapsed: true });
  assert.match(html, /<aside class=hui-side-panel factory-sidebar-rail data-testid=factory-sidebar-collapsed>/u, "the rail is the shared panel too");
  assert.match(html, /data-testid=factory-sidebar-expand aria-label=Show Factory sidebar aria-expanded=false/u);
  assert.match(html, /aria-label=Show Chief & Crew[^>]*aria-current=true/u, "the rail marks the view it would reopen");
  assert.match(html, /aria-label=Show Quick task/u, "and to the Quick task");
  assert.doesNotMatch(html, /aria-label=Show Quick task[^>]*aria-current=true/u, "while only the view it would reopen is marked");
  assert.equal(html.match(/aria-current=true/gu)?.length, 1, "only the jump of the view the panel would show is current");
  assert.equal(html.match(/class=btn btn--ghost btn--icon hui-side-panel__icon-btn/gu)?.length, 3,
    "its three controls are the shared icon buttons");
  assert.match(html, /hui-side-panel__icon-btn factory-sidebar-rail__expand/u, "the expand control stands apart from the jumps");
  assert.doesNotMatch(html, /factory-sidebar-rail__label/u, "the rail carries no label of its own");
  assert.doesNotMatch(html, /data-testid=factory-quick-task/u);

  const quick = draw({ sidebarCollapsed: true, sidebarView: "quick" });
  assert.match(quick, /aria-label=Show Quick task[^>]*aria-current=true/u, "a Quick task rail marks the Quick task");
  assert.doesNotMatch(quick, /aria-label=Show Chief & Crew[^>]*aria-current=true/u, "and leaves the other jump unmarked");
});

test("the Factory stylesheet uses the theme tokens and blurs nothing behind a card", () => {
  const css = readFileSync(new URL("../styles/factory.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /backdrop-filter/u, "no card blurs what is behind it");
  assert.match(css, /var\(--accent\)/u);
  assert.match(css, /data-kind="waiting"[\s\S]*?var\(--warn\)/u, "a waiting state is amber");
  assert.match(css, /data-kind="error"[\s\S]*?var\(--danger\)/u, "a failed state is red");
  assert.match(css, /data-kind="final"[\s\S]*?var\(--ok\)/u, "a completed state is green");
  assert.match(css, /prefers-reduced-motion: reduce/u, "the glow is switched off for a reader who asked for no motion");
  const fixed = [...css.matchAll(/(?<!max-|min-)width:\s*(\d{3,})px/gu)].map((match) => Number(match[1]));
  assert.deepEqual(fixed.filter((value) => value > 375), [], "no column is wider than a phone: the page never scrolls sideways");
});
