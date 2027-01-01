/** The Factory controller: dormancy behind both gates, one poll read in flight at a time, a snapshot assigned only
 * when it changed, error recovery, abort on stop and disconnect, and every action's route, payload and merge. */
import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { GatewayHttpError } from "../api/gateway-error.ts";
import type {
  FactoryAnswerDecisionRequest, FactoryAnswerDecisionResponse, FactoryArtifact, FactoryAssignFollowupRequest, FactoryChiefContext,
  FactoryChiefResponse, FactoryCloseLaneResponse, FactoryCreateLaneRequest,
  FactoryCrewResponse, FactoryDecision, FactoryDraft, FactoryDraftResponse, FactoryDraftSpecResponse,
  FactoryDraftSummary, FactoryFollowup, FactoryFollowupAssignResponse,
  FactoryFollowupResponse, FactoryLane, FactoryLaneCreateResponse, FactoryLaneResponse, FactoryLaneSteerResponse,
  FactoryLaneSummary, FactoryLaneTakeoverResponse, FactoryLaneWorkersResponse, FactoryOutcomesResponse, FactoryPipelineInfo,
  FactoryProjectMemoryResponse,
  FactoryStateResponse, FactoryWorkerPool, FactoryWorkerPoolListResponse, FactoryWorkerSelection,
  FactoryWorktreeInspection,
} from "../api/schema/factory.ts";
import { EMPTY_SEND_FORM } from "../lib/factory/send-to-factory.ts";
import { FACTORY_POLL_MS, FactoryController, type FactoryControllerDeps } from "./factory-controller.ts";

type Call<T> = { args: unknown[]; resolve: (value: T) => void; reject: (error: Error) => void };
type Spy<T> = { calls: Call<T>[]; fn: (...args: unknown[]) => Promise<T> };

function spy<T>(): Spy<T> {
  const calls: Call<T>[] = [];
  return {
    calls,
    fn: (...args: unknown[]) => new Promise<T>((resolve, reject) => { calls.push({ args, resolve, reject }); }),
  };
}

/** The value one recorded call received at `index`. */
const arg = <T>(call: { args: unknown[] }, index: number): T => call.args[index] as T;

function harness() {
  const host = { updates: 0, requestUpdate() { this.updates += 1; }, addController() {} };
  const flags = { shown: true, enabled: true };
  const state = spy<FactoryStateResponse>();
  const laneRead = spy<FactoryLaneResponse>();
  const create = spy<FactoryLaneCreateResponse>();
  const close = spy<FactoryCloseLaneResponse>();
  const pause = spy<FactoryLaneResponse>();
  const resume = spy<FactoryLaneResponse>();
  const steer = spy<FactoryLaneSteerResponse>();
  const takeover = spy<FactoryLaneTakeoverResponse>();
  const laneWorkers = spy<FactoryLaneWorkersResponse>();
  const answer = spy<FactoryAnswerDecisionResponse>();
  const compile = spy<FactoryDraftSpecResponse>();
  const fetchDraft = spy<FactoryDraftResponse>();
  const dismissDraft = spy<FactoryDraftResponse>();
  const promote = spy<FactoryFollowupResponse>();
  const dismiss = spy<FactoryFollowupResponse>();
  const assign = spy<FactoryFollowupAssignResponse>();
  const pipelines = spy<{ pipelines: FactoryPipelineInfo[] }>();
  const pools = spy<{ pools: FactoryWorkerPool[] }>();
  const savePools = spy<FactoryWorkerPoolListResponse>();
  const select = spy<FactoryWorkerSelection>();
  const chief = spy<FactoryChiefResponse>();
  const crew = spy<FactoryCrewResponse>();
  const memory = spy<FactoryProjectMemoryResponse>();
  const outcomes = spy<FactoryOutcomesResponse>();
  const deps = {
    fetchState: state.fn,
    fetchLane: laneRead.fn,
    createLane: create.fn,
    closeLane: close.fn,
    pauseLane: pause.fn,
    resumeLane: resume.fn,
    steerLane: steer.fn,
    takeoverLane: takeover.fn,
    fetchLaneWorkers: laneWorkers.fn,
    answerDecision: answer.fn,
    compileDraftSpec: compile.fn,
    fetchDraft: fetchDraft.fn,
    dismissDraft: dismissDraft.fn,
    promoteFollowup: promote.fn,
    dismissFollowup: dismiss.fn,
    assignFollowup: assign.fn,
    fetchPipelines: pipelines.fn,
    fetchPools: pools.fn,
    savePools: savePools.fn,
    selectWorker: select.fn,
    ensureChief: chief.fn,
    fetchCrew: crew.fn,
    fetchMemory: memory.fn,
    fetchOutcomes: outcomes.fn,
  } as unknown as FactoryControllerDeps;
  const controller = new FactoryController(host, () => flags.shown, () => flags.enabled, deps);
  const spies = [state, laneRead, create, close, pause, resume, steer, takeover, laneWorkers, answer, compile, fetchDraft,
    dismissDraft, promote, dismiss, assign, pipelines, pools, savePools, select, chief, crew, memory, outcomes];
  const total = () => spies.reduce((count, each) => count + each.calls.length, 0);
  return {
    controller, host, flags, state, laneRead, create, close, pause, resume, steer, takeover, laneWorkers, answer, compile,
    fetchDraft, dismissDraft, promote, dismiss, assign, pipelines, pools, savePools, select, chief, crew, memory, outcomes, total,
  };
}

/** Lets every settled promise in the controller run its own callbacks; no clock is waited out. */
async function flush(turns = 8): Promise<void> {
  for (let index = 0; index < turns; index += 1) await Promise.resolve();
}

const NOW = "2026-11-04T12:00:00Z";

function lane(id: string, patch: Partial<FactoryLane> = {}): FactoryLane {
  return {
    id, title: `Lane ${id}`, prompt: "Do the work", group: "proj", repoDir: "/repo", cwd: "/repo",
    pipeline: { name: "default-sdlc", worktree: true, stages: [{ id: "plan", skill: "factory-plan", maxRetries: 2 }] },
    status: "running", currentStageId: "plan", stageRuns: [], loopEvents: [], loopCounts: {}, verdicts: [],
    stageVisits: {}, stageTimeMs: {}, transitions: [], createdAt: NOW, updatedAt: NOW, ...patch,
  };
}

function laneSummary(id: string, patch: Partial<FactoryLaneSummary> = {}): FactoryLaneSummary {
  return {
    id, title: `Lane ${id}`, group: "proj", repoDir: "/repo", cwd: "/repo", pipelineName: "default-sdlc", status: "running",
    stageCount: 1, loopCount: 0, stageVisits: {}, stageTimeMs: {}, transitions: [], createdAt: NOW, updatedAt: NOW, ...patch,
  };
}

function card(id: string, laneId: string, patch: Partial<FactoryDecision> = {}): FactoryDecision {
  return {
    id, laneId, stageId: "verify", loop: 1, kind: "approval", priority: 10,
    header: { project: "hui", lane: `Lane ${laneId}`, stage: "verify", loop: 1 },
    impact: { headline: "Merges the branch", detail: "Ships the change" },
    whatChanged: "Merged the branch.", whyBlocked: "Ships the change.", recommendation: "Merge it.",
    questions: [{ header: "Decision", question: "Merge the branch?", multiSelect: false, input: "options", options: [{ label: "Approve" }, { label: "Reject" }] }],
    options: [{ id: "approve", label: "Approve", recommended: true }, { id: "reject", label: "Reject" }],
    status: "open", createdAt: NOW, ...patch,
  };
}

function followup(id: string, patch: Partial<FactoryFollowup> = {}): FactoryFollowup {
  return {
    id, laneId: "l1", group: "proj", title: `Follow-up ${id}`, problem: "Something to fix later.", severity: "nit",
    files: [], promoted: false, status: "open", createdAt: NOW, ...patch,
  };
}

function draftSummary(id: string, patch: Partial<FactoryDraftSummary> = {}): FactoryDraftSummary {
  return {
    id, title: `Draft ${id}`, preview: "Do the drafted work.", group: "proj", createdAt: NOW, ...patch,
  };
}

function draftRecord(id: string, patch: Partial<FactoryDraft> = {}): FactoryDraft {
  return {
    id, title: `Draft ${id}`, spec: "# Spec\n\nDo the drafted work.", group: "proj", pipeline: "default-sdlc",
    pool: "quiet", status: "pending", sourceSessionId: "s1", createdAt: NOW, updatedAt: NOW, ...patch,
  };
}

function snapshot(revision: number, patch: Partial<FactoryStateResponse> = {}): FactoryStateResponse {
  return {
    revision, lanes: [], decisions: [], followups: [], drafts: [],
    counts: { lanes: 0, running: 0, waitingDecision: 0, paused: 0, openDecisions: 0, completed: 0, failed: 0, closed: 0 },
    ...patch,
  };
}

const inspection: FactoryWorktreeInspection = {
  path: "/tmp/wt", branch: "factory/l1", repository: "/repo", dirty: false, changedFiles: [], unpushedCommits: 0, risks: [],
};

const digest: FactoryChiefContext = { revision: 1, lanes: [], decisions: { open: 0, cards: [] }, memory: [], text: "" };

const pool: FactoryWorkerPool = { name: "default", workers: ["local"], strategy: "least-loaded" };

/** An outcome aggregate as `GET /__hui/factory/outcomes` answers it. */
function outcomesFixture(patch: Partial<FactoryOutcomesResponse> = {}): FactoryOutcomesResponse {
  return {
    lanes: 1, loopBacks: 2, loopBacksPerLane: 2, escalations: 0, escalatedLanes: 0, escalationRate: 0,
    verifyAttempts: 1, verifyFailed: 1, verifyRedRate: 1, shepherdRounds: 0,
    arenaWinners: 0, arenaSplits: 0, timeMs: 168_000, costUsd: 0.42, pipelines: [],
    ...patch,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

test("a Factory link focuses its decision card and draft row, and the same focus redraws nothing", () => {
  const { controller, host, total } = harness();
  controller.setDecisionFocus(" dec-1 ");
  controller.setDraftFocus("draft-1");
  assert.equal(controller.focusedDecisionId, "dec-1");
  assert.equal(controller.focusedDraftId, "draft-1");
  assert.equal(total(), 0, "focusing reads nothing from the gateway");
  const updates = host.updates;
  controller.setDecisionFocus("dec-1");
  controller.setDraftFocus("draft-1");
  assert.equal(host.updates, updates, "the same focus redraws nothing");
  controller.setDecisionFocus(null);
  controller.setDraftFocus("  ");
  assert.equal(controller.focusedDecisionId, null);
  assert.equal(controller.focusedDraftId, null);
  assert.equal(host.updates, updates + 2);
});

test("a controller that is off or off-screen asks the gateway nothing and leaves no timer", async () => {
  vi.useFakeTimers();
  for (const gate of [{ shown: true, enabled: false }, { shown: false, enabled: false }]) {
    const h = harness();
    h.flags.shown = gate.shown;
    h.flags.enabled = gate.enabled;
    h.controller.start();
    h.controller.refresh();
    h.controller.selectLane("l1");
    await h.controller.answerDecision("d1", { optionId: "approve" });
    await h.controller.pauseLane("l1");
    await h.controller.resumeLane("l1");
    h.controller.closeDialog = { laneId: "l1", title: "Lane l1" };
    await h.controller.confirmCloseLane();
    h.controller.dismissCloseDialog();
    await h.controller.steerLane("l1", "look at this");
    assert.equal(await h.controller.takeoverLane("l1"), undefined);
    await h.controller.promoteFollowup("f1");
    await h.controller.dismissFollowup("f1");
    await h.controller.assignFollowup("f1");
    await h.controller.reviewDraft("dr1");
    await h.controller.dismissDraft("dr1");
    assert.equal(await h.controller.createLane({ prompt: "Do it" }), undefined);
    await h.controller.sendToFactory("s1");
    assert.equal(await h.controller.launchSendDraft(), undefined);
    await h.controller.openChief();
    await h.controller.loadCrew();
    await h.controller.loadMemory("hui");
    await h.controller.loadPipelines();
    await h.controller.loadPipelinesFor([{}, { cwd: "/repo" }]);
    await h.controller.loadPools();
    await h.controller.savePools([pool]);
    await h.controller.checkSelection();
    assert.equal(h.total(), 0, "a dormant factory talks to no route");
    assert.equal(vi.getTimerCount(), 0, "a dormant factory leaves no poll timer behind");
    assert.equal(h.controller.sendPhase, "idle");
    assert.equal(h.controller.stateLoaded, false);
  }
});

test("Send to Factory works from an ordinary session: the Labs key alone decides, never whether the Factory page is in front", async () => {
  vi.useFakeTimers();
  const h = harness();
  h.flags.shown = false;
  h.flags.enabled = true;
  void h.controller.sendToFactory("s1");
  assert.equal(h.compile.calls.length, 1, "the page being hidden does not stop the draft compile");
  h.compile.calls[0]!.resolve({ title: "Drafted", spec: "# Spec", group: "proj" });
  await flush();
  assert.equal(h.controller.sendPhase, "ready");
  void h.controller.launchSendDraft();
  assert.equal(h.create.calls.length, 1, "and the confirmed form launches from that chat");
  assert.equal(arg<FactoryCreateLaneRequest>(h.create.calls[0]!, 0).title, "Drafted");
  h.create.calls[0]!.resolve({ lane: lane("l1"), decisions: [], artifacts: [] });
  await flush();
  assert.equal(h.controller.sendPhase, "launched");
  assert.equal(h.state.calls.length, 0, "the poll never runs for a hidden page");
  assert.equal(vi.getTimerCount(), 0);

  h.flags.enabled = false;
  h.flags.shown = true;
  h.controller.start();
  void h.controller.sendToFactory("s1");
  await h.controller.launchSendDraft();
  assert.equal(h.compile.calls.length, 1, "a closed Labs key offers no draft compile");
  assert.equal(h.create.calls.length, 1, "and launches nothing");
  assert.equal(h.state.calls.length, 0);
});

test("the poll reads one snapshot at a time and schedules the next only once the last settled", async () => {
  vi.useFakeTimers();
  const h = harness();
  h.controller.start();
  h.controller.start();
  assert.equal(h.state.calls.length, 1, "opening the page reads once, and a second start asks nothing");
  await vi.advanceTimersByTimeAsync(FACTORY_POLL_MS * 3);
  assert.equal(h.state.calls.length, 1, "a slow gateway is not asked again while its read is in flight");
  assert.equal(vi.getTimerCount(), 0, "no timer runs until the read settled");
  h.state.calls[0]!.resolve(snapshot(1));
  await flush();
  assert.equal(vi.getTimerCount(), 1, "the next poll is scheduled once the read settled");
  await vi.advanceTimersByTimeAsync(FACTORY_POLL_MS);
  assert.equal(h.state.calls.length, 2);
  h.state.calls[1]!.resolve(snapshot(2));
  await flush();
  h.controller.refresh();
  h.controller.refresh();
  assert.equal(h.state.calls.length, 3, "a manual refresh is single-flight too");
  h.state.calls[2]!.resolve(snapshot(3));
  await flush();
  assert.equal(vi.getTimerCount(), 1, "a refresh reschedules the one poll");
});

test("an unchanged snapshot redraws nothing, and a changed one redraws once", async () => {
  const h = harness();
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1")] }));
  await flush();
  assert.equal(h.host.updates, 1);
  assert.equal(h.controller.stateLoaded, true);
  h.controller.refresh();
  h.state.calls[1]!.resolve(snapshot(1, { lanes: [laneSummary("l1")] }));
  await flush();
  assert.equal(h.host.updates, 1, "the same revision and content redraw nothing");
  h.controller.refresh();
  h.state.calls[2]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { status: "completed" })] }));
  await flush();
  assert.equal(h.host.updates, 2, "the same revision with new content redraws");
  h.controller.refresh();
  h.state.calls[3]!.resolve(snapshot(2, { lanes: [laneSummary("l1", { status: "completed" })] }));
  await flush();
  assert.equal(h.host.updates, 3, "a newer revision redraws");
  assert.equal(h.controller.revision, 2);
});

test("the outcome aggregate is read once per ledger revision and project filter, and an unchanged poll asks nothing", async () => {
  vi.useFakeTimers();
  const h = harness();
  h.controller.start();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1")] }));
  await flush();
  assert.equal(h.outcomes.calls.length, 1, "the first snapshot reads the aggregate once");
  h.outcomes.calls[0]!.resolve(outcomesFixture());
  await flush();
  assert.equal(h.controller.outcomes?.lanes, 1);
  assert.equal(h.controller.outcomesError, "");

  // A poll that answered the same revision asks nothing for the aggregate again.
  await vi.advanceTimersByTimeAsync(FACTORY_POLL_MS);
  h.state.calls[1]!.resolve(snapshot(1, { lanes: [laneSummary("l1")] }));
  await flush();
  assert.equal(h.outcomes.calls.length, 1, "an unchanged poll asks nothing for the outcomes");

  // A moved revision reads it again.
  h.controller.refresh();
  h.state.calls[2]!.resolve(snapshot(2, { lanes: [laneSummary("l1")] }));
  await flush();
  assert.equal(h.outcomes.calls.length, 2);
  h.outcomes.calls[1]!.resolve(outcomesFixture({ lanes: 2 }));
  await flush();
  assert.equal(h.controller.outcomes?.lanes, 2);

  // The project filter narrows it at once, instead of on the next poll.
  h.controller.setGroupFilter("ops");
  assert.equal(h.outcomes.calls.length, 3);
  assert.equal(arg(h.outcomes.calls[2]!, 0), "ops");
  h.outcomes.calls[2]!.resolve(outcomesFixture({ lanes: 0, pipelines: [] }));
  await flush();
  assert.equal(h.controller.outcomes?.lanes, 0);
  // The next poll with the same revision and filter asks nothing either.
  h.controller.refresh();
  h.state.calls[3]!.resolve(snapshot(2, { lanes: [laneSummary("l1")] }));
  await flush();
  assert.equal(h.outcomes.calls.length, 3);
});

test("a failed outcome read says why and asks again on the next poll instead of keeping the failure", async () => {
  const h = harness();
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1));
  await flush();
  h.outcomes.calls[0]!.reject(new Error("outcomes unreachable"));
  await flush();
  assert.equal(h.controller.outcomesError, "outcomes unreachable");
  assert.equal(h.controller.outcomes === undefined, true, "a failed read shows no aggregate at all");
  h.controller.refresh();
  h.state.calls[1]!.resolve(snapshot(1));
  await flush();
  assert.equal(h.outcomes.calls.length, 2, "the same revision reads again after a failure");
  h.outcomes.calls[1]!.resolve(outcomesFixture({ lanes: 3 }));
  await flush();
  assert.equal(h.controller.outcomesError, "");
  assert.equal(h.controller.outcomes?.lanes, 3);
});

test("a later failed read keeps the aggregate it already has and says why, and the next poll asks again", async () => {
  const h = harness();
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1));
  await flush();
  h.outcomes.calls[0]!.resolve(outcomesFixture({ lanes: 2 }));
  await flush();
  assert.equal(h.controller.outcomes?.lanes, 2);

  h.controller.refresh();
  h.state.calls[1]!.resolve(snapshot(2));
  await flush();
  h.outcomes.calls[1]!.reject(new Error("outcomes unreachable"));
  await flush();
  assert.equal(h.controller.outcomesError, "outcomes unreachable", "the failure is drawn beside the aggregate still held");
  assert.equal(h.controller.outcomes?.lanes, 2, "the last aggregate stays on screen instead of blanking the section");

  h.controller.refresh();
  h.state.calls[2]!.resolve(snapshot(2));
  await flush();
  assert.equal(h.outcomes.calls.length, 3, "the same revision reads again after the failure");
  h.outcomes.calls[2]!.resolve(outcomesFixture({ lanes: 2 }));
  await flush();
  assert.equal(h.controller.outcomesError, "");
});

test("an outcome read still in flight when the page is left is asked for again on return, and its aggregate lands", async () => {
  const h = harness();
  h.controller.start();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1")] }));
  await flush();
  assert.equal(h.outcomes.calls.length, 1, "the snapshot reads the aggregate once");

  // The operator leaves the page before the read settles: the stop aborts it and forgets what it claimed to read for.
  h.controller.stop();
  assert.equal(arg<AbortSignal>(h.outcomes.calls[0]!, 1).aborted, true, "the stop aborts the read in flight");
  h.controller.start();
  h.state.calls[1]!.resolve(snapshot(1, { lanes: [laneSummary("l1")] }));
  await flush();
  assert.equal(h.outcomes.calls.length, 2, "the same revision is read again after the aborted read");
  h.outcomes.calls[1]!.resolve(outcomesFixture({ lanes: 1 }));
  await flush();
  assert.equal(h.controller.outcomes?.lanes, 1, "the aggregate the return read answered lands");
  assert.equal(h.controller.outcomesError, "");
});

test("a project pill switched while the page was left asks for its own aggregate on return instead of the other scope's", async () => {
  const h = harness();
  h.controller.start();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1")] }));
  await flush();
  h.outcomes.calls[0]!.resolve(outcomesFixture({ lanes: 3 }));
  await flush();
  assert.equal(h.controller.outcomes?.lanes, 3);

  // The pill narrows to ops, whose read is still pending when the operator leaves the page.
  h.controller.setGroupFilter("ops");
  assert.equal(h.outcomes.calls.length, 2);
  assert.equal(arg(h.outcomes.calls[1]!, 0), "ops");
  h.controller.stop();
  h.controller.start();
  h.state.calls[1]!.resolve(snapshot(1, { lanes: [laneSummary("l1")] }));
  await flush();
  assert.equal(h.outcomes.calls.length, 3, "the ops read the stop aborted is asked again");
  assert.equal(arg(h.outcomes.calls[2]!, 0), "ops");
  h.outcomes.calls[2]!.resolve(outcomesFixture({ lanes: 0, pipelines: [] }));
  await flush();
  assert.equal(h.controller.outcomes?.lanes, 0, "the section ends on the ops aggregate, not the all-groups one it still held");
});

test("a failed read keeps the last snapshot with its error, and the poll asks again while the factory is live", async () => {
  vi.useFakeTimers();
  const h = harness();
  h.controller.start();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1")] }));
  await flush();
  await vi.advanceTimersByTimeAsync(FACTORY_POLL_MS);
  h.state.calls[1]!.reject(new Error("gateway unreachable"));
  await flush();
  assert.equal(h.controller.stateError, "gateway unreachable");
  assert.equal(h.controller.revision, 1, "the last snapshot is kept");
  assert.equal(h.controller.lanes.length, 1);
  await vi.advanceTimersByTimeAsync(FACTORY_POLL_MS);
  assert.equal(h.state.calls.length, 3, "the poll asked again after the failed read");
  h.state.calls[2]!.resolve(snapshot(2, { lanes: [laneSummary("l1")] }));
  await flush();
  assert.equal(h.controller.stateError, "");
  assert.equal(h.controller.revision, 2);

  h.flags.shown = false;
  await vi.advanceTimersByTimeAsync(FACTORY_POLL_MS);
  assert.equal(h.state.calls.length, 3, "a page the app left is not polled");
  assert.equal(vi.getTimerCount(), 0);
  h.flags.shown = true;
  h.controller.start();
  assert.equal(h.state.calls.length, 4, "the poll stopped itself, so opening the page again starts it");
});

test("the same failure redraws nothing", async () => {
  const h = harness();
  h.controller.refresh();
  h.state.calls[0]!.reject(new Error("gateway unreachable"));
  await flush();
  assert.equal(h.controller.stateError, "gateway unreachable");
  const updates = h.host.updates;
  h.controller.refresh();
  h.state.calls[1]!.reject(new Error("gateway unreachable"));
  await flush();
  assert.equal(h.host.updates, updates, "a failure the page already shows redraws nothing");
});

test("stop and disconnect clear the timer and abort the reads in flight", async () => {
  vi.useFakeTimers();
  const h = harness();
  h.controller.start();
  const stateSignal = arg<AbortSignal>(h.state.calls[0]!, 0);
  assert.equal(stateSignal.aborted, false);
  h.controller.selectLane("l1");
  const laneSignal = arg<AbortSignal>(h.laneRead.calls[0]!, 1);
  h.controller.stop();
  assert.equal(stateSignal.aborted, true);
  assert.equal(laneSignal.aborted, true);
  assert.equal(vi.getTimerCount(), 0);
  h.state.calls[0]!.reject(new DOMException("aborted", "AbortError"));
  h.laneRead.calls[0]!.reject(new DOMException("aborted", "AbortError"));
  await flush();
  assert.equal(h.controller.stateError, "", "a read the controller aborted is not a failure to show");
  assert.equal(h.controller.laneError, "");
  assert.equal(h.controller.lane, undefined);
  assert.equal(vi.getTimerCount(), 0, "an aborted read schedules no poll");

  h.controller.start();
  const next = arg<AbortSignal>(h.state.calls[1]!, 0);
  h.controller.hostDisconnected();
  assert.equal(next.aborted, true);
  assert.equal(vi.getTimerCount(), 0);
});

test("answering a card sends its payload once and merges the card and lane the gateway answers", async () => {
  const h = harness();
  h.controller.refresh();
  const open = card("d1", "l1");
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { status: "waiting_decision" })], decisions: [open] }));
  await flush();
  h.controller.selectLane("l1");
  h.laneRead.calls[0]!.resolve({ lane: lane("l1", { status: "waiting_decision" }), decisions: [open], artifacts: [] });
  await flush();

  const answering = h.controller.answerDecision("d1", { optionId: " approve ", text: "  " });
  assert.equal(h.answer.calls.length, 1);
  const request = arg<FactoryAnswerDecisionRequest>(h.answer.calls[0]!, 1);
  assert.equal(arg<string>(h.answer.calls[0]!, 0), "d1");
  assert.equal(request.optionId, "approve");
  assert.equal(request.text, undefined);
  assert.match(String(request.requestId), /\S/u);
  assert.equal(h.controller.answeringIds.has("d1"), true);
  assert.equal(h.controller.busyDecisionIds.has("d1"), true);
  await h.controller.answerDecision("d1", { optionId: "approve" });
  assert.equal(h.answer.calls.length, 1, "a second click while the answer is in flight asks nothing");

  const answered: FactoryDecision = { ...open, status: "answered", answer: { optionId: "approve", answeredAt: NOW } };
  h.answer.calls[0]!.resolve({ decision: answered, lane: lane("l1", { status: "running" }) });
  await answering;
  assert.equal(h.controller.answeringIds.size, 0);
  assert.equal(h.controller.busyDecisionIds.size, 0);
  assert.equal(h.controller.decisions[0]!.status, "answered");
  assert.equal(h.controller.laneDecisions[0]!.status, "answered");
  assert.equal(h.controller.lanes[0]!.status, "running");
  assert.equal(h.controller.lane?.status, "running");
  assert.equal(h.controller.actionError, "");

  await h.controller.answerDecision("d1", { optionId: "  " });
  assert.equal(h.answer.calls.length, 1, "an answer with neither an option nor words sends nothing");
  assert.equal(h.controller.actionError, "Pick an option or type an answer.");
});

test("answering a card with structured questionnaire replies sends the answers payload", async () => {
  const h = harness();
  h.controller.refresh();
  const open = card("d1", "l1");
  h.state.calls[0]!.resolve(snapshot(1, { decisions: [open] }));
  await flush();
  const answering = h.controller.answerDecision("d1", {
    answers: [
      { header: " Scope ", selected: [" Api ", ""], custom: " note " },
      { header: "Blank", selected: [], custom: " " },
    ],
  });
  assert.equal(h.answer.calls.length, 1);
  const request = arg<FactoryAnswerDecisionRequest>(h.answer.calls[0]!, 1);
  assert.deepEqual(request.answers, [{ header: "Scope", selected: ["Api"], custom: "note" }]);
  assert.equal(request.optionId, undefined);
  assert.equal(request.text, undefined);
  assert.match(String(request.requestId), /\S/u);
  const answered: FactoryDecision = { ...open, status: "answered", answer: { answers: request.answers, answeredAt: NOW } };
  h.answer.calls[0]!.resolve({ decision: answered, lane: lane("l1", { status: "running" }) });
  await answering;
  assert.equal(h.controller.decisions[0]!.status, "answered");
  assert.deepEqual(h.controller.decisions[0]!.answer?.answers, [{ header: "Scope", selected: ["Api"], custom: "note" }]);
});

test("a resend of the same answer reuses its request id, a different answer gets its own, and a failure keeps its sentence", async () => {
  const h = harness();
  const first = h.controller.answerDecision("d1", { optionId: "approve" });
  const firstId = arg<FactoryAnswerDecisionRequest>(h.answer.calls[0]!, 1).requestId;
  h.answer.calls[0]!.reject(new Error("Could not deliver the answer."));
  await first;
  assert.equal(h.controller.actionError, "Could not deliver the answer.");
  assert.equal(h.controller.busyDecisionIds.size, 0, "a failed answer frees the card for a retry");

  const retry = h.controller.answerDecision("d1", { optionId: "approve" });
  assert.equal(arg<FactoryAnswerDecisionRequest>(h.answer.calls[1]!, 1).requestId, firstId, "the retry resends the same request id");
  h.answer.calls[1]!.reject(new Error("Could not deliver the answer."));
  await retry;

  const other = h.controller.answerDecision("d1", { text: "do this instead" });
  const otherRequest = arg<FactoryAnswerDecisionRequest>(h.answer.calls[2]!, 1);
  assert.notEqual(otherRequest.requestId, firstId);
  assert.equal(otherRequest.optionId, undefined);
  assert.equal(otherRequest.text, "do this instead");
  h.answer.calls[2]!.resolve({ decision: card("d1", "l1", { status: "answered" }), lane: lane("l1") });
  await other;
});

test("a worktree-risk refusal reloads the lane, selects the guard card it raised and says so in the notice", async () => {
  const h = harness();
  h.controller.refresh();
  const stop = card("d1", "l1", {
    questions: [{ header: "Decision", question: "Close the lane?", multiSelect: false, input: "options", options: [{ label: "Close the lane" }] }],
    options: [{ id: "abort", label: "Close the lane", recommended: true }],
  });
  const guard = card("d2", "l1", {
    impact: { headline: "Lane worktree has work to lose", detail: "The checkout holds work." },
    questions: [{ header: "Decision", question: "What happens to the work?", multiSelect: false, input: "options", options: [{ label: "Keep the lane open" }, { label: "Close and discard the worktree" }] }],
    options: [{ id: "keep", label: "Keep the lane open", recommended: true }, { id: "discard", label: "Close and discard the worktree" }],
  });
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { status: "waiting_decision" })], decisions: [stop] }));
  await flush();

  const answering = h.controller.answerDecision("d1", { optionId: "abort" });
  assert.equal(h.answer.calls.length, 1);
  const message = "The lane's worktree has uncommitted or unpushed work.";
  h.answer.calls[0]!.reject(new GatewayHttpError(409, message, {
    error: message,
    code: "worktree-risk",
    risks: ["dirty"],
    worktree: { ...inspection, dirty: true, changedFiles: ["src/store.ts"], risks: ["dirty"] },
  }));
  await flush();
  assert.equal(h.laneRead.calls.length, 1, "the refused answer reloads the lane's cards");
  assert.equal(arg<string>(h.laneRead.calls[0]!, 0), "l1");
  h.laneRead.calls[0]!.resolve({ lane: lane("l1", { status: "waiting_decision" }), decisions: [stop, guard], artifacts: [] });
  await answering;

  assert.equal(h.controller.actionError, "", "the guard's refusal is not the red alert");
  assert.match(h.controller.actionNotice, /still holds work/u);
  assert.match(h.controller.actionNotice, /card below decides what happens to it/u);
  assert.equal(h.controller.focusedDecisionId, "d2", "the card that can finish the job is selected");
  assert.equal(h.controller.decisions.some((decision) => decision.id === "d2"), true);
  assert.equal(h.controller.busyDecisionIds.size, 0);
});

test("a different 409 refusal, or a worktree-risk reload with no second card, keeps the red alert", async () => {
  const h = harness();
  h.controller.refresh();
  const open = card("d1", "l1");
  h.state.calls[0]!.resolve(snapshot(1, { decisions: [open] }));
  await flush();

  const other = h.controller.answerDecision("d1", { optionId: "approve" });
  h.answer.calls[0]!.reject(new GatewayHttpError(409, "That decision already has a different answer.", {
    error: "That decision already has a different answer.", code: "already-answered",
  }));
  await other;
  assert.equal(h.controller.actionError, "That decision already has a different answer.");
  assert.equal(h.controller.actionNotice, "");
  assert.equal(h.laneRead.calls.length, 0, "another 409 does not reload the lane");
  assert.equal(h.controller.focusedDecisionId, null);

  const message = "The lane's worktree has uncommitted or unpushed work.";
  const guarded = h.controller.answerDecision("d1", { optionId: "approve" });
  h.answer.calls[1]!.reject(new GatewayHttpError(409, message, { error: message, code: "worktree-risk", risks: ["unpushed"] }));
  await flush();
  assert.equal(h.laneRead.calls.length, 1);
  h.laneRead.calls[0]!.resolve({ lane: lane("l1"), decisions: [open], artifacts: [] });
  await guarded;
  assert.equal(h.controller.actionError, message, "with no second card the refusal stays the alert");
  assert.equal(h.controller.actionNotice, "");
  assert.equal(h.controller.focusedDecisionId, null);
});

test("answering with the keepalive option forwards it and keeps the same request id for the same answer", async () => {
  const h = harness();
  const answering = h.controller.answerDecision("d1", { optionId: "approve" }, { keepalive: true });
  assert.equal(h.answer.calls.length, 1);
  const first = arg<FactoryAnswerDecisionRequest>(h.answer.calls[0]!, 1);
  assert.deepEqual(arg<{ keepalive?: boolean } | undefined>(h.answer.calls[0]!, 2), { keepalive: true });
  h.answer.calls[0]!.reject(new Error("Could not deliver the answer."));
  await answering;

  const retry = h.controller.answerDecision("d1", { optionId: "approve" });
  assert.equal(h.answer.calls.length, 2);
  assert.equal(arg<FactoryAnswerDecisionRequest>(h.answer.calls[1]!, 1).requestId, first.requestId, "a normal retry resends the keepalive answer's request id");
  assert.equal(arg<{ keepalive?: boolean } | undefined>(h.answer.calls[1]!, 2), undefined, "a normal answer forwards no keepalive option");
  h.answer.calls[1]!.resolve({ decision: card("d1", "l1", { status: "answered" }), lane: lane("l1") });
  await retry;
});

test("a keepalive flush answers even once the page is gone, while an ordinary answer stays gated", async () => {
  const h = harness();
  h.flags.shown = false;
  await h.controller.answerDecision("d1", { optionId: "approve" });
  assert.equal(h.answer.calls.length, 0, "an ordinary answer on a hidden page asks the gateway nothing");

  const flushed = h.controller.answerDecision("d1", { optionId: "approve" }, { keepalive: true });
  assert.equal(h.answer.calls.length, 1, "the teardown flush still forwards the pending answer");
  assert.deepEqual(arg<{ keepalive?: boolean } | undefined>(h.answer.calls[0]!, 2), { keepalive: true });
  await h.controller.answerDecision("d1", { optionId: "approve" }, { keepalive: true });
  assert.equal(h.answer.calls.length, 1, "busyDecisionIds still guards a second keepalive flush");

  h.answer.calls[0]!.resolve({ decision: card("d1", "l1", { status: "answered" }), lane: lane("l1") });
  await flushed;
  assert.equal(h.controller.busyDecisionIds.size, 0);
  assert.equal(h.controller.decisions[0]?.status, "answered", "the flushed answer still merges its card");
});

test("the lane in front is read again when the snapshot's revision moved, and a slower answer for a lane left is dropped", async () => {
  const h = harness();
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1")], decisions: [card("d1", "l1")] }));
  await flush();
  h.controller.selectLane("l1");
  assert.equal(h.laneRead.calls.length, 1);
  assert.equal(h.controller.laneLoading, true);
  h.laneRead.calls[0]!.resolve({ lane: lane("l1"), decisions: [card("d1", "l1")], artifacts: [] });
  await flush();
  assert.equal(h.controller.lane?.id, "l1");
  assert.deepEqual(h.controller.laneDecisions.map((each) => each.id), ["d1"]);
  assert.equal(h.controller.laneLoading, false);

  h.controller.refresh();
  h.state.calls[1]!.resolve(snapshot(1, { lanes: [laneSummary("l1")], decisions: [card("d1", "l1")] }));
  await flush();
  assert.equal(h.laneRead.calls.length, 1, "an unchanged revision reads no lane again");
  h.controller.refresh();
  h.state.calls[2]!.resolve(snapshot(2, { lanes: [laneSummary("l1", { status: "completed" })], decisions: [card("d1", "l1")] }));
  await flush();
  assert.equal(h.laneRead.calls.length, 2, "a moved revision reads the lane again");

  h.controller.selectLane(null);
  h.laneRead.calls[1]!.resolve({ lane: lane("l1"), decisions: [], artifacts: [] });
  await flush();
  assert.equal(h.controller.lane, undefined);
  assert.equal(h.controller.laneDecisions.length, 0);

  h.controller.selectLane("l1");
  h.controller.selectLane("l2");
  h.laneRead.calls[2]!.resolve({ lane: lane("l1"), decisions: [], artifacts: [] });
  await flush();
  assert.equal(h.controller.selectedLaneId, "l2");
  assert.equal(h.controller.lane, undefined, "an answer for the lane the operator left is dropped");
});

test("pausing, resuming and steering a lane merge what the gateway answers into the lane and the list", async () => {
  const h = harness();
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1")] }));
  await flush();
  h.controller.selectLane("l1");
  h.laneRead.calls[0]!.resolve({ lane: lane("l1"), decisions: [], artifacts: [] });
  await flush();

  const pause = h.controller.pauseLane("l1");
  assert.equal(h.pause.calls.length, 1);
  assert.equal(h.controller.busyLaneIds.has("l1"), true);
  await h.controller.resumeLane("l1");
  assert.equal(h.resume.calls.length, 0, "a second control on the same lane waits for the first");
  h.pause.calls[0]!.resolve({ lane: lane("l1", { status: "paused", pausedAt: NOW }), decisions: [], artifacts: [] });
  await pause;
  assert.equal(h.controller.lane?.status, "paused");
  assert.equal(h.controller.lanes[0]!.status, "paused");
  assert.equal(h.controller.busyLaneIds.size, 0);

  const resume = h.controller.resumeLane("l1");
  h.resume.calls[0]!.resolve({ lane: lane("l1", { status: "running" }), decisions: [], artifacts: [] });
  await resume;
  assert.equal(h.controller.lane?.status, "running");
  assert.equal(h.controller.lanes[0]!.status, "running");

  assert.equal(await h.controller.steerLane("l1", "   "), false, "blank text is never taken");
  assert.equal(h.controller.actionError, "Type a message for the lane leader.");
  assert.equal(h.steer.calls.length, 0);
  const steering = h.controller.steerLane("l1", "  look at the tests ");
  assert.deepEqual(arg<{ text: string }>(h.steer.calls[0]!, 1), { text: "look at the tests" });
  h.steer.calls[0]!.resolve({ lane: lane("l1"), queued: false });
  assert.equal(await steering, true, "an idle leader took the steer");
  assert.equal(h.controller.actionNotice, "Message sent.");

  // A leader mid-turn queues the steer behind its run, and the notice says it waits for the end of that turn.
  const queuedSteer = h.controller.steerLane("l1", "check the login test");
  h.steer.calls[1]!.resolve({ lane: lane("l1"), queued: true });
  assert.equal(await queuedSteer, true);
  assert.equal(h.controller.actionNotice, "Message queued. It reaches the leader when its turn ends.");

  // A leader that still refuses the steer keeps the gateway's one sentence in `actionError` and answers false, so the
  // view keeps what the operator typed. Starting it clears the notice the queued steer left, so that notice cannot
  // come back once the error is dismissed.
  const refused = h.controller.steerLane("l1", "look at the tests again");
  h.steer.calls[2]!.reject(new GatewayHttpError(409, "The steered messages are being sent now. Try again in a moment."));
  assert.equal(await refused, false);
  assert.equal(h.controller.actionError, "The steered messages are being sent now. Try again in a moment.");
  assert.equal(h.controller.actionNotice, "", "a failed action clears the notice an earlier one set");
  assert.equal(h.controller.busyLaneIds.size, 0);
});

test("closing a finished lane asks first: the dialog names it, the guard's refusal keeps it open and the forced close takes it", async () => {
  const h = harness();
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { title: "Close the old reader", status: "completed" })] }));
  await flush();

  // Asking names the lane before anything is posted, and clears the last action's messages.
  h.controller.actionNotice = "Follow-up promoted.";
  h.controller.actionError = "Something earlier.";
  h.controller.requestCloseLane("l1");
  assert.deepEqual(h.controller.closeDialog, { laneId: "l1", title: "Close the old reader" });
  assert.equal(h.controller.actionError, "");
  assert.equal(h.controller.actionNotice, "");
  assert.equal(h.close.calls.length, 0, "asking the question sends nothing");

  // Confirming posts the empty body the gateway reads; the close settles, merges the lane and says so.
  const settled = h.controller.confirmCloseLane();
  assert.deepEqual(arg<{ force?: boolean }>(h.close.calls[0]!, 1), {}, "a plain close sends the empty body the gateway reads");
  h.close.calls[0]!.resolve({ lane: lane("l1", { status: "closed", closedAt: NOW }) });
  await settled;
  assert.equal(h.controller.closeDialog, undefined);
  assert.equal(h.controller.lanes[0]!.status, "closed");
  assert.equal(h.controller.actionNotice, "Closed Lane l1.");
  assert.equal(h.controller.actionError, "");
  assert.equal(h.controller.closePending, false);
  assert.equal(h.controller.busyLaneIds.size, 0);

  // The guard refuses the checkout: the dialog stays up with the lines the refusal composes and the page's banner
  // stays quiet.
  const message = "The lane's worktree has uncommitted or unpushed work.";
  const dirty = { ...inspection, dirty: true, changedFiles: ["src/store.ts", "src/readers.ts"], unpushedCommits: 2, risks: ["dirty", "unpushed"] };
  h.controller.requestCloseLane("l1");
  const confirming = h.controller.confirmCloseLane();
  assert.deepEqual(arg<{ force?: boolean }>(h.close.calls[1]!, 1), {});
  assert.equal(h.controller.closePending, true);
  h.controller.dismissCloseDialog();
  assert.ok(h.controller.closeDialog, "a dismiss while the close is in flight is ignored");
  h.controller.requestCloseLane("l1");
  assert.ok(h.controller.closeDialog, "and the dialog it named stays the one it named");
  h.close.calls[1]!.reject(new GatewayHttpError(409, message, { error: message, code: "worktree-risk", risks: ["dirty", "unpushed"], worktree: dirty }));
  await confirming;
  assert.equal(h.controller.closePending, false);
  assert.equal(h.controller.busyLaneIds.size, 0);
  assert.deepEqual(h.controller.closeDialog, {
    laneId: "l1",
    title: "Lane l1",
    riskLines: ["Uncommitted changes in 2 files: src/store.ts, src/readers.ts.", "2 unpushed commits on factory/l1."],
    error: message,
  });
  assert.equal(h.controller.actionError, "", "the dialog says why; the page's alert does not repeat it");

  // The forced close discards the checkout: the lane merges as closed, the dialog clears and the notice names it.
  const forced = h.controller.confirmCloseLane(true);
  assert.deepEqual(arg<{ force?: boolean }>(h.close.calls[2]!, 1), { force: true });
  h.close.calls[2]!.resolve({ lane: lane("l1", { status: "closed", closedAt: NOW }) });
  await forced;
  assert.equal(h.controller.closeDialog, undefined);
  assert.equal(h.controller.lanes[0]!.status, "closed");
  assert.equal(h.controller.actionNotice, "Closed Lane l1.");
  assert.equal(h.controller.actionError, "");

  // A cleanup that left the checkout behind still says so, with the close already committed.
  h.controller.requestCloseLane("l1");
  const leftBehind = h.controller.confirmCloseLane(true);
  h.close.calls[3]!.resolve({
    lane: lane("l1", { status: "closed", closedAt: NOW }),
    cleanup: { removed: false, risks: ["dirty"], inspection, error: "Could not remove the worktree." },
  });
  await leftBehind;
  assert.equal(h.controller.closeDialog, undefined);
  assert.equal(h.controller.actionError, "Could not remove the worktree.");

  // A refusal that is not the guard's closes the dialog and reports its sentence as any other lane action does.
  h.controller.requestCloseLane("l1");
  const refusedOther = h.controller.confirmCloseLane();
  h.close.calls[4]!.reject(new Error("The lane has no leader session."));
  await refusedOther;
  assert.equal(h.controller.closeDialog, undefined);
  assert.equal(h.controller.actionError, "The lane has no leader session.");

  // Dismissing a dialog nothing is waiting on drops it and writes nothing more.
  h.controller.requestCloseLane("l1");
  h.controller.dismissCloseDialog();
  assert.equal(h.controller.closeDialog, undefined);
  assert.equal(h.close.calls.length, 5, "a dismissed confirmation posts nothing");
});

test("a close confirmation answers only its own lane, and a lane the ledger does not hold opens none", async () => {
  const h = harness();
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { title: "Close the old reader", status: "completed" })] }));
  await flush();

  // A lane neither the Task View nor the list holds says so in the page's alert and opens no dialog.
  h.controller.requestCloseLane("gone");
  assert.equal(h.controller.actionError, "That lane is no longer in the ledger.");
  assert.equal(h.controller.closeDialog, undefined);
  assert.equal(h.close.calls.length, 0);

  // A second confirm while the first is in flight is ignored and sends nothing twice.
  h.controller.requestCloseLane("l1");
  const confirming = h.controller.confirmCloseLane();
  assert.equal(h.close.calls.length, 1);
  h.controller.requestCloseLane("l1");
  await h.controller.confirmCloseLane(true);
  assert.equal(h.close.calls.length, 1, "the close in flight is the only one sent");

  // A guard refusal writes the dialog the close answered and no other, even if another lane's dialog is now open.
  const message = "The lane's worktree has uncommitted or unpushed work.";
  const other = { laneId: "l2", title: "Another lane" };
  h.controller.closeDialog = other;
  h.close.calls[0]!.reject(new GatewayHttpError(409, message, {
    error: message,
    code: "worktree-risk",
    risks: ["dirty"],
    worktree: { ...inspection, dirty: true, changedFiles: ["src/store.ts"], risks: ["dirty"] },
  }));
  await confirming;
  assert.deepEqual(h.controller.closeDialog, other, "another lane's dialog is left exactly as it was");
  assert.equal(h.controller.closePending, false);
  assert.equal(h.controller.actionError, "", "the guard's refusal is the dialog's news, not the page's");

  // A lane the ledger no longer has (404) closes the dialog and keeps the gateway's own sentence in the alert.
  h.controller.requestCloseLane("l1");
  const vanished = h.controller.confirmCloseLane();
  h.close.calls[1]!.reject(new GatewayHttpError(404, "Unknown factory lane: l1", { error: "Unknown factory lane: l1", code: "not-found" }));
  await vanished;
  assert.equal(h.controller.closeDialog, undefined);
  assert.equal(h.controller.actionError, "Unknown factory lane: l1");
  assert.equal(h.controller.busyLaneIds.size, 0);
});

test("a Task View opened by address names its own lane in the close confirmation, with the list still empty", async () => {
  const finished = "lane-e2e-finished";
  const h = harness();
  h.controller.selectLane(finished);
  h.laneRead.calls[0]!.resolve({ lane: lane(finished, { title: "Close the old reader", status: "completed" }), decisions: [], artifacts: [] });
  await flush();
  assert.equal(h.controller.lanes.length, 0, "no snapshot was read: the lane is known from its own route");

  h.controller.requestCloseLane(finished);
  assert.deepEqual(h.controller.closeDialog, { laneId: finished, title: "Close the old reader" });
  const closing = h.controller.confirmCloseLane(true);
  assert.deepEqual(arg<{ force?: boolean }>(h.close.calls[0]!, 1), { force: true });
  h.close.calls[0]!.resolve({ lane: lane(finished, { title: "Close the old reader", status: "closed", closedAt: NOW }) });
  await closing;
  assert.equal(h.controller.closeDialog, undefined);
  assert.equal(h.controller.lane?.status, "closed", "the open Task View draws the lane the close settled");
  assert.equal(h.controller.actionNotice, "Closed Close the old reader.");
});

test("takeover answers the navigation target, merges the paused lane, and answers nothing on a refusal", async () => {
  const h = harness();
  const pending = h.controller.takeoverLane("l1");
  const target = { kind: "session" as const, id: "s1" };
  h.takeover.calls[0]!.resolve({ lane: lane("l1", { status: "paused", pausedAt: NOW }), sessionId: "s1", target });
  const response = await pending;
  assert.deepEqual(response, { lane: lane("l1", { status: "paused", pausedAt: NOW }), sessionId: "s1", target });
  assert.equal(h.controller.lanes[0]!.status, "paused");

  const refused = h.controller.takeoverLane("l2");
  h.takeover.calls[1]!.reject(new Error("This lane has no leader session yet."));
  assert.equal(await refused, undefined);
  assert.equal(h.controller.actionError, "This lane has no leader session yet.");
  assert.equal(h.controller.busyLaneIds.size, 0);
});

test("taking over a worker names its session, and the lane's detail reads its live workers beside the leader", async () => {
  const h = harness();
  h.controller.selectLane("l1");
  assert.deepEqual(arg<string>(h.laneRead.calls[0]!, 0), "l1");
  h.laneRead.calls[0]!.resolve({ lane: lane("l1"), decisions: [], artifacts: [] });
  await flush();
  assert.deepEqual(arg<string>(h.laneWorkers.calls[0]!, 0), "l1", "the lane's workers are read with its detail");
  h.laneWorkers.calls[0]!.resolve({ workers: [{ id: "w1", title: "Implement the split", status: "running", updatedAt: NOW }] });
  await flush();
  assert.deepEqual(h.controller.laneWorkers.map(({ id }) => id), ["w1"]);

  const target = { kind: "session" as const, id: "w1" };
  const pending = h.controller.takeoverLane("l1", "w1");
  assert.deepEqual(arg<{ sessionId: string }>(h.takeover.calls[0]!, 1), { sessionId: "w1" });
  h.takeover.calls[0]!.resolve({ lane: lane("l1", { status: "paused", pausedAt: NOW }), sessionId: "w1", target });
  assert.deepEqual(await pending, { lane: lane("l1", { status: "paused", pausedAt: NOW }), sessionId: "w1", target });

  // A workers read that fails leaves the lane's own takeover in place instead of failing the lane.
  h.controller.selectLane("l1");
  h.laneRead.calls[1]!.resolve({ lane: lane("l1"), decisions: [], artifacts: [] });
  await flush();
  h.laneWorkers.calls[1]!.reject(new Error("workers unavailable"));
  await flush();
  assert.deepEqual(h.controller.laneWorkers, []);
  assert.equal(h.controller.laneError, "");
});

test("a worker a leader spawns appears on the next poll, without the lane's detail being read again", async () => {
  const h = harness();
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1")] }));
  await flush();
  h.controller.selectLane("l1");
  h.laneRead.calls[0]!.resolve({ lane: lane("l1"), decisions: [], artifacts: [] });
  await flush();
  assert.equal(h.laneRead.calls.length, 1);
  h.laneWorkers.calls[0]!.resolve({ workers: [] });
  await flush();
  assert.deepEqual(h.controller.laneWorkers, []);

  // The leader spawns a worker and nothing else moves: the ledger revision is the one the last poll already read.
  h.controller.refresh();
  h.state.calls[1]!.resolve(snapshot(1, { lanes: [laneSummary("l1")] }));
  await flush();
  assert.equal(h.laneRead.calls.length, 1, "an unmoved revision reads no lane detail again");
  assert.equal(h.laneWorkers.calls.length, 2, "the worker sessions are read with the poll");
  assert.deepEqual(arg<string>(h.laneWorkers.calls[1]!, 0), "l1");
  h.laneWorkers.calls[1]!.resolve({ workers: [{ id: "w-late", title: "Audit the retry path", status: "running", updatedAt: NOW }] });
  await flush();
  assert.deepEqual(h.controller.laneWorkers.map(({ id }) => id), ["w-late"], "the worker row appears without a reload");

  // The same workers on the next poll are assigned to nothing and redraw nothing.
  const redraws = h.host.updates;
  h.controller.refresh();
  h.state.calls[2]!.resolve(snapshot(1, { lanes: [laneSummary("l1")] }));
  await flush();
  h.laneWorkers.calls[2]!.resolve({ workers: [{ id: "w-late", title: "Audit the retry path", status: "running", updatedAt: NOW }] });
  await flush();
  assert.equal(h.host.updates, redraws, "a poll that answered the workers already drawn redraws nothing");

  // A workers read that fails keeps the row already drawn, and leaves the lane's own detail alone.
  h.controller.refresh();
  h.state.calls[3]!.resolve(snapshot(1, { lanes: [laneSummary("l1")] }));
  await flush();
  h.laneWorkers.calls[3]!.reject(new Error("workers unavailable"));
  await flush();
  assert.deepEqual(h.controller.laneWorkers.map(({ id }) => id), ["w-late"], "a failed worker read keeps the rows last known");
  assert.equal(h.controller.laneError, "");

  // An answer that arrives for a lane the operator left names nothing on the lane in front.
  h.controller.refresh();
  h.state.calls[4]!.resolve(snapshot(1, { lanes: [laneSummary("l1")] }));
  await flush();
  h.controller.selectLane(null);
  h.laneWorkers.calls[4]!.resolve({ workers: [{ id: "w-stale", title: "Stale read", status: "running", updatedAt: NOW }] });
  await flush();
  assert.deepEqual(h.controller.laneWorkers, [], "a stale worker answer is dropped");
});

test("the lane in front takes the liveness its poll's summary carries, without reading the lane again", async () => {
  const h = harness();
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { working: true })] }));
  await flush();
  h.controller.selectLane("l1");
  h.laneRead.calls[0]!.resolve({ lane: lane("l1", { working: true }), decisions: [], artifacts: [] });
  await flush();
  h.laneWorkers.calls[0]!.resolve({ workers: [] });
  await flush();
  assert.equal(h.controller.lane?.working, true);

  // The last session stops working without the ledger revision moving: the lane in front goes quiet on the poll's own
  // summary, with no second read of its detail.
  h.controller.refresh();
  h.state.calls[1]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { working: false, lastActivityAt: NOW })] }));
  await flush();
  assert.equal(h.laneRead.calls.length, 1, "the lane's detail is not read again for a revision that did not move");
  assert.equal(h.controller.lane?.working, false);
  assert.equal(h.controller.lane?.lastActivityAt, NOW);

  // A poll that says the same thing reassigns nothing and redraws nothing.
  const quiet = h.controller.lane;
  const redraws = h.host.updates;
  h.controller.refresh();
  h.state.calls[2]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { working: false, lastActivityAt: NOW })] }));
  await flush();
  assert.equal(h.controller.lane, quiet, "the lane in front is the same object when the poll says nothing new");
  assert.equal(h.host.updates, redraws);

  // A summary that carries no liveness leaves the lane's own values alone.
  h.controller.refresh();
  h.state.calls[3]!.resolve(snapshot(2, { lanes: [laneSummary("l1")] }));
  await flush();
  h.laneRead.calls[1]!.resolve({ lane: lane("l1", { working: false, lastActivityAt: NOW }), decisions: [], artifacts: [] });
  await flush();
  assert.equal(h.controller.lane?.working, false);
  assert.equal(h.controller.lane?.lastActivityAt, NOW);
});

test("the lane in front takes what a poll says it waits on, and drops it when the watcher ends", async () => {
  const h = harness();
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { working: false })] }));
  await flush();
  h.controller.selectLane("l1");
  h.laneRead.calls[0]!.resolve({ lane: lane("l1", { working: false }), decisions: [], artifacts: [] });
  await flush();
  h.laneWorkers.calls[0]!.resolve({ workers: [] });
  await flush();
  assert.equal(h.controller.lane?.waitingOn, undefined);

  // A watcher starts without the ledger revision moving: the lane in front names what it waits on, with no second
  // read of its detail.
  h.controller.refresh();
  h.state.calls[1]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { working: false, waitingOn: "pull request #12" })] }));
  await flush();
  assert.equal(h.laneRead.calls.length, 1, "the lane's detail is not read again for a revision that did not move");
  assert.equal(h.controller.lane?.working, false);
  assert.equal(h.controller.lane?.waitingOn, "pull request #12");

  // A poll that says the same thing reassigns nothing and redraws nothing.
  const waiting = h.controller.lane;
  const redraws = h.host.updates;
  h.controller.refresh();
  h.state.calls[2]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { working: false, waitingOn: "pull request #12" })] }));
  await flush();
  assert.equal(h.controller.lane, waiting, "the lane in front is the same object when the poll says nothing new");
  assert.equal(h.host.updates, redraws);

  // The watcher ends and nothing takes its place: the lane stops naming a wait on the same poll.
  h.controller.refresh();
  h.state.calls[3]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { working: false })] }));
  await flush();
  assert.equal(h.controller.lane?.waitingOn, undefined, "a lane with no running watcher names no wait");
});

test("an older poll does not overwrite liveness a newer action answer merged into the lane in front", async () => {
  const h = harness();
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { working: true })] }));
  await flush();
  h.controller.selectLane("l1");
  h.laneRead.calls[0]!.resolve({ lane: lane("l1", { working: true }), decisions: [], artifacts: [] });
  await flush();
  h.laneWorkers.calls[0]!.resolve({ workers: [] });
  await flush();

  // A poll starts while the lane is still working; before it answers, an action answer merges the lane the gateway
  // reports as no longer working and waiting on its watcher.
  h.controller.refresh();
  const poll = h.state.calls[1]!;
  const answering = h.controller.answerDecision("d1", { optionId: "approve" });
  h.answer.calls[0]!.resolve({
    decision: card("d1", "l1", { status: "answered" }),
    lane: lane("l1", { working: false, waitingOn: "pull request #12", lastActivityAt: NOW }),
  });
  await answering;
  assert.equal(h.controller.lane?.working, false);
  assert.equal(h.controller.lane?.waitingOn, "pull request #12");

  // The older poll lands with its stale summary: it must not revert the fresher lane.
  poll.resolve(snapshot(1, { lanes: [laneSummary("l1", { working: true })] }));
  await flush();
  assert.equal(h.controller.lane?.working, false, "the older poll does not overwrite the fresher liveness");
  assert.equal(h.controller.lane?.waitingOn, "pull request #12");
  assert.equal(h.controller.lane?.lastActivityAt, NOW);
});

test("an older lane detail read does not overwrite a newer action answer", async () => {
  const h = harness();
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { working: true })] }));
  await flush();
  h.controller.selectLane("l1");
  const staleRead = h.laneRead.calls[0]!;

  // An action answer merges a fresher lane while the detail read is still in flight.
  const answering = h.controller.answerDecision("d1", { optionId: "approve" });
  h.answer.calls[0]!.resolve({
    decision: card("d1", "l1", { status: "answered" }),
    lane: lane("l1", { working: false, waitingOn: "pull request #12", lastActivityAt: NOW }),
  });
  await answering;
  assert.equal(h.controller.lane?.working, false);

  staleRead.resolve({ lane: lane("l1", { working: true }), decisions: [], artifacts: [] });
  await flush();
  assert.equal(h.controller.lane?.working, false, "the older lane read is dropped");
  assert.equal(h.controller.lane?.waitingOn, "pull request #12");
  assert.equal(h.controller.laneLoading, false, "the dropped read settles the loading flag");
});

test("follow-ups promote, dismiss and assign in place, and an assignment reads the snapshot again", async () => {
  const h = harness();
  h.controller.refresh();
  const open = followup("f1");
  h.state.calls[0]!.resolve(snapshot(1, { followups: [open] }));
  await flush();

  const promoting = h.controller.promoteFollowup("f1");
  assert.equal(h.promote.calls.length, 1);
  h.promote.calls[0]!.resolve({ followup: { ...open, status: "promoted", promoted: true, promotedAt: NOW } });
  await promoting;
  assert.equal(h.controller.followups[0]!.status, "promoted");
  assert.equal(h.controller.actionNotice, "Follow-up promoted.");

  const dismissing = h.controller.dismissFollowup("f1");
  h.dismiss.calls[0]!.resolve({ followup: { ...open, status: "dismissed" } });
  await dismissing;
  assert.equal(h.controller.followups[0]!.status, "dismissed");

  const assigning = h.controller.assignFollowup("f1", { lane: "l2" });
  assert.deepEqual(arg<FactoryAssignFollowupRequest>(h.assign.calls[0]!, 1), { lane: "l2" });
  h.assign.calls[0]!.resolve({ followup: { ...open, assignedTo: "l2", assignedAt: NOW }, lane: lane("l2") });
  await assigning;
  assert.equal(h.controller.followups[0]!.assignedTo, "l2");
  assert.equal(h.controller.lanes.some((each) => each.id === "l2"), true);
  assert.equal(h.state.calls.length, 2, "the assignment reads the snapshot again");

  const refused = h.controller.dismissFollowup("f1");
  h.dismiss.calls[1]!.reject(new Error("This follow-up was already promoted."));
  await refused;
  assert.equal(h.controller.actionError, "This follow-up was already promoted.");
  assert.equal(h.controller.busyFollowupIds.size, 0);
});

test("a dismissed follow-up keeps its slot on the card until the operator moves on or reads the Control Room again", async () => {
  const h = harness();
  h.controller.refresh();
  const first = followup("f1");
  const second = followup("f2");
  h.state.calls[0]!.resolve(snapshot(1, { followups: [first, second] }));
  await flush();

  const dismissing = h.controller.dismissFollowup("f2");
  h.dismiss.calls[0]!.resolve({ followup: { ...second, status: "dismissed" } });
  await dismissing;
  assert.equal(h.controller.followupDismissedId, "f2", "the card holds the dismissed follow-up in the slot it was dismissed from");
  assert.equal(h.controller.actionNotice, "", "the card's own dimmed state is the answer, so no banner pushes the page down");
  assert.equal(h.controller.followups.find((each) => each.id === "f2")!.status, "dismissed");

  // Moving to another follow-up lets the dismissed one leave the card.
  h.controller.setFollowupIndex(1);
  assert.equal(h.controller.followupDismissedId, "");

  // The operator's own Refresh is the Control Room as it stands, and a project pill is another list altogether.
  const again = h.controller.dismissFollowup("f2");
  h.dismiss.calls[1]!.resolve({ followup: { ...second, status: "dismissed" } });
  await again;
  assert.equal(h.controller.followupDismissedId, "f2");
  h.controller.refresh();
  assert.equal(h.controller.followupDismissedId, "", "a Refresh drops the hold");
  h.state.calls[1]!.resolve(snapshot(2, { followups: [first, second] }));
  await flush();

  const third = h.controller.dismissFollowup("f1");
  h.dismiss.calls[2]!.resolve({ followup: { ...first, status: "dismissed" } });
  await third;
  assert.equal(h.controller.followupDismissedId, "f1");
  h.controller.setGroupFilter("default");
  assert.equal(h.controller.followupDismissedId, "", "another project's list never carries the hold across");
});

test("creating a lane merges it, reads the snapshot again and answers the gateway's reply", async () => {
  const h = harness();
  const pending = h.controller.createLane({ prompt: "Do it", group: "proj" });
  assert.deepEqual(arg<FactoryCreateLaneRequest>(h.create.calls[0]!, 0), { prompt: "Do it", group: "proj" });
  assert.equal(h.controller.quickTaskPending, true, "the form rests while its launch is in flight");
  assert.equal(await h.controller.createLane({ prompt: "Do it again", group: "proj" }), undefined);
  assert.equal(h.create.calls.length, 1, "a second submit while one is in flight posts nothing");
  const created: FactoryLaneCreateResponse = { lane: lane("l9", { title: "Do it" }), decisions: [card("d1", "l9")], artifacts: [] };
  h.create.calls[0]!.resolve(created);
  assert.equal(await pending, created);
  assert.equal(h.controller.quickTaskPending, false, "the form is free again once the launch settled");
  assert.equal(h.controller.quickTaskError, "", "a launch that started says nothing in the form");
  assert.equal(h.controller.lanes.some((each) => each.id === "l9"), true);
  assert.equal(h.controller.decisions.some((each) => each.id === "d1"), true);
  assert.equal(h.state.calls.length, 1);
  assert.equal(h.controller.actionNotice, "Lane started: Do it");

  const refused = h.controller.createLane({ prompt: "Do it" });
  assert.equal(h.controller.quickTaskPending, true, "a launch in flight is pending until the gateway answers");
  assert.equal(h.controller.actionNotice, "", "a new attempt drops the notice the last action left");
  h.create.calls[1]!.reject(new Error("This group has no project directory."));
  assert.equal(await refused, undefined);
  assert.equal(h.controller.quickTaskError, "This group has no project directory.", "the form says why once");
  assert.equal(h.controller.actionError, "", "and the page's action banner does not repeat it");
  assert.equal(h.controller.actionNotice, "", "and no stale notice stands above the refusal");
  assert.equal(h.controller.quickTaskPending, false);

  // The next launch clears the refusal the form still held.
  const again = h.controller.createLane({ prompt: "Do it" });
  assert.equal(h.controller.quickTaskError, "");
  h.create.calls[2]!.resolve({ lane: lane("l10", { title: "Do it" }), decisions: [], artifacts: [] });
  await again;
  assert.equal(h.controller.quickTaskError, "");

  // A lane the pool had no slot for answers queued, and the page's notice says so.
  const queued = h.controller.createLane({ prompt: "Wait", group: "proj" });
  h.create.calls[3]!.resolve({ lane: lane("l11", { title: "Wait", status: "queued" }), decisions: [], artifacts: [] });
  await queued;
  assert.equal(h.controller.actionNotice, "Lane queued: Wait");
});

test("the Quick Task refusal clears when the operator tries again or leaves the view that said it", async () => {
  const h = harness();
  h.controller.chooseSidebarView("quick");
  const refused = h.controller.createLane({ prompt: "Do it" });
  h.create.calls[0]!.reject(new Error("This group has no project directory."));
  await refused;
  assert.equal(h.controller.quickTaskError, "This group has no project directory.");

  // The form's own handler drops it as soon as the operator submits again, and an empty one redraws nothing.
  h.controller.clearQuickTaskError();
  assert.equal(h.controller.quickTaskError, "", "the next submit starts with no refusal of its own");
  const updates = h.host.updates;
  h.controller.clearQuickTaskError();
  assert.equal(h.host.updates, updates, "clearing a refusal the form no longer holds redraws nothing");

  // A refusal belongs to the view it was said in: re-choosing that view keeps it, switching away drops it.
  const other = h.controller.createLane({ prompt: "Do it" });
  h.create.calls[1]!.reject(new Error("This group has no project directory."));
  await other;
  assert.equal(h.controller.quickTaskError, "This group has no project directory.");
  h.controller.chooseSidebarView("quick");
  assert.equal(h.controller.quickTaskError, "This group has no project directory.", "choosing the view in front drops nothing");
  h.controller.chooseSidebarView("chief");
  assert.equal(h.controller.sidebarView, "chief");
  assert.equal(h.controller.quickTaskError, "", "switching views drops the refusal the old view held");
});

test("send to factory drafts, launches and leaves a notice whose undo returns to the form", async () => {
  const h = harness();
  const drafting = h.controller.sendToFactory("s1");
  assert.equal(h.controller.sendPhase, "drafting");
  assert.deepEqual(arg<{ sessionId: string }>(h.compile.calls[0]!, 0), { sessionId: "s1" });
  h.compile.calls[0]!.resolve({ title: "Ship it", spec: "Do the work.", group: "proj" });
  await drafting;
  assert.equal(h.controller.sendPhase, "ready");
  assert.deepEqual(h.controller.sendDraft, { title: "Ship it", spec: "Do the work.", group: "proj", pipeline: "", pool: "" });

  h.controller.updateSendDraft({ title: "  " });
  assert.equal(await h.controller.launchSendDraft(), undefined);
  assert.equal(h.create.calls.length, 0, "a blank title starts nothing");
  assert.equal(h.controller.sendError, "Add a title for the lane.");

  h.controller.updateSendDraft({ title: " Ship it ", pool: "quiet" });
  const launching = h.controller.launchSendDraft();
  const request = arg<FactoryCreateLaneRequest>(h.create.calls[0]!, 0);
  assert.deepEqual(request, { title: "Ship it", prompt: "Do the work.", group: "proj", workerPool: "quiet" });
  const created: FactoryLaneCreateResponse = { lane: lane("l9", { title: "Ship it" }), decisions: [], artifacts: [] };
  h.create.calls[0]!.resolve(created);
  assert.equal(await launching, created);
  assert.equal(h.controller.sendPhase, "launched");
  assert.deepEqual(h.controller.sendNotice, {
    kind: "launched", message: "Lane started: Ship it", undoLabel: "Undo", dismissLabel: "Dismiss",
  });
  assert.equal(h.controller.lanes.some((each) => each.id === "l9"), true);

  h.controller.undoSendNotice();
  assert.equal(h.controller.sendPhase, "ready");
  assert.equal(h.controller.sendNotice, undefined);
  assert.equal(h.controller.sendDraft.title, " Ship it ", "undo keeps the form the operator confirmed");
  h.controller.dismissSendNotice();
  assert.equal(h.controller.sendPhase, "idle");
  assert.deepEqual(h.controller.sendDraft, EMPTY_SEND_FORM);
});

test("a failed draft or launch keeps the gateway's sentence, and retry re-runs the step that failed", async () => {
  const h = harness();
  const drafting = h.controller.sendToFactory("s1");
  h.compile.calls[0]!.reject(new Error("Could not draft: no transcript yet."));
  await drafting;
  assert.equal(h.controller.sendPhase, "failed");
  assert.equal(h.controller.sendError, "Could not draft: no transcript yet.");
  assert.equal(h.controller.sendNotice?.kind, "failed");
  assert.equal(h.controller.sendNotice?.message, "Could not draft: no transcript yet.");

  const retrying = h.controller.retrySend();
  await flush();
  assert.equal(h.compile.calls.length, 2, "retry re-runs the compile that failed");
  h.compile.calls[1]!.resolve({ title: "Ship it", spec: "Do it." });
  await retrying;
  assert.equal(h.controller.sendPhase, "ready");

  const launching = h.controller.launchSendDraft();
  h.create.calls[0]!.reject(new Error("No worker can take the lane."));
  await launching;
  assert.equal(h.controller.sendPhase, "failed");
  assert.equal(h.controller.sendError, "No worker can take the lane.");
  assert.equal(h.controller.sendNotice?.message, "No worker can take the lane.");

  const retryLaunch = h.controller.retrySend();
  assert.equal(h.create.calls.length, 2, "retry re-runs the launch with the same form");
  assert.deepEqual(arg<FactoryCreateLaneRequest>(h.create.calls[1]!, 0), { title: "Ship it", prompt: "Do it.", group: "default" });
  h.create.calls[1]!.resolve({ lane: lane("l9", { title: "Ship it" }), decisions: [], artifacts: [] });
  await retryLaunch;
  assert.equal(h.controller.sendPhase, "launched");
});

test("pending drafts populate from state, review prefills Send to Factory with draftId, and launching or dismissing settles them", async () => {
  const h = harness();
  const pending = draftSummary("dr1", { title: "Refactor auth", sourceSessionId: "s1" });
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1, { drafts: [pending] }));
  await flush();
  assert.deepEqual(h.controller.drafts, [pending]);

  const reviewing = h.controller.reviewDraft("dr1");
  assert.equal(h.controller.busyDraftIds.has("dr1"), true);
  assert.equal(arg<string>(h.fetchDraft.calls[0]!, 0), "dr1");
  h.fetchDraft.calls[0]!.resolve({ draft: draftRecord("dr1", { title: "Refactor auth" }) });
  await reviewing;
  assert.equal(h.controller.busyDraftIds.size, 0);
  assert.equal(h.controller.sendPhase, "ready");
  assert.deepEqual(h.controller.sendDraft, {
    title: "Refactor auth",
    spec: "# Spec\n\nDo the drafted work.",
    group: "proj",
    pipeline: "default-sdlc",
    pool: "quiet",
    draftId: "dr1",
  });

  // A failed launch from a draft keeps the dialog open with its error and no session sendNotice.
  const failedLaunch = h.controller.launchSendDraft();
  assert.deepEqual(arg<FactoryCreateLaneRequest>(h.create.calls[0]!, 0), {
    title: "Refactor auth",
    prompt: "# Spec\n\nDo the drafted work.",
    group: "proj",
    pipeline: "default-sdlc",
    workerPool: "quiet",
    draftId: "dr1",
  });
  h.create.calls[0]!.reject(new Error("This group has no project directory."));
  assert.equal(await failedLaunch, undefined);
  assert.equal(h.controller.sendPhase, "ready", "dialog stays open on a draft launch refusal");
  assert.equal(h.controller.sendError, "This group has no project directory.");
  assert.equal(h.controller.sendNotice, undefined);

  // Confirming again succeeds: closes the dialog to idle, sets actionNotice and asks for a fresh state read.
  const succeeded = h.controller.launchSendDraft();
  assert.equal(arg<FactoryCreateLaneRequest>(h.create.calls[1]!, 0).draftId, "dr1");
  const created: FactoryLaneCreateResponse = {
    lane: lane("l9", { title: "Refactor auth" }),
    decisions: [],
    artifacts: [],
    draft: draftRecord("dr1", { title: "Refactor auth", status: "claimed", claimedAt: NOW }),
  };
  h.create.calls[1]!.resolve(created);
  assert.equal(await succeeded, created);
  assert.equal(h.controller.sendPhase, "idle");
  assert.deepEqual(h.controller.sendDraft, EMPTY_SEND_FORM);
  assert.equal(h.controller.sendNotice, undefined);
  assert.equal(h.controller.sendError, "");
  assert.equal(h.controller.actionNotice, "Lane started: Refactor auth");
  assert.equal(h.state.calls.length, 2, "a draft launch asks for a fresh snapshot");
  assert.equal(h.controller.drafts.length, 0);
});

test("reviewing a non-pending draft reports why and rereads state; dismissing a draft removes it or keeps it on failure", async () => {
  const h = harness();
  const one = draftSummary("dr1");
  const two = draftSummary("dr2");
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1, { drafts: [one, two] }));
  await flush();

  const claimedReview = h.controller.reviewDraft("dr1");
  h.fetchDraft.calls[0]!.resolve({ draft: draftRecord("dr1", { status: "claimed", claimedAt: NOW }) });
  await claimedReview;
  assert.equal(h.controller.sendPhase, "idle");
  assert.equal(h.controller.actionError, "That draft was already claimed.");
  assert.equal(h.state.calls.length, 2, "a stale draft triggers a fresh snapshot read");
  h.state.calls[1]!.resolve(snapshot(2, { drafts: [one, two] }));
  await flush();

  const dismissedReview = h.controller.reviewDraft("dr2");
  h.fetchDraft.calls[1]!.resolve({ draft: draftRecord("dr2", { status: "dismissed", dismissedAt: NOW }) });
  await dismissedReview;
  assert.equal(h.controller.sendPhase, "idle");
  assert.equal(h.controller.actionError, "That draft was dismissed.");
  assert.equal(h.state.calls.length, 3);
  h.state.calls[2]!.resolve(snapshot(2, { drafts: [one, two] }));
  await flush();

  const dismissing = h.controller.dismissDraft("dr1");
  assert.equal(h.controller.busyDraftIds.has("dr1"), true);
  assert.equal(arg<string>(h.dismissDraft.calls[0]!, 0), "dr1");
  h.dismissDraft.calls[0]!.resolve({ draft: draftRecord("dr1", { status: "dismissed", dismissedAt: NOW }) });
  await dismissing;
  assert.equal(h.controller.busyDraftIds.size, 0);
  assert.deepEqual(h.controller.drafts.map((each) => each.id), ["dr2"]);
  assert.equal(h.controller.actionNotice, "Draft dismissed.");

  const failedDismiss = h.controller.dismissDraft("dr2");
  h.dismissDraft.calls[1]!.reject(new Error("That draft was already claimed."));
  await failedDismiss;
  assert.deepEqual(h.controller.drafts.map((each) => each.id), ["dr2"], "a failed dismiss keeps the row");
  assert.equal(h.controller.actionError, "That draft was already claimed.");
  assert.equal(h.controller.busyDraftIds.size, 0);
});

test("a session compile resolving after a draft review opened leaves the draft form intact and launch posts its draftId", async () => {
  const h = harness();
  const compiling = h.controller.sendToFactory("s1");
  assert.equal(h.controller.sendPhase, "drafting");

  const reviewing = h.controller.reviewDraft("dr1");
  h.fetchDraft.calls[0]!.resolve({
    draft: draftRecord("dr1", { title: "Refactor auth", spec: "# Spec\n\nAuth changes." }),
  });
  await reviewing;
  assert.equal(h.controller.sendPhase, "ready");
  assert.equal(h.controller.sendDraft.draftId, "dr1");

  h.compile.calls[0]!.resolve({ title: "Stale session spec", spec: "Should be ignored.", group: "other" });
  await compiling;
  assert.equal(h.controller.sendPhase, "ready");
  assert.equal(h.controller.sendDraft.draftId, "dr1");
  assert.equal(h.controller.sendDraft.title, "Refactor auth");
  assert.equal(h.controller.sendDraft.spec, "# Spec\n\nAuth changes.");
  assert.equal(h.controller.sendError, "");
  assert.equal(h.controller.sendNotice, undefined);

  const launching = h.controller.launchSendDraft();
  assert.deepEqual(arg<FactoryCreateLaneRequest>(h.create.calls[0]!, 0), {
    title: "Refactor auth",
    prompt: "# Spec\n\nAuth changes.",
    group: "proj",
    pipeline: "default-sdlc",
    workerPool: "quiet",
    draftId: "dr1",
  });
  h.create.calls[0]!.resolve({
    lane: lane("l9", { title: "Refactor auth" }),
    decisions: [],
    artifacts: [],
    draft: draftRecord("dr1", { title: "Refactor auth", status: "claimed", claimedAt: NOW }),
  });
  await launching;
  assert.equal(h.controller.sendPhase, "idle");
  assert.equal(h.controller.actionNotice, "Lane started: Refactor auth");
});

test("a session compile resolving or failing after the flow was dismissed leaves the form idle and empty", async () => {
  const h = harness();
  const compiling = h.controller.sendToFactory("s1");
  assert.equal(h.controller.sendPhase, "drafting");

  h.controller.dismissSendNotice();
  assert.equal(h.controller.sendPhase, "idle");
  assert.deepEqual(h.controller.sendDraft, EMPTY_SEND_FORM);

  h.compile.calls[0]!.resolve({ title: "Late spec", spec: "Too late." });
  await compiling;
  assert.equal(h.controller.sendPhase, "idle");
  assert.deepEqual(h.controller.sendDraft, EMPTY_SEND_FORM);
  assert.equal(h.controller.sendError, "");
  assert.equal(h.controller.sendNotice, undefined);

  const failingCompile = h.controller.sendToFactory("s2");
  h.controller.dismissSendNotice();
  h.compile.calls[1]!.reject(new Error("Stale compile failure."));
  await failingCompile;
  assert.equal(h.controller.sendPhase, "idle");
  assert.deepEqual(h.controller.sendDraft, EMPTY_SEND_FORM);
  assert.equal(h.controller.sendError, "");
  assert.equal(h.controller.sendNotice, undefined);
});

test("two reviewDraft calls where the first settles last leave the second draft's form untouched", async () => {
  const h = harness();
  const first = h.controller.reviewDraft("dr1");
  const second = h.controller.reviewDraft("dr2");

  h.fetchDraft.calls[1]!.resolve({
    draft: draftRecord("dr2", { title: "Second draft", spec: "Second spec." }),
  });
  await second;
  assert.equal(h.controller.sendPhase, "ready");
  assert.equal(h.controller.sendDraft.draftId, "dr2");
  assert.equal(h.controller.sendDraft.title, "Second draft");

  h.fetchDraft.calls[0]!.resolve({
    draft: draftRecord("dr1", { title: "First draft", spec: "First spec." }),
  });
  await first;
  assert.equal(h.controller.sendPhase, "ready");
  assert.equal(h.controller.sendDraft.draftId, "dr2");
  assert.equal(h.controller.sendDraft.title, "Second draft");
  assert.equal(h.controller.sendDraft.spec, "Second spec.");
  assert.equal(h.controller.actionError, "");
  assert.equal(h.controller.busyDraftIds.size, 0);

  const third = h.controller.reviewDraft("dr3");
  const fourth = h.controller.reviewDraft("dr4");
  h.fetchDraft.calls[3]!.resolve({
    draft: draftRecord("dr4", { title: "Fourth draft", spec: "Fourth spec." }),
  });
  await fourth;
  h.fetchDraft.calls[2]!.reject(new Error("Stale draft read failure."));
  await third;
  assert.equal(h.controller.sendDraft.draftId, "dr4");
  assert.equal(h.controller.actionError, "", "a superseded draft read failure sets no actionError");
  assert.equal(h.controller.busyDraftIds.size, 0);
});

test("chief, crew and project memory load, and a repository with no memory file says so", async () => {
  const h = harness();
  const chief = h.controller.openChief();
  assert.equal(h.controller.chiefLoading, true);
  h.chief.calls[0]!.resolve({ sessionId: "chief-1", created: true, context: digest });
  await chief;
  assert.equal(h.controller.chief?.sessionId, "chief-1");
  assert.equal(h.controller.chiefLoading, false);
  assert.equal(h.controller.chiefError, "");
  const refused = h.controller.openChief();
  h.chief.calls[1]!.reject(new Error("labs.factory is off."));
  await refused;
  assert.equal(h.controller.chiefError, "labs.factory is off.");

  const crew = h.controller.loadCrew();
  h.crew.calls[0]!.resolve({ lanes: [], counts: { lanes: 0, subagents: 0, running: 0 } });
  await crew;
  assert.deepEqual(h.controller.crew?.counts, { lanes: 0, subagents: 0, running: 0 });
  assert.equal(h.controller.crewError, "");

  const memory = h.controller.loadMemory("hui");
  assert.equal(h.controller.memoryLoading, true);
  assert.equal(h.controller.memoryRepo, "hui");
  h.memory.calls[0]!.resolve({ repo: "hui", text: "- note", bytes: 6, updatedAt: NOW });
  await memory;
  assert.equal(h.controller.memory?.text, "- note");
  assert.equal(h.controller.memoryLoading, false);

  const missing = h.controller.loadMemory("other");
  h.memory.calls[1]!.reject(new GatewayHttpError(404, "not found"));
  await missing;
  assert.equal(h.controller.memory, undefined, "a repository with no memory file shows none");
  assert.equal(h.controller.memoryError, "No project memory yet for other.");
  assert.equal(h.controller.memoryLoading, false);

  const refusedMemory = h.controller.loadMemory("hui");
  h.memory.calls[2]!.reject(new Error("labs.factory is off."));
  await refusedMemory;
  assert.equal(h.controller.memoryError, "labs.factory is off.");
  h.controller.clearMemory();
  assert.equal(h.controller.memoryRepo, "");
  assert.equal(h.controller.memoryError, "");

  h.flags.shown = false;
  await h.controller.loadCrew();
  await h.controller.loadMemory("hui");
  assert.equal(h.crew.calls.length, 1, "crew telemetry is not read while the page is away");
  assert.equal(h.memory.calls.length, 3);
});

test("pipelines, worker pools, saving them and the worker selection each talk to their own route", async () => {
  const h = harness();
  const pipelines = h.controller.loadPipelines({ cwd: "/repo", group: "proj" });
  assert.deepEqual(arg(h.pipelines.calls[0]!, 0), { cwd: "/repo", group: "proj" });
  h.pipelines.calls[0]!.resolve({ pipelines: [{ name: "default-sdlc", worktree: true, stages: [], source: "builtin" }] });
  await pipelines;
  assert.deepEqual(h.controller.pipelines.map((each) => each.name), ["default-sdlc"]);
  assert.equal(h.controller.pipelinesError, "");

  const listed = h.controller.loadPools();
  h.pools.calls[0]!.resolve({ pools: [pool] });
  await listed;
  assert.deepEqual(h.controller.pools, [pool]);

  const saving = h.controller.savePools([pool]);
  assert.equal(h.controller.poolsSaving, true);
  assert.deepEqual(arg<{ pools: FactoryWorkerPool[] }>(h.savePools.calls[0]!, 0), { pools: [pool] });
  const normalized: FactoryWorkerPool = { ...pool, workers: ["local", "box-2"] };
  h.savePools.calls[0]!.resolve({ pools: [normalized] });
  await saving;
  assert.equal(h.controller.poolsSaving, false);
  assert.equal(h.controller.poolsNotice, "Worker pools saved.");
  assert.deepEqual(h.controller.pools, [normalized], "the list shown is the gateway's normalized answer");

  const refused = h.controller.savePools([pool]);
  h.savePools.calls[1]!.reject(new Error("workers.yaml: pool quiet lists no worker."));
  await refused;
  assert.equal(h.controller.poolsError, "workers.yaml: pool quiet lists no worker.");
  assert.equal(h.controller.poolsSaving, false);
  assert.equal(h.controller.pools[0]!.workers.length, 2, "a refused save keeps what the gateway holds");

  const selecting = h.controller.checkSelection({ pool: "default", cwd: "/repo" });
  assert.deepEqual(arg(h.select.calls[0]!, 0), { pool: "default", cwd: "/repo" });
  const selection: FactoryWorkerSelection = {
    pool: "default", worker: { id: "local" }, strategy: "least-loaded", reason: "the least loaded worker",
    candidates: ["local"], fallbackUsed: false,
  };
  h.select.calls[0]!.resolve(selection);
  await selecting;
  assert.deepEqual(h.controller.selectionCheck, selection);
  assert.equal(h.controller.selectionError, "");

  const noWorker = h.controller.checkSelection({ pool: "quiet" });
  h.select.calls[1]!.reject(new Error("No worker in quiet is eligible."));
  await noWorker;
  assert.equal(h.controller.selectionError, "No worker in quiet is eligible.");
  assert.equal(h.controller.selectionCheck, undefined);
});

test("the sidebar collapses and switches its view, a rail jump expands it on that view, and a repeated choice redraws nothing", () => {
  const h = harness();
  assert.equal(h.controller.sidebarCollapsed, true);
  h.controller.toggleSidebar();
  assert.equal(h.controller.sidebarCollapsed, false);
  h.controller.toggleSidebar();
  assert.equal(h.controller.sidebarCollapsed, true);
  h.controller.chooseSidebarView("quick");
  assert.equal(h.controller.sidebarView, "quick");
  // The collapsed rail's jump: the view it names, and the panel expanded again, in one update.
  assert.equal(h.controller.sidebarCollapsed, true);
  const jumped = h.host.updates;
  h.controller.showSidebar("chief");
  assert.equal(h.controller.sidebarView, "chief");
  assert.equal(h.controller.sidebarCollapsed, false);
  assert.equal(h.host.updates, jumped + 1, "one update carries both the view and the panel");
  h.controller.showSidebar("chief");
  assert.equal(h.host.updates, jumped + 1, "a jump to the view already in front redraws nothing");
  h.controller.setGroupFilter("proj");
  assert.equal(h.controller.groupFilter, "proj");
  const updates = h.host.updates;
  h.controller.chooseSidebarView("chief");
  h.controller.setGroupFilter("proj");
  assert.equal(h.host.updates, updates);
  // The Archive search is the view's own state: it redraws for a new query and asks for nothing else.
  assert.equal(h.controller.archiveQuery, "");
  h.controller.setArchiveQuery("old reader");
  assert.equal(h.controller.archiveQuery, "old reader");
  assert.equal(h.host.updates, updates + 1, "a new query redraws the Control Room");
  h.controller.setArchiveQuery("old reader");
  assert.equal(h.host.updates, updates + 1, "the same query redraws nothing");
  h.controller.setArchiveQuery("");
  assert.equal(h.controller.archiveQuery, "");
  assert.equal(h.host.updates, updates + 2);
  const artifact: FactoryArtifact = { id: "a1", laneId: "l1", kind: "pr", label: "PR", href: "https://github.com/o/r/pull/1", createdAt: NOW };
  h.controller.selectLane("l1");
  h.laneRead.calls[0]!.resolve({ lane: lane("l1"), decisions: [], artifacts: [artifact] });
  return flush().then(() => {
    assert.deepEqual(h.controller.laneArtifacts, [artifact]);
  });
});

test("Settings reads every layer a screen names, and a repository's own pipeline replaces the global one of that name", async () => {
  const h = harness();
  const reading = h.controller.loadPipelinesFor([{}, { cwd: "/repo" }]);
  assert.deepEqual(h.pipelines.calls.map((call) => arg(call, 0)), [{}, { cwd: "/repo" }], "one read per layer, in the order given");
  const global = { name: "default-sdlc", worktree: true, stages: [], source: "builtin" as const };
  const replaced = { name: "default-sdlc", worktree: true, stages: [{ id: "plan", skill: "factory-plan", maxRetries: 0 }], source: "repo" as const };
  h.pipelines.calls[0]!.resolve({ pipelines: [global, { name: "quick-fix", worktree: true, stages: [], source: "user" }] });
  h.pipelines.calls[1]!.resolve({ pipelines: [{ ...global }, replaced, { name: "repo-flow", worktree: true, stages: [], source: "repo" }] });
  await reading;
  assert.deepEqual(h.controller.pipelines.map((each) => [each.name, each.source]), [
    ["default-sdlc", "repo"],
    ["quick-fix", "user"],
    ["repo-flow", "repo"],
  ], "a repository's document replaces the entry of its name wholesale while the rest is kept once");
  assert.deepEqual(h.controller.pipelines[0], replaced, "the repository's stages are what is shown");
  assert.equal(h.controller.pipelinesError, "");
  assert.deepEqual(h.controller.pipelineErrors, {}, "no read refused, so no repository carries a sentence");
  assert.deepEqual(h.controller.pipelineLayers, {
    "": ["default-sdlc", "quick-fix"],
    "/repo": ["default-sdlc", "repo-flow"],
  }, "each layer's own names are kept, so a group is offered only what its repository resolves");
});

test("a bad repository file keeps the gateway's sentence beside the layer that answered, and never replaces the list", async () => {
  const h = harness();
  const reading = h.controller.loadPipelinesFor([{}, { cwd: "/repo" }]);
  const message = "/repo/.hui/factory.yaml: unknown key \"typo_key\" in stages[1]";
  h.pipelines.calls[0]!.resolve({ pipelines: [{ name: "default-sdlc", worktree: true, stages: [], source: "builtin" }] });
  h.pipelines.calls[1]!.reject(new GatewayHttpError(400, message));
  await reading;
  assert.equal(h.controller.pipelinesError, "", "a repository's refusal is not the global layers' refusal: the list stays");
  assert.deepEqual(h.controller.pipelineErrors, { "/repo": message },
    "the file and the field reach the operator verbatim, under the repository that named them");
  assert.deepEqual(h.controller.pipelines.map((each) => each.name), ["default-sdlc"], "the layers that answered are still shown");
  assert.deepEqual(Object.keys(h.controller.pipelineLayers), [""], "a repository whose file refused names no layer of its own");
});

test("a refused global read replaces the list and a refused repository stays beside it, and a later read clears both", async () => {
  const h = harness();
  const global = "/root/.hui/factory.yaml: stages[0] must be a mapping";
  const repo = "/repo/.hui/factory.yaml: unknown key \"typo_key\" in stages[1]";
  const reading = h.controller.loadPipelinesFor([{}, { cwd: "/repo" }, { cwd: "/other" }]);
  h.pipelines.calls[0]!.reject(new GatewayHttpError(400, global));
  h.pipelines.calls[1]!.reject(new GatewayHttpError(400, repo));
  h.pipelines.calls[2]!.resolve({ pipelines: [{ name: "other-flow", worktree: true, stages: [], source: "repo" }] });
  await reading;
  assert.equal(h.controller.pipelinesError, global,
    "the global read anchors the list, so its refusal is the one that stands in for it");
  assert.deepEqual(h.controller.pipelineErrors, { "": global, "/repo": repo },
    "every refused read is recorded under the repository it named, the global layers under the empty key");
  assert.deepEqual(h.controller.pipelines.map((each) => each.name), ["other-flow"], "the layer that answered is still listed");

  const later = h.controller.loadPipelinesFor([{}, { cwd: "/repo" }]);
  h.pipelines.calls[3]!.resolve({ pipelines: [{ name: "default-sdlc", worktree: true, stages: [], source: "builtin" }] });
  h.pipelines.calls[4]!.resolve({ pipelines: [{ name: "repo-flow", worktree: true, stages: [], source: "repo" }] });
  await later;
  assert.equal(h.controller.pipelinesError, "", "a read that answered clears the earlier refusal");
  assert.deepEqual(h.controller.pipelineErrors, {}, "and no repository keeps a sentence it no longer earned");
  assert.deepEqual(h.controller.pipelines.map((each) => each.name), ["default-sdlc", "repo-flow"]);
});

test("a pipeline read overtaken by a later one is dropped, and a refused read leaves no list behind", async () => {
  const h = harness();
  const first = h.controller.loadPipelines({ cwd: "/first" });
  const second = h.controller.loadPipelines({ cwd: "/second" });
  h.pipelines.calls[1]!.resolve({ pipelines: [{ name: "second-flow", worktree: true, stages: [], source: "repo" }] });
  await second;
  h.pipelines.calls[0]!.resolve({ pipelines: [{ name: "first-flow", worktree: true, stages: [], source: "repo" }] });
  await first;
  assert.deepEqual(h.controller.pipelines.map((each) => each.name), ["second-flow"], "the newer read is what the picker shows");

  const refused = h.controller.loadPipelines({ cwd: "/third" });
  h.pipelines.calls[2]!.reject(new GatewayHttpError(400, "/third/.hui/factory.yaml: stages[0] must be a mapping"));
  await refused;
  assert.equal(h.controller.pipelinesError, "",
    "a repository's refusal no longer stands in for the list, so the page-wide error stays empty");
  assert.deepEqual(h.controller.pipelineErrors, { "/third": "/third/.hui/factory.yaml: stages[0] must be a mapping" },
    "the sentence is recorded under the repository the read named");
  assert.deepEqual(h.controller.pipelines, [], "a refused read leaves no other repository's list in the picker");
  assert.deepEqual(h.controller.pipelineLayers, {},
    "and a refused repository names no layer of its own to be offered");
});

test("the Quick Task's worktree choice is controller state, so a re-render keeps the switch where the operator left it", () => {
  const h = harness();
  assert.equal(h.controller.quickTaskWorktree, true, "a lane gets its own checkout unless the operator turns it off");
  h.controller.setQuickTaskWorktree(false);
  assert.equal(h.controller.quickTaskWorktree, false);
  const updates = h.host.updates;
  h.controller.setQuickTaskWorktree(false);
  assert.equal(h.host.updates, updates, "choosing the same value redraws nothing");
  h.controller.setQuickTaskWorktree(true);
  assert.equal(h.controller.quickTaskWorktree, true);
  assert.ok(h.host.updates > updates);
});

test("answering a card whose option named a GitHub step says in the action banner what the lane now does and what GitHub reports", async () => {
  const h = harness();
  const open = card("d1", "l1");
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { status: "waiting_decision" })], decisions: [open] }));
  await flush();

  const answered: FactoryDecision = { ...open, status: "answered", answer: { optionId: "approve-merge", answeredAt: NOW } };
  const answer = h.controller.answerDecision("d1", { optionId: "approve-merge" });
  h.answer.calls[0]!.resolve({
    decision: answered,
    lane: lane("l1", { status: "running" }),
    action: { action: "merge", ok: true, prUrl: "https://github.com/acme/widgets/pull/42", pullRequest: "acme/widgets#42", state: "OPEN", draft: true, merged: false },
  });
  await answer;
  assert.equal(h.controller.actionError, "");
  assert.equal(
    h.controller.actionNotice,
    "Approved merging acme/widgets#42; the lane performs it with the repository's own procedure. GitHub reports it OPEN (still a draft).",
  );

  const ready = h.controller.answerDecision("d1", { optionId: "mark-ready" });
  h.answer.calls[1]!.resolve({
    decision: { ...answered, answer: { optionId: "mark-ready", answeredAt: NOW } },
    lane: lane("l1", { status: "running" }),
    action: { action: "mark-ready", ok: true, prUrl: "https://github.com/acme/widgets/pull/42", pullRequest: "acme/widgets#42", state: "OPEN", draft: false, merged: false },
  });
  await ready;
  assert.equal(
    h.controller.actionNotice,
    "Approved marking ready for review acme/widgets#42; the lane performs it with the repository's own procedure. GitHub reports it OPEN.",
  );

  const alreadyMerged = h.controller.answerDecision("d1", { optionId: "approve-merge" });
  h.answer.calls[2]!.resolve({
    decision: answered,
    lane: lane("l1", { status: "closed" }),
    action: { action: "merge", ok: true, pullRequest: "acme/widgets#42", state: "MERGED", draft: false, merged: true },
  });
  await alreadyMerged;
  assert.equal(
    h.controller.actionNotice,
    "Approved merging acme/widgets#42; the lane performs it with the repository's own procedure. GitHub already reports it MERGED.",
  );

  const unreadable = h.controller.answerDecision("d1", { optionId: "approve-merge" });
  h.answer.calls[3]!.resolve({
    decision: answered,
    lane: lane("l1", { status: "running" }),
    action: { action: "merge", ok: false, pullRequest: "acme/widgets#42", error: "Could not resolve to a PullRequest with the number of 42." },
  });
  await unreadable;
  assert.equal(h.controller.actionNotice, "");
  assert.equal(
    h.controller.actionError,
    "The lane has the approved merge of acme/widgets#42, but GitHub could not be read: Could not resolve to a PullRequest with the number of 42.",
  );
});

test("an answer whose read finds the pull request closed says there is nothing to perform instead of handing it over", async () => {
  const h = harness();
  const open = card("d1", "l1");
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { status: "waiting_decision" })], decisions: [open] }));
  await flush();

  const answered: FactoryDecision = { ...open, status: "answered", answer: { optionId: "approve-merge", answeredAt: NOW } };
  const answer = h.controller.answerDecision("d1", { optionId: "approve-merge" });
  h.answer.calls[0]!.resolve({
    decision: answered,
    lane: lane("l1", { status: "running" }),
    action: { action: "merge", ok: true, prUrl: "https://github.com/acme/widgets/pull/42", pullRequest: "acme/widgets#42", state: "CLOSED", draft: false, merged: false },
  });
  await answer;
  assert.equal(h.controller.actionError, "");
  assert.equal(
    h.controller.actionNotice,
    "Approved merging acme/widgets#42, but GitHub reports it CLOSED: there is nothing to merge. Reopen it or ask through the Leader.",
  );
});

test("an answer with no GitHub step leaves the action banner alone", async () => {
  const h = harness();
  const open = card("d1", "l1");
  h.controller.refresh();
  h.state.calls[0]!.resolve(snapshot(1, { lanes: [laneSummary("l1", { status: "waiting_decision" })], decisions: [open] }));
  await flush();
  const answer = h.controller.answerDecision("d1", { optionId: "approve" });
  h.answer.calls[0]!.resolve({
    decision: { ...open, status: "answered", answer: { optionId: "approve", answeredAt: NOW } },
    lane: lane("l1", { status: "running" }),
  });
  await answer;
  assert.equal(h.controller.actionNotice, "");
  assert.equal(h.controller.actionError, "");
});
