/**
 * What an activity stretch's rows measure and prove: a call's own duration, the tool-kind counts a stretch reports in
 * their fixed order, and the file, pull-request, issue and session chips its own data supports.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import { activityDuration, toolReferenceLabel, toolReferences, usefulReference } from "./activity-trail.ts";
import { toolActivityCounts, toolActivityKind } from "./tool-kinds.ts";

const call = (name: string, extra: Record<string, unknown> = {}) => ({ kind: "tool" as const, id: name, name, ...extra });

test("a clock reads seconds, then padded seconds inside a minute, then padded minutes inside an hour", () => {
  assert.equal(activityDuration(0), "0s");
  assert.equal(activityDuration(12_400), "12s");
  assert.equal(activityDuration(59_999), "59s");
  assert.equal(activityDuration(60_000), "1m 00s");
  assert.equal(activityDuration(184_000), "3m 04s");
  assert.equal(activityDuration(3_599_000), "59m 59s");
  assert.equal(activityDuration(3_720_000), "1h 02m");
  assert.equal(activityDuration(undefined), undefined, "a span nothing measured is absent, never zero");
  assert.equal(activityDuration(Number.NaN), undefined);
  assert.equal(activityDuration(-5), undefined);
});

test("a call counts as the kind of tool it ran, in the fixed order a stretch reports", () => {
  assert.equal(toolActivityKind(call("read")), "read");
  assert.equal(toolActivityKind(call("Read_File")), "read");
  assert.equal(toolActivityKind(call("apply_patch")), "edit");
  assert.equal(toolActivityKind(call("write")), "write");
  assert.equal(toolActivityKind(call("grep")), "search");
  assert.equal(toolActivityKind(call("web_search")), "search", "a web search is a search");
  assert.equal(toolActivityKind(call("bash")), "run");
  assert.equal(toolActivityKind(call("web_fetch")), "fetch");
  assert.equal(toolActivityKind(call("browser")), "browser");
  assert.equal(toolActivityKind(call("codemode")), "other", "a codemode script is one other call");
  assert.equal(toolActivityKind(call("fixture_echo")), "other");

  assert.equal(toolActivityCounts([]), "");
  assert.equal(toolActivityCounts([call("read"), call("read"), call("read"), call("edit"), call("edit"), call("bash"), call("bash")]),
    "2 edits, 3 reads, 2 runs");
  assert.equal(toolActivityCounts([call("browser")]), "1 browser step");
  assert.equal(toolActivityCounts([call("mystery")]), "1 other call");
  assert.equal(toolActivityCounts([call("web_search"), call("web_search")]), "2 searches");
  assert.equal(toolActivityCounts([call("fetch"), call("write")]), "1 write, 1 fetch", "zero kinds are left out, never counted");
});

test("a row proves a file, its pull requests and issues, and the sessions it named, never more than three", () => {
  const read = call("read", { args: { path: "/repo/fixture.txt" } });
  assert.deepEqual(toolReferences(read), [{ kind: "file", path: "/repo/fixture.txt" }]);
  assert.deepEqual(toolReferences(call("bash", { args: { command: "gh pr view 580" }, output: "https://github.com/DaniFdz/HUI/pull/580" })),
    [{ kind: "pull", number: 580, href: "https://github.com/DaniFdz/HUI/pull/580" }]);
  assert.deepEqual(toolReferences(call("bash", { args: { command: "gh issue view 12" }, output: "see https://github.com/DaniFdz/HUI/issues/12." })),
    [{ kind: "issue", number: 12, href: "https://github.com/DaniFdz/HUI/issues/12" }]);
  assert.deepEqual(toolReferences(call("bash", { args: { command: "echo nothing" }, output: "nothing" })), [], "nothing proven, no chip");
  assert.deepEqual(toolReferences(call("grep", { output: "https://example.com/DaniFdz/HUI/pull/1" })), [], "another host is not a pull request");
  assert.deepEqual(toolReferences(call("bash", { args: { command: "echo session:8f14e45f-ceea-467a-9b1d-000000000001" } })),
    [{ kind: "session", query: "8f14e45f-ceea-467a-9b1d-000000000001" }], "the named reference carries the id it names");
  assert.deepEqual(toolReferences(call("bash", { output: "session:abc12345" })), [{ kind: "session", query: "abc12345" }]);
  // Only a session something named is a chip: a UUID in a command's output is data, not a place to go.
  assert.deepEqual(toolReferences(call("bash", { output: "wrote 8f14e45f-ceea-467a-9b1d-000000000001.json" })), [], "a bare UUID names no session");
  // A file under a temp root is scratch: the row keeps its work, and the summary keeps no chip for it.
  assert.deepEqual(toolReferences(call("read", { args: { path: "/tmp/hui-fixture/fixture.txt" } })), [{ kind: "file", path: "/tmp/hui-fixture/fixture.txt" }],
    "the row proves the path it read");
  const scratch = { kind: "file", path: "/tmp/hui-fixture/fixture.txt" } as const;
  assert.equal(usefulReference({ kind: "file", path: "/tmp/hui-fixture/fixture.txt" }, "/"), true, "a conversation rooted at / works in every temp root");
  assert.equal(usefulReference(scratch, "/repo"), false, "a temp file the conversation does not work in is not a chip");
  assert.equal(usefulReference(scratch, "/tmp/hui-fixture"), true, "a conversation that works in /tmp keeps its own files");
  assert.equal(usefulReference({ kind: "file", path: "/repo/fixture.txt" }, "/repo"), true);
  assert.equal(usefulReference({ kind: "pull", number: 1, href: "https://github.com/a/b/pull/1" }, "/repo"), true, "a link always goes somewhere");
  assert.deepEqual(toolReferences(call("read", { args: { path: "/repo/fixture.txt" } })), [{ kind: "file", path: "/repo/fixture.txt" }],
    "a file the agent keeps still does");
  assert.deepEqual(toolReferences(call("bash", { output: "session:abc12345 and session:abc12345" })), [{ kind: "session", query: "abc12345" }]);
  // Three requests and a session: the row keeps three chips and no more, in the order it draws them.
  assert.deepEqual(toolReferences(call("bash", {
    output: "https://github.com/DaniFdz/HUI/pull/1 https://github.com/DaniFdz/HUI/pull/2 https://github.com/DaniFdz/HUI/issues/3 session:abc12345",
  })).map((reference) => reference.kind), ["pull", "pull", "issue"]);
  assert.equal(toolReferenceLabel({ kind: "pull", number: 580, href: "https://github.com/DaniFdz/HUI/pull/580" }), "PR #580");
  assert.equal(toolReferenceLabel({ kind: "issue", number: 12, href: "https://github.com/DaniFdz/HUI/issues/12" }), "Issue #12");
});
