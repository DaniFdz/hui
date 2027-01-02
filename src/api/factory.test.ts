/** Every `/__hui/factory/*` route has one client function: its URL, method, JSON body and the caller's signal are what
 * the gateway has to receive, and a refused close names the worktree guard's risks and its checkout inspection only
 * when the guard refused it. */
import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import {
  answerFactoryDecision, assignFactoryFollowup, closeFactoryLane, closeWorktreeRisk, compileFactoryDraftSpec,
  createFactoryLane, dismissFactoryDraft, dismissFactoryFollowup, ensureFactoryChief, fetchFactoryCrew,
  fetchFactoryDecisions, fetchFactoryDraft, fetchFactoryFollowups, fetchFactoryLane, fetchFactoryLaneWorkers,
  fetchFactoryLanes, fetchFactoryMemory, fetchFactoryOutcomes, fetchFactoryPipelines, fetchFactoryState, fetchFactoryWorkerPools,
  pauseFactoryLane, promoteFactoryFollowup, resumeFactoryLane, saveFactoryWorkerPools, selectFactoryWorker,
  steerFactoryLane, takeoverFactoryLane,
} from "./factory.ts";
import { GatewayHttpError } from "./gateway-error.ts";
import { RESPONSE_TIMEOUT_MS } from "./request.ts";
import type { FactoryWorktreeInspection } from "./schema/factory.ts";

type Call = { url: string; init: RequestInit };

/** One tick, so the client's build check can hand a write to `fetch`. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => vi.unstubAllGlobals());

function stubFetch(payload: unknown = {}) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return Response.json(payload);
  });
  return calls;
}

/** A gateway that has not answered yet: the signal each request carries is kept so a test can ask whether the
 * deadline cut it off, and the request rejects when it is — the way a real `fetch` does. */
function unansweredFetch(): (AbortSignal | undefined)[] {
  const signals: (AbortSignal | undefined)[] = [];
  vi.stubGlobal("fetch", (_url: string, init: RequestInit = {}) => new Promise<Response>((_resolve, reject) => {
    const signal = init.signal ?? undefined;
    signals.push(signal);
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  return signals;
}

/** The deadline a request's own failure sentence names, in seconds. */
const namedDeadlineSeconds = (message: string): number => Number(/within (\d+) s/u.exec(message)?.[1] ?? 0);

const headers = (call: Call) => call.init.headers as Record<string, string>;
const body = (call: Call) => JSON.parse(String(call.init.body)) as unknown;

test("every read asks its own route with GET and hands the caller's signal to the request", async () => {
  const calls = stubFetch({});
  const withdraw = new AbortController();
  const signal = withdraw.signal;
  await fetchFactoryState(signal);
  await fetchFactoryLanes(signal);
  await fetchFactoryLane("lane/1 a", signal);
  await fetchFactoryLaneWorkers("lane/1 a", signal);
  await fetchFactoryDecisions(signal);
  await fetchFactoryDraft("draft 1", signal);
  await fetchFactoryFollowups(undefined, signal);
  await fetchFactoryFollowups("proj one", signal);
  await fetchFactoryOutcomes(undefined, signal);
  await fetchFactoryOutcomes("proj one", signal);
  await fetchFactoryPipelines({}, signal);
  await fetchFactoryPipelines({ cwd: "/repo", group: "proj" }, signal);
  await fetchFactoryWorkerPools(signal);
  await fetchFactoryCrew(signal);
  await fetchFactoryMemory("owner/name", signal);

  assert.deepEqual(calls.map((call) => call.url), [
    "/__hui/factory/state",
    "/__hui/factory/lanes",
    "/__hui/factory/lanes/lane%2F1%20a",
    "/__hui/factory/lanes/lane%2F1%20a/workers",
    "/__hui/factory/decisions",
    "/__hui/factory/drafts/draft%201",
    "/__hui/factory/followups",
    "/__hui/factory/followups?group=proj+one",
    "/__hui/factory/outcomes",
    "/__hui/factory/outcomes?group=proj+one",
    "/__hui/factory/pipelines",
    "/__hui/factory/pipelines?cwd=%2Frepo&group=proj",
    "/__hui/factory/worker-pools",
    "/__hui/factory/crew",
    "/__hui/factory/memory/owner%2Fname",
  ]);
  for (const call of calls) {
    assert.equal(call.init.method, undefined, "a read is a plain GET");
    assert.equal(call.init.body, undefined, "a read sends no body");
    assert.equal(headers(call)["x-hui"], "1");
  }
});

test("a read the caller withdraws rejects, and the request itself is cancelled", async () => {
  const signals: (AbortSignal | undefined)[] = [];
  vi.stubGlobal("fetch", (_url: string, init: RequestInit = {}) => new Promise((_resolve, reject) => {
    signals.push(init.signal ?? undefined);
    init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  }));
  const withdraw = new AbortController();
  const pending = fetchFactoryState(withdraw.signal);
  await settle();
  assert.equal(signals[0]?.aborted, false);
  withdraw.abort();
  await assert.rejects(pending);
  assert.equal(signals[0]?.aborted, true);
  // The lane detail read is the same path.
  const laneWithdraw = new AbortController();
  const laneRead = fetchFactoryLane("l1", laneWithdraw.signal);
  await settle();
  laneWithdraw.abort();
  await assert.rejects(laneRead);
  assert.equal(signals[1]?.aborted, true);
});

test("every action writes its own route, method and JSON body", async () => {
  const calls = stubFetch({});
  await createFactoryLane({ title: "Ship it", prompt: "Do the work", group: "proj", pipeline: "default-sdlc", workerPool: "default" });
  await closeFactoryLane("l1");
  await closeFactoryLane("l1", { force: true });
  await pauseFactoryLane("l1");
  await resumeFactoryLane("l1");
  await steerFactoryLane("l1", { text: "look at the tests" });
  await takeoverFactoryLane("l1");
  await takeoverFactoryLane("l1", { sessionId: "worker-1" });
  await answerFactoryDecision("d1", { optionId: "approve", requestId: "req-1" });
  await compileFactoryDraftSpec({ sessionId: "s1" });
  await dismissFactoryDraft("draft 1");
  await promoteFactoryFollowup("f1");
  await dismissFactoryFollowup("f1");
  await assignFactoryFollowup("f1");
  await assignFactoryFollowup("f1", { lane: "l2" });
  await saveFactoryWorkerPools({ pools: [{ name: "default", workers: ["local"], strategy: "least-loaded" }] });
  await selectFactoryWorker();
  await selectFactoryWorker({ pool: "default", pipeline: "default-sdlc", group: "proj", cwd: "/repo" });
  await ensureFactoryChief();

  assert.deepEqual(calls.map((call) => [call.init.method, call.url]), [
    ["POST", "/__hui/factory/lanes"],
    ["POST", "/__hui/factory/lanes/l1/close"],
    ["POST", "/__hui/factory/lanes/l1/close"],
    ["POST", "/__hui/factory/lanes/l1/pause"],
    ["POST", "/__hui/factory/lanes/l1/resume"],
    ["POST", "/__hui/factory/lanes/l1/steer"],
    ["POST", "/__hui/factory/lanes/l1/takeover"],
    ["POST", "/__hui/factory/lanes/l1/takeover"],
    ["POST", "/__hui/factory/decisions/d1/answer"],
    ["POST", "/__hui/factory/draft-spec"],
    ["POST", "/__hui/factory/drafts/draft%201/dismiss"],
    ["POST", "/__hui/factory/followups/f1/promote"],
    ["POST", "/__hui/factory/followups/f1/dismiss"],
    ["POST", "/__hui/factory/followups/f1/assign"],
    ["POST", "/__hui/factory/followups/f1/assign"],
    ["PUT", "/__hui/factory/worker-pools"],
    ["POST", "/__hui/factory/worker-pools/select"],
    ["POST", "/__hui/factory/worker-pools/select"],
    ["POST", "/__hui/factory/chief"],
  ]);
  for (const call of calls) {
    assert.equal(headers(call)["content-type"], "application/json");
    assert.equal(headers(call)["x-hui"], "1");
  }
  assert.deepEqual(body(calls[0]!), { title: "Ship it", prompt: "Do the work", group: "proj", pipeline: "default-sdlc", workerPool: "default" });
  assert.deepEqual(body(calls[1]!), {}, "closing without a force flag sends the empty body the gateway reads");
  assert.deepEqual(body(calls[2]!), { force: true });
  assert.deepEqual([calls[3]!.init.body, calls[4]!.init.body, calls[18]!.init.body], [undefined, undefined, undefined], "pause, resume and chief send no body");
  assert.deepEqual(body(calls[5]!), { text: "look at the tests" });
  assert.deepEqual(body(calls[6]!), {}, "taking over the leader names no session: the leader's own conversation is the one");
  assert.deepEqual(body(calls[7]!), { sessionId: "worker-1" }, "taking over a worker names its session");
  assert.deepEqual(body(calls[8]!), { optionId: "approve", requestId: "req-1" });
  assert.deepEqual(body(calls[9]!), { sessionId: "s1" });
  assert.deepEqual(body(calls[10]!), {});
  assert.deepEqual(body(calls[11]!), {});
  assert.deepEqual(body(calls[12]!), {});
  assert.deepEqual(body(calls[13]!), {}, "assigning with no lane starts a new one from the follow-up");
  assert.deepEqual(body(calls[14]!), { lane: "l2" });
  assert.deepEqual(body(calls[15]!), { pools: [{ name: "default", workers: ["local"], strategy: "least-loaded" }] });
  assert.deepEqual(body(calls[16]!), {});
  assert.deepEqual(body(calls[17]!), { pool: "default", pipeline: "default-sdlc", group: "proj", cwd: "/repo" });
});

/** A lane start cuts the checkout and then waits for the leader session's runtime to boot (`server/services.ts`
 * allows 120 s for it), General Chief's answer waits for its conversation the same way, and a compiled draft spec
 * gives the utility model 45 s. A resume, a steer and an answered decision reach the leader through the same
 * delivery, which starts a cold leader session and awaits its boot up to 60 s (`DELIVER_BOOT_TIMEOUT_MS`). The
 * generic response deadline is 20 s, so it aborted these writes in the browser while the gateway still finished
 * them: the New Agent Lane modal then reported a failed start for a lane that had started. Each carries its own
 * response budget instead. */
const slowWrites: [name: string, write: () => Promise<unknown>][] = [
  ["starting a lane", () => createFactoryLane({ title: "Ship it", prompt: "Do the work", group: "proj" })],
  ["assigning a follow-up that starts a lane", () => assignFactoryFollowup("f1")],
  ["asking General Chief", () => ensureFactoryChief()],
  ["compiling a draft spec", () => compileFactoryDraftSpec({ sessionId: "s1" })],
  ["resuming a lane", () => resumeFactoryLane("l1")],
  ["steering the lane leader", () => steerFactoryLane("l1", { text: "look at the tests" })],
  ["answering a decision", () => answerFactoryDecision("d1", { optionId: "approve" })],
];

for (const [name, write] of slowWrites) {
  test(`${name} is not cut off at the generic 20 s response deadline`, async () => {
    vi.useFakeTimers();
    try {
      const signals = unansweredFetch();
      const outcome = write().then(() => "answered", (error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(RESPONSE_TIMEOUT_MS + 1_000);
      assert.equal(signals.length, 1, "the write reached the gateway");
      assert.equal(signals[0]?.aborted, false, "the write outlives the generic response deadline");
      // Its own budget still ends it, with a sentence the dialog can show that names a longer deadline.
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      const message = await outcome;
      assert.ok(
        namedDeadlineSeconds(message) > RESPONSE_TIMEOUT_MS / 1_000,
        `the write names its own longer deadline: ${message}`,
      );
    } finally {
      vi.useRealTimers();
    }
  });
}

test("a keepalive answer write reaches fetch at once with keepalive and no build preflight", async () => {
  const calls = stubFetch({ decision: { id: "d1" }, lane: { id: "l1" } });
  const request = { optionId: "approve", requestId: "req-1" };
  const pending = answerFactoryDecision("d1", request, { keepalive: true });
  assert.equal(calls.length, 1, "the keepalive write reaches fetch before awaiting the build check");
  const call = calls[0]!;
  assert.equal(call.url, "/__hui/factory/decisions/d1/answer");
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.keepalive, true);
  assert.equal(headers(call)["x-hui"], "1");
  assert.equal(headers(call)["content-type"], "application/json");
  assert.deepEqual(body(call), request);
  assert.deepEqual(await pending, { decision: { id: "d1" }, lane: { id: "l1" } });
});

test("an ordinary answer write still waits for the build check and sends no keepalive flag", async () => {
  const calls = stubFetch({ decision: { id: "d1" }, lane: { id: "l1" } });
  const pending = answerFactoryDecision("d1", { optionId: "approve", requestId: "req-1" });
  assert.equal(calls.length, 0, "the ordinary write checks the page build before fetching");
  await pending;
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.init.keepalive, undefined);
  assert.equal(headers(calls[0]!)["x-hui"], "1");
});

test("a keepalive answer body over the safe keepalive budget falls back to the ordinary write", async () => {
  const calls = stubFetch({ decision: { id: "d1" }, lane: { id: "l1" } });
  const text = "x".repeat(61_000);
  const pending = answerFactoryDecision("d1", { text, requestId: "req-1" }, { keepalive: true });
  assert.equal(calls.length, 0, "an oversized body does not use the keepalive path");
  await pending;
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.init.keepalive, undefined);
  assert.deepEqual(body(calls[0]!), { text, requestId: "req-1" });
});

test("a stalled keepalive answer write is bounded and ends with a readable deadline", async () => {
  vi.useFakeTimers();
  try {
    const signals = unansweredFetch();
    const outcome = answerFactoryDecision("d1", { optionId: "approve", requestId: "req-1" }, { keepalive: true })
      .then(() => "answered", (error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(1_000);
    assert.equal(signals.length, 1);
    assert.equal(signals[0]?.aborted, false, "the keepalive write is not cut off at once");
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    assert.equal(signals[0]?.aborted, true, "the keepalive write has its own bounded deadline");
    const message = await outcome;
    assert.match(message, /^HUI did not answer within \d+ s\. Check the connection and try again\.$/u);
    assert.ok(namedDeadlineSeconds(message) > RESPONSE_TIMEOUT_MS / 1_000, "the sentence names its own longer budget");
  } finally {
    vi.useRealTimers();
  }
});

test("an ordinary factory write keeps the generic response deadline", async () => {
  vi.useFakeTimers();
  try {
    const signals = unansweredFetch();
    const outcome = pauseFactoryLane("l1").then(() => "answered", (error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(RESPONSE_TIMEOUT_MS + 1_000);
    assert.equal(signals[0]?.aborted, true, "a fast write is bounded by the generic response deadline");
    assert.equal(await outcome, "HUI did not answer within 20 s. Check the connection and try again.");
  } finally {
    vi.useRealTimers();
  }
});

test("a refusal keeps the gateway's own sentence", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ error: "labs.factory is off.", code: "factory-disabled" }, { status: 409 }));
  await assert.rejects(fetchFactoryState(), (error: unknown) =>
    error instanceof Error && error.message === "labs.factory is off.");
});

test("a refused close names the worktree guard's risks and its checkout inspection only when the guard is what refused", () => {
  const message = "The lane's worktree has uncommitted or unpushed work.";
  const inspection: FactoryWorktreeInspection = {
    path: "/tmp/wt",
    branch: "factory/l1",
    repository: "/repo",
    dirty: true,
    changedFiles: ["src/store.ts"],
    unpushedCommits: 2,
    risks: ["dirty", "unpushed"],
  };
  const refused = new GatewayHttpError(409, message, {
    error: message,
    code: "worktree-risk",
    risks: ["dirty", "unpushed"],
    worktree: inspection,
  });
  assert.deepEqual(closeWorktreeRisk(refused), { risks: ["dirty", "unpushed"], worktree: inspection });
  assert.deepEqual(
    closeWorktreeRisk(new GatewayHttpError(409, message, { error: message, code: "worktree-risk", risks: ["dirty"] })),
    { risks: ["dirty"] },
    "a refusal with no inspection keeps its codes, so the dialog still names them",
  );
  assert.deepEqual(
    closeWorktreeRisk(new GatewayHttpError(409, message, { code: "worktree-risk", risks: ["unpushed"], worktree: { path: "/tmp/wt" } })),
    { risks: ["unpushed"] },
    "an inspection the dialog cannot draw is left off rather than half read",
  );
  assert.equal(
    closeWorktreeRisk(new GatewayHttpError(409, "The lane has no leader session.", { error: "x", code: "no-leader" })),
    undefined,
    "a 409 of another kind is no worktree refusal",
  );
  assert.equal(closeWorktreeRisk(new GatewayHttpError(500, message, { code: "worktree-risk", risks: ["dirty"] })), undefined, "another status is no worktree refusal");
  assert.equal(closeWorktreeRisk(new GatewayHttpError(409, message, { code: "worktree-risk", risks: "dirty" })), undefined, "risks that are not a list are no worktree refusal");
  assert.equal(closeWorktreeRisk(new GatewayHttpError(409, message)), undefined, "a refusal that carried no body is no worktree refusal");
  assert.equal(closeWorktreeRisk(new Error("The lane is gone.")), undefined, "a plain error is no refusal of the guard's");
  assert.equal(closeWorktreeRisk(undefined), undefined);
});
