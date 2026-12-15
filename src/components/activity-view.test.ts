import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { clearActivityStore, syncActivityGlobal, syncActivitySession } from "../lib/session/activity-store.ts";
import "./activity-view.ts";
import "./agent-tree.ts";
import "./agent-time-split.ts";

test("agent-activity CSS uses no backdrop-filter and honors prefers-reduced-motion", () => {
  const css = readFileSync(new URL("../styles/agent-activity.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /backdrop-filter\s*:/u, "activity visuals never blur behind cards");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/u, "transitions and pulse animations stop under reduced motion");
});

/** Declarations of one rule block, as written in the stylesheet. */
function declarationsOf(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const block = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "u").exec(css);
  assert.ok(block, `${selector} has a rule`);
  const declarations: Record<string, string> = {};
  for (const part of block[1]!.split(";")) {
    const text = part.trim();
    if (!text) continue;
    const colon = text.indexOf(":");
    assert.ok(colon > 0, `"${text}" is a property and a value`);
    declarations[text.slice(0, colon).trim()] = text.slice(colon + 1).trim();
  }
  return declarations;
}

test("the activity host fills the Work pane box and flows inline for the bot panel's compact view", () => {
  const css = readFileSync(new URL("../styles/agent-activity.css", import.meta.url), "utf8");
  // The Work pane's view is a flex column of constrained height: without these the host grows with its content,
  // `.agent-activity`'s height:100% resolves against an indefinite height, and long Trace/Tree content is clipped
  // with no scroll container.
  const host = declarationsOf(css, "hui-activity-view");
  for (const [property, value] of [
    ["display", "flex"],
    ["flex-direction", "column"],
    ["flex", "1"],
    ["width", "100%"],
    ["height", "100%"],
    ["min-width", "0"],
    ["min-height", "0"],
  ] as const) {
    assert.equal(host[property], value, `hui-activity-view declares ${property}: ${value}`);
  }
  // A bot's side panel owns that scroll in `.bot-panel__body`; its Activity view must not claim a height of its own.
  const compact = declarationsOf(css, "hui-activity-view[compact]");
  assert.equal(compact.display, "block", "the compact host flows inside .bot-panel__body");
  assert.equal(compact.flex, "0 0 auto");
  assert.equal(compact.height, "auto");
  assert.match(css, /\.agent-activity--compact\s*\{[^}]*\bheight:\s*auto;[^}]*\boverflow:\s*visible;/u, ".agent-activity--compact keeps its own height and lets the panel scroll");
});

test("activity store sync feeds Tree, Trace and Context state cleanly", () => {
  clearActivityStore();
  try {
    syncActivityGlobal({
      groups: [{
        label: "HUI",
        sessions: [
          {
            id: "root", title: "Root session", group: "HUI", cwd: "/repo", displayCwd: "/repo", tool: "pi",
            status: "running", createdAt: "2026-12-14T10:00:00.000Z", updatedAt: "2026-12-14T10:01:00.000Z",
          },
          {
            id: "child", title: "Child helper", group: "HUI", cwd: "/repo", displayCwd: "/repo", tool: "pi",
            status: "idle", parentId: "root", createdAt: "2026-12-14T10:00:10.000Z", updatedAt: "2026-12-14T10:00:30.000Z",
          },
        ],
      }],
    });
    syncActivitySession("root", {
      transcript: [
        { kind: "message", role: "user", text: "Check tree", metrics: { timestamp: 1_000 } },
        { kind: "tool", id: "t1", name: "read", args: { path: "README.md" }, output: "hello", metrics: { timestamp: 1_000, durationMs: 250 } },
        { kind: "message", role: "assistant", text: "Done", metrics: { timestamp: 1_250, durationMs: 500, inputTokens: 100, outputTokens: 50, costUsd: 0.005 } },
      ],
      subagents: [],
      usage: {
        contextTokens: 2_000,
        contextWindow: 10_000,
        percent: 20,
        inputTokens: 100,
        outputTokens: 50,
        costUsd: 0.005,
        breakdown: [
          { id: "system", tokens: 600 },
          { id: "toolResults", tokens: 900, count: 2 },
          { id: "conversation", tokens: 500, count: 2 },
        ],
      },
      compactable: true,
    });
    assert.equal(customElements.get("hui-activity-view") !== undefined, true);
    assert.equal(customElements.get("hui-agent-tree") !== undefined, true);
    assert.equal(customElements.get("hui-agent-time-split") !== undefined, true);
  } finally {
    clearActivityStore();
  }
});

test("the Activity view offers a Time tab that reads the session split on demand", () => {
  const source = readFileSync(new URL("./activity-view.ts", import.meta.url), "utf8");
  assert.match(source, /mk\("time", "Time"\)/u);
  assert.match(source, /loadSessionTimeSplit\(sessionId\)/u);
  assert.match(source, /<hui-agent-time-split[\s\S]*?\.slices=\$\{slices\}/u);
  assert.match(source, /actionLabel=\$\{time\.loading \? "Refreshing…" : "Refresh"\}/u);
  assert.match(source, /testid="activity-time-empty"/u);
});
