import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import type { GitCheckoutInfo, SessionGroup } from "../api/sessions.ts";
import type { WorkerView } from "../api/workers.ts";
import type { PiSnapshot } from "../lib/pi.ts";
import { LaunchController } from "./launch-controller.ts";

const fake = vi.hoisted(() => ({
  checkouts: [] as { directory: string; worker: string | undefined }[],
  checkout: undefined as unknown as GitCheckoutInfo,
  directories: [] as { input: string; worker: string | undefined; resolve: (directories: string[]) => void }[],
  workers: [] as WorkerView[],
  actions: [] as string[],
}));
vi.mock("../api/sessions.ts", () => ({
  loadGitCheckout: async (directory: string, worker?: string) => { fake.checkouts.push({ directory, worker }); return fake.checkout; },
}));
vi.mock("../api/pi.ts", () => ({ loadPiCommands: async () => [] }));
vi.mock("../api/working-directories.ts", () => ({
  loadWorkingDirectorySuggestions: (input: string, worker?: string) => new Promise((resolve) => fake.directories.push({ input, worker, resolve })),
}));
vi.mock("../api/workers.ts", () => ({ loadWorkers: async () => fake.workers, workerAction: async (id: string, action: string) => { fake.actions.push(`${action} ${id}`); } }));

beforeEach(() => {
  fake.checkouts = [];
  fake.checkout = { available: true, headBranch: "feature/current", defaultBranch: "main", branches: ["main", "release"] } as GitCheckoutInfo;
  fake.directories = [];
  fake.workers = [];
  fake.actions = [];
});

const settle = () => new Promise((resolve) => setImmediate(resolve));
const host = { addController: () => {}, removeController: () => {}, requestUpdate: () => {}, updateComplete: Promise.resolve(true) };
const group = { label: "repo", cwd: "/repo", workspaceMode: "worktree", baseRef: "release", sessions: [] } as unknown as SessionGroup;

test("New Session starts from its group's checkout defaults, and choosing a mode keeps the base ref", async () => {
  const launch = new LaunchController(host);
  launch.branchSuggestionsOpen = true;
  launch.open(group);
  assert.deepEqual(launch.defaults, { group: "repo", cwd: "/repo", workspaceMode: "worktree", baseRef: "release" });
  assert.equal(launch.branchSuggestionsOpen, false);
  launch.requestCheckout(" /repo ");
  assert.equal(launch.checkoutLoading, true);
  assert.equal(launch.inspectedDirectory, "/repo", "the shell compares a deferred submit against the folder it inspected");
  await settle();
  assert.deepEqual(fake.checkouts, [{ directory: "/repo", worker: undefined }]);
  assert.equal(launch.checkoutLoading, false);
  assert.equal(launch.baseRef, "release");
  assert.equal(launch.worktree, true);
  launch.props().onWorkspaceBranchSuggestionsOpen(true);
  launch.props().onWorkspaceMode(false);
  assert.equal(launch.worktree, false);
  assert.equal(launch.baseRef, "release", "the mode never resets the base ref");
  assert.equal(launch.branchSuggestionsOpen, false);
  launch.requestCheckout("/repo");
  assert.deepEqual(fake.checkouts, [{ directory: "/repo", worker: undefined }], "the same directory is inspected once");
  launch.requestCheckout("/other");
  assert.equal(launch.inspectedDirectory, "/other", "the inspected folder follows the newest request");
  await settle();
  assert.equal(launch.baseRef, "main", "another directory uses the repository default");
  assert.equal(launch.worktree, false);
  launch.props().onWorkspaceBranch("feature/x");
  launch.resetWorkspace();
  assert.deepEqual([launch.branch, launch.worktree, launch.baseRef], ["", false, ""]);
});

test("New Session from Ungrouped or a project row keeps the current checkout instead of the default branch", async () => {
  const launch = new LaunchController(host);
  launch.open({ label: "ungrouped", cwd: "/repo", sessions: [] } as unknown as SessionGroup);
  launch.requestCheckout("/repo");
  await settle();
  assert.deepEqual([launch.baseRef, launch.worktree], ["", false]);
});

test("folder suggestions say which machine they came from, and a newer request or a worker change drops an older answer", async () => {
  const launch = new LaunchController(host);
  launch.loadDirectorySuggestions("~/", "w1");
  fake.directories[0]!.resolve(["/remote"]);
  await settle();
  assert.deepEqual(launch.directorySuggestions, ["/remote"]);
  assert.equal(launch.directorySuggestionsFrom, "w1");
  launch.loadDirectorySuggestions("~/");
  launch.props().onSelectLaunchWorker!("w2");
  assert.equal(launch.worker, "w2");
  assert.deepEqual(launch.directorySuggestions, []);
  fake.directories[1]!.resolve(["/local"]);
  await settle();
  assert.deepEqual(launch.directorySuggestions, [], "an answer from before the worker change is dropped");
  assert.equal(launch.directorySuggestionsFrom, "w1");
});

test("launch preferences seed once from Settings or PI, and a worker that is gone stops being sticky", async () => {
  const launch = new LaunchController(host);
  const snapshot = { model: { defaultProvider: "pi", defaultModel: "m", thinking: null } } as PiSnapshot;
  launch.seedPreferences(snapshot, "");
  assert.deepEqual([launch.model, launch.thinking], ["pi/m", "medium"]);
  launch.props().onSelectLaunchModel("other", "x");
  launch.seedPreferences(snapshot, "primary/model");
  assert.equal(launch.model, "other/x", "a choice is never replaced");
  launch.worker = "w1";
  fake.workers = [{ id: "w2" } as WorkerView];
  launch.loadWorkers();
  await settle();
  assert.equal(launch.worker, undefined);
  assert.equal(launch.props().launchWorkers, fake.workers);
});

test("New Session starts on Settings' default reasoning, adopts a change to it, and falls back to PI's default", () => {
  const launch = new LaunchController(host);
  const snapshot = { model: { defaultProvider: "pi", defaultModel: "m", thinking: "high" } } as PiSnapshot;
  launch.seedPreferences(snapshot, "", "low");
  assert.deepEqual([launch.model, launch.thinking], ["pi/m", "low"], "Settings' default reasoning beats PI's own");
  launch.selectDefaultThinking("xhigh");
  assert.equal(launch.thinking, "xhigh", "saving another default reaches the form at once, as a primary model does");
  launch.selectDefaultThinking("");
  assert.equal(launch.thinking, "high", "Use PI default: PI's own level, fitted to the model");
});

test("switching the machine inspects the same directory there, and drops the answer the other machine gave", async () => {
  const launch = new LaunchController(host);
  fake.workers = [{ id: "w1", name: "Remote" } as WorkerView];
  launch.requestCheckout("/repo");
  await settle();
  assert.deepEqual(fake.checkouts, [{ directory: "/repo", worker: undefined }]);
  launch.props().onSelectLaunchWorker!("w1");
  await settle();
  assert.deepEqual(
    fake.checkouts,
    [{ directory: "/repo", worker: undefined }, { directory: "/repo", worker: "w1" }],
    "the checkout picker answers for the machine the session will run on",
  );
  launch.requestCheckout("/repo");
  assert.equal(fake.checkouts.length, 2, "one machine's answer is reused until the machine or directory changes");
});

test("connecting a worker from the picker shows it connecting at once and follows the gateway through the connect", async () => {
  const launch = new LaunchController(host);
  fake.workers = [{ id: "w1", name: "Remote", state: "error", error: "ssh: connect to host box port 22: Connection refused" } as WorkerView];
  launch.loadWorkers();
  await settle();
  // The picker's own follow-up poll is the timer the controller arms; the test drives it instead of waiting it out.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    launch.props().onConnectLaunchWorker!("w1");
    assert.equal(launch.workers[0]!.state, "connecting", "the row leaves offline before the gateway answers");
    assert.deepEqual(fake.actions, ["connect w1"]);
    fake.workers = [{ id: "w1", name: "Remote", state: "connected", host: { hostname: "box" } } as WorkerView];
    await vi.advanceTimersByTimeAsync(400);
    assert.equal(launch.workers[0]!.state, "connected", "the list follows the connection until it settles");
  } finally {
    vi.useRealTimers();
  }
});

test("a group that names a worker opens New Session on it, and one that does not keeps the sticky choice", () => {
  const launch = new LaunchController(host);
  launch.worker = "sticky";
  launch.open({ ...group, worker: "w1" } as unknown as SessionGroup);
  assert.equal(launch.worker, "w1");
  assert.equal(launch.props().launchWorker, "w1");
  launch.open({ ...group, worker: undefined } as unknown as SessionGroup);
  assert.equal(launch.worker, "w1", "a group without a machine leaves the choice alone");
  launch.open();
  assert.equal(launch.worker, "w1");
});
