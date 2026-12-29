/** The Software Factory records the shared tests and the fixture seed draw from: one lane waiting on a two-candidate
 * decision, one lane that finished and awaits a close, their artifacts, the two follow-ups and the crew the sidebar
 * lists. */
import type {
  FactoryArtifact,
  FactoryCrewResponse,
  FactoryDecision,
  FactoryDraft,
  FactoryDraftSummary,
  FactoryFollowup,
  FactoryLane,
  FactoryLaneSummary,
  FactoryStateResponse,
} from "../../src/api/schema/factory.ts";

// Timestamps sit relative to the moment the fixture loads, so the Agent Lanes timeline always has a live window.
const BOOT = Date.now();
const ago = (minutes: number) => new Date(BOOT - minutes * 60_000).toISOString();
const AT = ago(30);

/** The lane every factory test draws: plan done, verify waiting on the operator after two loop-backs. */
export const LANE_ID = "lane-e2e";

/** The finished lane the Control Room's Finished list offers to close. */
export const FINISHED_LANE_ID = "lane-e2e-finished";

/** The queued lane past its worker's cap: no worker, checkout or stage run yet. */
export const QUEUED_LANE_ID = "lane-e2e-queued";

/** The pending drafts the fixture seeds: one the test reviews and launches, and one it dismisses. */
export const DRAFT_LAUNCH_ID = "draft-e2e-launch";
export const DRAFT_DISMISS_ID = "draft-e2e-dismiss";

/** A multi-paragraph spec longer than 240 characters so the Control Room row clips its preview while the dialog shows
 * the full Markdown. */
export const DRAFT_LAUNCH_SPEC = [
  "# Harden the webhook retry loop",
  "",
  "Add exponential backoff with jitter when webhook delivery returns 429 or 5xx, cap attempts at five, and persist the final failure reason so operators can inspect dropped payloads without grepping gateway logs.",
  "",
  "Verify retry timing with a fake clock and confirm rollback notes stay accurate.",
].join("\n");

const DRAFT_PREVIEW_LIMIT = 240;

/** One-line preview matching `draftPreview` on the gateway: whitespace collapsed and clipped at 240 characters. */
function collapseDraftPreview(spec: string): string {
  const collapsed = spec.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= DRAFT_PREVIEW_LIMIT) return collapsed;
  return `${collapsed.slice(0, DRAFT_PREVIEW_LIMIT).trimEnd()}…`;
}

/** The inline SVG both the decision's screenshot evidence and the lane's screenshot artifact draw, so no test needs a
 * file on disk or a network image: the shared Artifacts renderer draws any `data:image/…` href as zoomable media. */
const SCREENSHOT_SVG = "data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22520%22%20height%3D%22180%22%3E%3Crect%20width%3D%22520%22%20height%3D%22180%22%20fill%3D%22%23f6f8fa%22%2F%3E%3Crect%20x%3D%2216%22%20y%3D%2216%22%20width%3D%22488%22%20height%3D%2236%22%20rx%3D%226%22%20fill%3D%22%23ffffff%22%20stroke%3D%22%23d0d7de%22%2F%3E%3Crect%20x%3D%2228%22%20y%3D%2228%22%20width%3D%22120%22%20height%3D%2212%22%20rx%3D%223%22%20fill%3D%22%231f2328%22%2F%3E%3Crect%20x%3D%2216%22%20y%3D%2264%22%20width%3D%22488%22%20height%3D%2244%22%20rx%3D%226%22%20fill%3D%22%23ffffff%22%20stroke%3D%22%23d0d7de%22%2F%3E%3Crect%20x%3D%2228%22%20y%3D%2276%22%20width%3D%22220%22%20height%3D%2210%22%20rx%3D%223%22%20fill%3D%22%2357606a%22%2F%3E%3Crect%20x%3D%2228%22%20y%3D%2292%22%20width%3D%22300%22%20height%3D%228%22%20rx%3D%223%22%20fill%3D%22%238c959f%22%2F%3E%3Crect%20x%3D%2216%22%20y%3D%22120%22%20width%3D%22488%22%20height%3D%2244%22%20rx%3D%226%22%20fill%3D%22%23ffffff%22%20stroke%3D%22%23d0d7de%22%2F%3E%3Crect%20x%3D%2228%22%20y%3D%22132%22%20width%3D%22260%22%20height%3D%2210%22%20rx%3D%223%22%20fill%3D%22%2357606a%22%2F%3E%3Crect%20x%3D%2228%22%20y%3D%22148%22%20width%3D%22180%22%20height%3D%228%22%20rx%3D%223%22%20fill%3D%22%238c959f%22%2F%3E%3C%2Fsvg%3E";

/** The Markdown a lane's `test-report` artifact carries, drawn by the shared Artifacts renderer: a passing verify log
 * whose prose names a TypeScript directive and a word an error heuristic would mistake for a verdict, like the real
 * lane ca8fdd8b's report. */
const VERIFY_REPORT = [
  "## Verify report",
  "",
  "- `npm test`: Tests 26 passed (26), exit 0",
  "- 2 checks green",
  "- Type probe: tsc --noEmit --strict on a consumer.ts consumed all three @ts-expect-error directives, exit 0",
].join("\n");

/** The unified diff a lane's `diff` artifact carries: the renderer fences it as a `diff` code block. Exported so the
 * shared test can name the exact diff the block copies. */
export const STORE_DIFF = [
  "diff --git a/src/store.ts b/src/store.ts",
  "--- a/src/store.ts",
  "+++ b/src/store.ts",
  "@@ -1,3 +1,3 @@",
  "-export const readers = [oldReader];",
  "+export const readers = [newReader];",
  " export function read(key: string) {",
].join("\n");

export function factoryLane(overrides: Partial<FactoryLane> = {}): FactoryLane {
  return {
    id: LANE_ID,
    title: "Ship the inbox",
    prompt: "Ship the inbox",
    group: "E2E Factory",
    repoDir: "/tmp/factory-repo",
    cwd: "/tmp/factory-repo",
    pipeline: {
      name: "default-sdlc",
      worktree: true,
      stages: [
        { id: "plan", skill: "factory-plan", route: "planner", loopTo: "plan", maxRetries: 2, artifacts: ["spec"] },
        { id: "implement", skill: "factory-implement", route: "worker", loopTo: "implement", maxRetries: 2, reads: ["spec"], artifacts: ["diff"] },
        { id: "verify", skill: "factory-verify", route: "verifier", loopTo: "implement", maxRetries: 3, reads: ["diff"], artifacts: ["log", "screenshot"] },
        { id: "review", skill: "factory-review", route: "reviewer", loopTo: "implement", maxRetries: 2, reads: ["diff"], artifacts: ["note"] },
        { id: "pr", skill: "factory-pr", route: "worker", loopTo: "implement", maxRetries: 2, artifacts: ["pr"] },
        { id: "shepherd", skill: "factory-shepherd", route: "reviewer", maxRetries: 2 },
      ],
    },
    status: "waiting_decision",
    currentStageId: "verify",
    stageRuns: [
      // The plan attempt reported no context: its session measured none, so its card draws no `% ctx` badge — its
      // 18,000 processed tokens are the spend, never a context occupancy.
      {
        id: "run-plan", laneId: LANE_ID, stageId: "plan", skill: "factory-plan", role: "Planner", route: "planner",
        attempt: 1, status: "passed", startedAt: ago(24), endedAt: ago(22), durationMs: 120_000,
        tokens: 18_000, inputTokens: 2_000, cacheReadTokens: 15_000, cacheWriteTokens: 500, outputTokens: 500,
        costUsd: 0.04, summary: "Wrote the spec",
      },
      // The implement attempt kept the context its own session measured: 43,000 of its model's 200,000 tokens, 22%.
      {
        id: "run-implement", laneId: LANE_ID, stageId: "implement", skill: "factory-implement", role: "Worker", route: "worker",
        attempt: 1, status: "passed", startedAt: ago(22), endedAt: ago(16), durationMs: 360_000,
        tokens: 101_000, inputTokens: 5_000, cacheReadTokens: 92_000, cacheWriteTokens: 1_500, outputTokens: 2_500,
        costUsd: 0.17,
        summary: "Rewrote the store",
        contextUsed: 43_000, contextWindow: 200_000,
        contextParts: [
          { id: "system", label: "System prompt", tokens: 4_000 },
          { id: "tools", label: "Tool definitions", tokens: 9_000 },
          { id: "toolResults", label: "Tool outputs", tokens: 12_000 },
          { id: "conversation", label: "Conversation", tokens: 18_000 },
        ],
      },
      {
        id: "run-verify-1", laneId: LANE_ID, stageId: "verify", skill: "factory-verify", role: "Verifier", route: "verifier",
        attempt: 1, status: "failed", startedAt: ago(16), endedAt: ago(11), durationMs: 300_000,
        tokens: 70_000, inputTokens: 4_000, cacheReadTokens: 62_000, cacheWriteTokens: 1_000, outputTokens: 3_000,
        costUsd: 0.10,
        summary: "Two checks red", failure: "npm test exited 1",
        manifest: {
          node: "verify", attempt: 1, status: "failed", summary: "Two checks red in the verify suite.",
          artifacts: ["artifacts/lane-e2e/verify/1/report.md"],
          checks: [
            { cmd: "npm test -- src/store.test.ts", exit: 1, ref: "artifacts/lane-e2e/verify/1/checks/npm-test.log" },
            { cmd: "npm run typecheck", exit: 0 },
          ],
          findings: [{ severity: "blocking", title: "Retry test fails after the store swap", files: ["src/store.ts"] }],
          escalations: [], followups: [], memory_notes: ["Reader order changed with the store swap."],
        },
      },
      {
        id: "run-verify-2", laneId: LANE_ID, stageId: "verify", skill: "factory-verify", role: "Verifier", route: "verifier",
        attempt: 2, status: "waiting_decision", startedAt: ago(11), decisionId: "decision-e2e",
        tokens: 24_000, inputTokens: 1_500, cacheReadTokens: 21_500, outputTokens: 1_000, costUsd: 0.03,
      },
    ],
    loopEvents: [
      { id: "loop-verify-1", laneId: LANE_ID, fromStageId: "verify", toStageId: "implement", reason: "Retry test red after the store swap", attempt: 2, createdAt: ago(13) },
      { id: "loop-verify-2", laneId: LANE_ID, fromStageId: "verify", toStageId: "implement", reason: "Reader order changed in the store rewrite", attempt: 2, createdAt: ago(12) },
    ],
    loopCounts: { "verify->implement": 2 },
    verdicts: [
      { id: "verdict-plan", stageId: "plan", decision: "advance", reason: "Plan names the store rewrite and the verify log.", at: ago(22) },
      { id: "verdict-impl", stageId: "implement", decision: "advance", reason: "Store rewrite matches the plan.", at: ago(16) },
      { id: "verdict-verify", stageId: "verify", decision: "loop_back", reason: "Two checks red: the retry test and the reader swap.", at: ago(11) },
    ],
    stageVisits: { plan: 1, implement: 1, verify: 3 },
    stageTimeMs: { plan: 12_000, implement: 60_000, verify: 96_000 },
    transitions: [
      { id: "t-plan-impl", from: "plan", to: "implement", label: "advance", count: 1, lastDetail: "Wrote the spec", lastAt: ago(22) },
      { id: "t-waiting-plan", from: "waiting", to: "plan", label: "resume", count: 1 },
      { id: "t-verify-impl", from: "verify", to: "implement", label: "loop-back", count: 2, lastDetail: "The store rewrite", lastAt: ago(12) },
      { id: "t-verify-verify", from: "verify", to: "verify", label: "retry", count: 1, lastDetail: "Budget spent; retried from the card", lastAt: ago(12) },
      { id: "t-impl-verify", from: "implement", to: "verify", label: "advance", count: 3, lastDetail: "Rewrote the store", lastAt: ago(11) },
    ],
    waitingDecisionId: "decision-e2e",
    leaderSessionId: "leader-e2e",
    worker: "local",
    workerPool: "default",
    worktree: { path: "/tmp/factory-worktree", branch: "factory/ship-the-inbox", repository: "/tmp/factory-repo" },
    costUsd: 0.42,
    leaderCostUsd: 0.08,
    subagentCostUsd: 0.34,
    // 12,000 leader tokens (1,000 fresh input, 10,000 cache reads, 500 cache writes, 500 output) plus 213,000 across
    // the attributed runs (18,000 + 101,000 + 70,000 + 24,000).
    totalTokens: 225_000,
    totalInputTokens: 13_500,
    totalOutputTokens: 7_500,
    totalCacheReadTokens: 200_500,
    totalCacheWriteTokens: 3_500,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

/** The lane as `GET /__hui/factory/lanes` and `/state` list it. */
export function factoryLaneSummary(overrides: Partial<FactoryLaneSummary> = {}): FactoryLaneSummary {
  const lane = factoryLane();
  return {
    id: lane.id,
    title: lane.title,
    group: lane.group,
    repoDir: lane.repoDir,
    cwd: lane.cwd,
    pipelineName: lane.pipeline.name,
    status: lane.status,
    stageCount: lane.pipeline.stages.length,
    loopCount: 2,
    stageVisits: lane.stageVisits,
    stageTimeMs: lane.stageTimeMs,
    transitions: lane.transitions,
    ...(lane.currentStageId ? { currentStageId: lane.currentStageId } : {}),
    worker: lane.worker,
    workerPool: lane.workerPool,
    worktree: lane.worktree,
    waitingDecisionId: lane.waitingDecisionId,
    leaderSessionId: lane.leaderSessionId,
    ...(lane.costUsd !== undefined ? { costUsd: lane.costUsd } : {}),
    ...(lane.leaderCostUsd !== undefined ? { leaderCostUsd: lane.leaderCostUsd } : {}),
    ...(lane.subagentCostUsd !== undefined ? { subagentCostUsd: lane.subagentCostUsd } : {}),
    ...(lane.totalTokens !== undefined ? { totalTokens: lane.totalTokens } : {}),
    ...(lane.totalInputTokens !== undefined ? { totalInputTokens: lane.totalInputTokens } : {}),
    ...(lane.totalOutputTokens !== undefined ? { totalOutputTokens: lane.totalOutputTokens } : {}),
    ...(lane.totalCacheReadTokens !== undefined ? { totalCacheReadTokens: lane.totalCacheReadTokens } : {}),
    ...(lane.totalCacheWriteTokens !== undefined ? { totalCacheWriteTokens: lane.totalCacheWriteTokens } : {}),
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

/** The finished lane: completed, nothing in hand, no card waiting on the operator and no checkout left on disk; its
 * stamp is fresher than the waiting lane's, so the Finished list draws it first. */
export function factoryFinishedLane(overrides: Partial<FactoryLane> = {}): FactoryLane {
  return factoryLane({
    id: FINISHED_LANE_ID,
    title: "Close the old reader",
    status: "completed",
    currentStageId: undefined,
    waitingDecisionId: undefined,
    worktree: undefined,
    pausedAt: undefined,
    closedAt: undefined,
    costUsd: 1.84,
    leaderCostUsd: 0.64,
    subagentCostUsd: 1.2,
    totalTokens: 620_000,
    totalInputTokens: 60_000,
    totalOutputTokens: 40_000,
    totalCacheReadTokens: 500_000,
    totalCacheWriteTokens: 20_000,
    leaderSessionId: "leader-e2e-finished",
    stageRuns: [
      { id: "run-finished-plan", laneId: FINISHED_LANE_ID, stageId: "plan", skill: "factory-plan", attempt: 1, status: "passed", startedAt: ago(40), endedAt: ago(38), durationMs: 120_000, summary: "Planned the reader swap" },
      { id: "run-finished-implement", laneId: FINISHED_LANE_ID, stageId: "implement", skill: "factory-implement", attempt: 1, status: "passed", startedAt: ago(38), endedAt: ago(30), durationMs: 480_000, summary: "Removed the old reader" },
      { id: "run-finished-verify", laneId: FINISHED_LANE_ID, stageId: "verify", skill: "factory-verify", attempt: 1, status: "passed", startedAt: ago(30), endedAt: ago(24), durationMs: 360_000, summary: "Every check green" },
    ],
    stageVisits: { plan: 1, implement: 1, verify: 1 },
    loopEvents: [],
    loopCounts: {},
    verdicts: [],
    transitions: [{ id: "t-finished-verify", from: "implement", to: "verify", label: "advance", count: 1 }],
    createdAt: ago(42),
    updatedAt: ago(5),
    ...overrides,
  });
}

/** The finished lane as `GET /__hui/factory/state` lists it. */
export function factoryFinishedLaneSummary(overrides: Partial<FactoryLaneSummary> = {}): FactoryLaneSummary {
  const lane = factoryFinishedLane();
  return {
    id: lane.id,
    title: lane.title,
    group: lane.group,
    repoDir: lane.repoDir,
    cwd: lane.cwd,
    pipelineName: lane.pipeline.name,
    status: lane.status,
    stageCount: lane.pipeline.stages.length,
    loopCount: 0,
    stageVisits: lane.stageVisits,
    stageTimeMs: lane.stageTimeMs,
    transitions: lane.transitions,
    worker: lane.worker,
    workerPool: lane.workerPool,
    leaderSessionId: lane.leaderSessionId,
    ...(lane.costUsd !== undefined ? { costUsd: lane.costUsd } : {}),
    ...(lane.leaderCostUsd !== undefined ? { leaderCostUsd: lane.leaderCostUsd } : {}),
    ...(lane.subagentCostUsd !== undefined ? { subagentCostUsd: lane.subagentCostUsd } : {}),
    ...(lane.totalTokens !== undefined ? { totalTokens: lane.totalTokens } : {}),
    createdAt: lane.createdAt,
    updatedAt: lane.updatedAt,
    ...(lane.closedAt !== undefined ? { closedAt: lane.closedAt } : {}),
    ...overrides,
  };
}

/** The queued lane past its worker's cap: no worker, checkout, stage run or leader conversation yet. */
export function factoryQueuedLane(overrides: Partial<FactoryLane> = {}): FactoryLane {
  return factoryLane({
    id: QUEUED_LANE_ID,
    title: "Wait for the worker",
    status: "queued",
    currentStageId: undefined,
    stageRuns: [],
    loopEvents: [],
    loopCounts: {},
    verdicts: [],
    stageVisits: {},
    stageTimeMs: {},
    transitions: [],
    waitingDecisionId: undefined,
    leaderSessionId: undefined,
    worker: undefined,
    workerPool: "default",
    worktree: undefined,
    launch: { worktree: true },
    createdAt: ago(2),
    updatedAt: ago(2),
    ...overrides,
  });
}

/** The queued lane as `GET /__hui/factory/state` lists it: no timeline, worker or checkout yet. */
export function factoryQueuedLaneSummary(overrides: Partial<FactoryLaneSummary> = {}): FactoryLaneSummary {
  const lane = factoryQueuedLane();
  return {
    id: lane.id,
    title: lane.title,
    group: lane.group,
    repoDir: lane.repoDir,
    cwd: lane.cwd,
    pipelineName: lane.pipeline.name,
    status: "queued",
    stageCount: lane.pipeline.stages.length,
    loopCount: 0,
    stageVisits: {},
    stageTimeMs: {},
    transitions: [],
    timeline: [],
    workerPool: "default",
    createdAt: lane.createdAt,
    updatedAt: lane.updatedAt,
    ...overrides,
  };
}

/** The open card in the Decision Inbox: a strict three-part brief, a two-question questionnaire and option-bound proof. */
export function factoryDecision(overrides: Partial<FactoryDecision> = {}): FactoryDecision {
  return {
    id: "decision-e2e",
    laneId: LANE_ID,
    stageId: "verify",
    loop: 2,
    kind: "escalation",
    priority: 10,
    header: { project: "E2E Factory", lane: "Ship the inbox", stage: "verify", loop: 2 },
    impact: {
      headline: "Both candidates pass, and B keeps the old reader one release longer.",
      detail: "A cuts over in one step; B leaves a compatibility read path for the release after this one.",
    },
    whatChanged: "Added the new inbox reader behind the candidate switch and wired both routes through the store.",
    whyBlocked: "Both candidates pass the suite; which one ships changes how long the old reader stays readable.",
    recommendation: "Take B: the old reader costs one release and one test.",
    preview: "Shared proof: the full suite passes for both candidates.",
    previewImage: SCREENSHOT_SVG,
    questions: [
      {
        header: "Candidate",
        question: "Which candidate should ship?",
        multiSelect: false,
        input: "options",
        options: [
          {
            label: "Candidate B",
            description: "Keeps both readers",
            previewHtml: "<p>Candidate B keeps the old reader for one release.</p>",
          },
          {
            label: "Candidate A",
            description: "Cuts over at once",
            previewMermaid: "flowchart LR\n  Old[Old reader] --> New[New reader]",
          },
        ],
      },
      {
        header: "Proof",
        question: "Which proof should the leader attach?",
        multiSelect: false,
        input: "options",
        options: [
          { label: "Screenshot", description: "The inbox after the merge.", previewImage: SCREENSHOT_SVG },
          { label: "Video", description: "A short walkthrough clip.", previewVideo: "data:video/mp4;base64,AAAA" },
          { label: "Markdown note", description: "A short written proof.", preview: "**Proof note:** both suites are green." },
        ],
      },
      {
        header: "Steer",
        question: "Anything to steer the leader by?",
        multiSelect: false,
        input: "text",
        options: [],
        placeholder: "Optional note for the leader…",
      },
    ],
    options: [
      {
        id: "b", label: "Candidate B", description: "Keeps both readers", consequence: "One release of extra code", recommended: true,
        previewHtml: "<p>Candidate B keeps the old reader</p>", metrics: { "p95 ms": 41, "bundle kB": 218 }, diffSize: "+180 -60", openRisk: "Low",
      },
      {
        id: "a", label: "Candidate A", description: "Cuts over at once", consequence: "One-way door", recommended: false,
        previewMermaid: "flowchart LR\n  Old[Old reader] --> New[New reader]", metrics: { "p95 ms": 39, "bundle kB": 196 }, diffSize: "+320 -210", openRisk: "High",
      },
    ],
    freeText: true,
    status: "open",
    createdAt: AT,
    ...overrides,
  };
}

/** The follow-up the lane raised. */
export function factoryFollowup(overrides: Partial<FactoryFollowup> = {}): FactoryFollowup {
  return {
    id: "followup-e2e",
    laneId: LANE_ID,
    group: "E2E Factory",
    title: "Drop the legacy reader",
    problem: "The old reader is unreachable after this lane.",
    severity: "nit",
    files: ["src/store.ts"],
    promoted: false,
    status: "open",
    createdAt: AT,
    ...overrides,
  };
}

/** The id of the second seeded follow-up, the one the dismissal test settles: the Control Room's card walks the older
 * one second, so the first follow-up every other Factory test starts from stays open and untouched. */
export const SECOND_FOLLOWUP_ID = "followup-e2e-dismiss";

/** The lane's second follow-up, older than `factoryFollowup` so it is the card's second slot. */
export function factorySecondFollowup(overrides: Partial<FactoryFollowup> = {}): FactoryFollowup {
  return factoryFollowup({
    id: SECOND_FOLLOWUP_ID,
    title: "Tighten error retry",
    problem: "Retries run too eagerly.",
    severity: "suggestion",
    files: ["src/retry.ts"],
    createdAt: ago(45),
    ...overrides,
  });
}

/** The lane's artifacts: a pull request, a screenshot the gateway staged, a Markdown verify report and a diff. */
export function factoryArtifacts(): FactoryArtifact[] {
  return [
    { id: "art-pr", laneId: LANE_ID, stageId: "pr", kind: "pr", label: "Pull request", href: "https://github.com/owner/repo/pull/42", createdAt: AT },
    { id: "art-screenshot", laneId: LANE_ID, stageId: "verify", kind: "screenshot", label: "Inbox after merge", path: "/tmp/factory-worktree/inbox.png", href: SCREENSHOT_SVG, createdAt: AT },
    { id: "art-report", laneId: LANE_ID, stageId: "verify", kind: "test-report", label: "Verify report", path: "/tmp/factory-worktree/report.md", content: VERIFY_REPORT, createdAt: AT },
    { id: "art-diff", laneId: LANE_ID, stageId: "implement", kind: "diff", label: "Store rewrite", path: "/tmp/factory-worktree/store.diff", content: STORE_DIFF, createdAt: AT },
  ];
}

/** One stored pending draft in `factory.json`, as `factory_dispatch` writes it and `GET /__hui/factory/drafts/:id`
 * returns it. */
export function factoryDraft(overrides: Partial<FactoryDraft> = {}): FactoryDraft {
  return {
    id: DRAFT_LAUNCH_ID,
    title: "Harden the webhook retry loop",
    spec: DRAFT_LAUNCH_SPEC,
    group: "E2E Factory",
    pipeline: "default-sdlc",
    pool: "heavy",
    status: "pending",
    sourceSessionId: "sess-e2e-launch",
    createdAt: ago(10),
    updatedAt: ago(10),
    ...overrides,
  };
}

/** One pending draft as `GET /__hui/factory/state` lists it: clipped preview and no full spec. */
export function factoryDraftSummary(overrides: Partial<FactoryDraftSummary> = {}): FactoryDraftSummary {
  const draft = factoryDraft();
  return {
    id: draft.id,
    title: draft.title,
    preview: collapseDraftPreview(draft.spec),
    group: draft.group,
    ...(draft.pipeline !== undefined ? { pipeline: draft.pipeline } : {}),
    ...(draft.pool !== undefined ? { pool: draft.pool } : {}),
    ...(draft.sourceSessionId !== undefined ? { sourceSessionId: draft.sourceSessionId } : {}),
    createdAt: draft.createdAt,
    ...overrides,
  };
}

/** The two pending drafts seeded in `factory.json`: distinct ids, titles, groups, pipelines, pools and source sessions,
 * with the launch draft's spec long enough to prove preview clipping. */
export function factorySeedDrafts(): FactoryDraft[] {
  return [
    factoryDraft(),
    factoryDraft({
      id: DRAFT_DISMISS_ID,
      title: "Drop unused queue metrics",
      spec: "# Drop unused queue metrics\n\nRemove the legacy queue-depth counters that no dashboard reads.",
      group: "default",
      pipeline: "quick-fix",
      pool: "default",
      sourceSessionId: "sess-e2e-dismiss",
      createdAt: ago(15),
      updatedAt: ago(15),
    }),
  ];
}

/** The whole factory as `GET /__hui/factory/state` answers it. */
export function factoryState(overrides: Partial<FactoryStateResponse> = {}): FactoryStateResponse {
  return {
    revision: 7,
    lanes: [factoryLaneSummary(), factoryFinishedLaneSummary()],
    decisions: [factoryDecision()],
    followups: [factoryFollowup(), factorySecondFollowup()],
    drafts: [],
    counts: { lanes: 2, running: 0, waitingDecision: 1, paused: 0, openDecisions: 1, completed: 1, failed: 0, closed: 0 },
    ...overrides,
  };
}

/** The crew the sidebar lists: one leader row, one subagent with a context bar and a project memory badge. */
export function factoryCrew(): FactoryCrewResponse {
  return {
    lanes: [{
      id: LANE_ID,
      title: "Ship the inbox",
      group: "E2E Factory",
      status: "waiting_decision",
      leader: {
        id: "leader-e2e", laneId: LANE_ID, title: "Ship the inbox", group: "E2E Factory", status: "waiting_decision",
        stage: "verify", visits: 3, timeMs: 168_000, memory: { repo: "e2e-factory", bytes: 2_400, updatedAt: AT },
      },
      subagents: [{
        id: "run-verify", laneId: LANE_ID, stage: "verify", role: "factory-verify", attempt: 2, visits: 2,
        route: "verifier", model: "fixture", status: "waiting_decision",
        context: { used: 42_000, window: 200_000 }, brief: "Run the suite and report every red check", returned: "Two checks red",
      }],
      memory: { repo: "e2e-factory", bytes: 2_400, updatedAt: AT },
    }],
    counts: { lanes: 1, subagents: 1, running: 0 },
  };
}
