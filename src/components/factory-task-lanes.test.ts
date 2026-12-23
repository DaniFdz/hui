/**
 * `<hui-factory-task-lanes>` in Node: a lane whose ledger still reads `running` while the gateway reports nothing
 * working in its session tree is drawn at rest — the row draws no motion and says what holds it, either the watcher
 * it waits on (keeping the running avatar and count) or that nothing is running with the time since the lane last
 * showed activity (muted, with `data-quiet`, dropped from the running count). No DOM: the element's templates are read
 * directly.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { FactoryLaneSummary } from "../api/schema/factory.ts";
import { FactoryTaskLanesElement } from "./factory-task-lanes.ts";

/** The markup a Lit template draws, without a DOM. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (typeof value === "symbol" || value === null || value === undefined || value === false) return "";
  if (typeof value !== "object") return String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  return template.values ? markup(template.values) : "";
}

const NOW = Date.UTC(2026, 11, 17, 10, 30, 0);

function summary(overrides: Partial<FactoryLaneSummary> = {}): FactoryLaneSummary {
  return {
    id: "lane-1",
    title: "Ship the inbox",
    group: "factory",
    repoDir: "/repo",
    cwd: "/repo",
    pipelineName: "default-sdlc",
    status: "running",
    currentStageId: "shepherd",
    stageCount: 6,
    loopCount: 0,
    stageVisits: { shepherd: 1 },
    stageTimeMs: {},
    transitions: [],
    timeline: [{ id: "b1", stageId: "shepherd", role: "Shepherd", attempt: 1, status: "running", startedAt: new Date(NOW - 60_000).toISOString() }],
    createdAt: new Date(NOW - 600_000).toISOString(),
    updatedAt: new Date(NOW - 300_000).toISOString(),
    ...overrides,
  };
}

function render(lanes: readonly FactoryLaneSummary[]): string {
  const element = new FactoryTaskLanesElement();
  element.lanes = lanes;
  element.now = NOW;
  return markup(element.render());
}

test("a lane whose ledger reads running with nothing working is drawn quiet and says so", () => {
  const quiet = render([summary({
    working: false,
    lastActivityAt: new Date(NOW - 48_000).toISOString(),
  })]);
  assert.match(quiet, /data-testid="factory-lane-row"/u);
  assert.match(quiet, /\?data-quiet=true/u, "the row is marked quiet for the stylesheet");
  assert.match(quiet, /factory-tl__row--quiet/u);
  assert.match(quiet, /data-testid="factory-lane-quiet">Nothing is running · last activity 48s ago</u);
  assert.match(quiet, /factory-lanes-quiet"><i><\/i>1 not running</u, "the header counts it apart from the running lanes");
  assert.doesNotMatch(quiet, /1 running</u, "and never counts it as running");
  assert.doesNotMatch(quiet, /factory-tl__avatar--running/u, "no running styling is drawn for the row");
});

test("a lane a running watcher holds draws no motion but keeps the running tone and names what it waits on", () => {
  const waiting = render([summary({
    working: false,
    waitingOn: "pull request #12",
    lastActivityAt: new Date(NOW - 48_000).toISOString(),
  })]);
  assert.match(waiting, /data-testid="factory-lane-row"/u);
  assert.match(waiting, /\?data-at-rest=true/u, "the row draws no motion: no session is working");
  assert.match(waiting, /\?data-waiting=true/u, "and it is marked as waiting on its watcher");
  assert.doesNotMatch(waiting, /\?data-quiet=true/u, "a lane waiting on a watcher is not the dead row");
  assert.doesNotMatch(waiting, /factory-tl__row--quiet/u);
  assert.match(waiting, /data-testid="factory-lane-waiting">Waiting on pull request #12 · last activity 48s ago</u);
  assert.doesNotMatch(waiting, /Nothing is running/u, "it is never called dead");
  assert.match(waiting, /factory-tl__avatar--running/u, "it keeps the running avatar tone");
  assert.match(waiting, /1 running</u, "and counts as a running lane");
  assert.doesNotMatch(waiting, /factory-lanes-quiet/u, "never as not running");
});

test("a lane the gateway answers as working, or answers without `working`, draws the live row", () => {
  for (const working of [true, undefined]) {
    const live = render([summary({ working, lastActivityAt: new Date(NOW - 1_000).toISOString() })]);
    assert.doesNotMatch(live, /data-quiet=true/u, `working=${String(working)} draws no quiet marker`);
    assert.doesNotMatch(live, /data-testid="factory-lane-quiet"/u);
    assert.match(live, /factory-tl__avatar--running/u);
    assert.match(live, /1 running</u);
    assert.doesNotMatch(live, /factory-lanes-quiet/u);
  }
});
