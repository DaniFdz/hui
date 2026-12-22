/** Factory notifications: one banner per newly waiting item, the click path each opens, and the switch that silences them. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { DesktopNotification, NotificationChat } from "../agent-tools/notifications.ts";
import type { FactoryDecision, FactoryLane } from "../api/factory.ts";
import type { Settings } from "../api/settings.ts";
import type { FactoryEvent, FactoryState } from "../factory/state-machine.ts";
import type { FactoryStoreUpdate } from "../factory/store.ts";
import { factoryNotificationsFor, watchFactoryNotifications } from "./factory-notifications.ts";

const lane = (id: string, title: string): FactoryLane => ({ id, title, group: "E2E Factory", status: "running" } as unknown as FactoryLane);

const decision = (id: string, laneId: string, headline: string): FactoryDecision => ({
  id, laneId, stageId: "impl", loop: 0, kind: "approval", priority: 1,
  header: { project: "E2E", lane: "Ship the inbox", stage: "impl", loop: 0 },
  impact: { headline, detail: "More detail." },
  whatChanged: "What changed.", whyBlocked: "Why blocked.", recommendation: "Approve the launch.",
  questions: [{ header: "Decision", question: headline, multiSelect: false, input: "options", options: [{ label: "Approve" }] }],
  options: [], status: "open", createdAt: "2026-06-01T09:00:00.000Z",
});

const update = (events: FactoryEvent[], lanes: FactoryLane[] = [lane("lane-1", "Ship the inbox")]): Pick<FactoryStoreUpdate, "state" | "events"> => ({
  state: { version: 6, revision: 2, lanes, decisions: [], artifacts: [], followups: [], drafts: [], groupBindings: {} } as unknown as FactoryState,
  events,
});

const at = "2026-06-01T09:00:00.000Z";

test("a raised decision rings once and opens the exact decision card", () => {
  const raised: FactoryEvent = {
    type: "decision.raised", at, laneId: "lane-1", decisionId: "dec-7", stageId: "impl", kind: "approval",
    decision: decision("dec-7", "lane-1", "Approve the launch?"),
  };
  assert.deepEqual(factoryNotificationsFor(update([raised])), [{
    id: "factory:decision:dec-7",
    path: "/factory?lane=lane-1&decision=dec-7",
    notification: { title: "Ship the inbox", subtitle: "Needs your input", message: "Approve the launch?", priority: "normal" },
  }]);
});

test("an escalation rides its decision: the same update sends one banner, never two", () => {
  const raised: FactoryEvent = {
    type: "decision.raised", at, laneId: "lane-1", decisionId: "dec-8", stageId: "impl", kind: "escalation",
    decision: { ...decision("dec-8", "lane-1", "Decide the retry budget"), kind: "escalation" },
  };
  const events: FactoryEvent[] = [
    { type: "lane.escalated", at, laneId: "lane-1", stageId: "impl", decisionId: "dec-8", reason: "budget spent" },
    raised,
  ];
  assert.equal(factoryNotificationsFor(update(events)).length, 1);
});

test("a pending draft opens its own row on the Control Room", () => {
  const created: FactoryEvent = { type: "draft.created", at, draftId: "draft-3", title: "Add a queue metric", group: "E2E Factory" };
  assert.deepEqual(factoryNotificationsFor(update([created])), [{
    id: "factory:draft:draft-3",
    path: "/factory?draft=draft-3",
    notification: { title: "Add a queue metric", subtitle: "Needs your input", message: "A draft waits for your review and launch.", priority: "normal" },
  }]);
});

test("a completed lane is a quiet Finished banner on the lane, and a failed one carries why", () => {
  assert.deepEqual(factoryNotificationsFor(update([{ type: "lane.completed", at, laneId: "lane-1" }])), [{
    id: "factory:lane:lane-1",
    path: "/factory?lane=lane-1",
    notification: { title: "Ship the inbox", subtitle: "Finished", priority: "low" },
  }]);
  assert.deepEqual(factoryNotificationsFor(update([{ type: "lane.failed", at, laneId: "lane-1", failure: "The review stage failed." }])), [{
    id: "factory:lane:lane-1",
    path: "/factory?lane=lane-1",
    notification: { title: "Ship the inbox", subtitle: "Run failed", message: "The review stage failed.", priority: "low" },
  }]);
});

test("events nobody needs the operator for send nothing", () => {
  assert.deepEqual(factoryNotificationsFor(update([
    { type: "lane.created", at, laneId: "lane-1", lane: lane("lane-1", "Ship the inbox") },
    { type: "stage.started", at, laneId: "lane-1", stageId: "impl", stageRunId: "run-1", attempt: 1 },
    { type: "decision.answered", at, laneId: "lane-1", decisionId: "dec-7", decision: { ...decision("dec-7", "lane-1", "Done"), status: "answered" } },
  ])), []);
});

type NotificationSettings = Pick<Settings, "labs" | "notifications">;

function harness(settings: NotificationSettings) {
  const delivered: Array<{ chat: NotificationChat; notification: DesktopNotification }> = [];
  const recorded: Array<{ id: string; path: string; title: string; subtitle?: string }> = [];
  let listener: ((update: FactoryStoreUpdate) => void) | undefined;
  const unsubscribe = watchFactoryNotifications({
    store: { subscribe: (next) => { listener = next; return () => { listener = undefined; }; } },
    settings: async () => settings,
    deliver: async (chat, notification) => { delivered.push({ chat, notification }); },
    record: ({ id, path, notification }) => { recorded.push({ id, path, title: notification.title, ...(notification.subtitle ? { subtitle: notification.subtitle } : {}) }); },
  });
  return { delivered, recorded, emit: (next: FactoryStoreUpdate) => listener?.(next), unsubscribe };
}

const notifySettings = (overrides: { factory?: boolean; needsInput?: boolean } = {}): NotificationSettings => ({
  labs: { denseObservability: false, detailedDebug: false, factory: overrides.factory ?? true },
  notifications: { needsInput: overrides.needsInput ?? true },
} as unknown as NotificationSettings);

test("the committed update rings once per item, in order, through the switch", async () => {
  const h = harness(notifySettings());
  h.emit({
    revision: 3,
    state: update([]).state,
    events: [
      { type: "draft.created", at, draftId: "draft-3", title: "Add a queue metric", group: "E2E Factory" },
      { type: "lane.completed", at, laneId: "lane-1" },
    ],
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.delivered.map(({ chat, notification }) => ({ chat, subtitle: notification.subtitle })), [
    { chat: { id: "factory:draft:draft-3", path: "/factory?draft=draft-3" }, subtitle: "Needs your input" },
    { chat: { id: "factory:lane:lane-1", path: "/factory?lane=lane-1" }, subtitle: "Finished" },
  ]);
  h.unsubscribe();
});

test("turning the switch off, or the Factory preview off, silences every Factory banner", async () => {
  for (const settings of [notifySettings({ needsInput: false }), notifySettings({ factory: false })]) {
    const h = harness(settings);
    h.emit({
      revision: 2,
      state: update([]).state,
      events: [{ type: "decision.raised", at, laneId: "lane-1", decisionId: "dec-7", stageId: "impl", kind: "approval", decision: decision("dec-7", "lane-1", "Approve?") }],
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(h.delivered, []);
    h.unsubscribe();
  }
});

test("every raised Factory banner is recorded for the popover even when the push switches are off", async () => {
  const h = harness(notifySettings({ needsInput: false }));
  h.emit({
    revision: 2, state: update([]).state,
    events: [
      { type: "draft.created", at, draftId: "draft-3", title: "Add a queue metric", group: "E2E Factory" },
      { type: "lane.failed", at, laneId: "lane-1", failure: "Review failed." },
    ],
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.recorded, [
    { id: "factory:draft:draft-3", path: "/factory?draft=draft-3", title: "Add a queue metric", subtitle: "Needs your input" },
    { id: "factory:lane:lane-1", path: "/factory?lane=lane-1", title: "Ship the inbox", subtitle: "Run failed" },
  ]);
  assert.deepEqual(h.delivered, [], "the push switch still silences the external banner");
  h.unsubscribe();
});

test("a failing channel is swallowed so the next update still rings", async () => {
  let calls = 0;
  let listener: ((update: FactoryStoreUpdate) => void) | undefined;
  watchFactoryNotifications({
    store: { subscribe: (next) => { listener = next; return () => undefined; } },
    settings: async () => notifySettings(),
    deliver: async () => { calls += 1; throw new Error("no channel"); },
  });
  listener?.({
    revision: 2, state: update([]).state,
    events: [{ type: "draft.created", at, draftId: "draft-3", title: "Add a queue metric", group: "E2E Factory" }],
  });
  listener?.({
    revision: 3, state: update([]).state,
    events: [{ type: "lane.completed", at, laneId: "lane-1" }],
  });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2, "both banners were attempted after the first channel failed");
});
