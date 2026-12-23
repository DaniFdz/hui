import assert from "node:assert/strict";
import { test } from "vitest";
import { renderWatcherEvent, renderWatcherRows, watcherTargetLabel, type WatcherActivityProps } from "./watcher-activity.ts";
import type { Watcher } from "../../api/watchers.ts";

function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, i) => part + text(template.values[i])).join("");
  }
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

const running: Watcher = {
  id: "w1",
  purpose: "Wait for #21532 approval",
  target: "https://github.com/ddoghq/web-ui/pull/21532",
  outcome: "post /merge",
  command: "bash merge-21532.sh",
  logPath: "/Users/dani/.config/hui/watchers/w1.log",
  state: "running",
  pid: 4242,
  startedAt: "2026-10-02T10:00:00.000Z",
  lastLine: "2026-10-02 10:05:00 OPEN REVIEW_REQUIRED",
};

function render(watchers: Watcher[], overrides: Partial<WatcherActivityProps> = {}): string {
  const noop = () => {};
  return text(renderWatcherRows({
    watchers, pendingId: "", log: null, expanded: new Set(),
    onToggle: noop, onStop: noop, onRestart: noop, onDismiss: noop,
    ...overrides,
  }));
}

test("a closed watcher is one row: purpose, latest output and state, no controls", () => {
  const row = render([running]);
  assert.match(row, /Wait for #21532 approval/u);
  assert.match(row, /OPEN REVIEW_REQUIRED/u);
  assert.match(row, /Running · /u);
  assert.doesNotMatch(row, /chat-subagents--group/u);
  assert.doesNotMatch(row, />Stop</u);
  assert.doesNotMatch(row, /Then: post \/merge/u);
});

test("an opened running row shows its details, log tail and Stop", () => {
  const opened = render([running], {
    expanded: new Set(["watcher:w1"]),
    log: { id: "w1", lines: ["first", "second"], truncated: false, loading: false },
  });
  assert.match(opened, /github\.com\/ddoghq\/web-ui\/pull\/21532/u);
  assert.match(opened, /Then: post \/merge/u);
  assert.match(opened, /<pre>first\nsecond<\/pre>/u);
  assert.match(opened, /PID 4242 · \/Users\/dani\/\.config\/hui\/watchers\/w1\.log/u);
  assert.match(opened, />Stop</u);
  assert.doesNotMatch(opened, />Restart</u);
});

test("an opened dead row explains itself and offers Restart and Dismiss", () => {
  const dead = render([{ ...running, state: "dead", lastLine: "" }], { expanded: new Set(["watcher:w1"]) });
  assert.match(dead, /Dead/u);
  assert.match(dead, /recorded no exit status/u);
  assert.match(dead, /No output yet\./u);
  assert.match(dead, />Restart</u);
  assert.match(dead, />Dismiss</u);
  assert.doesNotMatch(dead, />Stop</u);
});

test("a running watcher HUI could not check says so on its row and in its details", () => {
  const unconfirmed: Watcher = { ...running, liveness: "unconfirmed" };
  assert.match(render([unconfirmed]), /Running · unconfirmed · /u);
  assert.doesNotMatch(render([running]), /unconfirmed/u, "a confirmed watcher claims nothing it did not check");
  const opened = render([unconfirmed], { expanded: new Set(["watcher:w1"]) });
  assert.match(opened, /could not confirm this process is still alive, so the wait keeps running/u);
  assert.match(opened, />Stop</u, "the wait is still running, so it can still be stopped");
  assert.doesNotMatch(opened, /recorded no exit status/u);
});

test("a failing keep-running watcher reads failing and restarts instead of looking healthy", () => {
  const failing: Watcher = { ...running, liveness: "failing" };
  const row = render([failing]);
  assert.match(row, /Failing · restarting/u);
  assert.doesNotMatch(row, /Running/u, "a watcher whose launches keep failing never reads as running");
  assert.doesNotMatch(row, /hui-orbit/u, "its icon is not the healthy running spinner");
  assert.match(row, /hui-subagent-status--failed/u);
  const opened = render([failing], { expanded: new Set(["watcher:w1"]) });
  assert.match(opened, /retries it after a delay that doubles up to 5 minutes/u);
  const deadFailing = render([{ ...failing, state: "dead" }]);
  assert.match(deadFailing, /Failing · restarting/u);
  assert.doesNotMatch(deadFailing, /Dead/u);
});

test("a failing keep-running watcher offers Stop, and a plain dead one keeps Restart and Dismiss", () => {
  const deadFailing = render([{ ...running, state: "dead", liveness: "failing", keepRunning: true }], { expanded: new Set(["watcher:w1"]) });
  assert.match(deadFailing, /Failing · restarting/u);
  assert.match(deadFailing, /Stop ends it\./u);
  assert.match(deadFailing, />Stop</u, "a watcher waiting for its retry can still be stopped for good");
  assert.doesNotMatch(deadFailing, />Restart</u);
  assert.doesNotMatch(deadFailing, />Dismiss</u);

  const dead = render([{ ...running, state: "dead" }], { expanded: new Set(["watcher:w1"]) });
  assert.match(dead, />Restart</u);
  assert.match(dead, />Dismiss</u);
  assert.doesNotMatch(dead, />Stop</u);
});

test("every watcher keeps its own row, and none means nothing", () => {
  const rows = render([running, { ...running, id: "w2", purpose: "Post /merge", state: "done" }]);
  assert.equal(rows.match(/class="chat-watcher"/gu)?.length, 2);
  assert.match(rows, /Post \/merge/u);
  assert.equal(render([]), "");
});

test("watcherTargetLabel strips the scheme and clamps long URLs", () => {
  assert.equal(watcherTargetLabel("https://www.github.com/o/r/pull/1"), "github.com/o/r/pull/1");
  assert.equal(watcherTargetLabel(`https://example.com/${"x".repeat(120)}`).length, 78);
});

test("a settled watcher's event is a system note folded onto what it reported", () => {
  const done = text(renderWatcherEvent({
    ...running, state: "done", startedAt: "2026-10-02T10:00:00.000Z", endedAt: "2026-10-02T10:30:00.000Z",
    exitCode: 0, lastOutput: "posted /merge", log: "/Users/dani/.config/hui/watchers/w1.log", note: "The command finished and recorded status 0.",
  }));
  assert.match(done, /class="chat-group system chat-group--watcher-event"/u);
  assert.match(done, /aria-label=Watcher finished: Wait for #21532 approval/u);
  assert.match(done, /Done · /u, "the closed row says how it ended");
  assert.match(done, /<details class="chat-watcher-event">/u, "what it reported waits folded");
  assert.match(done, /<a href=https:\/\/github\.com\/ddoghq\/web-ui\/pull\/21532/u);
  assert.match(done, /Then: post \/merge/u);
  assert.match(done, /Exit 0/u);
  assert.match(done, /Started .+ · ended /u);
  assert.match(done, /posted \/merge<\/pre>/u);
  assert.match(done, /chat-watcher__log-path[^>]*>[^<]*w1\.log</u);
  assert.match(done, /The command finished and recorded status 0\./u);
  assert.doesNotMatch(done, />Stop</u, "an event carries no controls");

  const dead = text(renderWatcherEvent({ purpose: "Watch CI", state: "dead" }));
  assert.match(dead, /Watcher died: Watch CI/u);
  assert.doesNotMatch(dead, /chat-watcher__details/u, "nothing to add: the state line is the whole event");

  assert.match(text(renderWatcherEvent({ purpose: "" })), /Watcher event[^]*Automated event · delivered to pi/u,
    "a marker HUI wrote is never the operator's words, even unread");
});
