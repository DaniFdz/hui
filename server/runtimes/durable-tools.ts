/**
 * HUI-owned tools for Durable conversations. The definitions are the same ones
 * the PI worker registers; here they run inside the gateway and reach HUI's
 * agent-tool handler directly, as the conversation's bound HUI session.
 */
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { defineExtension, defineTool, type ConversationId, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import type { AgentToolInvocation } from "../agent-tools/bridge.ts";
import { FACTORY_LANE_TOOLS, FACTORY_TOOLS_BY_ROLE } from "../agent-tools/factory.ts";
import { directHuiBridge } from "./bridge-client.mjs";
import { huiToolDefinitions } from "./hui-tools.ts";
import { toolOutputSpillHook, type ToolOutputStore } from "./tool-outputs.ts";

export type DurableToolInvoker = (invocation: AgentToolInvocation) => Promise<unknown>;
type ConversationInvoker = (conversationId: ConversationId, action: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;

/** HUI tools an interrupted call may simply run again after a crash: they only read (`agents_wait` marks what it
 * returns as delivered, which a rerun returns again). Every other HUI action can have taken effect (a spawned child, a
 * typed terminal line), so it is not replayed: the model is told the call was interrupted and decides what to do. */
const READ_ONLY = new Set(["sessions_list", "sessions_history", "session_transcript", "tool_output", "agents_wait", "read_coordination"]);

export function replayPolicy(name: string): "safe" | "unsafe" {
  return READ_ONLY.has(name) ? "safe" : "unsafe";
}

/** What a conversation is to the Software Factory, as the offer layer needs it: a lane's leader, a node subagent of a
 * lane, or neither. Read from the session registry by the gateway's injected lookup; no module here imports the
 * factory itself. */
export type FactoryLaneRole = "leader" | "node" | "none";

/**
 * The Factory lane/node tools a conversation's offer drops, by its role: a lane leader is offered the four leader
 * tools (never `factory_node_done`), a node subagent of a lane is offered `factory_node_done` and `factory_escalate`,
 * and every other conversation — an ordinary session, a bot's chat — is offered none of them.
 * `factory_dispatch` is never removed: every session may write a pending draft.
 */
export function factoryLaneToolRemovals(role: FactoryLaneRole): string[] {
  const allowed: readonly string[] = role === "leader"
    ? FACTORY_TOOLS_BY_ROLE.leader
    : role === "node"
      ? FACTORY_TOOLS_BY_ROLE.node
      : FACTORY_TOOLS_BY_ROLE.none;
  return FACTORY_LANE_TOOLS.filter((name) => !allowed.includes(name));
}

function durableTool(tool: ToolDefinition, invoke: ConversationInvoker): ToolRegistration {
  return defineTool({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters as never,
    replay: replayPolicy(tool.name),
    execute: async (args, api, context) => {
      const result = await directHuiBridge.run(
        (action, params, signal) => invoke(api.conversationId, action, params, signal),
        () => tool.execute(api.callId, args as never, context.abortSignal, undefined, undefined as never),
      );
      return {
        output: result.content,
        ...(result.details === undefined ? {} : { details: result.details as never }),
      };
    },
  });
}

export function huiDurableTools(options: { invoke: ConversationInvoker; toolOutputs?: ToolOutputStore }): Extension {
  return defineExtension({
    name: "hui-tools",
    // Settings → Tools → Browser removes `browser` per conversation at start.
    tools: huiToolDefinitions({ browser: true }).map((tool) => durableTool(tool, options.invoke)),
    // A host that keeps HUI's stored tool outputs (the gateway) spills large bash/read results before they commit;
    // a worker host passes no store, so its sessions keep the full result in context.
    ...(options.toolOutputs ? { hooks: [toolOutputSpillHook(options.toolOutputs)] } : {}),
  });
}
