/** The shepherd glue against fakes: the detached watcher ensured once per pull request and re-armed when dead, the
 * generated `/bin/sh` wait, and the merged cleanup that removes a checkout only when the guard approves it. */
import assert from "node:assert/strict";
import { test } from "vitest";

import { WATCHER_LIMITS } from "../agent-tools/watchers.ts";
import type { Watcher, WatcherState } from "../api/watchers.ts";
import {
  SHEPHERD_POLL_SECONDS,
  SHEPHERD_PURPOSE_PREFIX,
  SHEPHERD_UNREADABLE_LIMIT,
  ShepherdInputError,
  ensureShepherdWatcher,
  isPullRequestUrl,
  isShepherdWatcher,
  laneWithPullRequest,
  mergedCleanupCard,
  mergedCleanupDecision,
  onPullRequestClosed,
  onPullRequestMerged,
  pullRequestLabel,
  shepherdCommand,
  shepherdSettleOutcome,
  worktreeRiskOf,
} from "./shepherd.ts";
import type { ShepherdWatcherPort } from "./shepherd.ts";
import { FACTORY_STATE_VERSION, FactoryNotFoundError } from "./state-machine.ts";
import type { FactoryLane, FactoryLaneWorktree, FactoryState, RaiseDecisionInput } from "./state-machine.ts";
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
    command: "true",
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
  const port: ShepherdWatcherPort = {
    list: async () => listed,
    start: async (sessionId, params, cwd) => {
      starts.push({ sessionId, params, ...(cwd !== undefined ? { cwd } : {}) });
      if (options.startError) throw options.startError;
      return watcher({ id: "started", state: "running", ...(typeof params["target"] === "string" ? { target: params["target"] } : {}) });
    },
    restart: async (sessionId, id) => {
      restarts.push({ sessionId, id });
      if (options.restartError) throw options.restartError;
      return watcher({ id, state: "running" });
    },
    stop: async (sessionId, id) => {
      stops.push({ sessionId, id });
      if (options.stopError) throw options.stopError;
      return watcher({ id, state: "stopped" });
    },
    remove: async (sessionId, id) => {
      removes.push({ sessionId, id });
      if (options.removeError) throw options.removeError;
    },
  };
  return { port, starts, restarts, stops, removes };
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

test("the generated command waits on gh for one pull request and exits 0 on merge, 1 on close, 2 when gh cannot read it", () => {
  const command = shepherdCommand(PR_URL);
  assert.equal(command.includes("\n"), false, "one line");
  assert.match(command, /gh pr view 'https:\/\/github\.com\/acme\/hui\/pull\/42' --json state -q \.state/u);
  assert.match(command, /if \[ "\$s" = MERGED \]; then .*exit 0; fi/u);
  assert.match(command, /if \[ "\$s" = CLOSED \]; then .*exit 1; fi/u);
  assert.match(command, new RegExp(`exit 2`, "u"));
  assert.match(command, new RegExp(`-ge ${String(SHEPHERD_UNREADABLE_LIMIT)}`, "u"));
  assert.match(command, new RegExp(`sleep ${String(SHEPHERD_POLL_SECONDS)}`, "u"));
  assert.ok(command.length <= WATCHER_LIMITS.command, "a watcher accepts the command");
  assert.equal(pullRequestLabel(PR_URL), "acme/hui#42");
  assert.equal(pullRequestLabel("not a url"), "not a url");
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

  for (const state of ["done", "failed"] as WatcherState[]) {
    const fakes = watcherPort({ existing: [watcher({ state })] });
    const result = await ensureShepherdWatcher({ sessionId: "leader-1", prUrl: PR_URL, laneId: "lane-1", watchers: fakes.port, now: () => NOW });
    assert.equal(result.action, "left_alone");
    if (result.action === "left_alone") assert.equal(result.reason, "settled");
    assert.equal(fakes.starts.length + fakes.restarts.length, 0, "a settled wait is not restarted");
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

test("a settled shepherd watcher reads as a merge on zero exit and a close otherwise, and nothing else settles", () => {
  assert.equal(shepherdSettleOutcome(watcher({ state: "done", exitCode: 0 })), "merged");
  assert.equal(shepherdSettleOutcome(watcher({ state: "failed", exitCode: 1 })), "closed");
  assert.equal(shepherdSettleOutcome(watcher({ state: "failed", exitCode: 2 })), "closed");
  assert.equal(shepherdSettleOutcome(watcher({ state: "done", exitCode: 0, purpose: "Wait for something" })), undefined);
  assert.equal(shepherdSettleOutcome(watcher({ state: "running" })), undefined, "a running watcher settles nothing");
  assert.equal(shepherdSettleOutcome(watcher({ state: "dead" })), undefined, "a death has no exit code to read");
  assert.equal(shepherdSettleOutcome(watcher({ state: "stopped" })), undefined, "an operator stop settles nothing");
  assert.equal(shepherdSettleOutcome(watcher({ state: "failed" })), undefined, "a failure without an exit code settles nothing");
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
