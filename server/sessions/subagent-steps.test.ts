import assert from "node:assert/strict";
import { test } from "vitest";
import {
  buildStep,
  capSteps,
  commandBinary,
  MAX_SUBAGENT_STEPS,
  outputPreview,
  stepsFromTranscript,
} from "./subagent-steps.ts";
import type { TranscriptEntry } from "../runtimes/types.ts";

test("a read step names the file its label reads and keeps the whole path as its detail", () => {
  const running = buildStep({ id: "t1", name: "read", args: { path: "/home/op/app/src/foo.ts" }, state: "running" });
  assert.deepEqual(
    { kind: running.kind, mark: running.mark, label: running.label, detail: running.detail, state: running.state },
    { kind: "read", mark: "read", label: "Reading foo.ts", detail: "/home/op/app/src/foo.ts", state: "running" },
  );
  const done = buildStep({ id: "t1", name: "read_file", args: { file_path: "src/foo.ts" }, output: "1 line", state: "done" });
  assert.equal(done.label, "Read foo.ts");
  assert.equal(done.detail, "src/foo.ts");
  assert.equal(done.output, "1 line");
  // A read with no path at all falls back to its own name, as the chat's rows do.
  assert.equal(buildStep({ id: "t2", name: "read", state: "done" }).label, "Used read");
});

test("an edit or write step says which of the two it is doing", () => {
  const editing = buildStep({ id: "t1", name: "edit", args: { path: "/repo/a.ts" }, state: "running" });
  assert.deepEqual([editing.kind, editing.label, editing.mark], ["edit", "Editing a.ts", "edit"]);
  assert.equal(buildStep({ id: "t1", name: "edit", args: { path: "/repo/a.ts" }, state: "done" }).label, "Edited a.ts");
  assert.equal(buildStep({ id: "t2", name: "write_file", args: { path: "/repo/b.ts" }, state: "running" }).label, "Writing b.ts");
  assert.equal(buildStep({ id: "t2", name: "write", args: { path: "/repo/b.ts" }, state: "done" }).label, "Wrote b.ts");
});

test("a command step names the command and takes its mark from the CLI it runs", () => {
  const command = "npm test -- --run";
  const running = buildStep({ id: "t1", name: "bash", args: { command }, state: "running" });
  assert.deepEqual(
    { kind: running.kind, mark: running.mark, label: running.label, detail: running.detail },
    { kind: "run", mark: "npm", label: `Running ${command}`, detail: command },
  );
  assert.equal(buildStep({ id: "t1", name: "bash", args: { command }, state: "done" }).label, `Ran ${command}`);
  assert.equal(buildStep({ id: "t2", name: "exec", args: { command: "ls -la" }, state: "running" }).label, "Running ls -la");
});

test("a command's mark skips environment assignments, wrappers, shell setup and package runners", () => {
  assert.equal(commandBinary("FOO=bar BAZ=1 gh pr list"), "gh");
  assert.equal(commandBinary("sudo -u root docker ps"), "docker");
  assert.equal(commandBinary("env -i make test"), "make");
  assert.equal(commandBinary("nohup node server.js"), "node");
  assert.equal(commandBinary("time -p curl https://example.com"), "curl");
  assert.equal(commandBinary("nice -n 5 npm test"), "npm");
  assert.equal(commandBinary("stdbuf -oL wc -l"), "wc");
  assert.equal(commandBinary("npx prettier --write ."), "prettier");
  assert.equal(commandBinary("bunx --bun vitest run"), "vitest");
  assert.equal(commandBinary("cd apps/web && npm run build"), "npm");
  assert.equal(commandBinary("export NODE_ENV=test\nset -e\nrg foo"), "rg");
  assert.equal(commandBinary("/usr/local/bin/gh pr view 12"), "gh");
  assert.equal(commandBinary("C:\\tools\\code.cmd --version"), "code");
  // Nothing a mark can name falls back to the tool's own name, never an empty mark.
  assert.equal(commandBinary(""), "");
  const step = buildStep({ id: "t1", name: "bash", args: { command: "cd apps/web" }, state: "running" });
  assert.equal(step.mark, "bash");
  assert.equal(step.label, "Running cd apps/web");
});

test("a search, a fetch, a web search and the browser each say what they touched", () => {
  const search = buildStep({ id: "t1", name: "grep", args: { pattern: "toolCallLabel" }, state: "running" });
  assert.deepEqual(
    { kind: search.kind, mark: search.mark, label: search.label, detail: search.detail },
    { kind: "search", mark: "grep", label: "Searching for toolCallLabel", detail: "toolCallLabel" },
  );
  assert.equal(buildStep({ id: "t1", name: "grep", args: { pattern: "x" }, state: "done" }).label, "Searched for x");

  const fetched = buildStep({ id: "t2", name: "web_fetch", args: { url: "https://www.example.com/a/b?c=1" }, state: "running" });
  assert.deepEqual(
    { kind: fetched.kind, label: fetched.label, detail: fetched.detail },
    { kind: "web", label: "Fetching example.com", detail: "https://www.example.com/a/b?c=1" },
  );
  assert.equal(buildStep({ id: "t2", name: "fetch", args: { url: "example.com" }, state: "done" }).label, "Fetched example.com");
  // A url that cannot be parsed names no host rather than throwing out of a snapshot.
  assert.equal(buildStep({ id: "t2b", name: "web_fetch", args: { url: "http://[" }, state: "done" }).label, "Used web fetch");

  const searched = buildStep({ id: "t3", name: "web_search", args: { query: "affectUI agent monitor" }, state: "running" });
  assert.deepEqual(
    { kind: searched.kind, label: searched.label, detail: searched.detail },
    { kind: "web", label: "Searching the web for “affectUI agent monitor”", detail: "affectUI agent monitor" },
  );
  assert.equal(
    buildStep({ id: "t3", name: "web_search", args: { query: "q" }, state: "done" }).label,
    "Searched the web for “q”",
  );

  const opened = buildStep({ id: "t4", name: "browser", args: { action: "open", url: "https://docs.example.com/x" }, state: "running" });
  assert.deepEqual(
    { kind: opened.kind, label: opened.label, detail: opened.detail },
    { kind: "web", label: "Opening docs.example.com", detail: "open https://docs.example.com/x" },
  );
  assert.equal(
    buildStep({ id: "t4", name: "browser", args: { action: "navigate", url: "https://docs.example.com" }, state: "done" }).label,
    "Opened docs.example.com",
  );
  const acted = buildStep({ id: "t5", name: "browser", args: { action: "act", selector: "#go" }, state: "running" });
  assert.equal(acted.label, "Acting on the page");
  assert.equal(acted.detail, "act");
  assert.equal(buildStep({ id: "t5", name: "browser", args: { action: "act" }, state: "done" }).label, "Acted on the page");
  assert.equal(buildStep({ id: "t6", name: "browser", args: { action: "snapshot" }, state: "running" }).label, "Using the browser");
  assert.equal(buildStep({ id: "t6", name: "browser", args: {}, state: "done" }).label, "Used the browser");
});

test("codemode, a thinking placeholder and an unknown tool get their own kind and readable label", () => {
  const codemode = buildStep({ id: "t1", name: "codemode", args: { code: "return 1" }, state: "running" });
  assert.deepEqual(
    { kind: codemode.kind, mark: codemode.mark, label: codemode.label },
    { kind: "run", mark: "codemode", label: "Running a codemode script" },
  );
  assert.equal(codemode.detail, undefined, "a script's code is not the step's detail");
  assert.equal(buildStep({ id: "t1", name: "codemode", state: "done" }).label, "Ran a codemode script");

  const thinking = buildStep({ id: "t2", name: "thinking", state: "running" });
  assert.equal(thinking.kind, "think");

  const unknown = buildStep({ id: "t3", name: "fixture_echo", args: { text: "hi" }, state: "running" });
  assert.deepEqual(
    { kind: unknown.kind, mark: unknown.mark, tool: unknown.tool, label: unknown.label },
    { kind: "other", mark: "fixture_echo", tool: "fixture_echo", label: "Using fixture echo" },
  );
  assert.equal(buildStep({ id: "t3", name: "fixture_echo", state: "done" }).label, "Used fixture echo");
  assert.equal(unknown.detail, undefined, "an unknown tool names no detail it does not have");
});

test("a failed step keeps the finished tense and its state", () => {
  const failed = buildStep({
    id: "t1", name: "bash", args: { command: "npm test" }, output: "tests failed", failed: true,
    state: "failed", startedAt: 1_000, tookMs: 2_500,
  });
  assert.deepEqual(
    { label: failed.label, state: failed.state, output: failed.output, startedAt: failed.startedAt, tookMs: failed.tookMs },
    { label: "Ran npm test", state: "failed", output: "tests failed", startedAt: 1_000, tookMs: 2_500 },
  );
});

test("every word a step carries is bounded, and an empty output or unknown time stays absent", () => {
  const label = buildStep({ id: "t1", name: "bash", args: { command: "x".repeat(400) }, state: "running" }).label;
  assert.ok(label.length <= 80, `label was ${label.length} characters`);
  assert.ok(label.endsWith("…"));
  const detail = buildStep({ id: "t1", name: "bash", args: { command: "y".repeat(400) }, state: "running" }).detail;
  assert.equal(detail?.length, 160);
  assert.ok(detail?.endsWith("…"));
  const output = buildStep({ id: "t1", name: "bash", args: { command: "ls" }, output: `line one\n${"z".repeat(400)}`, state: "done" }).output;
  assert.equal(output?.length, 200);
  assert.ok(!output?.includes("\n"), "an output preview is one line");

  assert.equal(outputPreview("  \n  "), undefined, "whitespace is not output");
  const bare = buildStep({ id: "t2", name: "bash", args: { command: "ls" }, output: "", state: "done" });
  assert.equal(bare.output, undefined);
  assert.equal(bare.detail, "ls");
  assert.equal(bare.startedAt, undefined);
  assert.equal(bare.tookMs, undefined);
  // A NaN or an infinite timestamp is not a time the card can draw.
  const unknown = buildStep({ id: "t3", name: "bash", args: { command: "ls" }, state: "done", startedAt: Number.NaN, tookMs: Number.POSITIVE_INFINITY });
  assert.equal(unknown.startedAt, undefined);
  assert.equal(unknown.tookMs, undefined);
});

test("one card keeps the newest eight steps, oldest first", () => {
  const steps = Array.from({ length: MAX_SUBAGENT_STEPS + 3 }, (_, index) =>
    buildStep({ id: `t${index}`, name: "bash", args: { command: `echo ${index}` }, state: "done" }));
  const capped = capSteps(steps);
  assert.equal(capped.length, MAX_SUBAGENT_STEPS);
  assert.deepEqual(capped.map((step) => step.id), ["t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10"]);
  // A shorter list is copied, never handed out as the monitor's own array.
  const short = capSteps(steps.slice(0, 2));
  assert.notEqual(short, steps);
  assert.deepEqual(short.map((step) => step.id), ["t0", "t1"]);
});

function tool(id: string, name: string, patch: Partial<Extract<TranscriptEntry, { kind: "tool" }>> = {}): TranscriptEntry {
  return { kind: "tool", id, name, ...patch };
}

test("every field a step carries is bounded, round names and long output included", () => {
  const longName = "round_tool_".repeat(10);
  const fallback = buildStep({ id: "t1", name: longName, output: "o".repeat(500), state: "running" });
  assert.ok(fallback.tool.length <= 48 && fallback.tool.endsWith("…"), "the tool name is capped at 48");
  assert.ok((fallback.mark ?? "").length <= 32 && (fallback.mark ?? "").endsWith("…"), "its mark is capped at 32");
  assert.ok(fallback.label.length <= 80 && fallback.label.endsWith("…"), "the label is capped at 80");
  assert.equal(fallback.output?.length, 200, "the one-line output preview is capped at 200");

  const command = buildStep({ id: "t2", name: "bash", args: { command: `someweirdcli ${"a".repeat(400)}` }, state: "done" });
  assert.ok(command.label.length <= 80 && command.label.endsWith("…"));
  assert.equal(command.detail?.length, 160, "the command detail is capped at 160");
});

test("a transcript seeds a fresh card: measured durations, the running newest call and the newest eight", () => {
  const entries: TranscriptEntry[] = [
    { kind: "message", role: "user", text: "[Subagent Task]\nInspect it" },
    tool("t1", "read", {
      args: { path: "/repo/a.ts" }, output: "1 line",
      metrics: { timestamp: 1_000, completedAt: 1_200, durationMs: 180 },
    }),
    tool("t2", "bash", {
      args: { command: "npm test" }, failed: true, output: "boom",
      // No durationMs: the gap between the timestamps is what the card can measure.
      metrics: { timestamp: 2_000, completedAt: 2_600 },
    }),
    tool("t3", "grep", { args: { pattern: "x" } }),
  ];
  const active = stepsFromTranscript(entries, true);
  assert.deepEqual(active.map((step) => [step.id, step.state, step.label, step.tookMs]), [
    ["t1", "done", "Read a.ts", 180],
    ["t2", "failed", "Ran npm test", 600],
    ["t3", "running", "Searching for x", undefined],
  ]);
  assert.equal(active[0]?.startedAt, 1_000);
  assert.equal(active[2]?.startedAt, undefined);

  // A child that is not working has nothing in flight: the same newest call is done.
  assert.deepEqual(stepsFromTranscript(entries, false).map((step) => step.state), ["done", "failed", "done"]);
  // A call that already reported output is never still running.
  assert.deepEqual(
    stepsFromTranscript([tool("t1", "grep", { args: { pattern: "x" }, output: "match" })], true).map((step) => step.state),
    ["done"],
  );
  // Only the newest tool entry can be in flight, and only when it reported neither outcome nor failure.
  assert.deepEqual(
    stepsFromTranscript([tool("t1", "read", { args: { path: "a" } }), tool("t2", "read", { args: { path: "b" }, output: "b" })], true)
      .map((step) => step.state),
    ["done", "done"],
  );
  // A transcript with no tool calls yet has no steps to show, not an empty placeholder.
  assert.deepEqual(stepsFromTranscript([{ kind: "message", role: "assistant", text: "hi" }], true), []);
  // Bad measurements are dropped rather than drawn as a duration.
  const unmeasured = stepsFromTranscript(
    [tool("t1", "read", { args: { path: "a" }, output: "a", metrics: { timestamp: 2_000, completedAt: 1_000 } })],
    false,
  );
  assert.equal(unmeasured[0]?.tookMs, undefined);

  const many = Array.from({ length: 10 }, (_, index) => tool(`t${index}`, "bash", { args: { command: `echo ${index}` }, output: "ok" }));
  assert.deepEqual(stepsFromTranscript(many, false).map((step) => step.id), ["t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9"]);
});
