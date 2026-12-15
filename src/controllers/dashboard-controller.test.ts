import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import type { AskAnswerRequest, AskAnswerResponse, CoordinationSnapshot, DurableAsk } from "../api/coordination.ts";
import type { HostMetrics } from "../api/schema/host.ts";
import type { SessionGroup, SessionView } from "../api/schema/sessions.ts";
import type { WorkerMetrics } from "../api/workers.ts";
import { EMPTY_FILTERS } from "../lib/dashboard.ts";
import { ASK_RESOLVED_HOLD_MS, DASHBOARD_POLL_MS, DashboardController, GATEWAY_MACHINE } from "./dashboard-controller.ts";

const NOW = Date.parse("2026-11-04T12:00:00Z");
const at = (seconds: number) => new Date(NOW + seconds * 1_000).toISOString();

function sample(seconds: number): HostMetrics {
  return {
    sampledAt: at(seconds),
    host: { platform: "darwin", cores: 8 },
    cpu: { percent: 10, load: [1, 1, 1] },
    memory: { totalBytes: 100, usedBytes: 50 },
    disk: null,
    network: null,
    gpu: null,
    gateway: { cpuPercent: 1, rssBytes: 1 },
  };
}

type Read<T> = { resolve: (value: T) => void; reject: (error: Error) => void };
type HistoryRead = Read<readonly HostMetrics[]> & { minutes: number };
type WorkerHistoryRead = Read<Map<string, readonly HostMetrics[]>> & { minutes: number; ids: readonly string[] };
type AnswerCall = Read<void> & { id: string; questionId: string; answer: { value: string } | { confirmed: boolean } };
type ResumeCall = Read<void> & { id: string };
type BoardRead = Read<CoordinationSnapshot>;
type AskAnswerCall = Read<AskAnswerResponse> & { id: string; body: AskAnswerRequest };
type AskDismissCall = Read<AskAnswerResponse> & { id: string };

function setup() {
  const reads: Read<HostMetrics>[] = [];
  const workerReads: Read<readonly WorkerMetrics[]>[] = [];
  const historyReads: HistoryRead[] = [];
  const workerHistoryReads: WorkerHistoryRead[] = [];
  const answerReads: AnswerCall[] = [];
  const resumeReads: ResumeCall[] = [];
  const boardReads: BoardRead[] = [];
  const askAnswers: AskAnswerCall[] = [];
  const askDismissals: AskDismissCall[] = [];
  const host = { updates: 0, requestUpdate() { this.updates += 1; }, addController() {} };
  const page = { shown: true, groups: [] as readonly SessionGroup[] };
  const controller = new DashboardController(
    host, () => page.shown, () => page.groups,
    () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
    () => new Promise((resolve, reject) => workerReads.push({ resolve, reject })),
    (minutes) => new Promise((resolve, reject) => historyReads.push({ minutes, resolve, reject })),
    (minutes, ids) => new Promise((resolve, reject) => workerHistoryReads.push({ minutes, ids, resolve, reject })),
    (id, questionId, answer) => new Promise((resolve, reject) => answerReads.push({ id, questionId, answer, resolve, reject })),
    (id) => new Promise((resolve, reject) => resumeReads.push({ id, resolve, reject })),
    () => new Promise((resolve, reject) => boardReads.push({ resolve, reject })),
    (id, body) => new Promise((resolve, reject) => askAnswers.push({ id, body, resolve, reject })),
    (id) => new Promise((resolve, reject) => askDismissals.push({ id, resolve, reject })),
  );
  return { controller, host, reads, workerReads, historyReads, workerHistoryReads, answerReads, resumeReads, boardReads, askAnswers, askDismissals, page };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("the dashboard poll asks again only once the gateway answered its last read, and redraws only for a new sample", async () => {
  const { controller, host, reads } = setup();
  controller.refresh();
  controller.refresh();
  assert.equal(reads.length, 1, "a slow gateway is not asked twice");
  reads[0]!.resolve(sample(0));
  await settle();
  assert.equal(controller.metrics?.sampledAt, at(0));
  assert.equal(host.updates, 1);
  controller.refresh();
  assert.equal(reads.length, 2);
  reads[1]!.resolve(sample(0));
  await settle();
  assert.equal(host.updates, 1, "the gateway's cached sample changes nothing");
  assert.equal(controller.samples.get(GATEWAY_MACHINE)?.length, 1);
});

test("a failed read keeps the last metrics with its error until a read succeeds", async () => {
  const { controller, host, reads } = setup();
  controller.refresh();
  reads[0]!.resolve(sample(0));
  await settle();
  controller.refresh();
  reads[1]!.reject(new Error("gateway unreachable"));
  await settle();
  assert.equal(controller.error, "gateway unreachable");
  assert.equal(controller.metrics?.sampledAt, at(0));
  const updates = host.updates;
  controller.refresh();
  reads[2]!.reject(new Error("gateway unreachable"));
  await settle();
  assert.equal(host.updates, updates, "the same failure redraws nothing");
  controller.refresh();
  reads[3]!.resolve(sample(5));
  await settle();
  assert.equal(controller.error, "");
  assert.deepEqual(controller.samples.get(GATEWAY_MACHINE)?.map((entry) => entry.sampledAt), [at(0), at(5)]);
});

test("the poll reads every five seconds while the document is visible, and stops with the page", async () => {
  vi.useFakeTimers();
  const document = { hidden: false };
  vi.stubGlobal("document", document);
  const { controller, reads, page } = setup();
  controller.start();
  controller.start();
  assert.equal(reads.length, 1, "opening the page reads at once");
  reads[0]!.resolve(sample(0));
  await vi.advanceTimersByTimeAsync(DASHBOARD_POLL_MS);
  assert.equal(reads.length, 2);
  reads[1]!.resolve(sample(5));
  document.hidden = true;
  await vi.advanceTimersByTimeAsync(DASHBOARD_POLL_MS * 3);
  assert.equal(reads.length, 2, "a hidden document is not polled");
  document.hidden = false;
  await vi.advanceTimersByTimeAsync(DASHBOARD_POLL_MS);
  assert.equal(reads.length, 3);
  reads[2]!.resolve(sample(25));
  page.shown = false;
  await vi.advanceTimersByTimeAsync(DASHBOARD_POLL_MS * 3);
  assert.equal(reads.length, 3, "a page the app left by any path is not polled");
  page.shown = true;
  controller.start();
  assert.equal(reads.length, 4, "the poll stopped itself, so opening the page again starts it");
  reads[3]!.resolve(sample(40));
  controller.stop();
  await vi.advanceTimersByTimeAsync(DASHBOARD_POLL_MS * 3);
  assert.equal(reads.length, 4, "a stopped poll reads nothing");
});

test("a machine's line keeps thirty minutes of samples and drops what is older", async () => {
  const { controller, reads } = setup();
  for (const [index, secondsAgo] of [40 * 60, 20 * 60, 60].entries()) {
    controller.refresh();
    reads[index]!.resolve(sample(-secondsAgo));
    await settle();
  }
  assert.deepEqual(controller.samples.get(GATEWAY_MACHINE)?.map((entry) => entry.sampledAt), [at(-20 * 60), at(-60)], "the sample from forty minutes ago is dropped");
});

test("a worker's samples join the chart, a failed read keeps the last answer, and a renamed worker redraws", async () => {
  const { controller, host, reads, workerReads } = setup();
  const worker = (seconds: number, overrides: Partial<WorkerMetrics> = {}): WorkerMetrics => ({ id: "w", name: "Box", state: "connected", metrics: sample(seconds), ...overrides });
  controller.refresh();
  reads[0]!.resolve(sample(0));
  workerReads[0]!.resolve([worker(0)]);
  await settle();
  assert.deepEqual(controller.samples.get("w")?.map((entry) => entry.sampledAt), [at(0)]);
  const updates = host.updates;
  controller.refresh();
  reads[1]!.resolve(sample(0));
  workerReads[1]!.resolve([worker(5)]);
  await settle();
  assert.equal(host.updates, updates + 1, "a worker's newer sample redraws even when the host's didn't move");
  assert.deepEqual(controller.samples.get("w")?.map((entry) => entry.sampledAt), [at(0), at(5)]);
  controller.refresh();
  reads[2]!.resolve(sample(0));
  workerReads[2]!.reject(new Error("workers unreachable"));
  await settle();
  assert.equal(controller.workersError, "workers unreachable");
  assert.equal(controller.workers.length, 1, "the last answer stays on screen");
  controller.refresh();
  reads[3]!.resolve(sample(0));
  workerReads[3]!.resolve([{ id: "w", name: "Box", state: "disconnected" }]);
  await settle();
  assert.equal(controller.workersError, "");
  assert.equal(controller.workers[0]?.state, "disconnected");
  assert.deepEqual(controller.samples.get("w")?.map((entry) => entry.sampledAt), [at(0), at(5)], "the samples it had stay while it cannot report");
  controller.refresh();
  reads[4]!.resolve(sample(0));
  workerReads[4]!.resolve([worker(5, { name: "Renamed box", state: "disconnected", metrics: undefined })]);
  await settle();
  assert.equal(host.updates, updates + 4, "a renamed worker redraws");
  assert.equal(controller.workers[0]?.name, "Renamed box");
});

test("opening the page reads each shown machine's samples once, including a worker that reports later", async () => {
  const { controller, historyReads, workerReads, reads, workerHistoryReads } = setup();
  controller.start();
  controller.start();
  await settle();
  assert.deepEqual(historyReads.map((read) => read.minutes), [5], "one read for the window the chart starts on");
  reads[0]!.resolve(sample(0));
  historyReads[0]!.resolve([sample(-120)]);
  await settle();
  assert.deepEqual(controller.samples.get(GATEWAY_MACHINE)?.map((entry) => entry.sampledAt), [at(-120), at(0)], "the history and the poll's sample share one line");
  assert.equal(workerHistoryReads.length, 0, "no worker had reported yet");
  workerReads[0]!.resolve([{ id: "w", name: "Box", state: "connected", metrics: sample(0) }]);
  await settle();
  assert.deepEqual(workerHistoryReads.at(-1)?.ids, ["w"], "a worker that reported later is asked for its own samples");
  historyReads[1]!.resolve([sample(-120)]);
  workerHistoryReads[0]!.resolve(new Map([["w", [sample(-90)]]]));
  await settle();
  assert.deepEqual(controller.samples.get("w")?.map((entry) => entry.sampledAt), [at(-90), at(0)], "its line joins the chart");

  const before = historyReads.length;
  controller.setChartWindow(30);
  await settle();
  assert.equal(historyReads.length, before + 1, "the wider window reads again");
  assert.equal(historyReads.at(-1)?.minutes, 30);
  assert.equal(workerHistoryReads.at(-1)?.minutes, 30);
  controller.setChartWindow(15);
  assert.equal(controller.chartWindow, 15);
  controller.stop();
});

test("hiding a machine takes it off the chart and the cards, and it is not asked for samples again", async () => {
  const { controller, historyReads, workerHistoryReads, workerReads, reads } = setup();
  controller.start();
  await settle();
  reads[0]!.resolve(sample(0));
  historyReads[0]!.resolve([]);
  workerReads[0]!.resolve([{ id: "w", name: "Box", state: "connected", metrics: sample(0) }]);
  await settle();
  assert.deepEqual(workerHistoryReads.at(-1)?.ids, ["w"]);
  historyReads[1]!.resolve([]);
  workerHistoryReads[0]!.resolve(new Map([["w", [sample(0)]]]));
  await settle();

  const hostReads = historyReads.length;
  const workerReads_ = workerHistoryReads.length;
  controller.toggleMachine("w");
  assert.equal(controller.shows("w"), false);
  await settle();
  assert.equal(workerHistoryReads.length, workerReads_, "a hidden worker is not asked for samples");
  assert.equal(historyReads.length, hostReads + 1, "the gateway host still is");
  historyReads.at(-1)!.resolve([]);
  await settle();
  const hostReadsAfter = historyReads.length;
  controller.toggleMachine(GATEWAY_MACHINE);
  assert.equal(controller.shows(GATEWAY_MACHINE), false);
  await settle();
  assert.equal(historyReads.length, hostReadsAfter, "nor is a hidden gateway host");
  controller.toggleMachine("w");
  assert.equal(controller.shows("w"), true, "showing it again puts it back");
  await settle();
  assert.equal(workerHistoryReads.length, workerReads_ + 1, "and reads it again");
  controller.stop();
});

test("a poll that finds a gap in a line reads that machine's samples again", async () => {
  const { controller, reads, historyReads } = setup();
  controller.refresh();
  reads[0]!.resolve(sample(0));
  await settle();
  const before = historyReads.length;
  controller.refresh();
  reads[1]!.resolve(sample(300));
  await settle();
  assert.equal(historyReads.length, before + 1, "five minutes of silence left a gap the chart fills from the host again");
  controller.refresh();
  reads[2]!.resolve(sample(305));
  await settle();
  assert.equal(historyReads.length, before + 1, "a poll right after the last one leaves none");
});

test("a worker that is slow to answer neither holds back this gateway's cards nor its next poll", async () => {
  const { controller, host, reads } = setup();
  controller.refresh();
  reads[0]!.resolve(sample(0));
  await settle();
  assert.equal(controller.metrics?.sampledAt, at(0));
  assert.equal(host.updates, 1, "the host draws while the worker is still being asked");
  controller.refresh();
  assert.equal(reads.length, 2, "the host is asked again while the worker read stays in flight");
  reads[1]!.resolve(sample(5));
  await settle();
  assert.equal(controller.metrics?.sampledAt, at(5));
});

function running(count: number, status: SessionView["status"] = "running", overrides: Partial<SessionView> = {}): SessionView[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${status}${index}`, title: `${status} ${index}`, group: "", cwd: "/w", displayCwd: "/w", tool: "pi", status,
    createdAt: "2026-10-23T10:00:00Z", updatedAt: "2026-10-23T10:00:00Z",
    ...overrides,
  }));
}

/** One session waiting for the operator, with the question its row answers. */
function waiting(): SessionView {
  return {
    ...running(1, "waiting")[0]!,
    question: { id: "q1", method: "confirm", title: "Continue?" },
  };
}

test("each lane opens on its own and stays open until the page is left or the lane has three rows or fewer", async () => {
  const { controller, host, reads, page } = setup();
  const list = (...sessions: SessionView[][]) => { page.groups = [{ label: "", sessions: sessions.flat() }]; controller.hostUpdate(); };
  list(running(5), running(4, "waiting"), running(4, "error"));
  controller.toggleList("flight");
  controller.toggleList("needs-you");
  assert.deepEqual([...controller.expandedLists], ["flight", "needs-you"], "each lane opens on its own");
  assert.equal(host.updates, 2);
  controller.toggleList("needs-you");
  assert.deepEqual([...controller.expandedLists], ["flight"]);

  controller.refresh();
  reads[0]!.resolve(sample(0));
  await settle();
  controller.hostUpdate();
  assert.deepEqual([...controller.expandedLists], ["flight"], "a metrics poll keeps it open");
  list(running(5), running(4, "waiting"), running(4, "error"));
  assert.deepEqual([...controller.expandedLists], ["flight"], "a refresh with the same rows keeps it open");
  list(running(6), running(4, "error"));
  assert.deepEqual([...controller.expandedLists], ["flight"], "a new session keeps it open");
  list(running(3), running(4, "error"));
  assert.deepEqual([...controller.expandedLists], [], "three rows have nothing to fold");
  list(running(5), running(4, "error"));
  assert.deepEqual([...controller.expandedLists], [], "a lane that grows again starts folded");

  controller.toggleList("needs-you");
  page.shown = false;
  controller.hostUpdate();
  page.shown = true;
  controller.hostUpdate();
  assert.deepEqual([...controller.expandedLists], [], "the page opens again with every lane folded");
});

test("a filter narrows the lanes the page folds", () => {
  const { controller, page } = setup();
  page.groups = [{ label: "", sessions: [...running(5), ...running(4, "waiting", { group: "Beta" })] }];
  controller.hostUpdate();
  controller.toggleList("flight");
  controller.toggleList("needs-you");
  assert.deepEqual([...controller.expandedLists], ["flight", "needs-you"]);
  controller.setFilters({ group: "Beta" });
  controller.hostUpdate();
  assert.deepEqual([...controller.expandedLists], ["needs-you"], "a filter that empties a lane folds it");
  controller.clearFilters();
  controller.hostUpdate();
  assert.deepEqual([...controller.expandedLists], ["needs-you"], "a lane that grows again starts folded");
});

test("a row opens on its own toggle and keeps a sibling row as it was", () => {
  const { controller, host } = setup();
  assert.deepEqual([...controller.expandedRows], [], "the page opens with every row folded");
  controller.toggleRow("runner");
  assert.deepEqual([...controller.expandedRows], ["runner"], "a row opens on its own");
  assert.equal(host.updates, 1, "the page redraws with the row open");
  controller.toggleRow("planner");
  assert.deepEqual([...controller.expandedRows], ["runner", "planner"], "a second row opens beside the first");
  controller.toggleRow("runner");
  assert.deepEqual([...controller.expandedRows], ["planner"], "the same toggle folds it again, and the sibling stays open");
  assert.equal(host.updates, 3);
});

test("filters merge into what is set, and clearing restores every dimension", () => {
  const { controller, host } = setup();
  assert.equal(controller.filters, EMPTY_FILTERS, "the page opens unfiltered");
  controller.setFilters({ status: "waiting" });
  assert.deepEqual(controller.filters, { ...EMPTY_FILTERS, status: "waiting" });
  controller.setFilters({ query: "lane", group: "Beta" });
  assert.deepEqual(controller.filters, { ...EMPTY_FILTERS, status: "waiting", query: "lane", group: "Beta" }, "a patch keeps the dimensions it does not name");
  assert.equal(host.updates, 2);
  controller.clearFilters();
  assert.equal(controller.filters, EMPTY_FILTERS);
  assert.equal(host.updates, 3);
});

test("filters survive the page being hidden and shown again", () => {
  const { controller, page } = setup();
  controller.setFilters({ worker: "local" });
  page.shown = false;
  controller.hostUpdate();
  page.shown = true;
  controller.hostUpdate();
  assert.deepEqual(controller.filters, { ...EMPTY_FILTERS, worker: "local" }, "leaving the page only folds its lanes");
});

test("answering a session marks it busy, sends its question and answer once, and keeps it busy until the list moves on", async () => {
  const { controller, host, answerReads, page } = setup();
  const session = waiting();
  page.groups = [{ label: "", sessions: [session] }];
  controller.answer(session, session.question!, { confirmed: true });
  assert.deepEqual([...controller.busy], [session.id]);
  controller.answer(session, session.question!, { confirmed: true });
  assert.equal(answerReads.length, 1, "a second click while the answer is in flight asks nothing");
  assert.equal(answerReads[0]!.id, session.id);
  assert.equal(answerReads[0]!.questionId, "q1", "the answer goes to the question the row showed");
  assert.deepEqual(answerReads[0]!.answer, { confirmed: true });
  answerReads[0]!.resolve();
  await settle();
  controller.hostUpdate();
  assert.deepEqual([...controller.busy], [session.id], "the row is still on screen carrying the same question, so the session stays blocked");
  controller.answer(session, session.question!, { confirmed: true });
  assert.equal(answerReads.length, 1, "a second click after success re-sends nothing");
  assert.equal(controller.actionError, "", "and the row shows no false refusal");
  assert.equal(host.updates, 2, "one redraw when the action starts and one when it settles");

  const next = { ...session, question: { id: "q2", method: "confirm" as const, title: "Continue?" } };
  page.groups = [{ label: "", sessions: [next] }];
  controller.hostUpdate();
  assert.deepEqual([...controller.busy], [], "a list showing another question frees the session");
  controller.answer(next, next.question, { confirmed: true });
  assert.equal(answerReads.length, 2, "the next question can be answered");
  answerReads[1]!.resolve();
  await settle();

  page.groups = [];
  controller.hostUpdate();
  assert.deepEqual([...controller.busy], [], "a session that leaves the list frees it");
});

test("a failed action shows its error, frees the session at once, and a retry works", async () => {
  const { controller, answerReads, page } = setup();
  const session = waiting();
  page.groups = [{ label: "", sessions: [session] }];
  controller.answer(session, session.question!, { value: "yes" });
  answerReads[0]!.reject(new Error("gateway unreachable"));
  await settle();
  assert.equal(controller.actionError, "gateway unreachable");
  assert.deepEqual([...controller.busy], [], "a failure does not leave the session stuck, even while its row is still listed");
  controller.dismissActionError();
  assert.equal(controller.actionError, "", "the operator can dismiss it");
  controller.answer(session, session.question!, { value: "yes" });
  assert.deepEqual([...controller.busy], [session.id], "a retry is allowed once the last one settled");
  assert.equal(answerReads.length, 2);
  answerReads[1]!.resolve();
  await settle();
  assert.equal(controller.actionError, "");
  page.groups = [{ label: "", sessions: [{ ...session, status: "idle", question: undefined }] }];
  controller.hostUpdate();
  assert.deepEqual([...controller.busy], [], "the answered question leaving the list frees the session");
});

test("resuming a stopped session sends one request per session and keeps it blocked until the list shows it moved", async () => {
  const { controller, resumeReads, page } = setup();
  const session = { ...running(1, "idle")[0]!, runFailed: true as const };
  page.groups = [{ label: "", sessions: [session] }];
  controller.resume(session);
  controller.resume(session);
  assert.deepEqual([...controller.busy], [session.id]);
  assert.deepEqual(resumeReads.map((call) => call.id), [session.id], "a second click while the resume is in flight asks nothing");
  resumeReads[0]!.resolve();
  await settle();
  controller.hostUpdate();
  assert.deepEqual([...controller.busy], [session.id], "a list still showing the same failed idle turn keeps it blocked");
  controller.resume(session);
  assert.equal(resumeReads.length, 1, "a second click after success re-sends nothing");

  page.groups = [{ label: "", sessions: [{ ...session, runFailed: undefined }] }];
  controller.hostUpdate();
  assert.deepEqual([...controller.busy], [], "the failed run leaving the list frees the session");
  page.groups = [{ label: "", sessions: [session] }];
  controller.resume(session);
  assert.equal(resumeReads.length, 2, "it can be asked again once the list moved on");
  resumeReads[1]!.resolve();
  await settle();
  controller.hostUpdate();
  assert.deepEqual([...controller.busy], [session.id]);
  page.groups = [{ label: "", sessions: [{ ...session, status: "running" }] }];
  controller.hostUpdate();
  assert.deepEqual([...controller.busy], [], "a status change frees it too, so the running row is not stuck");
});

/** One decision waiting on the operator, as the board sends it. */
function durableAsk(id: string, overrides: Partial<DurableAsk> = {}): DurableAsk {
  return {
    id, sessionId: "s1", sessionTitle: "Session s1", group: "hui", kind: "question", title: `Ask ${id}`,
    question: "Which way?", options: [{ id: "left", label: "Left" }, { id: "right", label: "Right", recommended: true }],
    freeText: true, evidence: [], state: "open", createdAt: "2026-11-04T11:00:00Z",
    ...overrides,
  };
}

/** One snapshot of the board, with the revision a poll compares. */
function board(revision: number, asks: DurableAsk[] = [], needsYou = asks.length): CoordinationSnapshot {
  return { revision, groups: [], asks, counts: { needsYou, openPlans: 0, openQuestions: needsYou, inFlight: 0, ready: 0 } };
}

const answered = (ask: DurableAsk): AskAnswerResponse => ({ ask });
/** The gateway took the answer and handed it to the session: the card is done with it. */
const delivered = (ask: DurableAsk): AskAnswerResponse => ({ ask: { ...ask, state: "delivered" } });

test("the board is read on the same poll, and only a moved revision redraws", async () => {
  const { controller, host, boardReads } = setup();
  controller.refresh();
  controller.refresh();
  assert.equal(boardReads.length, 1, "a slow gateway is not asked for the board twice");
  boardReads[0]!.resolve(board(1, [durableAsk("a1")]));
  await settle();
  assert.equal(controller.board?.revision, 1);
  assert.deepEqual(controller.asks.map((ask) => ask.id), ["a1"]);
  const updates = host.updates;
  controller.refresh();
  boardReads[1]!.resolve(board(1, [durableAsk("a1")]));
  await settle();
  assert.equal(host.updates, updates, "the same revision is the same board, and redraws nothing");
  controller.refresh();
  boardReads[2]!.resolve(board(2, [durableAsk("a1"), durableAsk("a2")]));
  await settle();
  assert.equal(host.updates, updates + 1);
  assert.deepEqual(controller.asks.map((ask) => ask.id), ["a1", "a2"]);
});

test("a failed board read says so once, and the last snapshot stays on the page", async () => {
  const { controller, host, boardReads } = setup();
  controller.refresh();
  boardReads[0]!.resolve(board(1, [durableAsk("a1")]));
  await settle();
  controller.refresh();
  boardReads[1]!.reject(new Error("board unreachable"));
  await settle();
  assert.equal(controller.boardError, "board unreachable");
  assert.deepEqual(controller.asks.map((ask) => ask.id), ["a1"], "the asks the page holds stay");
  const updates = host.updates;
  controller.refresh();
  boardReads[2]!.reject(new Error("board unreachable"));
  await settle();
  assert.equal(host.updates, updates, "the same failure redraws nothing");
  controller.refresh();
  boardReads[3]!.resolve(board(2));
  await settle();
  assert.equal(controller.boardError, "", "a read that answered clears it");
  assert.deepEqual(controller.asks, []);
});

test("a link opens the work view and the card it names, and an ordinary visit marks nothing", () => {
  const { controller, host } = setup();
  controller.setTab("host");
  assert.equal(host.updates, 1);
  controller.setTab("host");
  assert.equal(host.updates, 1, "the tab it is already on redraws nothing");
  controller.focusAsk("a2");
  assert.equal(controller.tab, "work", "a link shows the work, whatever the page was showing");
  assert.equal(controller.focusedAskId, "a2");
  assert.deepEqual([...controller.expandedAskIds], ["a2"], "and opens the card's context");
  controller.focusAsk("   ");
  assert.equal(controller.focusedAskId, null, "an empty value names no ask");
  assert.equal(controller.tab, "work");
});

test("the Tree view's finished toggle flips and redraws the page", () => {
  const { controller, host } = setup();
  assert.equal(controller.treeShowFinished, false, "finished work starts folded");
  const before = host.updates;
  controller.toggleTreeShowFinished();
  assert.equal(controller.treeShowFinished, true);
  assert.equal(host.updates, before + 1, "the page redraws for the tree it shows now");
  controller.toggleTreeShowFinished();
  assert.equal(controller.treeShowFinished, false);
});

test("the first ask that wants the operator opens by itself, once, and stays folded after the operator closes it", async () => {
  const { controller, boardReads } = setup();
  controller.refresh();
  boardReads[0]!.resolve(board(1, [durableAsk("settled", { state: "delivered" }), durableAsk("a1"), durableAsk("a2")]));
  await settle();
  assert.deepEqual([...controller.expandedAskIds], ["a1"], "the first card that still wants an answer");
  controller.toggleAskContext("a1");
  assert.deepEqual([...controller.expandedAskIds], [], "the operator can fold it");
  controller.refresh();
  boardReads[1]!.resolve(board(2, [durableAsk("a1"), durableAsk("a2"), durableAsk("a3")]));
  await settle();
  assert.deepEqual([...controller.expandedAskIds], [], "a later card does not open itself again");
  controller.toggleAskContext("a3");
  assert.deepEqual([...controller.expandedAskIds], ["a3"]);
  controller.toggleAskContext("a3");
  assert.deepEqual([...controller.expandedAskIds], []);
});

test("answering an ask sends the option, the words and the plan's digest, and reads the board again", async () => {
  const { controller, askAnswers, boardReads } = setup();
  const ask = durableAsk("a1", { kind: "plan", planDigest: "digest-1" });
  controller.selectAskOption("a1", 0, "right");
  assert.deepEqual(controller.askDraftsByAsk.get("a1"), [{ selected: ["right"], text: "" }]);
  controller.selectAskOption("a1", 0, "right");
  assert.deepEqual(controller.askDraftsByAsk.get("a1"), [{ selected: ["right"], text: "" }],
    "a radio has no unchecked state: picking the same option again keeps it picked");
  controller.setAskText("a1", 0, "  and keep the old branch  ");
  controller.answerDurableAsk(ask);
  assert.deepEqual([...controller.busyAskIds], ["a1"]);
  assert.equal(askAnswers.length, 1);
  assert.equal(askAnswers[0]!.id, "a1");
  assert.equal(askAnswers[0]!.body.optionId, "right");
  assert.equal(askAnswers[0]!.body.text, "and keep the old branch");
  assert.equal(askAnswers[0]!.body.answers, undefined, "a card that is not a questionnaire sends no per-question answer");
  assert.equal(askAnswers[0]!.body.expectedPlanDigest, "digest-1", "the plan's digest goes with the answer, so a stale one is refused");
  assert.match(askAnswers[0]!.body.requestId, /^[\w-]+$/u, "an answer carries a request id, so a resend is the same decision");
  const first = askAnswers[0]!.body.requestId;

  askAnswers[0]!.reject(new Error("gateway unreachable"));
  await settle();
  assert.equal(controller.actionError, "gateway unreachable");
  assert.deepEqual([...controller.busyAskIds], [], "a failure frees the card at once");
  controller.answerDurableAsk(ask);
  assert.equal(askAnswers[1]!.body.requestId, first, "the same answer retries with the id it already sent");
  vi.useFakeTimers();
  askAnswers[1]!.resolve(delivered(ask));
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual([...controller.busyAskIds], []);
  assert.equal(controller.askDraftsByAsk.has("a1"), false, "a delivered answer takes the card's draft with it");
  assert.deepEqual([...controller.resolvingAskIds], [["a1", "Answer sent"]], "and the card stays for its fold");
  assert.equal(boardReads.length, 0, "the board is read once the fold has played, not before it");

  await vi.advanceTimersByTimeAsync(ASK_RESOLVED_HOLD_MS);
  assert.equal(boardReads.length, 1, "and that read is what takes the card off the board");
  boardReads[0]!.resolve(board(2));
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual(controller.asks, [], "the answered card leaves the lane");
  controller.setAskText("a1", 0, "again");
  controller.selectAskOption("a1", 0, "left");
  controller.answerDurableAsk(durableAsk("a1"));
  assert.notEqual(askAnswers[2]!.body.requestId, first, "a different answer is a different request");
});

test("a card answered but not delivered keeps its drafts and the request id it sent, so the operator retries it", async () => {
  const { controller, askAnswers, boardReads } = setup();
  const ask = durableAsk("a1");
  controller.selectAskOption("a1", 0, "right");
  controller.answerDurableAsk(ask);
  const first = askAnswers[0]!.body.requestId;
  askAnswers[0]!.resolve(answered({ ...ask, state: "answered", answerOptionId: "right", deliveryError: "That session is still starting." }));
  await settle();
  assert.deepEqual(controller.askDraftsByAsk.get("a1"), [{ selected: ["right"], text: "" }],
    "a commit whose delivery failed stays the operator's, so the card keeps what they chose");
  assert.deepEqual([...controller.busyAskIds], [], "and the card can send again");

  controller.answerDurableAsk(ask);
  assert.equal(askAnswers.length, 2, "the retry posts the answer it already committed");
  assert.equal(askAnswers[1]!.body.requestId, first, "a retry must resend the same request id, or it is a second decision");
  askAnswers[1]!.resolve(delivered(ask));
  await settle();
  assert.equal(controller.askDraftsByAsk.has("a1"), false, "a delivered answer finally takes the draft with it");
  boardReads[0]!.resolve(board(3, [{ ...ask, state: "delivered" }]));
  await settle();
  assert.equal(controller.askDraftsByAsk.has("a1"), false, "nor does a board read draw it back once it landed");
});

test("a questionnaire's card carries one answer per question it draws, each under its own question", async () => {
  const { controller, askAnswers } = setup();
  const ask = durableAsk("q1", {
    questionId: "q1",
    questions: [
      { header: "Storage", question: "Which store?", input: "options", options: [{ id: "0", label: "Postgres" }, { id: "1", label: "SQLite" }] },
      { header: "Naming", question: "What should it be called?", input: "text", options: [] },
    ],
  });
  controller.selectAskOption("q1", 0, "1");
  controller.setAskText("q1", 1, "  aurora  ");
  // The operator sends from the last question the card stepped to; the body still carries every question it asks.
  controller.setAskStep("q1", 1);
  controller.answerDurableAsk(ask);
  assert.deepEqual(askAnswers[0]!.body.answers, [{ selected: ["SQLite"] }, { selected: [], custom: "aurora" }],
    "one entry per question, in the card's order, each with the label it offered");
  assert.equal(askAnswers[0]!.body.optionId, undefined, "a questionnaire answers its questions, not the card's first option");
  assert.equal(askAnswers[0]!.body.text, undefined);

  const select = durableAsk("s1", { questionId: "s1", freeText: false, options: [{ id: "First option", label: "First option" }] });
  controller.selectAskOption("s1", 0, "First option");
  controller.answerDurableAsk(select);
  assert.equal(askAnswers[1]!.body.answers, undefined, "an ask outside a questionnaire keeps the option it always sent");
  assert.equal(askAnswers[1]!.body.optionId, "First option");
});

test("a card steps one question at a time, and its step stays inside the questions it draws", () => {
  const { controller, host } = setup();
  const ask = durableAsk("q1", {
    questionId: "q1",
    questions: [
      { header: "Storage", question: "Which store?", input: "options", options: [{ id: "0", label: "Postgres" }] },
      { header: "Naming", question: "What should it be called?", input: "text", options: [] },
    ],
  });
  assert.equal(controller.askStepOf(ask), 0, "a card nobody stepped is on its first question");
  const updates = host.updates;
  controller.setAskStep("q1", 1);
  assert.equal(controller.askStepOf(ask), 1, "stepping moves the card to the question it names");
  assert.ok(host.updates > updates, "and the page draws it there");
  controller.setAskStep("q1", 9);
  assert.equal(controller.askStepOf(ask), 1, "a step past the last question is held on it");
  controller.setAskStep("q1", -3);
  assert.equal(controller.askStepOf(ask), 0, "and one before the first on it");
  // A board that drops a question never leaves the card past its last one.
  controller.setAskStep("q1", 1);
  assert.equal(controller.askStepOf(durableAsk("q1", { questions: [ask.questions![1]!] })), 0,
    "a card that now asks one question opens on it");
  assert.equal(controller.askStepOf(durableAsk("any")), 0, "a card nobody stepped at all is on its one question");
});

test("a delivered answer takes the card's step with its drafts, and one it could not deliver keeps both", async () => {
  const { controller, askAnswers } = setup();
  const ask = durableAsk("q1", {
    questionId: "q1",
    questions: [
      { header: "Storage", question: "Which store?", input: "options", options: [{ id: "0", label: "Postgres" }] },
      { header: "Naming", question: "What should it be called?", input: "text", options: [] },
    ],
  });
  controller.selectAskOption("q1", 0, "0");
  controller.setAskText("q1", 1, "aurora");
  controller.setAskStep("q1", 1);
  controller.answerDurableAsk(ask);
  askAnswers[0]!.resolve(answered({ ...ask, state: "answered", deliveryError: "That session is still starting." }));
  await settle();
  assert.equal(controller.askStepOf(ask), 1, "a card whose answer was not delivered stays on the question the operator left it on");
  assert.deepEqual(controller.askDraftsByAsk.get("q1")?.map((draft) => draft.text), ["", "aurora"], "and keeps what they put on it");

  controller.answerDurableAsk(ask);
  askAnswers[1]!.resolve(delivered(ask));
  await settle();
  assert.equal(controller.askStepByAsk.has("q1"), false, "a delivered answer takes the step with the drafts");
  assert.equal(controller.askStepOf(ask), 0, "so a card of the same id opens on its first question again");
});

test("a question that takes one answer takes it one way, as the chat's own card does", async () => {
  const { controller, boardReads, askAnswers } = setup();
  const ask = durableAsk("q1", {
    questionId: "q1",
    questions: [
      { header: "Scope", question: "Which scope?", input: "options", options: [{ id: "0", label: "One lane" }, { id: "1", label: "Every lane" }] },
      { header: "Changes", question: "Which changes ship?", input: "options", multiSelect: true, options: [{ id: "0", label: "Retry" }, { id: "1", label: "Metrics" }] },
    ],
  });
  controller.refresh();
  boardReads[0]!.resolve(board(1, [ask]));
  await settle();

  // Typing on a question that takes one answer gives up the option it had picked: the session refuses two answers, and
  // the chat's own card does the same.
  controller.selectAskOption("q1", 0, "1");
  controller.setAskText("q1", 0, "the backlog too");
  assert.deepEqual(controller.askDraftsByAsk.get("q1"), [{ selected: [], text: "the backlog too" }],
    "words replace the pick of a question that takes one answer");
  // Picking gives up the words the question held, so the two are never sent together.
  controller.selectAskOption("q1", 0, "0");
  assert.deepEqual(controller.askDraftsByAsk.get("q1"), [{ selected: ["0"], text: "" }],
    "a pick gives up the words, because one question takes one answer");
  // Whitespace is not words, so it leaves the pick it would otherwise replace.
  controller.setAskText("q1", 0, "   ");
  assert.deepEqual(controller.askDraftsByAsk.get("q1")![0]!.selected, ["0"], "a blank box is no words to replace a pick with");
  controller.setAskText("q1", 0, "");

  // A question that takes several keeps both: words are one more answer beside the options it picked.
  controller.selectAskOption("q1", 1, "0");
  controller.setAskText("q1", 1, "and the docs");
  controller.selectAskOption("q1", 1, "1");
  assert.deepEqual(controller.askDraftsByAsk.get("q1")![1], { selected: ["0", "1"], text: "and the docs" },
    "a question that takes several keeps its words beside every option it picks");

  controller.answerDurableAsk(ask);
  assert.deepEqual(askAnswers[0]!.body.answers, [{ selected: ["One lane"] }, { selected: ["Retry", "Metrics"], custom: "and the docs" }],
    "so no question sends two answers at once, and the card still answers every question it draws");
});

test("pressing Send with a question still blank names it and posts nothing", async () => {
  const { controller, host, askAnswers } = setup();
  const ask = durableAsk("q1", {
    questions: [
      { header: "Storage", question: "Which store?", input: "options", options: [{ id: "0", label: "Postgres" }] },
      { header: "Naming", question: "What should it be called?", input: "text", options: [] },
    ],
  });
  controller.selectAskOption("q1", 0, "0");
  // The card is on the last question, which Next reached without an answer: Send names the one still blank anyway.
  controller.setAskStep("q1", 1);
  const updates = host.updates;
  controller.answerDurableAsk(ask);
  assert.equal(askAnswers.length, 0, "a half answer posts nothing at all");
  assert.equal(controller.askErrorByAsk.get("q1"), "Answer \u201cNaming\u201d, or cancel.", "the card names the first question that holds it back");
  assert.ok(host.updates > updates, "the card redraws with the reason");

  controller.setAskText("q1", 1, "aurora");
  assert.equal(controller.askErrorByAsk.has("q1"), false, "answering the question clears the card's complaint");
  controller.answerDurableAsk(ask);
  assert.equal(askAnswers.length, 1, "with every question answered it sends");

  // A card with one question and nothing on it says the question, not a blank header.
  const plain = durableAsk("p1", { question: "Which way?", freeText: true, options: [] });
  controller.answerDurableAsk(plain);
  assert.equal(controller.askErrorByAsk.get("p1"), "Answer \u201cWhich way?\u201d, or cancel.");
  assert.equal(askAnswers.length, 1);
});

test("a board read draws a recorded answer back as picked, and never overwrites what the operator has", async () => {
  const { controller, boardReads, askAnswers } = setup();
  const answeredBefore = durableAsk("a1", {
    state: "answered", answerAnswers: [{ selected: ["Right"] }, { selected: [], custom: "now" }],
    questions: [
      { header: "Direction", question: "Which way?", input: "options", options: [{ id: "0", label: "Left" }, { id: "1", label: "Right" }] },
      { header: "When", question: "When?", input: "text", options: [] },
    ],
  });
  const typed = durableAsk("a2", { freeText: true, options: [] });
  controller.refresh();
  boardReads[0]!.resolve(board(1, [answeredBefore, typed]));
  await settle();
  assert.deepEqual(controller.askDraftsByAsk.get("a1"), [{ selected: ["1"], text: "" }, { selected: [], text: "now" }],
    "the committed answer is matched back to the option ids the card draws");
  assert.equal(controller.askDraftsByAsk.has("a2"), false, "a card with no answer on it starts empty");

  controller.setAskText("a2", 0, "my own words");
  controller.refresh();
  boardReads[1]!.resolve(board(2, [answeredBefore, { ...typed, state: "answered", answerText: "the recorded words" }]));
  await settle();
  assert.deepEqual(controller.askDraftsByAsk.get("a2"), [{ selected: [], text: "my own words" }],
    "a draft the operator typed is never overwritten by what the board records");
  controller.answerDurableAsk(typed);
  assert.equal(askAnswers[0]!.body.text, "my own words", "and it is what the card sends");

  // A card answered with an option and words beside it, before HUI kept a draft per question, draws both back: a resend
  // is then the same answer the store already holds rather than a different one that drops the words.
  const both = durableAsk("a3", {
    state: "answered", answerOptionId: "right", answerText: "Right\n\nand keep the old branch", deliveryError: "That session is still starting.",
  });
  controller.refresh();
  boardReads[2]!.resolve(board(3, [both]));
  await settle();
  assert.deepEqual(controller.askDraftsByAsk.get("a3"), [{ selected: ["right"], text: "and keep the old branch" }],
    "the option it picked and the words it typed beside it both come back");
  controller.answerDurableAsk(both);
  const resent = askAnswers[1]!.body;
  assert.equal(resent.optionId, "right");
  assert.equal(resent.text, "and keep the old branch");
  assert.equal([both.options.find((each) => each.id === resent.optionId)!.label, resent.text].join("\n\n"), both.answerText,
    "a resend of the drawn-back draft says what the store recorded, so it is the same answer and not a second one");
});

test("a card with nothing to send asks the gateway nothing, and one already sending asks once", async () => {
  const { controller, askAnswers } = setup();
  const ask = durableAsk("a1");
  controller.answerDurableAsk(ask);
  assert.equal(askAnswers.length, 0, "no option and no words is no answer");
  controller.setAskText("a1", 0, "   ");
  controller.answerDurableAsk(ask);
  assert.equal(askAnswers.length, 0, "whitespace is no words");
  controller.selectAskOption("a1", 0, "left");
  controller.answerDurableAsk(ask);
  assert.equal(controller.askErrorByAsk.has("a1"), false, "a card that sends has nothing left to complain about");
  controller.answerDurableAsk(ask);
  assert.equal(askAnswers.length, 1, "a second click while the answer is in flight asks nothing");
});

test("a question that asks yes or no answers with the confirmation, and dismissing a card posts its own route", async () => {
  const { controller, askAnswers, askDismissals, boardReads } = setup();
  const ask = durableAsk("a1", { options: [], freeText: false });
  controller.answerDurableAsk(ask, true);
  assert.deepEqual({ ...askAnswers[0]!.body, requestId: "r" }, { confirmed: true, requestId: "r" });
  askAnswers[0]!.resolve(answered(ask));
  await settle();
  assert.equal(boardReads.length, 1, "a settled answer reads the board again");
  boardReads[0]!.resolve(board(2));
  await settle();
  controller.answerDurableAsk(ask, false);
  assert.equal(askAnswers[1]!.body.confirmed, false);
  askAnswers[1]!.resolve(answered(ask));
  await settle();
  assert.equal(boardReads.length, 2, "and so does the next one");
  boardReads[1]!.resolve(board(3));
  await settle();

  const plan = durableAsk("p1", { kind: "plan" });
  controller.dismissDurableAsk(plan);
  assert.deepEqual(askDismissals.map((call) => call.id), ["p1"]);
  assert.deepEqual([...controller.busyAskIds], ["p1"]);
  askDismissals[0]!.reject(new Error("that ask is already delivered"));
  await settle();
  assert.equal(controller.actionError, "that ask is already delivered");
  assert.deepEqual([...controller.busyAskIds], [], "a refused dismissal frees the card");
});

test("the operator's answer goes under the question it came from, per question", async () => {
  const { controller, askAnswers } = setup();
  const ask = durableAsk("q1", {
    questionId: "q1",
    questions: [{ header: "Scope", question: "Which scope?", input: "options", options: [{ id: "0", label: "Postgres" }] }],
  });
  controller.selectAskOption("q1", 0, "0");
  controller.answerDurableAsk(ask);
  assert.deepEqual(askAnswers[0]!.body.answers, [{ selected: ["Postgres"] }],
    "a questionnaire wants one answer per question, and the card sends the label the question offered");
  const written = durableAsk("plan-1", { kind: "plan", options: [{ id: "go", label: "Go" }], freeText: false });
  controller.selectAskOption("plan-1", 0, "go");
  controller.answerDurableAsk(written);
  assert.equal(askAnswers[1]!.body.answers, undefined, "a card the board raised itself is answered with its option alone");
  assert.equal(askAnswers[1]!.body.optionId, "go");
});

test("the sidebar counts the decisions waiting on the operator, and never fewer than the sessions asking", async () => {
  const { controller, boardReads, page } = setup();
  page.groups = [{ label: "", sessions: [...running(2, "waiting"), ...running(3, "running")] }];
  assert.equal(controller.needsYouCount, 2, "the session list knows about a question the board has not read yet");
  controller.refresh();
  boardReads[0]!.resolve(board(1, [durableAsk("a1"), durableAsk("a2"), durableAsk("a3")], 3));
  await settle();
  assert.equal(controller.needsYouCount, 3, "the board knows about a plan no session status shows");
  boardReads.length = 0;
  controller.refresh();
  boardReads[0]!.resolve(board(2, [], 0));
  await settle();
  assert.equal(controller.needsYouCount, 2, "a board with nothing open leaves the sessions the list can see");
  page.groups = [{ label: "", sessions: [] }];
  assert.equal(controller.needsYouCount, 0);
});

test("a delivered card folds where it is before the board is read again, and every way out of that fold clears it", async () => {
  vi.useFakeTimers();
  const { controller, askAnswers, boardReads } = setup();
  const ask = durableAsk("a1");
  controller.selectAskOption("a1", 0, "right");
  controller.answerDurableAsk(ask);
  assert.equal(askAnswers.length, 1, "one press posts once");
  askAnswers[0]!.resolve(delivered(ask));
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual([...controller.resolvingAskIds], [["a1", "Answer sent"]], "the card confirms itself where it stands");
  assert.deepEqual([...controller.busyAskIds], [], "and offers nothing to send again");
  assert.equal(boardReads.length, 0, "the board is not read while the card is still folding");

  // A newer action on the same card ends the fold it left, so no timer outlives the answer it was for.
  controller.selectAskOption("a1", 0, "left");
  controller.answerDurableAsk(ask);
  assert.deepEqual([...controller.resolvingAskIds], [], "a new action on the card takes the fold away");
  await vi.advanceTimersByTimeAsync(ASK_RESOLVED_HOLD_MS);
  assert.equal(boardReads.length, 0, "and the fold it replaced reads nothing");
  askAnswers[1]!.reject(new Error("gateway unreachable"));
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual([...controller.resolvingAskIds], [], "a refused answer leaves no card folding");
  assert.equal(controller.actionError, "gateway unreachable");
  assert.deepEqual(controller.askDraftsByAsk.get("a1"), [{ selected: ["left"], text: "" }], "and the decision is still the operator's");

  // Leaving the page drops the fold with the poll: no timer survives the view.
  controller.answerDurableAsk(ask);
  askAnswers[2]!.resolve(delivered(ask));
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual([...controller.resolvingAskIds], [["a1", "Answer sent"]]);
  controller.stop();
  assert.deepEqual([...controller.resolvingAskIds], [], "a stopped page keeps no card resolving");
  await vi.advanceTimersByTimeAsync(ASK_RESOLVED_HOLD_MS);
  assert.equal(boardReads.length, 0, "and its fold reads nothing once the page is gone");
});

test("a poll during a card's fold asks the board nothing, and the fold's own read is what removes it", async () => {
  vi.useFakeTimers();
  const { controller, askAnswers, boardReads } = setup();
  const ask = durableAsk("a1");
  controller.selectAskOption("a1", 0, "right");
  controller.answerDurableAsk(ask);
  askAnswers[0]!.resolve(delivered(ask));
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual([...controller.resolvingAskIds], [["a1", "Answer sent"]], "the card confirms itself where it stands");

  controller.refresh();
  controller.refresh();
  assert.equal(boardReads.length, 0, "a poll that lands mid-fold leaves the card there to finish it");

  await vi.advanceTimersByTimeAsync(ASK_RESOLVED_HOLD_MS);
  assert.equal(boardReads.length, 1, "and the read the fold ends with is the one that takes the card off the lane");
});

test("a board read that left before the answer settled never takes the folding card away", async () => {
  vi.useFakeTimers();
  const { controller, askAnswers, boardReads } = setup();
  const ask = durableAsk("a1");
  controller.refresh();
  boardReads[0]!.resolve(board(1, [ask]));
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual(controller.asks.map((each) => each.id), ["a1"], "the card is on the page to answer");

  // The poll's read is in flight when the answer lands, and the gateway serves it after delivering: the board it carries
  // no longer holds the card.
  controller.refresh();
  controller.selectAskOption("a1", 0, "right");
  controller.answerDurableAsk(ask);
  askAnswers[0]!.resolve(delivered(ask));
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual([...controller.resolvingAskIds], [["a1", "Answer sent"]]);

  boardReads[1]!.resolve(board(2));
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual(controller.asks.map((each) => each.id), ["a1"], "the card stays where it is, confirming itself, for the fold");

  await vi.advanceTimersByTimeAsync(ASK_RESOLVED_HOLD_MS);
  boardReads[2]!.resolve(board(3));
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual(controller.asks, [], "and the read the fold ends with still takes it away");
});

test("a window that asked for less motion gets the answered card gone at once, as it always was", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
  const { controller, askAnswers, boardReads } = setup();
  const ask = durableAsk("a1");
  controller.selectAskOption("a1", 0, "right");
  controller.answerDurableAsk(ask);
  askAnswers[0]!.resolve(delivered(ask));
  await settle();
  assert.deepEqual([...controller.resolvingAskIds], [], "no card is held for a fold");
  assert.equal(boardReads.length, 1, "the board is read at once, which is what removes it");
});

test("a dismissed card confirms the dismissal it was, not an answer", async () => {
  vi.useFakeTimers();
  const { controller, askDismissals } = setup();
  const ask = durableAsk("a1", { kind: "report" });
  controller.dismissDurableAsk(ask);
  askDismissals[0]!.resolve(delivered(ask));
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual([...controller.resolvingAskIds], [["a1", "Dismissed"]], "the card says what the operator did with it");
});
