/** The in-app attention events: rising numbers, and a stream that delivers live events until the browser leaves. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { AttentionEvents } from "./events.ts";

const alert = (title: string) => ({ section: "agents" as const, title, subtitle: "Needs your input", path: "/sessions/s1" });

test("publishing numbers every event strictly upward, even in one millisecond or after a restart", () => {
  const events = new AttentionEvents({ now: () => new Date(5_000) });
  const first = events.publish(alert("One"));
  const second = events.publish(alert("Two"));
  assert.equal(first.seq, 5_000);
  assert.equal(second.seq, 5_001);
  assert.equal(second.at, new Date(5_000).toISOString());
  const restarted = new AttentionEvents({ now: () => new Date(6_000) });
  assert.ok(restarted.publish(alert("After restart")).seq > second.seq);
});

test("a stream delivers events raised after it connected, in order, and ends when the browser aborts", async () => {
  const events = new AttentionEvents({ now: () => new Date(7_000) });
  const abort = new AbortController();
  const reading = events.stream(abort.signal)[Symbol.asyncIterator]();
  const first = reading.next();
  const factory = events.publish({ section: "factory", title: "Ship the inbox", subtitle: "Needs your input", path: "/factory?lane=l1&decision=d1" });
  assert.equal((await first).value?.seq, factory.seq);
  const second = reading.next();
  events.publish(alert("Again"));
  assert.equal((await second).value?.title, "Again");
  abort.abort();
  assert.equal((await reading.next()).done, true, "aborting ends the stream");
});

test("an event raised before a stream connects is never replayed to it", async () => {
  const events = new AttentionEvents();
  events.publish(alert("Old"));
  const abort = new AbortController();
  const reading = events.stream(abort.signal)[Symbol.asyncIterator]();
  const next = reading.next();
  abort.abort();
  assert.equal((await next).done, true, "connecting late shows nothing old");
});
