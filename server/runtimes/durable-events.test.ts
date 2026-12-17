/**
 * Event derivation from Durable conversation views: a parked tool slot must emit one start when it resumes, not one
 * whenever its status passes through `running` again.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { Context } from "@earendil-works/chord/context";
import type { ConversationView, Harness, ToolSlot } from "@earendil-works/pi-durable";
import { watchEvents, type AgentEvent } from "./durable-events.ts";
import { waitFor } from "../test-support/wait-for.ts";

function makeView(tools: readonly ToolSlot[]): ConversationView {
  return {
    conversation: {} as ConversationView["conversation"],
    entries: [],
    docs: {
      "pi.live": { tools, nestedTools: [], compactions: [] } as never,
      "pi.inbox": { items: [] } as never,
      "pi.agent": {} as never,
      "pi.usage": {} as never,
    },
  } as ConversationView;
}

function slot(callId: string, status: ToolSlot["status"]): ToolSlot {
  return { callId, name: "read", status } as ToolSlot;
}

function harnessWithInitial(initial: readonly ToolSlot[]) {
  let advance: ((call: { kind: "value"; value: ConversationView }, at: Context) => void) | undefined;
  const harness = {
    observeConversation: async (_id: unknown, observer: { advance(call: { kind: "value"; value: ConversationView }, at: Context): void }) => {
      advance = observer.advance;
      return { value: makeView(initial), detach() {} };
    },
  } as unknown as Harness;
  return { harness, show: (tools: readonly ToolSlot[]) => advance!({ kind: "value", value: makeView(tools) }, {} as never) };
}

const starts = (events: readonly AgentEvent[], callId: string) =>
  events.filter((event) => event.type === "tool_execution_start" && event.toolCallId === callId).length;

test("a parked tool call emits one tool_execution_start when it resumes", async () => {
  const { harness, show } = harnessWithInitial([]);
  const stream = await watchEvents(harness, 1 as never, {} as never);
  const events: AgentEvent[] = [];
  stream.start(async (batch) => { events.push(...batch); });

  show([slot("call-1", "running")]);
  await waitFor("the first tool start", () => starts(events, "call-1") === 1);
  show([slot("call-1", "sleeping")]);
  show([slot("call-1", "running"), slot("call-2", "running")]);
  await waitFor("the second call's start", () => starts(events, "call-2") === 1);
  assert.equal(starts(events, "call-1"), 1, "resuming a parked call does not emit a second start");
  await stream.stop();
});

test("a tool call that was still pending in the snapshot emits its start once it runs", async () => {
  const { harness, show } = harnessWithInitial([slot("call-1", "pending")]);
  const stream = await watchEvents(harness, 1 as never, {} as never);
  const events: AgentEvent[] = [];
  stream.start(async (batch) => { events.push(...batch); });

  show([slot("call-1", "running")]);
  await waitFor("the pending call's start", () => starts(events, "call-1") === 1);
  await stream.stop();
});
