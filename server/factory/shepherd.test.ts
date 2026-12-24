/** The shepherd glue against fakes: the detached watcher ensured once per pull request and re-armed when dead, the
 * generated `/bin/sh` wait run for real under `/bin/sh` with a stub `gh`, and the merged cleanup that removes a
 * checkout only when the guard approves it. */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "vitest";

import { WATCHER_LIMITS } from "../agent-tools/watchers.ts";
import type { Watcher, WatcherState } from "../api/watchers.ts";
import {
  CLOSE_GUARD_HEADLINE,
  MERGED_CLEANUP_HEADLINE,
  SHEPHERD_BODY_MARKER_PREFIX,
  SHEPHERD_CHANGE_EXIT,
  SHEPHERD_POLL_SECONDS,
  SHEPHERD_PURPOSE_PREFIX,
  SHEPHERD_UNREADABLE_LIMIT,
  ShepherdInputError,
  dismissShepherdWatcher,
  ensureShepherdWatcher,
  isCurrentShepherdCommand,
  isPullRequestUrl,
  isShepherdWatcher,
  laneWithPullRequest,
  mergedCleanupCard,
  mergedCleanupDecision,
  onPullRequestClosed,
  onPullRequestMerged,
  pullRequestLabel,
  rearmShepherdWatcherAfterChange,
  shepherdAttentionOutcome,
  shepherdBodyMarker,
  shepherdCommand,
  shepherdSettleOutcome,
  shepherdWatcherOn,
  withdrawStalePullRequestCards,
  worktreeRiskOf,
} from "./shepherd.ts";
import type { ShepherdMergedInput, ShepherdWatcherPort } from "./shepherd.ts";
import { FACTORY_STATE_VERSION, FactoryNotFoundError } from "./state-machine.ts";
import type {
  FactoryDecision,
  FactoryLane,
  FactoryLaneWorktree,
  FactoryState,
  RaiseDecisionInput,
  RecordArtifactInput,
  SupersedePullRequestCardsInput,
} from "./state-machine.ts";
import type { FactoryLaneCloseResult } from "./engine.ts";
import type { FactoryLaneWorktreeInspection, FactoryWorktreeRisk } from "./worktrees.ts";

const NOW = new Date("2026-03-01T12:00:00.000Z");
const PR_URL = "https://github.com/acme/hui/pull/42";
const OTHER_PR_URL = "https://github.com/acme/hui/pull/43";

function watcher(overrides: Partial<Watcher> = {}): Watcher {
  return {
    id: "w1",
    purpose: `${SHEPHERD_PURPOSE_PREFIX} acme/hui#42 (lane lane-1)`,
    target: PR_URL,
    outcome: "Says whether the pull request merged or closed.",
    command: shepherdCommand(PR_URL),
    logPath: "/tmp/w1.log",
    state: "running",
    pid: 100,
    startedAt: NOW.toISOString(),
    lastLine: "",
    keepRunning: true,
    ...overrides,
  };
}

function watcherPort(options: { existing?: Watcher[]; restartError?: Error; startError?: Error; stopError?: Error; removeError?: Error } = {}) {
  const listed: Watcher[] = options.existing ?? [];
  const starts: Array<{ sessionId: string; params: Record<string, unknown>; cwd?: string }> = [];
  const restarts: Array<{ sessionId: string; id: string }> = [];
  const stops: Array<{ sessionId: string; id: string }> = [];
  const removes: Array<{ sessionId: string; id: string }> = [];
  const events: string[] = [];
  const port: ShepherdWatcherPort = {
    list: async () => listed,
    start: async (sessionId, params, cwd) => {
      events.push(`start:${String(params["target"])}`);
      starts.push({ sessionId, params, ...(cwd !== undefined ? { cwd } : {}) });
      if (options.startError) throw options.startError;
      return watcher({ id: "started", state: "running", command: String(params["command"] ?? shepherdCommand(PR_URL)), ...(typeof params["target"] === "string" ? { target: params["target"] } : {}) });
    },
    restart: async (sessionId, id) => {
      events.push(`restart:${id}`);
      restarts.push({ sessionId, id });
      if (options.restartError) throw options.restartError;
      return watcher({ id, state: "running" });
    },
    stop: async (sessionId, id) => {
      events.push(`stop:${id}`);
      stops.push({ sessionId, id });
      if (options.stopError) throw options.stopError;
      return watcher({ id, state: "stopped" });
    },
    remove: async (sessionId, id) => {
      events.push(`remove:${id}`);
      removes.push({ sessionId, id });
      if (options.removeError) throw options.removeError;
    },
  };
  return { port, starts, restarts, stops, removes, events };
}

function pipeline() {
  return { name: "default-sdlc", worktree: true, stages: [{ id: "pr", skill: "factory-pr", maxRetries: 1 }, { id: "shepherd", skill: "factory-shepherd", maxRetries: 1 }] };
}

function laneWith(overrides: Partial<FactoryLane> = {}): FactoryLane {
  return {
    id: "lane-1",
    title: "Fix the login form",
    prompt: "Fix the login form.",
    group: "default",
    repoDir: "/tmp/repo",
    cwd: "/tmp/worktrees/lane-1",
    pipeline: pipeline(),
    status: "running",
    currentStageId: "shepherd",
    stageRuns: [{ id: "run-1", laneId: "lane-1", stageId: "pr", skill: "factory-pr", attempt: 1, status: "passed" }],
    loopEvents: [],
    loopCounts: {},
    verdicts: [],
    stageVisits: {},
    stageTimeMs: {},
    transitions: [],
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    worktree: { path: "/tmp/worktrees/lane-1", branch: "factory/fix-the-login-form", repository: "/tmp/repo" },
    ...overrides,
  };
}

function stateWith(lanes: FactoryLane[]): FactoryState {
  return {
    version: FACTORY_STATE_VERSION,
    revision: 1,
    lanes,
    decisions: [],
    artifacts: [],
    followups: [],
    drafts: [],
    groupBindings: {},
  };
}

const cleanInspection = (worktree: FactoryLaneWorktree, overrides: Partial<FactoryLaneWorktreeInspection> = {}): FactoryLaneWorktreeInspection => ({
  path: worktree.path,
  branch: worktree.branch,
  repository: worktree.repository,
  dirty: false,
  changedFiles: [],
  unpushedCommits: 0,
  risks: [] as FactoryWorktreeRisk[],
  ...overrides,
});

function mergedHarness(options: {
  lane?: FactoryLane;
  inspection?: (worktree: FactoryLaneWorktree) => FactoryLaneWorktreeInspection;
  closeResult?: (lane: FactoryLane) => FactoryLaneCloseResult;
  raiseError?: Error;
  sessionsArchived?: boolean;
} = {}) {
  const lane = options.lane ?? laneWith();
  const closes: Array<{ laneId: string; options?: { force?: boolean } }> = [];
  const inspects: Array<{ repository: string; path: string; branch: string }> = [];
  const cards: RaiseDecisionInput[] = [];
  let closeResult = options.closeResult;
  const harness = {
    lane,
    closes,
    inspects,
    cards,
    setCloseResult(fn: ((lane: FactoryLane) => FactoryLaneCloseResult) | undefined): void {
      closeResult = fn;
    },
    deps: {
      laneId: lane.id,
      store: { read: async () => stateWith([lane]) },
      close: async (laneId: string, closeOptions?: { force?: boolean }) => {
        closes.push({ laneId, ...(closeOptions !== undefined ? { options: closeOptions } : {}) });
        if (closeResult) return closeResult(lane);
        return {
          kind: "closed" as const,
          lane: { ...lane, status: "closed" as const },
          ...(lane.worktree !== undefined ? {
            cleanup: {
              removed: true,
              risks: [] as FactoryWorktreeRisk[],
              inspection: cleanInspection(lane.worktree),
            },
          } : {}),
        };
      },
      cleanup: {
        inspect: async (input: { repository: string; path: string; branch: string }) => {
          inspects.push(input);
          return (options.inspection ?? ((worktree) => cleanInspection(worktree)))(lane.worktree!);
        },
      },
      raise: async (input: RaiseDecisionInput) => {
        cards.push(input);
        if (options.raiseError) throw options.raiseError;
        return { id: "decision-1", laneId: lane.id } as never;
      },
      ...(options.sessionsArchived !== undefined ? { sessionsArchived: async () => options.sessionsArchived! } : {}),
      now: () => NOW,
    },
  };
  return harness;
}

test("the generated command polls the pull request state, checks, reviews, comments and mergeability", () => {
  const command = shepherdCommand(PR_URL);
  assert.ok(
    command.includes(`gh pr view 'https://github.com/acme/hui/pull/42' --json state,mergeable,mergeStateStatus,statusCheckRollup,reviews,comments -q`),
    "it asks gh for the pull request state, mergeability, checks, reviews and comments, without the author",
  );
  assert.equal(command.includes("--json state,mergeable,mergeStateStatus,author,"), false, "the author login is not requested in the state line");
  assert.ok(command.includes(`gh api 'repos/acme/hui/pulls/42/comments?per_page=100' --paginate --jq`), "it asks gh for every inline review comment across pages");
  assert.equal(command.includes("--json state -q .state"), false, "the old state-only query is gone");
  assert.equal(command.includes("lg="), false, "the watcher no longer reads the pull request author's login into $lg");
  assert.equal(command.includes('= "$lg"'), false, "no row is filtered by an own-login comparison");
  assert.ok(
    command.includes(`S|\\(.state // "")|\\(.mergeable // "")|\\(.mergeStateStatus // "")`),
    "the S row carries state, mergeability and merge status only",
  );
  assert.equal(
    command.includes(`|\\(.mergeStateStatus // "")|\\(.author.login // "")`),
    false,
    "the S row carries no author field",
  );
  assert.equal(
    occurrences(command, `contains("${SHEPHERD_BODY_MARKER_PREFIX}")`),
    3,
    "reviews, issue comments and inline comments each test the full raw body for the lane marker",
  );
  const reviewsStart = command.indexOf("(.reviews[]? |");
  const commentsStart = command.indexOf("(.comments[]? |");
  const viewEnd = command.indexOf("] | .[]", commentsStart);
  assert.ok(reviewsStart >= 0 && commentsStart > reviewsStart && viewEnd > commentsStart);
  const reviewsJq = command.slice(reviewsStart, commentsStart);
  const commentsJq = command.slice(commentsStart, viewEnd);
  assert.ok(reviewsJq.includes(SHEPHERD_BODY_MARKER_PREFIX), "the review jq tests the marker");
  assert.ok(reviewsJq.indexOf(SHEPHERD_BODY_MARKER_PREFIX) < reviewsJq.indexOf(".[0:160]"), "the review marker test runs on the full body before truncation");
  assert.ok(commentsJq.includes(SHEPHERD_BODY_MARKER_PREFIX), "the issue-comment jq tests the marker");
  assert.ok(commentsJq.indexOf(SHEPHERD_BODY_MARKER_PREFIX) < commentsJq.indexOf(".[0:160]"), "the comment marker test runs on the full body before truncation");
  const inlineStart = command.indexOf("--paginate --jq '");
  const inlineEnd = command.indexOf("' 2>/dev/null", inlineStart);
  const inlineJq = command.slice(inlineStart, inlineEnd);
  assert.ok(inlineJq.includes(SHEPHERD_BODY_MARKER_PREFIX), "the inline-comment jq tests the marker");
  assert.ok(inlineJq.indexOf(SHEPHERD_BODY_MARKER_PREFIX) < inlineJq.indexOf(".[0:160]"), "the inline marker test runs on the full body before truncation");
  assert.ok(
    reviewsJq.includes(`(.state // "") == "COMMENTED"`) && reviewsJq.includes(`gsub("[ \\r\\n\\t]+"; "") == ""`),
    "an empty or whitespace-only COMMENTED review wrapper is skipped, while APPROVED and CHANGES_REQUESTED reviews are not",
  );
  assert.match(command, /if \[ "\$st" = MERGED \]; then echo "merged: \$st"; exit 0; fi/u);
  assert.match(command, /if \[ "\$st" = CLOSED \]; then echo "closed without merging: \$st"; exit 1; fi/u);
  assert.match(command, new RegExp(`exit ${String(SHEPHERD_CHANGE_EXIT)}`, "u"));
  assert.equal(command.includes("exit 2"), false, "an answer gh cannot give never ends the watcher");
  assert.match(command, new RegExp(`-ge ${String(SHEPHERD_UNREADABLE_LIMIT)}`, "u"));
  assert.match(command, /still watching/u);
  assert.match(command, new RegExp(`^sleep ${String(SHEPHERD_POLL_SECONDS)}$`, "mu"));
  assert.ok(command.length <= WATCHER_LIMITS.command, "a watcher accepts the command");
  assert.equal(pullRequestLabel(PR_URL), "acme/hui#42");
  assert.equal(pullRequestLabel("not a url"), "not a url");
});

function jqBinary(): string {
  const common = [
    "/run/current-system/sw/bin/jq",
    "/usr/bin/jq",
    "/usr/local/bin/jq",
    "/opt/homebrew/bin/jq",
  ];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (dir === "") continue;
    const candidate = join(dir, "jq");
    if (existsSync(candidate)) return candidate;
  }
  for (const candidate of common) if (existsSync(candidate)) return candidate;
  if (existsSync("/nix/store")) {
    for (const entry of readdirSync("/nix/store")) {
      if (!/-jq[^/]*$/u.test(entry)) continue;
      const candidate = join("/nix/store", entry, "bin", "jq");
      if (existsSync(candidate)) return candidate;
    }
  }
  assert.fail("no jq binary found in PATH, the common system paths or /nix/store; the shepherd jq filter test needs jq (CI has jq)");
}

function jqExpressionArg(command: string, marker: string, what: string): string {
  const start = command.indexOf(marker);
  assert.ok(start >= 0, `the command carries ${what}`);
  const from = start + marker.length;
  const end = command.indexOf("' 2>/dev/null", from);
  assert.ok(end > from, `${what} ends before the stderr redirect`);
  return command.slice(from, end).replaceAll("'\\''", "'");
}

function runJq(jq: string, expression: string, input: unknown, what: string): string[] {
  const result = spawnSync(jq, ["-r", "-c", expression], { input: JSON.stringify(input), encoding: "utf8" });
  assert.equal(result.error, undefined, `${what}: jq could not run: ${String(result.error)}`);
  assert.equal(result.status, 0, `${what}: jq refused the filter: ${result.stderr}`);
  return result.stdout.split("\n").filter((line) => line !== "");
}

test("the generated jq filters accept raw gh JSON, skip marked and wrapper rows, and clip long bodies at 160", () => {
  const jq = jqBinary();
  const command = shepherdCommand(PR_URL);
  const viewExpression = jqExpressionArg(command, " -q '", "the view jq expression");
  const inlineExpression = jqExpressionArg(command, "--paginate --jq '", "the inline-comments jq expression");
  const markedLong = "m".repeat(220) + " <!-- hui-factory-lane: lane-1 -->";
  const longBody = "unmarked " + "a".repeat(220);
  const viewInput = {
    state: "OPEN",
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    author: { login: "afk" },
    statusCheckRollup: [
      { name: "ci", status: "COMPLETED", conclusion: "FAILURE" },
      { name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
    ],
    reviews: [
      { id: "r-unmarked", author: { login: "afk" }, state: "COMMENTED", body: "own review" },
      { id: "r-marked", author: { login: "reviewer" }, state: "COMMENTED", body: markedLong },
      { id: "r-wrapper", author: { login: "afk" }, state: "COMMENTED", body: " \n\t " },
      { id: "r-null-wrapper", author: { login: "afk" }, state: "COMMENTED", body: null },
      { id: "r-approved", author: { login: "afk" }, state: "APPROVED", body: "" },
      { id: "r-changes", author: { login: "reviewer" }, state: "CHANGES_REQUESTED", body: "" },
      { id: "r-long", author: { login: "afk" }, state: "COMMENTED", body: longBody },
    ],
    comments: [
      { id: "m-marked", author: { login: "afk" }, body: markedLong },
      { id: "m-unmarked", author: { login: "afk" }, body: "own comment" },
    ],
  };
  const viewLines = runJq(jq, viewExpression, viewInput, "view filter");
  assert.ok(viewLines.includes("S|OPEN|MERGEABLE|CLEAN"), "the state row is printed");
  assert.ok(viewLines.includes("C|ci|FAILURE"), "the failing check is printed");
  assert.equal(viewLines.some((line) => line.startsWith("C|lint|")), false, "the passing check is omitted");
  const reviewRows = viewLines.flatMap((line) => {
    const match = /^R\|([^|]*)\|([^|]*)\|([^|]*)\|(.*)$/u.exec(line);
    return match === null ? [] : [{ id: match[1]!, author: match[2]!, state: match[3]!, body: match[4]! }];
  });
  assert.deepEqual(
    reviewRows.map((review) => review.id),
    ["r-unmarked", "r-approved", "r-changes", "r-long"],
    "unmarked, empty-body APPROVED, CHANGES_REQUESTED and long reviews are kept; marked and wrapper reviews are dropped",
  );
  const longReview = reviewRows.find((review) => review.id === "r-long");
  assert.ok(longReview, "the long unmarked review is kept");
  assert.equal(longReview.body.length, 160, "the long review body is clipped to 160 characters");
  assert.ok(longReview.body.startsWith("unmarked "), "the clipped review body keeps its prefix");
  const commentRows = viewLines.flatMap((line) => {
    const match = /^M\|([^|]*)\|([^|]*)\|(.*)$/u.exec(line);
    return match === null ? [] : [{ id: match[1]!, author: match[2]!, body: match[3]! }];
  });
  assert.deepEqual(commentRows.map((comment) => comment.id), ["m-unmarked"], "the marked issue comment is dropped");
  assert.equal(commentRows[0]!.body, "own comment");
  assert.equal(viewLines.some((line) => line.includes("hui-factory-lane")), false, "no view output line carries the marker");

  const inlineInput = [
    { id: "i-marked", user: { login: "afk" }, body: markedLong },
    { id: "i-unmarked", user: { login: "afk" }, body: "own inline" },
    { id: "i-long", user: { login: "afk" }, body: longBody },
  ];
  const inlineLines = runJq(jq, inlineExpression, inlineInput, "inline-comments filter");
  assert.ok(inlineLines.includes("I|i-unmarked|afk|own inline"), "the unmarked inline comment is printed");
  const inlineRows = inlineLines.flatMap((line) => {
    const match = /^I\|([^|]*)\|([^|]*)\|(.*)$/u.exec(line);
    return match === null ? [] : [{ id: match[1]!, author: match[2]!, body: match[3]! }];
  });
  assert.deepEqual(inlineRows.map((row) => row.id), ["i-unmarked", "i-long"], "the marked inline comment is dropped");
  assert.equal(inlineRows[1]!.body.length, 160, "the long inline body is clipped to 160 characters");
  assert.ok(inlineRows[1]!.body.startsWith("unmarked "), "the clipped inline body keeps its prefix");
  assert.equal(inlineLines.some((line) => line.includes("i-marked") || line.includes("hui-factory-lane")), false, "no inline output line names the marked row or its marker");
});

test("the production shepherd command is a valid /bin/sh script that sleeps 60 seconds", () => {
  const command = shepherdCommand(PR_URL);
  assert.match(command, /^sleep 60$/mu, "the production command holds its own sleep, never a test");
  const syntax = spawnSync("/bin/sh", ["-n"], { input: command, encoding: "utf8" });
  assert.equal(syntax.status, 0, `/bin/sh -n refused the command: ${syntax.stderr}`);
  assert.match(command, /^seen=0$/mu, "the default command takes its first readable poll as the baseline");
  const reportInitial = shepherdCommand(PR_URL, { reportInitial: true });
  assert.match(reportInitial, /^seen=1$/mu, "reportInitial takes the first readable poll as a report, not a baseline");
  assert.equal(reportInitial.replace(/^seen=1$/mu, "seen=0"), command, "reportInitial changes only the initial seen flag");
  assert.equal(spawnSync("/bin/sh", ["-n"], { input: reportInitial, encoding: "utf8" }).status, 0);
  assert.match(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), /^sleep 0\.2$/mu, "a test runs the same command faster");
  assert.throws(() => shepherdCommand(PR_URL, { pollSeconds: 0 }), ShepherdInputError);
  assert.throws(() => shepherdCommand(PR_URL, { pollSeconds: Number.NaN }), ShepherdInputError);
  assert.throws(() => shepherdCommand(PR_URL, { reportInitial: "yes" as unknown as boolean }), ShepherdInputError);
});

/** Polls the state the command under test produces until it answers, failing at the deadline instead of waiting out
 *  the clock. */
async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>, what: string, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out after ${String(timeoutMs)} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** One scripted `gh` answer as the jq-filtered lines the command reads, or `fail` for an outage. */
type GhAnswer = string | "fail";

const stateLine = (state = "OPEN", mergeable = "MERGEABLE", mergeStateStatus = "CLEAN", login = "afk"): string =>
  `S|${state}|${mergeable}|${mergeStateStatus}|${login}`;
const prView = (lines: readonly string[] = [], options: { state?: string; mergeable?: string; mergeStateStatus?: string; login?: string } = {}): string =>
  [stateLine(options.state ?? "OPEN", options.mergeable ?? "MERGEABLE", options.mergeStateStatus ?? "CLEAN", options.login ?? "afk"), ...lines].join("\n");
const redCheck = (name: string, conclusion = "FAILURE"): string => `C|${name}|${conclusion}`;
const reviewLine = (id: string, author: string, state = "COMMENTED", body = ""): string => `R|${id}|${author}|${state}|${body}`;
const commentLine = (id: string, author: string, body = ""): string => `M|${id}|${author}|${body}`;
const inlineLine = (id: string, author: string, body = ""): string => `I|${id}|${author}|${body}`;

/** A stub of `gh pr view` and `gh api` on PATH: each call answers the scripted view/API output for its call number,
 *  `fail` exits 1 with no output, and a call past the end reads the default (an open, green pull request and no
 *  inline comments). No jq is needed: the stub answers what jq would have printed. */
async function ghStub(plan: {
  views?: readonly GhAnswer[];
  apis?: readonly GhAnswer[];
  viewDefault?: GhAnswer;
  apiDefault?: GhAnswer;
}) {
  const dir = await mkdtemp(join(tmpdir(), "hui-shepherd-gh-"));
  const bin = join(dir, "bin");
  await mkdir(bin, { recursive: true });
  const write = async (name: string, answer: GhAnswer) => {
    await writeFile(join(dir, name), answer);
  };
  for (let index = 0; index < (plan.views ?? []).length; index += 1) await write(`view.${index + 1}`, plan.views![index]!);
  for (let index = 0; index < (plan.apis ?? []).length; index += 1) await write(`api.${index + 1}`, plan.apis![index]!);
  await write("view.default", plan.viewDefault ?? prView());
  await write("api.default", plan.apiDefault ?? "");
  const script = [
    "#!/bin/sh",
    "case \"$1\" in",
    "pr) [ \"$2\" = view ] || exit 2; p='view'; cf='view.count';;",
    "api) p='api'; cf='api.count';;",
    "*) exit 2;;",
    "esac",
    `c=$(cat '${dir}/'\"$cf\" 2>/dev/null || echo 0)`,
    "c=$((c + 1))",
    `printf '%s\\n' \"$c\" > '${dir}/'\"$cf\"`,
    `f='${dir}/'\"$p.$c\"`,
    `[ -f \"$f\" ] || f='${dir}/'\"$p.default\"`,
    "if [ \"$(cat \"$f\" 2>/dev/null)\" = fail ]; then exit 1; fi",
    "cat \"$f\" 2>/dev/null",
    "exit 0",
    "",
  ].join("\n");
  await writeFile(join(bin, "gh"), script, { mode: 0o755 });
  const count = async (name: string): Promise<number> => Number((await readFile(join(dir, name), "utf8").catch(() => "0")).trim() || "0");
  return {
    env: { ...process.env, PATH: `${bin}:${process.env["PATH"] ?? ""}` },
    viewCalls: () => count("view.count"),
    apiCalls: () => count("api.count"),
    calls: async (): Promise<number> => (await count("view.count")) + (await count("api.count")),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

type ShellExit = { code: number | null; signal: NodeJS.Signals | null; output: string };

/** Runs one generated command under the real `/bin/sh`, the way the watcher runs the script it writes. */
function runInShell(command: string, env: NodeJS.ProcessEnv) {
  const child = spawn("/bin/sh", ["-c", command], { env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  let exit: ShellExit | undefined;
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding("utf8");
    stream?.on("data", (chunk: string) => {
      output += chunk;
    });
  }
  child.on("close", (code, signal) => {
    exit = { code: signal === null ? code : null, signal, output };
  });
  return {
    output: () => output,
    exit: () => exit,
    done: () => waitFor(() => exit, "the shepherd command to exit"),
    stop: () => {
      if (exit === undefined) child.kill();
    },
  };
}

test("the generated command under /bin/sh exits 0 and names the merge when gh reports MERGED", async () => {
  const stub = await ghStub({ views: [prView([], { state: "MERGED" })] });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), stub.env);
  try {
    const ended = await run.done();
    assert.equal(ended.code, 0);
    assert.match(ended.output, /merged: MERGED$/mu);
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("the generated command under /bin/sh exits 1 when gh reports CLOSED", async () => {
  const stub = await ghStub({ views: [prView([], { state: "CLOSED" })] });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), stub.env);
  try {
    const ended = await run.done();
    assert.equal(ended.code, 1);
    assert.match(ended.output, /closed without merging: CLOSED$/mu);
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("an unreadable gh never ends the shepherd command: it says so once and keeps watching until a merge", async () => {
  const stub = await ghStub({
    views: [...Array.from({ length: SHEPHERD_UNREADABLE_LIMIT + 2 }, () => "fail" as const), prView([], { state: "MERGED" })],
  });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), stub.env);
  try {
    await waitFor(
      async () => ((await stub.viewCalls()) > SHEPHERD_UNREADABLE_LIMIT ? true : undefined),
      `gh to be asked more than ${String(SHEPHERD_UNREADABLE_LIMIT)} times`,
    );
    assert.equal(run.exit(), undefined, "the command keeps watching after an outage");
    assert.equal(occurrences(run.output(), "could not read the pull request"), 1, "the outage is reported once, not once per poll");
    const ended = await run.done();
    assert.equal(ended.code, 0, "the command settles only when gh answers MERGED");
    assert.match(ended.output, new RegExp(`gh could not read the pull request after ${String(SHEPHERD_UNREADABLE_LIMIT)} tries; still watching`, "u"));
    assert.equal(occurrences(ended.output, "could not read the pull request"), 1);
    assert.match(ended.output, /merged: MERGED$/mu);
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("a second outage after a readable answer is reported once again, still without ending the command", async () => {
  const outage = Array.from({ length: SHEPHERD_UNREADABLE_LIMIT }, () => "fail" as const);
  const stub = await ghStub({ views: [...outage, prView(), ...outage, prView([], { state: "MERGED" })] });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), stub.env);
  try {
    const ended = await run.done();
    assert.equal(ended.code, 0);
    assert.equal(occurrences(ended.output, "could not read the pull request"), 2, "one line per outage, and a readable answer resets the count");
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("a readable answer that is neither MERGED nor CLOSED keeps watching and resets the unreadable count", async () => {
  const outage = Array.from({ length: SHEPHERD_UNREADABLE_LIMIT }, () => "fail" as const);
  const stub = await ghStub({ views: [...outage, prView(), ...outage.slice(1), prView([], { state: "MERGED" })] });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), stub.env);
  try {
    const ended = await run.done();
    assert.equal(ended.code, 0, "the command settles only when gh answers MERGED");
    assert.equal(ended.output.includes("closed without merging"), false, "a state it does not act on never ends the watcher");
    assert.equal(
      occurrences(ended.output, "could not read the pull request"),
      1,
      "only the first outage is reported: OPEN reset the count and the unreadable answers after it stay quiet",
    );
    assert.match(ended.output, /merged: MERGED$/mu);
    assert.ok((await stub.viewCalls()) > SHEPHERD_UNREADABLE_LIMIT + 1, "the command kept polling across the readable answer");
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("a newly red check wakes the command with exit 3 and names the check", async () => {
  const stub = await ghStub({ views: [prView(), prView([redCheck("ci", "FAILURE")])] });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), stub.env);
  try {
    const ended = await run.done();
    assert.equal(ended.code, SHEPHERD_CHANGE_EXIT);
    assert.match(ended.output.trim(), /^change: .*check.*red\/failing: ci \(FAILURE\)$/u);
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("an already-red check is the baseline and does not wake until a new check turns red", async () => {
  const stub = await ghStub({
    views: [
      prView([redCheck("ci")]),
      prView([redCheck("ci")]),
      prView([redCheck("ci"), redCheck("lint", "TIMED_OUT")]),
    ],
  });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), stub.env);
  try {
    const ended = await run.done();
    assert.equal(ended.code, SHEPHERD_CHANGE_EXIT);
    assert.equal(await stub.viewCalls(), 3, "the first two polls did not wake");
    assert.match(ended.output.trim(), /^change: .*check.*red\/failing: lint \(TIMED_OUT\)$/u);
    assert.equal(ended.output.includes("ci (FAILURE)"), false, "the already-red check is not reported again");
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("a new review wakes the command with its author and body", async () => {
  const stub = await ghStub({ views: [prView(), prView([reviewLine("r1", "bob", "APPROVED", "looks good")])] });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), stub.env);
  try {
    const ended = await run.done();
    assert.equal(ended.code, SHEPHERD_CHANGE_EXIT);
    assert.match(ended.output.trim(), /^change: .*review by bob \(APPROVED\): looks good$/u);
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("a new issue comment wakes the command with its author and body", async () => {
  const stub = await ghStub({ views: [prView(), prView([commentLine("m1", "bob", "please fix this")])] });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), stub.env);
  try {
    const ended = await run.done();
    assert.equal(ended.code, SHEPHERD_CHANGE_EXIT);
    assert.match(ended.output.trim(), /^change: .*comment by bob: please fix this$/u);
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("a new inline review comment from the API wakes the command with its author and body", async () => {
  const stub = await ghStub({ views: [prView(), prView()], apis: ["", inlineLine("i1", "bob", "inline body")] });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), stub.env);
  try {
    const ended = await run.done();
    assert.equal(ended.code, SHEPHERD_CHANGE_EXIT);
    assert.match(ended.output.trim(), /^change: .*inline review comment by bob: inline body$/u);
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("an unmarked review by the pull request's own author wakes the command with exit 3", async () => {
  const stub = await ghStub({ views: [prView(), prView([reviewLine("r1", "afk", "COMMENTED", "own review")])] });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), stub.env);
  try {
    const ended = await run.done();
    assert.equal(ended.code, SHEPHERD_CHANGE_EXIT);
    assert.match(ended.output.trim(), /^change: .*review by afk \(COMMENTED\): own review$/u);
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("an unmarked issue comment and inline review comment by the pull request's own author wake the command", async () => {
  const commentStub = await ghStub({ views: [prView(), prView([commentLine("m1", "afk", "own comment")])] });
  const commentRun = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), commentStub.env);
  try {
    const ended = await commentRun.done();
    assert.equal(ended.code, SHEPHERD_CHANGE_EXIT);
    assert.match(ended.output.trim(), /^change: .*comment by afk: own comment$/u);
  } finally {
    commentRun.stop();
    await commentStub.cleanup();
  }

  const inlineStub = await ghStub({ views: [prView(), prView()], apis: ["", inlineLine("i1", "afk", "own inline")] });
  const inlineRun = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), inlineStub.env);
  try {
    const ended = await inlineRun.done();
    assert.equal(ended.code, SHEPHERD_CHANGE_EXIT);
    assert.match(ended.output.trim(), /^change: .*inline review comment by afk: own inline$/u);
  } finally {
    inlineRun.stop();
    await inlineStub.cleanup();
  }
});

test("the marker helper returns the hidden lane marker the command filters on", () => {
  assert.equal(shepherdBodyMarker("lane-1"), "<!-- hui-factory-lane: lane-1 -->");
  assert.ok(shepherdBodyMarker("lane-1").startsWith(SHEPHERD_BODY_MARKER_PREFIX));
  assert.ok(shepherdBodyMarker("lane-1").endsWith(" -->"));
});

test("shepherdWatcherOn finds only the shepherd watcher watching the trimmed pull request URL", () => {
  const shepherd = watcher({ id: "w-shepherd", target: `  ${PR_URL}  ` });
  const other = watcher({ id: "w-other-pr", target: OTHER_PR_URL });
  const manual = watcher({ id: "w-manual", purpose: "Wait for #42 approval", target: PR_URL });
  assert.equal(shepherdWatcherOn([other, manual, shepherd], PR_URL)?.id, "w-shepherd");
  assert.equal(shepherdWatcherOn([other, manual], PR_URL), undefined);
  assert.equal(shepherdWatcherOn([], PR_URL), undefined);
});

test("a newly reported conflict with base wakes the command naming mergeability and merge state", async () => {
  const stub = await ghStub({
    views: [prView(), prView([], { mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" })],
  });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), stub.env);
  try {
    const ended = await run.done();
    assert.equal(ended.code, SHEPHERD_CHANGE_EXIT);
    assert.match(ended.output.trim(), /^change: .*conflict with base \(mergeable=CONFLICTING mergeStateStatus=DIRTY\)$/u);
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("a baseline conflict does not wake immediately and a resolved conflict that returns wakes once", async () => {
  const conflict = prView([], { mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" });
  const clean = prView();
  const stub = await ghStub({ views: [conflict, conflict, clean, conflict] });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), stub.env);
  try {
    const ended = await run.done();
    assert.equal(ended.code, SHEPHERD_CHANGE_EXIT);
    assert.equal(await stub.viewCalls(), 4, "the baseline conflict and its resolution did not wake; only the reappearance did");
    assert.match(ended.output.trim(), /^change: .*conflict with base/u);
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("by default an existing red check is the silent baseline and never wakes the command", async () => {
  const stub = await ghStub({ viewDefault: prView([redCheck("ci")]) });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), stub.env);
  try {
    await waitFor(async () => ((await stub.viewCalls()) >= 3 ? true : undefined), "the baseline command to poll three times", 10_000);
    assert.equal(run.exit(), undefined, "an already-red check alone never wakes the default command");
    assert.equal(run.output().includes("change:"), false);
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("reportInitial reports an already-red check, review, comment and conflict on its first readable poll", async () => {
  const stub = await ghStub({
    views: [prView(
      [redCheck("ci", "FAILURE"), reviewLine("r1", "bob", "COMMENTED", "existing review"), commentLine("m1", "bob", "existing comment")],
      { mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" },
    )],
    apis: [inlineLine("i1", "bob", "existing inline")],
  });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2, reportInitial: true }), stub.env);
  try {
    const ended = await run.done();
    assert.equal(ended.code, SHEPHERD_CHANGE_EXIT);
    const line = ended.output.trim();
    assert.equal(line.split("\n").length, 1, "one single-line summary names every existing change");
    assert.match(line, /check.*red\/failing: ci \(FAILURE\)/u);
    assert.match(line, /review by bob \(COMMENTED\): existing review/u);
    assert.match(line, /comment by bob: existing comment/u);
    assert.match(line, /inline review comment by bob: existing inline/u);
    assert.match(line, /conflict with base \(mergeable=CONFLICTING mergeStateStatus=DIRTY\)/u);
    assert.equal(await stub.viewCalls(), 1, "the first readable poll already reports it");
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("reportInitial with nothing bad on its first poll sets the baseline and wakes on a later red check", async () => {
  const stub = await ghStub({ views: [prView(), prView([redCheck("lint", "FAILURE")])] });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2, reportInitial: true }), stub.env);
  try {
    const ended = await run.done();
    assert.equal(ended.code, SHEPHERD_CHANGE_EXIT);
    assert.equal(await stub.viewCalls(), 2);
    assert.match(ended.output.trim(), /^change: .*check.*red\/failing: lint \(FAILURE\)$/u);
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("a fresh command takes the current state as its baseline, so re-running after a change does not wake again", async () => {
  const changed = prView([redCheck("ci"), reviewLine("r1", "bob", "COMMENTED", "note"), commentLine("m1", "bob", "hello")], {
    mergeable: "CONFLICTING",
    mergeStateStatus: "DIRTY",
  });
  const firstStub = await ghStub({ views: [prView(), changed], apis: ["", inlineLine("i1", "bob", "inline")] });
  const firstRun = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), firstStub.env);
  try {
    const ended = await firstRun.done();
    assert.equal(ended.code, SHEPHERD_CHANGE_EXIT);
    const line = ended.output.trim();
    assert.equal(line.split("\n").length, 1, "one single-line summary names every change");
    assert.match(line, /check.*red\/failing: ci/u);
    assert.match(line, /review by bob/u);
    assert.match(line, /comment by bob: hello/u);
    assert.match(line, /inline review comment by bob: inline/u);
    assert.match(line, /conflict with base/u);
  } finally {
    firstRun.stop();
    await firstStub.cleanup();
  }

  const secondStub = await ghStub({
    views: [changed, changed, prView([], { state: "MERGED" })],
    apis: [inlineLine("i1", "bob", "inline"), inlineLine("i1", "bob", "inline")],
  });
  const secondRun = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), secondStub.env);
  try {
    const ended = await secondRun.done();
    assert.equal(ended.code, 0);
    assert.equal(ended.output.includes("change:"), false, "the already-seen red check, review, comment and conflict are the baseline");
    assert.equal(await secondStub.viewCalls(), 3);
  } finally {
    secondRun.stop();
    await secondStub.cleanup();
  }
});

test("an unreadable inline-comments API is an outage, never a wake or a replayed comment", async () => {
  const inline = inlineLine("i1", "bob", "existing inline");
  const stub = await ghStub({
    views: [
      ...Array.from({ length: SHEPHERD_UNREADABLE_LIMIT + 1 }, () => prView()),
      prView([], { state: "MERGED" }),
    ],
    apis: [...Array.from({ length: SHEPHERD_UNREADABLE_LIMIT }, () => "fail" as const), inline],
  });
  const run = runInShell(shepherdCommand(PR_URL, { pollSeconds: 0.2 }), stub.env);
  try {
    const ended = await run.done();
    assert.equal(ended.code, 0);
    assert.equal(occurrences(ended.output, "could not read the pull request"), 1, "API failures count toward the one outage warning");
    assert.equal(ended.output.includes("change:"), false, "the recovered baseline does not replay an existing inline comment");
    assert.equal(await stub.apiCalls(), SHEPHERD_UNREADABLE_LIMIT + 1);
  } finally {
    run.stop();
    await stub.cleanup();
  }
});

test("isCurrentShepherdCommand accepts both current command forms and refuses an older command or bad target", () => {
  assert.equal(isCurrentShepherdCommand(PR_URL, shepherdCommand(PR_URL)), true);
  assert.equal(isCurrentShepherdCommand(PR_URL, shepherdCommand(PR_URL, { reportInitial: true })), true);
  assert.equal(isCurrentShepherdCommand(PR_URL, "while :; do sleep 5; done"), false);
  const oldAuthorFiltered = shepherdCommand(PR_URL).replace(
    "--json state,mergeable,mergeStateStatus,statusCheckRollup,reviews,comments -q",
    "--json state,mergeable,mergeStateStatus,author,statusCheckRollup,reviews,comments -q",
  );
  assert.equal(isCurrentShepherdCommand(PR_URL, oldAuthorFiltered), false, "a watcher recorded with the old author-filtering command is not current and is replaced");
  assert.equal(isCurrentShepherdCommand(PR_URL, shepherdCommand(PR_URL, { pollSeconds: 0.2 })), false);
  assert.equal(isCurrentShepherdCommand(PR_URL, shepherdCommand(OTHER_PR_URL)), false);
  assert.equal(isCurrentShepherdCommand("not a url", shepherdCommand(PR_URL)), false);
  assert.equal(isCurrentShepherdCommand("", ""), false);
});

test("the command refuses anything but an https GitHub pull request URL and quotes what it gets", () => {
  for (const bad of [
    "http://github.com/acme/hui/pull/42",
    "https://gitlab.com/acme/hui/pull/42",
    "https://github.com/acme/hui/issues/42",
    "https://github.com/acme/hui/pull/42; rm -rf /",
    "https://github.com/acme/hui/pull/",
    "",
  ]) {
    assert.throws(() => shepherdCommand(bad), ShepherdInputError, `refuses ${JSON.stringify(bad)}`);
  }
  const command = shepherdCommand("https://github.com/acme/hui/pull/42");
  assert.equal(command.includes("rm -rf"), false);
});

test("ensuring a watcher starts one with keepRunning and the recorded limits", async () => {
  const fakes = watcherPort();
  const result = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: fakes.port, now: () => NOW });
  assert.equal(result.action, "started");
  assert.equal(result.checkedAt, NOW.toISOString());
  assert.equal(fakes.starts.length, 1);
  const started = fakes.starts[0]!;
  assert.equal(started.sessionId, "leader-1");
  assert.equal(started.params["action"], "start");
  assert.equal(started.params["target"], PR_URL);
  assert.equal(started.params["keepRunning"], true, "a shepherd watcher keeps running across a restart");
  assert.equal(started.params["command"], shepherdCommand(PR_URL));
  assert.match(String(started.params["purpose"]), /^Shepherd PR acme\/hui#42 \(lane lane-1\)$/u);
  assert.ok(String(started.params["purpose"]).length <= WATCHER_LIMITS.purpose);
  assert.ok(String(started.params["outcome"]).length <= WATCHER_LIMITS.outcome);
  assert.ok(String(started.params["command"]).length <= WATCHER_LIMITS.command);
  assert.ok(PR_URL.length <= WATCHER_LIMITS.target);
  assert.equal(fakes.restarts.length, 0);
});

test("a live watcher is left alone, a dead or stopped one is re-armed, and a settled one is left to the lane", async () => {
  const live = watcherPort({ existing: [watcher({ state: "running" })] });
  const liveResult = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: live.port, now: () => NOW });
  assert.equal(liveResult.action, "left_alone");
  if (liveResult.action === "left_alone") assert.equal(liveResult.reason, "live");
  assert.equal(live.starts.length + live.restarts.length, 0, "a live watcher is not touched");

  for (const state of ["dead", "stopped"] as WatcherState[]) {
    const fakes = watcherPort({ existing: [watcher({ state })] });
    const result = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: fakes.port, now: () => NOW });
    assert.equal(result.action, "rearmed", `${state} is re-armed`);
    assert.deepEqual(fakes.restarts, [{ sessionId: "leader-1", id: "w1" }]);
    assert.equal(fakes.starts.length, 0, "re-arming re-runs the recorded command rather than starting a second watcher");
  }

  for (const [state, exitCode] of [["done", 0], ["failed", 1]] as const) {
    const fakes = watcherPort({ existing: [watcher({ state, exitCode })] });
    const result = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: fakes.port, now: () => NOW });
    assert.equal(result.action, "left_alone");
    if (result.action === "left_alone") assert.equal(result.reason, "settled");
    assert.equal(fakes.starts.length + fakes.restarts.length, 0, "a settled wait is not restarted");
  }

  // A done or failed watcher whose exit code settles nothing is not settled: the lane keeps its watcher by re-arming it.
  for (const [state, exitCode] of [["failed", 2], ["failed", 137], ["failed", 3], ["done", 3]] as const) {
    const fakes = watcherPort({ existing: [watcher({ state, exitCode })] });
    const result = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: fakes.port, now: () => NOW });
    assert.equal(result.action, "rearmed", `a ${state} watcher with exit ${String(exitCode)} is re-armed`);
    assert.deepEqual(fakes.restarts, [{ sessionId: "leader-1", id: "w1" }]);
    assert.equal(fakes.starts.length + fakes.removes.length, 0, "the recorded watcher is re-armed, not replaced or duplicated");
  }
});

test("a re-arm or start the service refuses answers failed and never starts a second watcher on the same pull request", async () => {
  const refused = watcherPort({ existing: [watcher({ state: "dead" })], restartError: new Error("HUI cannot prove this watcher's process is gone.") });
  const result = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: refused.port, now: () => NOW });
  assert.equal(result.action, "failed");
  if (result.action === "failed") {
    assert.match(result.error, /cannot prove this watcher's process is gone/u);
    assert.equal(result.watcherId, "w1");
  }
  assert.equal(refused.starts.length, 0, "no duplicate watcher is started when the old one may still run");

  const brokenStart = watcherPort({ startError: new Error("This conversation already has 10 watchers.") });
  const failed = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: brokenStart.port, now: () => NOW });
  assert.equal(failed.action, "failed");
  if (failed.action === "failed") assert.match(failed.error, /already has 10 watchers/u);
});

test("one watcher per pull request: a watcher of another pull request does not stand in for this one", async () => {
  const fakes = watcherPort({ existing: [watcher({ id: "w-other", target: OTHER_PR_URL, state: "running" })] });
  const result = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: fakes.port, now: () => NOW });
  assert.equal(result.action, "started");
  assert.equal(fakes.starts.length, 1);
  assert.equal(fakes.restarts.length, 0);
});

test("another agent's watcher on the same pull request is left untouched and a shepherd watcher starts beside it", async () => {
  const manual = watcher({ id: "w-manual", purpose: "Wait for #42 approval", target: PR_URL, state: "running" });
  const fakes = watcherPort({ existing: [manual] });
  const result = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: fakes.port, now: () => NOW });
  assert.equal(result.action, "started");
  assert.equal(fakes.starts.length, 1);
  assert.equal(fakes.starts[0]!.params["target"], PR_URL);
  assert.equal(fakes.stops.length + fakes.removes.length + fakes.restarts.length, 0, "a non-shepherd watcher is not a candidate to replace, re-arm or settle");
});

test("an existing watcher recorded with an older command is stopped, dismissed and replaced with a current one", async () => {
  const broken = "while :; do; sleep 5; done";
  for (const state of ["running", "dead"] as const) {
    const fakes = watcherPort({ existing: [watcher({ state, command: broken })] });
    const result = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: fakes.port, now: () => NOW });
    assert.equal(result.action, "replaced", `a ${state} watcher with an old command is replaced`);
    if (result.action === "replaced") {
      assert.equal(result.watcher.id, "started");
      assert.equal(result.watcher.command, shepherdCommand(PR_URL), "the new watcher carries the current command");
      assert.equal(result.replacedId, "w1");
    }
    assert.deepEqual(fakes.removes, [{ sessionId: "leader-1", id: "w1" }], "the old watcher's record is dismissed");
    if (state === "running") {
      assert.deepEqual(fakes.stops, [{ sessionId: "leader-1", id: "w1" }], "a running old watcher is stopped before it is dismissed");
    } else {
      assert.equal(fakes.stops.length, 0, "a dead watcher has nothing to stop");
    }
    assert.equal(fakes.starts.length, 1);
    assert.equal(fakes.starts[0]!.params["command"], shepherdCommand(PR_URL));
    assert.equal(fakes.restarts.length, 0);
    assert.deepEqual(fakes.events, state === "running"
      ? ["stop:w1", "remove:w1", `start:${PR_URL}`]
      : ["remove:w1", `start:${PR_URL}`], "the old watcher is gone before the replacement starts");
  }
});

test("reportInitial starts the initial-report command and never replaces a live or settled current watcher", async () => {
  const fresh = watcherPort();
  const started = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: fresh.port, now: () => NOW, reportInitial: true });
  assert.equal(started.action, "started");
  assert.equal(fresh.starts[0]!.params["command"], shepherdCommand(PR_URL, { reportInitial: true }));

  const baselineCommand = shepherdCommand(PR_URL);
  const live = watcherPort({ existing: [watcher({ state: "running", command: baselineCommand })] });
  const liveResult = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: live.port, now: () => NOW, reportInitial: true });
  assert.equal(liveResult.action, "left_alone");
  if (liveResult.action === "left_alone") assert.equal(liveResult.reason, "live");
  assert.equal(live.events.length, 0, "a live current watcher keeps its in-memory baseline and is not replaced");

  const liveReport = watcherPort({ existing: [watcher({ state: "running", command: shepherdCommand(PR_URL, { reportInitial: true }) })] });
  const liveBaselineWanted = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: liveReport.port, now: () => NOW });
  assert.equal(liveBaselineWanted.action, "left_alone");
  if (liveBaselineWanted.action === "left_alone") assert.equal(liveBaselineWanted.reason, "live");
  assert.equal(liveReport.events.length, 0, "a live initial-report watcher is left alone for a baseline ensure too");

  for (const [state, exitCode] of [["done", 0], ["failed", 1]] as const) {
    const settled = watcherPort({ existing: [watcher({ state, exitCode, command: baselineCommand })] });
    const settledResult = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: settled.port, now: () => NOW, reportInitial: true });
    assert.equal(settledResult.action, "left_alone");
    if (settledResult.action === "left_alone") assert.equal(settledResult.reason, "settled");
    assert.equal(settled.events.length, 0, "a settled current watcher is not replaced or restarted");
  }
});

test("a non-running current watcher switches command variant while an old command is replaced", async () => {
  const baselineCommand = shepherdCommand(PR_URL);
  const reportInitialCommand = shepherdCommand(PR_URL, { reportInitial: true });

  const deadBaseline = watcherPort({ existing: [watcher({ state: "dead", command: baselineCommand })] });
  const toReport = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: deadBaseline.port, now: () => NOW, reportInitial: true });
  assert.equal(toReport.action, "replaced");
  if (toReport.action === "replaced") assert.equal(toReport.replacedId, "w1");
  assert.equal(deadBaseline.starts[0]!.params["command"], reportInitialCommand, "a dead baseline watcher is replaced with the initial-report command");
  assert.deepEqual(deadBaseline.removes, [{ sessionId: "leader-1", id: "w1" }]);
  assert.equal(deadBaseline.stops.length + deadBaseline.restarts.length, 0);

  const deadReport = watcherPort({ existing: [watcher({ state: "dead", command: reportInitialCommand })] });
  const toBaseline = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: deadReport.port, now: () => NOW });
  assert.equal(toBaseline.action, "replaced");
  assert.equal(deadReport.starts[0]!.params["command"], baselineCommand, "a dead initial-report watcher is replaced with the baseline command so a change-wake re-arm does not re-report the same state");

  const deadReportAgain = watcherPort({ existing: [watcher({ state: "dead", command: reportInitialCommand })] });
  const rearmed = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: deadReportAgain.port, now: () => NOW, reportInitial: true });
  assert.equal(rearmed.action, "rearmed", "a dead initial-report watcher re-armed for reportInitial reuses its recorded command");
  assert.deepEqual(deadReportAgain.restarts, [{ sessionId: "leader-1", id: "w1" }]);

  const oldRunning = watcherPort({ existing: [watcher({ state: "running", command: "while :; do; sleep 5; done" })] });
  const replaced = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: oldRunning.port, now: () => NOW, reportInitial: true });
  assert.equal(replaced.action, "replaced", "an old-format running watcher is still replaced");
  assert.equal(oldRunning.starts[0]!.params["command"], reportInitialCommand);
  assert.deepEqual(oldRunning.stops, [{ sessionId: "leader-1", id: "w1" }]);
});

test("a watcher whose command already matches is left alone, re-armed or settled exactly as before", async () => {
  const current = watcherPort({ existing: [watcher({ state: "running", command: shepherdCommand(PR_URL) })] });
  const live = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: current.port, now: () => NOW });
  assert.equal(live.action, "left_alone");
  assert.equal(current.stops.length + current.removes.length + current.starts.length + current.restarts.length, 0);

  const settled = watcherPort({ existing: [watcher({ state: "done", exitCode: 0, command: shepherdCommand(PR_URL) })] });
  const settledResult = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: settled.port, now: () => NOW });
  assert.equal(settledResult.action, "left_alone");
  if (settledResult.action === "left_alone") assert.equal(settledResult.reason, "settled");
  assert.equal(settled.starts.length, 0);

  const dead = watcherPort({ existing: [watcher({ state: "dead", command: shepherdCommand(PR_URL) })] });
  const rearmed = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: dead.port, now: () => NOW });
  assert.equal(rearmed.action, "rearmed");
  assert.deepEqual(dead.restarts, [{ sessionId: "leader-1", id: "w1" }]);
  assert.equal(dead.starts.length + dead.removes.length + dead.stops.length, 0, "the current command re-arms through restart");
});

test("dismissing a pull request's shepherd watchers stops and removes only matching shepherd watchers", async () => {
  const calls: string[] = [];
  const port: ShepherdWatcherPort = {
    list: async (sessionId) => {
      calls.push(`list:${sessionId}`);
      return [
        watcher({ id: "w-shepherd", target: PR_URL, state: "running", purpose: `${SHEPHERD_PURPOSE_PREFIX} acme/hui#42 (lane lane-1)` }),
        watcher({ id: "w-settled", target: PR_URL, state: "done", purpose: `${SHEPHERD_PURPOSE_PREFIX} acme/hui#42 (lane lane-1)` }),
        watcher({ id: "w-other-pr", target: OTHER_PR_URL, state: "running" }),
        watcher({ id: "w-not-shepherd", target: PR_URL, state: "running", purpose: "Debug Shepherd PR job" }),
      ];
    },
    start: async () => { throw new Error("not used"); },
    restart: async () => { throw new Error("not used"); },
    stop: async (sessionId, id) => {
      calls.push(`stop:${sessionId}:${id}`);
      return watcher({ id, state: "stopped" });
    },
    remove: async (sessionId, id) => {
      calls.push(`remove:${sessionId}:${id}`);
    },
  };
  const result = await dismissShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: port });
  assert.equal(result.laneId, "lane-1");
  assert.deepEqual(result.watchers.map((entry) => [entry.watcherId, entry.stopped, entry.dismissed]), [
    ["w-shepherd", true, true],
    ["w-settled", false, true],
  ]);
  assert.deepEqual(calls, ["list:leader-1", "stop:leader-1:w-shepherd", "remove:leader-1:w-shepherd", "remove:leader-1:w-settled"]);
});

test("a watcher that cannot be stopped or dismissed is reported instead of throwing", async () => {
  const fakes = watcherPort({ existing: [watcher({ command: shepherdCommand(PR_URL) })], removeError: new Error("the watcher service is read-only") });
  const result = await dismissShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: fakes.port });
  assert.equal(result.watchers.length, 1);
  assert.equal(result.watchers[0]!.stopped, true);
  assert.equal(result.watchers[0]!.dismissed, false);
  assert.match(result.watchers[0]!.reason ?? "", /read-only/u);

  const noStop = watcherPort({ existing: [watcher({ command: shepherdCommand(PR_URL) })] });
  delete noStop.port.stop;
  const unstoppable = await dismissShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: noStop.port });
  assert.equal(unstoppable.watchers[0]!.stopped, false);
  assert.equal(unstoppable.watchers[0]!.dismissed, false, "a running watcher that cannot be stopped is not dismissed either");
  assert.match(unstoppable.watchers[0]!.reason ?? "", /cannot stop/u);
  assert.equal(noStop.removes.length, 0);
});

test("the merged cleanup approves only a managed, merged, archived, clean and riskless checkout", () => {
  const worktree: FactoryLaneWorktree = { path: "/tmp/worktrees/lane-1", branch: "factory/fix", repository: "/tmp/repo" };
  assert.equal(mergedCleanupDecision({}).kind, "skip");
  assert.equal(mergedCleanupDecision({ worktree }).kind, "skip", "an inspection is required to approve anything");

  const approved = mergedCleanupDecision({ worktree, inspection: cleanInspection(worktree) });
  assert.equal(approved.kind, "approve");
  assert.equal(mergedCleanupDecision({ worktree, inspection: cleanInspection(worktree), sessionsArchived: true }).kind, "approve");

  const dirty = mergedCleanupDecision({
    worktree,
    inspection: cleanInspection(worktree, { dirty: true, changedFiles: ["src/a.ts"], risks: ["dirty"] }),
  });
  assert.equal(dirty.kind, "refuse");
  if (dirty.kind === "refuse") {
    assert.deepEqual(dirty.risks, ["dirty"]);
    assert.deepEqual(dirty.unacknowledged, ["dirty"]);
    assert.match(dirty.reason, /1 uncommitted change/u);
    assert.match(dirty.reason, /risks: dirty/u);
  }
  // An acknowledgement never approves a merged cleanup: Factory refuses the risk outright, as the Worktrees page does.
  const acknowledged = mergedCleanupDecision({
    worktree,
    inspection: cleanInspection(worktree, { dirty: true, changedFiles: ["src/a.ts"], risks: ["dirty"] }),
    acknowledged: ["dirty"],
  });
  assert.equal(acknowledged.kind, "refuse");
  if (acknowledged.kind === "refuse") assert.deepEqual(acknowledged.unacknowledged, [], "the reason names what stays open");

  const unpushed = mergedCleanupDecision({ worktree, inspection: cleanInspection(worktree, { unpushedCommits: 2, risks: ["unpushed"] }) });
  assert.equal(unpushed.kind, "refuse");
  if (unpushed.kind === "refuse") {
    assert.deepEqual(unpushed.risks, ["unknown"], "the Worktrees page reads unpushed work as an unknown loss risk");
    assert.match(unpushed.reason, /2 unpushed commit/u);
  }
  assert.equal(worktreeRiskOf("dirty"), "dirty");
  assert.equal(worktreeRiskOf("unpushed"), "unknown");

  const active = mergedCleanupDecision({ worktree, inspection: cleanInspection(worktree), sessionsArchived: false });
  assert.equal(active.kind, "refuse");
  if (active.kind === "refuse") assert.match(active.reason, /still active/u);
});

test("the refusal card keeps the lane open by default and names the force option", () => {
  const worktree: FactoryLaneWorktree = { path: "/tmp/worktrees/lane-1", branch: "factory/fix", repository: "/tmp/repo" };
  const decision = mergedCleanupDecision({ worktree, inspection: cleanInspection(worktree, { dirty: true, changedFiles: ["a"], risks: ["dirty"] }) });
  assert.equal(decision.kind, "refuse");
  if (decision.kind !== "refuse") return;
  const card = mergedCleanupCard({ lane: { id: "lane-1", currentStageId: "shepherd" }, decision });
  assert.equal(card.laneId, "lane-1");
  assert.equal(card.stageId, "shepherd");
  assert.equal(card.kind, "escalation");
  assert.equal(card.priority, 10);
  assert.equal(card.impact.headline, "Merged lane worktree has work to lose");
  assert.match(card.impact.detail, /Nothing was removed/u);
  assert.equal(card.options.length, 2);
  assert.equal(card.options[0]!.id, "keep");
  assert.equal(card.options[0]!.recommended, true, "keeping the checkout is the recommended answer");
  assert.equal(card.options[1]!.id, "force");
  assert.equal(card.freeText, true);
});

test("a merged pull request closes the lane through the guarded close and removes the checkout and branch", async () => {
  const h = mergedHarness();
  const result = await onPullRequestMerged(h.deps);
  assert.equal(result.kind, "closed");
  if (result.kind !== "closed") return;
  assert.equal(result.lane.status, "closed");
  assert.equal(result.cleanup?.removed, true);
  assert.equal(result.at, NOW.toISOString());
  assert.deepEqual(h.inspects, [{ repository: "/tmp/repo", path: "/tmp/worktrees/lane-1", branch: "factory/fix-the-login-form" }], "the guard prechecks the checkout");
  assert.equal(h.closes.length, 1);
  assert.deepEqual(h.closes[0], { laneId: "lane-1" }, "the close is the engine's own, uninforced: no force while the guard approved");
  assert.equal(h.cards.length, 0);
});

test("a merged lane whose checkout holds work removes nothing and raises one tier-3 card", async () => {
  const h = mergedHarness({ inspection: (worktree) => cleanInspection(worktree, { dirty: true, changedFiles: ["src/a.ts"], risks: ["dirty"] }) });
  const result = await onPullRequestMerged(h.deps);
  assert.equal(result.kind, "refused");
  if (result.kind === "refused") {
    assert.deepEqual(result.risks, ["dirty"]);
    assert.equal(result.decisionId, "decision-1");
    assert.equal(result.card, MERGED_CLEANUP_HEADLINE);
    assert.match(result.reason, /left alone/u);
  }
  assert.equal(h.closes.length, 0, "the lane is not closed while its checkout holds work, and nothing is removed");
  assert.equal(h.cards.length, 1);
  assert.equal(h.cards[0]!.impact.headline, "Merged lane worktree has work to lose");
  assert.equal(h.cards[0]!.laneId, "lane-1");
});

test("a lane without its own checkout closes without any cleanup, and a race the guarded close refuses is reported once", async () => {
  const noWorktree = mergedHarness({ lane: laneWith({ worktree: undefined }) });
  const plain = await onPullRequestMerged(noWorktree.deps);
  assert.equal(plain.kind, "closed");
  assert.equal(noWorktree.inspects.length, 0, "there is no checkout to inspect");
  assert.equal(noWorktree.closes.length, 1);

  const raced = mergedHarness({
    closeResult: (lane) => ({ kind: "risk", risks: ["dirty"], worktree: cleanInspection(lane.worktree!, { dirty: true, changedFiles: ["a"], risks: ["dirty"] }) }),
  });
  const refused = await onPullRequestMerged(raced.deps);
  assert.equal(refused.kind, "refused");
  if (refused.kind === "refused") {
    assert.deepEqual(refused.risks, ["dirty"]);
    assert.equal(refused.decisionId, undefined, "the close port raised its own card, so no second one is raised");
    assert.equal(refused.card, CLOSE_GUARD_HEADLINE, "the race refusal names the close guard's card");
  }
  assert.equal(raced.cards.length, 0);
  assert.equal(raced.closes.length, 1, "the close was tried once and refused it");

  const unknown = mergedHarness();
  await assert.rejects(
    () => onPullRequestMerged({ ...unknown.deps, laneId: "lane-404", store: { read: async () => stateWith([unknown.lane]) } }),
    FactoryNotFoundError,
  );
});

test("a card the raiser could not store is reported as a refusal with no decision, never as a removal", async () => {
  const h = mergedHarness({
    inspection: (worktree) => cleanInspection(worktree, { dirty: true, changedFiles: ["a"], risks: ["dirty"] }),
    raiseError: new Error("the store is read-only"),
  });
  const result = await onPullRequestMerged(h.deps);
  assert.equal(result.kind, "refused");
  if (result.kind === "refused") assert.equal(result.decisionId, undefined);
  assert.equal(h.closes.length, 0, "the lane stays open because the guard never approved it");
});

test("a pull request closed without merging stops and dismisses its watcher and leaves the lane alone", async () => {
  const running = watcherPort({ existing: [watcher({ state: "running" })] });
  const stopped = await onPullRequestClosed({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: running.port });
  assert.deepEqual(stopped, { laneId: "lane-1", watcherId: "w1", stopped: true, dismissed: true });
  assert.deepEqual(running.stops, [{ sessionId: "leader-1", id: "w1" }]);
  assert.deepEqual(running.removes, [{ sessionId: "leader-1", id: "w1" }]);

  const settled = watcherPort({ existing: [watcher({ state: "done" })] });
  const dismissed = await onPullRequestClosed({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: settled.port });
  assert.equal(dismissed.stopped, false, "a settled watcher has nothing to stop");
  assert.equal(dismissed.dismissed, true);
  assert.equal(settled.stops.length, 0);
  assert.equal(settled.removes.length, 1);

  const none = watcherPort();
  const missing = await onPullRequestClosed({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: none.port });
  assert.equal(missing.stopped, false);
  assert.equal(missing.dismissed, false);
  assert.match(missing.reason ?? "", /No shepherd watcher/u);
  assert.equal(none.removes.length, 0);

  const unremovable = watcherPort({ existing: [watcher({ state: "running" })], removeError: new Error("Stop the watcher before dismissing it.") });
  const kept = await onPullRequestClosed({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: unremovable.port });
  assert.equal(kept.stopped, true);
  assert.equal(kept.dismissed, false, "a watcher that could not be dismissed keeps its card");
});

test("only an https GitHub pull request URL is a shepherd target", () => {
  assert.equal(isPullRequestUrl(PR_URL), true);
  assert.equal(isPullRequestUrl(`  ${PR_URL}  `), true);
  assert.equal(isPullRequestUrl("https://github.com/acme/hui/pull/42/files"), false);
  assert.equal(isPullRequestUrl("http://github.com/acme/hui/pull/42"), false);
  assert.equal(isPullRequestUrl("https://gitlab.com/acme/hui/pull/42"), false);
  assert.equal(isPullRequestUrl("https://github.com/acme/hui/issues/42"), false);
  assert.equal(isPullRequestUrl("https://github.com/acme/hui/pull/abc"), false);
  assert.equal(isPullRequestUrl(""), false);
});

test("an ensured watcher is recognisable as a Factory shepherd by its purpose", async () => {
  const port = watcherPort();
  await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: port.port, now: () => NOW });
  const started = port.starts[0]!;
  assert.equal(started.params["keepRunning"], true);
  assert.equal(isShepherdWatcher({ purpose: String(started.params["purpose"]) }), true);
  assert.ok(String(started.params["purpose"]).startsWith(SHEPHERD_PURPOSE_PREFIX));
  assert.equal(isShepherdWatcher(watcher({ purpose: "Wait for #21532 approval" })), false);
  assert.equal(isShepherdWatcher(watcher({ purpose: "Debug Shepherd PR job" })), false);
});

test("only exit 0 reads as a merge and only exit 1 as a close; any other exit settles nothing", () => {
  assert.equal(shepherdSettleOutcome(watcher({ state: "done", exitCode: 0 })), "merged");
  assert.equal(shepherdSettleOutcome(watcher({ state: "failed", exitCode: 1 })), "closed");
  assert.equal(shepherdSettleOutcome(watcher({ state: "failed", exitCode: 2 })), undefined, "an exit the command never answers settles nothing");
  assert.equal(shepherdSettleOutcome(watcher({ state: "failed", exitCode: 3 })), undefined);
  assert.equal(shepherdSettleOutcome(watcher({ state: "failed", exitCode: 137 })), undefined, "a killed watcher leaves the lane its watcher");
  assert.equal(shepherdSettleOutcome(watcher({ state: "failed", exitCode: 143 })), undefined, "a terminated watcher leaves the lane its watcher");
  assert.equal(shepherdSettleOutcome(watcher({ state: "done", exitCode: 0, purpose: "Wait for something" })), undefined);
  assert.equal(shepherdSettleOutcome(watcher({ state: "done", exitCode: 1, purpose: "Debug Shepherd PR job" })), undefined, "a purpose that only starts like a shepherd's settles nothing either");
  assert.equal(shepherdSettleOutcome(watcher({ state: "running" })), undefined, "a running watcher settles nothing");
  assert.equal(shepherdSettleOutcome(watcher({ state: "dead" })), undefined, "a death has no exit code to read");
  assert.equal(shepherdSettleOutcome(watcher({ state: "stopped" })), undefined, "an operator stop settles nothing");
  assert.equal(shepherdSettleOutcome(watcher({ state: "failed" })), undefined, "a failure without an exit code settles nothing");
  assert.equal(shepherdAttentionOutcome(watcher({ state: "failed", exitCode: 3, lastLine: "change: check red" })), "change: check red");
  assert.equal(shepherdAttentionOutcome(watcher({ state: "done", exitCode: 3, lastLine: "x\ny" })), "x y", "the detail is one line");
  assert.equal(shepherdAttentionOutcome(watcher({ state: "failed", exitCode: 3, lastLine: "   " })), "The pull request changed and needs attention.");
  for (const [state, exitCode] of [["failed", 0], ["failed", 1], ["failed", 2], ["running", 3], ["dead", 3], ["stopped", 3]] as const) {
    assert.equal(shepherdAttentionOutcome(watcher({ state, exitCode, lastLine: "change" })), undefined, `${state} exit ${String(exitCode)} is not an attention settle`);
  }
  assert.equal(shepherdAttentionOutcome(watcher({ state: "failed", exitCode: 3, lastLine: "change", purpose: "Wait for something" })), undefined);
});

test("the lane with a pull request artifact naming the watcher's target is the lane the settle belongs to", () => {
  const lane = laneWith();
  const other = laneWith({ id: "lane-2" });
  const state: FactoryState = {
    ...stateWith([lane, other]),
    artifacts: [
      { id: "a1", laneId: "lane-1", kind: "note", label: "Note", href: PR_URL, createdAt: NOW.toISOString() },
      { id: "a2", laneId: "lane-1", kind: "pr", label: "PR #42", href: PR_URL, createdAt: NOW.toISOString() },
      { id: "a3", laneId: "lane-2", kind: "pr", label: "PR #43", href: OTHER_PR_URL, createdAt: NOW.toISOString() },
      { id: "a4", laneId: "lane-gone", kind: "pr", label: "PR #44", href: "https://github.com/acme/hui/pull/44", createdAt: NOW.toISOString() },
    ],
  };
  assert.equal(laneWithPullRequest(state, PR_URL)?.id, "lane-1");
  assert.equal(laneWithPullRequest(state, OTHER_PR_URL)?.id, "lane-2");
  assert.equal(laneWithPullRequest(state, ` ${PR_URL} `)?.id, "lane-1", "the target is trimmed as the watcher recorded it");
  assert.equal(laneWithPullRequest(state, "https://github.com/acme/hui/pull/44"), undefined, "an artifact of a lane gone from the state names no lane");
  assert.equal(laneWithPullRequest(state, "https://github.com/acme/hui/pull/999"), undefined);
  assert.equal(laneWithPullRequest(state, ""), undefined);
  assert.equal(laneWithPullRequest({ ...state, artifacts: [{ id: "a5", laneId: "lane-1", kind: "note", label: "Note", href: PR_URL, createdAt: NOW.toISOString() }] }, PR_URL), undefined, "only a pr artifact names the lane's pull request");
});

test("a second merged settle while the cleanup card is open raises no second card and names the open one", async () => {
  const lane = laneWith();
  const dirty = cleanInspection(lane.worktree!, { dirty: true, changedFiles: ["src/a.ts"], risks: ["dirty"] });
  const raised: RaiseDecisionInput[] = [];
  let decisions: FactoryDecision[] = [];
  const deps: ShepherdMergedInput = {
    laneId: lane.id,
    store: { read: async () => ({ ...stateWith([lane]), decisions: [...decisions] }) },
    close: async () => { throw new Error("the lane is not closed while the checkout holds work"); },
    cleanup: { inspect: async () => dirty },
    raise: async (input) => {
      raised.push(input);
      const decision = {
        id: "decision-open",
        laneId: input.laneId,
        stageId: input.stageId ?? "shepherd",
        loop: 0,
        kind: input.kind ?? "escalation",
        priority: input.priority ?? 10,
        header: { project: "hui", lane: input.laneId, stage: input.stageId ?? "shepherd", loop: 0 },
        impact: input.impact,
        whatChanged: input.whatChanged,
        whyBlocked: input.whyBlocked,
        recommendation: input.recommendation,
        questions: [],
        options: input.options,
        status: "open",
        createdAt: NOW.toISOString(),
      } satisfies FactoryDecision;
      decisions = [decision];
      return decision;
    },
    now: () => NOW,
  };
  const first = await onPullRequestMerged(deps);
  assert.equal(first.kind, "refused");
  if (first.kind === "refused") {
    assert.equal(first.decisionId, "decision-open");
    assert.equal(first.card, MERGED_CLEANUP_HEADLINE);
  }
  assert.equal(raised.length, 1);

  const second = await onPullRequestMerged(deps);
  assert.equal(second.kind, "refused");
  if (second.kind === "refused") {
    assert.equal(second.decisionId, "decision-open", "the open card is reported, not a new one");
    assert.equal(second.card, MERGED_CLEANUP_HEADLINE);
  }
  assert.equal(raised.length, 1, "the second settle raises nothing new");
  assert.equal(decisions.filter((each) => each.status === "open" && each.impact.headline === MERGED_CLEANUP_HEADLINE).length, 1);
});

test("a merged close that leaves its checkout behind reports the cleanup result in the closed answer", async () => {
  const h = mergedHarness({
    closeResult: (lane) => ({
      kind: "closed",
      lane: { ...lane, status: "closed" },
      cleanup: { removed: false, risks: [], inspection: cleanInspection(lane.worktree!), error: "Could not delete branch" },
    }),
  });
  const result = await onPullRequestMerged(h.deps);
  assert.equal(result.kind, "closed");
  if (result.kind !== "closed") return;
  assert.equal(result.cleanup?.removed, false);
  assert.equal(result.cleanup?.error, "Could not delete branch");
});

/** A lane store with the pull request artifact an ensure or withdrawal looks up, recording every note and call. */
function cardsStore(options: {
  lane?: FactoryLane;
  dismissed?: FactoryDecision[];
  supersedeError?: Error;
} = {}) {
  const records: RecordArtifactInput[] = [];
  const superseded: SupersedePullRequestCardsInput[] = [];
  const lane = options.lane;
  const state: Pick<FactoryState, "lanes" | "artifacts"> = {
    lanes: lane !== undefined ? [lane] : [],
    artifacts: lane !== undefined
      ? [{ id: "a-pr", laneId: lane.id, kind: "pr", label: "PR #42", href: PR_URL, createdAt: NOW.toISOString() }]
      : [],
  };
  const store = {
    read: async () => state,
    supersedePullRequestCards: async (input: SupersedePullRequestCardsInput) => {
      superseded.push(input);
      if (options.supersedeError) throw options.supersedeError;
      return { lane: lane!, dismissed: options.dismissed ?? [] };
    },
    recordArtifact: async (input: RecordArtifactInput) => {
      records.push(input);
      return { id: `a-${records.length}` } as never;
    },
  };
  return { store, records, superseded };
}

test("a settled shepherd watcher that closed without merging withdraws its lane's action cards and records both notes", async () => {
  const lane = laneWith();
  const card = { id: "decision-merge", laneId: lane.id, status: "dismissed" } as unknown as FactoryDecision;
  const harness = cardsStore({ lane, dismissed: [card] });
  const result = await withdrawStalePullRequestCards({
    watcher: watcher({ state: "failed", exitCode: 1, lastLine: "closed without merging: CLOSED" }),
    store: harness.store,
  });
  assert.equal(result.action, "withdrawn");
  assert.equal(result.laneId, lane.id);
  assert.equal(result.settle, "closed");
  assert.deepEqual(result.dismissed, [card]);
  assert.match(result.reason, /closed without merging/u);
  assert.deepEqual(harness.superseded, [{ laneId: lane.id, reason: result.reason }]);
  assert.deepEqual(harness.records.map((r) => r.label), ["Merge card withdrawn", "Pull request closed without merging"]);
  assert.equal(harness.records[0]!.kind, "note");
  assert.match(harness.records[0]!.content ?? "", /Withdrew 1 open GitHub action card \(decision-merge\)/u);
  assert.match(harness.records[1]!.content ?? "", /The lane stays open\./u);
});

test("a shepherd watcher that reported a change withdraws its lane's action cards and records the attention note", async () => {
  const lane = laneWith();
  const card = { id: "decision-merge", laneId: lane.id, status: "dismissed" } as unknown as FactoryDecision;
  const harness = cardsStore({ lane, dismissed: [card] });
  const result = await withdrawStalePullRequestCards({
    watcher: watcher({ state: "failed", exitCode: 3, lastLine: "change: check red" }),
    store: harness.store,
  });
  assert.equal(result.action, "withdrawn");
  assert.equal(result.settle, "changed");
  assert.equal(result.attention, "change: check red");
  assert.deepEqual(harness.records.map((r) => r.label), ["Merge card withdrawn"]);
  assert.match(harness.records[0]!.content ?? "", /needs attention: change: check red/u);
});

test("a supersede failure records that the lane's cards were not withdrawn without throwing", async () => {
  const lane = laneWith();
  const harness = cardsStore({ lane, supersedeError: new Error("ledger locked") });
  const result = await withdrawStalePullRequestCards({
    watcher: watcher({ state: "failed", exitCode: 3, lastLine: "change: review" }),
    store: harness.store,
  });
  assert.equal(result.action, "failed");
  assert.equal(result.error, "ledger locked");
  assert.deepEqual(result.dismissed, []);
  assert.deepEqual(harness.records.map((r) => r.label), ["Pull request cards not withdrawn"]);
  assert.match(harness.records[0]!.content ?? "", /could not be withdrawn: ledger locked/u);
});

test("a merged, non-shepherd or unmatched watcher withdraws nothing", async () => {
  const merged = cardsStore({ lane: laneWith() });
  const mergedResult = await withdrawStalePullRequestCards({ watcher: watcher({ state: "done", exitCode: 0 }), store: merged.store });
  assert.deepEqual(mergedResult, { action: "ignored", reason: "not-stale" });
  assert.deepEqual(merged.superseded, []);
  assert.deepEqual(merged.records, []);

  const other = cardsStore({ lane: laneWith() });
  const otherResult = await withdrawStalePullRequestCards({
    watcher: watcher({ purpose: "Wait for CI", state: "failed", exitCode: 3, lastLine: "change" }),
    store: other.store,
  });
  assert.deepEqual(otherResult, { action: "ignored", reason: "not-stale" });
  assert.deepEqual(other.superseded, []);
  assert.deepEqual(other.records, []);

  const unmatched = cardsStore();
  const unmatchedResult = await withdrawStalePullRequestCards({
    watcher: watcher({ state: "failed", exitCode: 1 }),
    store: unmatched.store,
  });
  assert.deepEqual(unmatchedResult, { action: "ignored", reason: "no-lane" });
  assert.deepEqual(unmatched.superseded, []);
});

test("a change settle re-arms the lane's shepherd watcher with its leader session and pull request", async () => {
  const lane = laneWith({ leaderSessionId: "leader-9" });
  const harness = cardsStore({ lane });
  const calls: Array<{ lane: FactoryLane; sessionId: string; prUrl: string }> = [];
  const result = await rearmShepherdWatcherAfterChange({
    watcher: watcher({ state: "failed", exitCode: 3, lastLine: "change: check red" }),
    sessionId: "watcher-session",
    store: harness.store,
    ensureWatcher: async (input) => {
      calls.push(input);
      return { ok: true, action: "rearmed", watcherId: "w1" };
    },
  });
  assert.deepEqual(result, { laneId: lane.id, action: "rearmed" });
  assert.deepEqual(calls, [{ lane, sessionId: "leader-9", prUrl: PR_URL }]);
  assert.deepEqual(harness.records, []);

  // Without a recorded leader session the settling watcher's conversation is used.
  const noLeader = laneWith();
  const fallbackCalls: string[] = [];
  const fallback = await rearmShepherdWatcherAfterChange({
    watcher: watcher({ state: "failed", exitCode: 3, lastLine: "change: review" }),
    sessionId: "watcher-session",
    store: cardsStore({ lane: noLeader }).store,
    ensureWatcher: async (input) => {
      fallbackCalls.push(input.sessionId);
      return { ok: true, action: "started", watcherId: "w2" };
    },
  });
  assert.deepEqual(fallback, { laneId: noLeader.id, action: "started" });
  assert.deepEqual(fallbackCalls, ["watcher-session"]);
});

test("re-arming skips terminal, missing or non-change lanes and records an ensure failure without throwing", async () => {
  let ensureCalls = 0;
  const terminal = laneWith({ status: "closed" });
  const terminalStore = cardsStore({ lane: terminal });
  const skipped = await rearmShepherdWatcherAfterChange({
    watcher: watcher({ state: "failed", exitCode: 3, lastLine: "change: check red" }),
    sessionId: "leader-1",
    store: terminalStore.store,
    ensureWatcher: async () => { ensureCalls += 1; return { ok: true, action: "rearmed" }; },
  });
  assert.deepEqual(skipped, { laneId: terminal.id, action: "skipped" });
  assert.equal(ensureCalls, 0);
  assert.deepEqual(terminalStore.records, []);

  const missingStore = cardsStore();
  const missing = await rearmShepherdWatcherAfterChange({
    watcher: watcher({ state: "failed", exitCode: 3, lastLine: "change: check red" }),
    sessionId: "leader-1",
    store: missingStore.store,
    ensureWatcher: async () => { ensureCalls += 1; return { ok: true, action: "rearmed" }; },
  });
  assert.deepEqual(missing, { action: "skipped" });
  assert.equal(ensureCalls, 0);

  const lane = laneWith({ leaderSessionId: "leader-9" });
  const notChange = cardsStore({ lane });
  const other = await rearmShepherdWatcherAfterChange({
    watcher: watcher({ state: "done", exitCode: 0 }),
    sessionId: "leader-9",
    store: notChange.store,
    ensureWatcher: async () => { ensureCalls += 1; return { ok: true, action: "rearmed" }; },
  });
  assert.deepEqual(other, { action: "skipped" });
  assert.equal(ensureCalls, 0);

  const failing = cardsStore({ lane });
  const failed = await rearmShepherdWatcherAfterChange({
    watcher: watcher({ state: "failed", exitCode: 3, lastLine: "change: check red" }),
    sessionId: "leader-9",
    store: failing.store,
    ensureWatcher: async () => ({ ok: false, error: "watcher service refused" }),
  });
  assert.deepEqual(failed, { laneId: lane.id, action: "failed", error: "watcher service refused" });
  assert.deepEqual(failing.records.map((r) => r.label), ["Shepherd watcher not re-armed"]);
  assert.match(failing.records[0]!.content ?? "", /change: check red/u);
  assert.match(failing.records[0]!.content ?? "", /watcher service refused/u);

  const throwing = cardsStore({ lane });
  const threw = await rearmShepherdWatcherAfterChange({
    watcher: watcher({ state: "failed", exitCode: 3, lastLine: "change: check red" }),
    sessionId: "leader-9",
    store: throwing.store,
    ensureWatcher: async () => { throw new Error("gh unavailable"); },
  });
  assert.deepEqual(threw, { laneId: lane.id, action: "failed", error: "gh unavailable" });
  assert.deepEqual(throwing.records.map((r) => r.label), ["Shepherd watcher not re-armed"]);
});
