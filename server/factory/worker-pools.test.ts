/** The factory's worker pools: the implicit default a fresh install gets, the YAML file written atomically, strict
 * validation, and every strategy — deterministic ones without the model, free text through a stubbed selector. */
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { normalizeSettings as settings } from "../hui-settings.ts";
import {
  DEFAULT_MAX_LANES_PER_WORKER,
  WorkerPoolUnavailableError,
  WorkerPoolValidationError,
  implicitDefaultPool,
  poolCanQueue,
  readWorkerPools,
  selectFactoryWorker,
  validateWorkerPools,
  writeWorkerPools,
} from "./worker-pools.ts";
import type { FactoryActiveLane, FactoryWorkerPool, FactoryWorkerView } from "./worker-pools.ts";
import type { runPiUtilityPrompt } from "../runtimes/pi.ts";

async function workspace(): Promise<{ dir: string; file: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "hui-factory-workers-"));
  return { dir, file: join(dir, "factory", "workers.yaml"), cleanup: () => rm(dir, { recursive: true, force: true }) };
}

const views = (entries: Array<[string, boolean, number?, number?]>): FactoryWorkerView[] => entries.map(([id, connected, cpuPercent, memoryPercent]) => ({
  id,
  connected,
  ...(cpuPercent !== undefined ? { cpuPercent } : {}),
  ...(memoryPercent !== undefined ? { memoryPercent } : {}),
}));

const lane = (worker: string, createdAt: string, lastAssignedAt?: string): FactoryActiveLane => ({
  worker,
  createdAt,
  ...(lastAssignedAt !== undefined ? { lastAssignedAt } : {}),
});

const pool = (over: Partial<FactoryWorkerPool> & { name: string; workers: string[] }): FactoryWorkerPool => ({
  strategy: "least-loaded",
  maxLanesPerWorker: DEFAULT_MAX_LANES_PER_WORKER,
  ...over,
});

/** A selector stub that records the prompts it was handed and answers with `answer`. */
function stub(answer: string | (() => Promise<string>)): {
  run: typeof runPiUtilityPrompt;
  prompts: string[];
} {
  const prompts: string[] = [];
  const run = (async (options: { prompt: string }) => {
    prompts.push(options.prompt);
    return typeof answer === "string" ? answer : answer();
  }) as unknown as typeof runPiUtilityPrompt;
  return { run, prompts };
}

test("a missing workers file reads as the implicit default pool over this machine and each connected worker", async () => {
  const { file, cleanup } = await workspace();
  try {
    const pools = await readWorkerPools({ file, connectedWorkers: ["w1", "w2", "w1"] });
    assert.deepEqual(pools, [{
      name: "default",
      workers: ["local", "w1", "w2"],
      strategy: "least-loaded",
      maxLanesPerWorker: 3,
    }]);
    assert.deepEqual(implicitDefaultPool(["local", "w1"]), {
      name: "default",
      workers: ["local", "w1"],
      strategy: "least-loaded",
      maxLanesPerWorker: 3,
    });
    assert.deepEqual(implicitDefaultPool(), { name: "default", workers: ["local"], strategy: "least-loaded", maxLanesPerWorker: 3 });
  } finally {
    await cleanup();
  }
});

test("pools round-trip through a 0600 YAML file with no temporary file left behind", async () => {
  const { dir, file, cleanup } = await workspace();
  try {
    const written = await writeWorkerPools([
      pool({ name: "default", workers: ["local", "w1"], strategy: "least-loaded", maxLanesPerWorker: 5, fallback: "backup" }),
      pool({ name: "backup", workers: ["w2"], strategy: "prefer:w2" }),
    ], { file });
    assert.equal(written.length, 2);
    assert.deepEqual(await readWorkerPools({ file }), written);
    const source = await readFile(file, "utf8");
    assert.match(source, /max_lanes_per_worker: 5/u, "the file is snake_case");
    assert.match(source, /version: 1/u);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.deepEqual(await readdir(join(dir, "factory")), ["workers.yaml"], "the temporary file was renamed away");
  } finally {
    await cleanup();
  }
});

test("a bad workers file is refused with the same rules a caller writing pools gets", async () => {
  const { dir, cleanup } = await workspace();
  try {
    const bad = (input: unknown) => {
      let caught: unknown;
      try {
        validateWorkerPools(input);
      } catch (error) {
        caught = error;
      }
      assert.ok(caught instanceof WorkerPoolValidationError);
      assert.equal(caught.name, "WorkerPoolValidationError");
      return caught.message;
    };
    assert.match(bad([pool({ name: "default", workers: [], strategy: "pinned" })]), /at least one worker/u);
    assert.match(bad([pool({ name: "default", workers: ["w1", "w1"] })]), /twice/u);
    assert.match(bad([pool({ name: "default", workers: ["w1"], maxLanesPerWorker: 0 })]), /integer between 1 and 50/u);
    assert.match(bad([pool({ name: "default", workers: ["w1"], maxLanesPerWorker: 51 })]), /integer between 1 and 50/u);
    assert.match(bad([pool({ name: "default", workers: ["w1"], maxLanesPerWorker: 1.5 })]), /integer between 1 and 50/u);
    assert.match(bad([pool({ name: "default", workers: ["w1"], strategy: " " })]), /strategy must not be empty/u);
    assert.match(bad([pool({ name: "Not A Slug", workers: ["w1"] })]), /lowercase slug/u);
    assert.match(bad([pool({ name: "default", workers: ["w1"], fallback: "default" })]), /must name another pool/u);
    assert.match(bad([pool({ name: "default", workers: ["w1"], fallback: "missing" })]), /unknown pool "missing"/u);
    assert.match(bad([
      pool({ name: "a", workers: ["w1"], fallback: "b" }),
      pool({ name: "b", workers: ["w2"], fallback: "a" }),
    ]), /cycle/u);
    assert.match(bad([pool({ name: "a", workers: ["w1"] }), pool({ name: "a", workers: ["w2"] })]), /used twice/u);
    assert.match(bad([{ name: "a", workers: ["w1"], strategy: "pinned", extra: true }]), /unknown key "extra"/u);
    assert.match(bad("not a list"), /must be a list/u);

    await writeWorkerPools([pool({ name: "default", workers: ["local"] })], { file: join(dir, "factory", "workers.yaml") });
    const broken = join(dir, "factory", "broken.yaml");
    await writeFile(broken, "version: 2\npools: []\n");
    await assert.rejects(() => readWorkerPools({ file: broken }), (error: unknown) => {
      assert.ok(error instanceof WorkerPoolValidationError);
      assert.ok(error.message.includes(broken), "the error names the file");
      return true;
    });
  } finally {
    await cleanup();
  }
});

test("least-loaded picks the idle worker, then the cooler, then the one with more free memory", async () => {
  const pools = [pool({ name: "default", workers: ["local", "w1", "w2", "w3"] })];
  const run = stub('{"worker":"w3"}');
  const idle = await selectFactoryWorker({
    pools,
    stats: views([["w1", true, 40, 20], ["w2", true, 10, 60], ["w3", true, 10, 30]]),
    activeLanes: [],
    run: run.run,
  });
  assert.equal(idle.worker.id, "w3", "no lanes, then lower cpu, then lower memory");
  assert.equal(idle.strategy, "least-loaded");
  assert.equal(idle.fallbackUsed, false);
  assert.deepEqual(idle.candidates, ["local", "w1", "w2", "w3"]);
  assert.equal(run.prompts.length, 0, "a deterministic strategy never asks the model");

  const busy = await selectFactoryWorker({
    pools,
    stats: views([["w1", true, 0, 0], ["w2", true, 90, 90]]),
    activeLanes: [lane("w1", "2024-01-01T00:00:00.000Z")],
    run: run.run,
  });
  assert.equal(busy.worker.id, "w2", "a worker holding a lane loses to an idle one however loaded it claims to be");
  assert.equal(run.prompts.length, 0);

  const local = await selectFactoryWorker({ pools, stats: [], activeLanes: [], run: run.run });
  assert.equal(local.worker.id, "local", "this machine is a candidate without a metrics view, and pool order breaks the tie");
  assert.deepEqual(local.candidates, ["local"], "a worker that never reported is not a candidate");
});

test("split-evenly and round-robin hand the lane to the worker whose last assignment is oldest", async () => {
  const pools = [pool({ name: "default", workers: ["w1", "w2", "w3"], strategy: "split-evenly" })];
  const stats = views([["w1", true, 0, 0], ["w2", true, 0, 0], ["w3", true, 0, 0]]);
  const activeLanes = [
    lane("w1", "2024-01-01T00:00:00.000Z", "2024-01-05T00:00:00.000Z"),
    lane("w2", "2024-01-01T00:00:00.000Z", "2024-01-03T00:00:00.000Z"),
  ];
  const split = await selectFactoryWorker({ pools, stats, activeLanes });
  assert.equal(split.worker.id, "w3", "the worker holding no lane goes first");

  const bothBusy = await selectFactoryWorker({
    pools,
    stats,
    activeLanes: [
      lane("w1", "2024-01-01T00:00:00.000Z", "2024-01-05T00:00:00.000Z"),
      lane("w2", "2024-01-01T00:00:00.000Z", "2024-01-03T00:00:00.000Z"),
      lane("w3", "2024-01-01T00:00:00.000Z", "2024-01-04T00:00:00.000Z"),
    ],
  });
  assert.equal(bothBusy.worker.id, "w2", "the oldest assignment wins");

  const roundRobin = await selectFactoryWorker({
    pools: [pool({ name: "default", workers: ["w1", "w2", "w3"], strategy: "round-robin" })],
    stats,
    activeLanes: [
      lane("w1", "2024-01-01T00:00:00.000Z", "2024-01-05T00:00:00.000Z"),
      lane("w2", "2024-01-01T00:00:00.000Z", "2024-01-03T00:00:00.000Z"),
      lane("w3", "2024-01-01T00:00:00.000Z", "2024-01-04T00:00:00.000Z"),
    ],
  });
  assert.equal(roundRobin.worker.id, "w2", "round-robin is split-evenly under another name");
  assert.equal(roundRobin.strategy, "round-robin");
});

test("pinned takes the first eligible worker in pool order, and prefer:<worker> falls back deterministically", async () => {
  const pinned = await selectFactoryWorker({
    pools: [pool({ name: "default", workers: ["w1", "w2"], strategy: "pinned" })],
    stats: views([["w1", false], ["w2", true, 50, 50]]),
    activeLanes: [],
  });
  assert.equal(pinned.worker.id, "w2", "the first worker is offline, so the next one takes it");

  const preferred = await selectFactoryWorker({
    pools: [pool({ name: "default", workers: ["w1", "w2"], strategy: "prefer:w2" })],
    stats: views([["w1", true, 0, 0], ["w2", true, 90, 90]]),
    activeLanes: [],
  });
  assert.equal(preferred.worker.id, "w2", "the preferred worker wins even when it is the more loaded one");

  const run = stub('{"worker":"w1"}');
  const fallback = await selectFactoryWorker({
    pools: [pool({ name: "default", workers: ["w1", "w2"], strategy: "prefer:w9" })],
    stats: views([["w1", true, 20, 20], ["w2", true, 10, 10]]),
    activeLanes: [],
    run: run.run,
  });
  assert.equal(fallback.worker.id, "w2", "an unknown preferred worker falls back to least-loaded");
  assert.match(fallback.reason, /preferred worker "w9" is not eligible/u);
  assert.equal(run.prompts.length, 0);
});

test("prefer:<worker> keeps the worker token's case and matches a display name", async () => {
  const upper = await selectFactoryWorker({
    pools: [pool({ name: "default", workers: ["Box-1", "w2"], strategy: "prefer:Box-1" })],
    stats: views([["Box-1", true, 90, 90], ["w2", true, 0, 0]]),
    activeLanes: [],
  });
  assert.equal(upper.worker.id, "Box-1", "an uppercase worker id survives the strategy's own lowercasing");

  const named = await selectFactoryWorker({
    pools: [pool({ name: "default", workers: ["w1", "w2"], strategy: "prefer:Build Box" })],
    stats: [
      { id: "w1", name: "gateway-host", connected: true, cpuPercent: 0, memoryPercent: 0 },
      { id: "w2", name: "Build Box", connected: true, cpuPercent: 90, memoryPercent: 90 },
    ],
    activeLanes: [],
  });
  assert.equal(named.worker.id, "w2", "a preferred worker may be named by its own display name");

  const loose = await selectFactoryWorker({
    pools: [pool({ name: "default", workers: ["Box-1", "w2"], strategy: "Prefer:box-1" })],
    stats: views([["Box-1", true, 90, 90], ["w2", true, 0, 0]]),
    activeLanes: [],
  });
  assert.equal(loose.worker.id, "Box-1", "the prefix is case-insensitive and a wrongly cased token still finds its worker");
});

test("a worker at its lane cap is excluded, and a pool with nobody eligible refuses the lane", async () => {
  const pools = [pool({ name: "default", workers: ["w1", "w2"], strategy: "least-loaded", maxLanesPerWorker: 1 })];
  const stats = views([["w1", true, 0, 0], ["w2", true, 50, 50]]);
  const capped = await selectFactoryWorker({ pools, stats, activeLanes: [lane("w1", "2024-01-01T00:00:00.000Z")] });
  assert.equal(capped.worker.id, "w2");
  assert.deepEqual(capped.candidates, ["w2"]);

  await assert.rejects(
    () => selectFactoryWorker({
      pools,
      stats,
      activeLanes: [lane("w1", "2024-01-01T00:00:00.000Z"), lane("w2", "2024-01-01T00:00:00.000Z")],
    }),
    (error: unknown) => {
      assert.ok(error instanceof WorkerPoolUnavailableError);
      assert.match(error.message, /default/u);
      assert.match(error.message, /w1 \(1\/1 lanes\)/u);
      return true;
    },
  );
  await assert.rejects(
    () => selectFactoryWorker({ pools, pool: "ghost", stats, activeLanes: [] }),
    (error: unknown) => error instanceof WorkerPoolUnavailableError && /Unknown worker pool: ghost/u.test(error.message),
  );
});

test("a disconnected or unknown worker is never chosen", async () => {
  const pools = [pool({ name: "default", workers: ["local", "w1", "w2"], strategy: "pinned" })];
  const selection = await selectFactoryWorker({
    pools,
    stats: views([["w1", false, 0, 0]]),
    activeLanes: [],
  });
  assert.deepEqual(selection.candidates, ["local"], "an offline worker and one that never reported are both out");
  assert.equal(selection.worker.id, "local");

  const none = await selectFactoryWorker({
    pools: [pool({ name: "default", workers: ["w1", "w2"], strategy: "pinned" })],
    stats: views([["w1", false], ["w2", false]]),
    activeLanes: [],
  }).catch((error: unknown) => error);
  assert.ok(none instanceof WorkerPoolUnavailableError);
  assert.match((none as Error).message, /w1 \(offline\)/u);
});

test("an operator's own strategy text asks the utility model with the eligible workers and obeys its answer", async () => {
  const pools = [pool({ name: "default", workers: ["local", "w1", "w2", "w3"], strategy: "Pick whoever is calmest" })];
  const stats = views([["w1", true, 10, 20], ["w2", true, 30, 40], ["w3", false, 0, 0]]);
  const run = stub('```json\n{"worker":"w2"}\n```');
  const selection = await selectFactoryWorker({
    pools,
    stats,
    activeLanes: [lane("w1", "2024-01-01T00:00:00.000Z")],
    settings: settings({ models: { utility: "fixture/selector" } }),
    cwd: "/tmp/lane",
    run: run.run,
    now: () => new Date("2024-01-01T02:00:00.000Z"),
  });
  assert.equal(selection.worker.id, "w2");
  assert.equal(selection.strategy, "pick whoever is calmest");
  assert.match(selection.reason, /chose "w2"/u);
  assert.equal(run.prompts.length, 1);
  const prompt = run.prompts[0]!;
  for (const id of ["local", "w1", "w2"]) assert.ok(prompt.includes(`id: ${id}`), `the prompt lists ${id}`);
  assert.ok(!prompt.includes("id: w3"), "an offline worker is not offered to the model");
  assert.ok(prompt.includes("Pick whoever is calmest"), "the prompt carries the strategy text");
  assert.ok(prompt.includes("{\"worker\":\"<id>\"}"), "the prompt asks for the strict JSON shape");
  assert.ok(prompt.includes("cpu: 10%"), "the prompt carries the worker metrics");
});

test("a failed call, a bad answer or an ineligible worker falls back to least-loaded and says why", async () => {
  const pools = [pool({ name: "default", workers: ["w1", "w2"], strategy: "Pick whoever is calmest" })];
  const stats = views([["w1", true, 10, 10], ["w2", true, 60, 60]]);
  const configured = settings({ models: { utility: "fixture/selector" } });

  const failed = stub(() => Promise.reject(new Error("selector key expired")));
  const afterError = await selectFactoryWorker({ pools, stats, activeLanes: [], settings: configured, run: failed.run });
  assert.equal(afterError.worker.id, "w1");
  assert.match(afterError.reason, /selector model failed \(selector key expired\)/u);
  assert.match(afterError.reason, /"least-loaded" chose "w1"/u);

  const gibberish = stub("I would send it to w2.");
  const afterGarbage = await selectFactoryWorker({ pools, stats, activeLanes: [], settings: configured, run: gibberish.run });
  assert.equal(afterGarbage.worker.id, "w1");
  assert.match(afterGarbage.reason, /not a \{"worker":"<id>"\} object/u);

  const ineligible = stub('{"worker":"w9"}');
  const afterIneligible = await selectFactoryWorker({ pools, stats, activeLanes: [], settings: configured, run: ineligible.run });
  assert.equal(afterIneligible.worker.id, "w1");
  assert.match(afterIneligible.reason, /named "w9", which is not eligible/u);

  const calls = stub('{"worker":"w2"}');
  const noModel = await selectFactoryWorker({ pools, stats, activeLanes: [], run: calls.run });
  assert.equal(noModel.worker.id, "w1");
  assert.match(noModel.reason, /no utility model is configured/u);
  assert.equal(calls.prompts.length, 0, "without a model the selector is not called");
});

test("a lane may queue for a pool whose known connected worker is only at its cap, never for one that cannot ever take it", async () => {
  const pools = [
    pool({ name: "default", workers: ["w1"], strategy: "pinned", maxLanesPerWorker: 1, fallback: "backup" }),
    pool({ name: "backup", workers: ["w2"], strategy: "pinned", maxLanesPerWorker: 1 }),
  ];
  const stats = views([["w1", true, 0, 0], ["w2", true, 0, 0], ["off", false]]);
  // Every worker in the chain holds its one slot: selection refuses, but the pool can still take the lane once a slot
  // frees.
  await assert.rejects(
    () => selectFactoryWorker({
      pools,
      stats,
      activeLanes: [lane("w1", "2024-01-01T00:00:00.000Z"), lane("w2", "2024-01-01T00:00:00.000Z")],
    }),
    WorkerPoolUnavailableError,
  );
  assert.equal(poolCanQueue({ pools, pool: "default", stats }), true);
  // The fallback chain answers too: a slot can free in the pool it falls back to.
  assert.equal(poolCanQueue({ pools, pool: "default", stats: views([["w1", false], ["w2", true]]) }), true);
  // A pool whose workers are all unknown or disconnected can never take a lane.
  assert.equal(poolCanQueue({ pools: [pool({ name: "ghost", workers: ["nowhere"] })], pool: "ghost", stats }), false);
  assert.equal(poolCanQueue({ pools: [pool({ name: "offline", workers: ["off"] })], pool: "offline", stats }), false);
  assert.equal(poolCanQueue({ pools, pool: "missing", stats }), false);
});

test("the primary model answers when no utility model is set", async () => {
  const pools = [pool({ name: "default", workers: ["w1", "w2"], strategy: "sounds right" })];
  const run = stub('{"worker":"w2"}');
  const selection = await selectFactoryWorker({
    pools,
    stats: views([["w1", true, 0, 0], ["w2", true, 90, 90]]),
    activeLanes: [],
    settings: settings({ models: { primary: "fixture/primary" } }),
    run: run.run,
  });
  assert.equal(selection.worker.id, "w2");
  assert.equal(run.prompts.length, 1);
});

test("a pool with nobody eligible hands over to its fallback pool, once", async () => {
  const pools = [
    pool({ name: "default", workers: ["w1"], strategy: "least-loaded", fallback: "backup" }),
    pool({ name: "backup", workers: ["w2"], strategy: "pinned" }),
  ];
  const selection = await selectFactoryWorker({
    pools,
    stats: views([["w1", false], ["w2", true, 80, 80]]),
    activeLanes: [],
  });
  assert.equal(selection.pool, "backup");
  assert.equal(selection.worker.id, "w2");
  assert.equal(selection.fallbackUsed, true);
  assert.equal(selection.strategy, "pinned");
  assert.match(selection.reason, /Pool "default" was unavailable/u);
  assert.match(selection.reason, /fallback pool "backup" answered/u);

  await assert.rejects(
    () => selectFactoryWorker({
      pools,
      stats: views([["w1", false], ["w2", false]]),
      activeLanes: [],
    }),
    (error: unknown) => error instanceof WorkerPoolUnavailableError && /no eligible worker in pool "default"/u.test(error.message),
  );
});
