/**
 * Pi Durable integration for HUI's MCP connectors: builds per-connector Durable extensions (mapping
 * `codemode` to `callers: ["tools"]` + `deferred: true`, `deferred` to `deferred: true` for `tool_search`,
 * `direct` to model-callable, and omitting `hidden`), registers MCP resource tools, declares each connector's
 * codemode namespace on its extension, renders the capped `mcp_servers` system prompt section, and words the
 * sign-in error a connector tool returns (the chat's Sign in card watches that text).
 */
import { McpAuthRequiredError, toLlmContent, type McpRequestOptions } from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import { defineExtension, defineTool, type Extension, type ToolNamespace, type ToolRegistration } from "@earendil-works/pi-durable";
import { createToolSearchExtension, TOOL_SEARCH_TOOL_NAME } from "@earendil-works/pi-durable/tool-search";
import { Type } from "typebox";
import { connectorNamespace, matchToolExposure } from "./store.ts";
import type { ConnectorRuntimeState, McpCachedTool, McpManager } from "./manager.ts";

export const LIST_MCP_RESOURCES_TOOL = "list_mcp_resources";
export const LIST_MCP_RESOURCE_TEMPLATES_TOOL = "list_mcp_resource_templates";
export const READ_MCP_RESOURCE_TOOL = "read_mcp_resource";
export const MCP_SERVERS_SECTION = "mcp_servers";
export const MAX_SERVERS_SECTION_CHARS = 4_096;

export type ConnectorPlan = {
  /** Durable extensions to add to this conversation (`mcp:<id>:codemode` or `mcp:<id>:deferred`, plus resource tools and `tool_search` when needed); a codemode connector is listed even before it has tools so its namespace shows while connecting. */
  extensions: Extension[];
  /** Every connector tool offered to this conversation (with its connector metadata), for bot access planning. */
  tools: { tool: ToolRegistration; connectorId: string; connectorName: string; defaultEnabled: boolean }[];
  /** Connectors enabled for this conversation that currently need OAuth sign-in. */
  needsAuth: { id: string; name: string }[];
  /** Whether `tool_search` is needed by this conversation (any deferred tool or codemode fallback). */
  needsToolSearch: boolean;
};

type RegistryLike = {
  install(extension: Extension): void;
  uninstall(extension: Extension): void;
};

const EXPOSURE_HINT = {
  codemode: "called from codemode scripts via searchTools() / describeNamespace()",
  deferred: `loaded on demand via ${TOOL_SEARCH_TOOL_NAME}`,
  direct: "callable directly",
} as const;

export function renderMcpServersSection(
  entries: readonly ConnectorRuntimeState[],
  codemodeEnabled: boolean,
): string | undefined {
  if (!entries.length) return undefined;
  const header = "Enabled MCP connectors for this conversation:";
  const lines: string[] = [];
  for (const entry of entries) {
    const mode = entry.record.exposure === "codemode" && !codemodeEnabled ? "deferred" : entry.record.exposure;
    const ns = connectorNamespace(entry.record.id);
    const status = entry.state === "needs-auth"
      ? " [signed out: a tool call fails and shows the Sign in card; or sign in from Connectors]"
      : entry.state === "failed"
        ? ` [unavailable: ${entry.error ?? "connection failed"}]`
        : "";
    const summary = entry.record.description || entry.instructions?.split(/\r?\n/u)[0] || "";
    const detail = summary ? ` — ${summary}` : "";
    lines.push(`- ${entry.record.name} (id: ${entry.record.id}, namespace: ${ns}, ${EXPOSURE_HINT[mode]})${status}${detail}`);
  }
  const out = [header];
  let used = header.length;
  let omitted = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.length > 260 ? `${line.slice(0, 259).trimEnd()}…` : line;
    if (used + 1 + trimmed.length > MAX_SERVERS_SECTION_CHARS - 64) {
      omitted = lines.length - i;
      break;
    }
    out.push(trimmed);
    used += 1 + trimmed.length;
  }
  if (omitted > 0) out.push(`(${omitted} more connector${omitted === 1 ? "" : "s"} enabled.)`);
  return out.join("\n");
}

/** The error text a connector tool returns when the connector is signed out; the chat's Sign in card watches it
 * (`AUTH_REQUIRED_PHRASE` in `src/lib/connectors.ts`, kept in step by the portable connector-auth fixture). */
export function connectorAuthRequiredMessage(name: string): string {
  return `Connector "${name}" requires OAuth sign-in. Ask the operator to sign in using the Sign-in card or the Connectors page.`;
}

function makeMcpTool(
  manager: McpManager,
  entry: ConnectorRuntimeState,
  tool: McpCachedTool,
  codemodeEnabled: boolean,
): ToolRegistration | undefined {
  const configured = matchToolExposure(entry.record, tool.name);
  if (configured === "hidden") return undefined;
  const effective = configured === "codemode" && !codemodeEnabled ? "deferred" : configured;
  return defineTool({
    name: tool.fullName,
    description: tool.description || `${tool.title || tool.name} (${entry.record.name} MCP connector)`,
    parameters: tool.inputSchema as never,
    ...(tool.outputSchema ? { structuredOutputSchema: tool.outputSchema } : {}),
    ...(effective === "codemode" ? { callers: ["tools"] as const, deferred: true as const } : {}),
    ...(effective === "deferred" ? { deferred: true as const } : {}),
    replay: tool.readOnly === true ? "safe" : "unsafe",
    execute: async (args, _api, context) => {
      try {
        const result = await manager.callTool(
          entry.record.id,
          tool.name,
          (args ?? {}) as Record<string, unknown>,
          { ...(context.abortSignal ? { signal: context.abortSignal } : {}) },
        );
        const content = toLlmContent(result);
        const isError = result.isError === true;
        const structuredOutput = tool.outputSchema && result.structuredContent !== undefined
          ? result.structuredContent as never
          : undefined;
        return {
          output: content,
          ...(structuredOutput !== undefined ? { structuredOutput } : {}),
          ...(isError ? { isError: true } : {}),
        };
      } catch (error) {
        if (context.abortSignal?.aborted) throw error;
        if (error instanceof McpOAuthAuthorizationRequiredError || error instanceof McpAuthRequiredError) {
          return {
            output: [{ type: "text", text: connectorAuthRequiredMessage(entry.record.name) }],
            isError: true,
          };
        }
        return {
          output: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
          isError: true,
        };
      }
    },
  });
}

function makeResourceExtension(manager: McpManager): Extension {
  const reqOpts = (signal?: AbortSignal): McpRequestOptions => (signal ? { signal } : {});
  const listResources = defineTool({
    name: LIST_MCP_RESOURCES_TOOL,
    description: "List resources exposed by a connected MCP connector.",
    parameters: Type.Object({ connector: Type.String({ description: "Connector id." }) }),
    replay: "safe",
    execute: async (args, _api, context) => {
      const { connector } = args as { connector: string };
      const resources = await manager.listResources(connector, reqOpts(context.abortSignal));
      return { output: [{ type: "text", text: JSON.stringify(resources, null, 2) }] };
    },
  });
  const listTemplates = defineTool({
    name: LIST_MCP_RESOURCE_TEMPLATES_TOOL,
    description: "List URI resource templates exposed by a connected MCP connector.",
    parameters: Type.Object({ connector: Type.String({ description: "Connector id." }) }),
    replay: "safe",
    execute: async (args, _api, context) => {
      const { connector } = args as { connector: string };
      const templates = await manager.listResourceTemplates(connector, reqOpts(context.abortSignal));
      return { output: [{ type: "text", text: JSON.stringify(templates, null, 2) }] };
    },
  });
  const readResource = defineTool({
    name: READ_MCP_RESOURCE_TOOL,
    description: "Read one MCP resource by connector id and resource URI.",
    parameters: Type.Object({
      connector: Type.String({ description: "Connector id." }),
      uri: Type.String({ description: "Resource URI to read." }),
    }),
    replay: "safe",
    execute: async (args, _api, context) => {
      const { connector, uri } = args as { connector: string; uri: string };
      const result = await manager.readResource(connector, uri, reqOpts(context.abortSignal));
      const parts = result.contents.map((item) => {
        if ("text" in item && typeof item.text === "string") return { type: "text" as const, text: item.text };
        if ("blob" in item && typeof item.blob === "string" && item.mimeType?.startsWith("image/")) {
          return { type: "image" as const, data: item.blob, mimeType: item.mimeType };
        }
        return { type: "text" as const, text: `[Binary resource ${item.uri}${item.mimeType ? ` (${item.mimeType})` : ""}]` };
      });
      return { output: parts.length ? parts : [{ type: "text", text: "(empty resource)" }] };
    },
  });
  return defineExtension({
    name: "hui-mcp-resources",
    tools: [listResources, listTemplates, readResource],
  });
}

/**
 * Bridges `McpManager` into one `DurableHost`: installs per-connector extensions (both codemode and deferred-fallback
 * variants so a host with Codemode on and a bot with Codemode off both work cleanly), owns the shared `tool_search`
 * and `hui-mcp-resources` extensions, and declares each connector's codemode namespace on its codemode extension.
 */
export class DurableConnectors {
  readonly manager: McpManager;
  readonly toolSearch: Extension = createToolSearchExtension();
  readonly resources: Extension;
  #installed = new Map<string, { codemode: Extension; fallback: Extension }>();
  #registry?: RegistryLike;

  constructor(manager: McpManager) {
    this.manager = manager;
    this.resources = makeResourceExtension(manager);
  }

  /** Attaches to the Durable registry at host open and installs static + current connector extensions. */
  attach(registry: RegistryLike): void {
    this.#registry = registry;
    registry.install(this.toolSearch);
    registry.install(this.resources);
    this.syncExtensions();
  }

  /** Rebuilds per-connector Durable extensions and their codemode namespaces from the manager's current cached catalogs. */
  syncExtensions(): void {
    const entries = this.manager.entries();
    const keep = new Set<string>();

    for (const entry of entries) {
      keep.add(entry.record.id);
      const namespace: ToolNamespace = {
        name: connectorNamespace(entry.record.id),
        description: entry.record.description || entry.record.name,
        ...(entry.instructions ? { instructions: entry.instructions } : {}),
        ...(entry.state === "idle" || entry.state === "connecting" || entry.state === "disconnected" ? { pending: true } : {}),
      };
      const codemodeTools = entry.tools
        .map((tool) => makeMcpTool(this.manager, entry, tool, true))
        .filter((tool): tool is ToolRegistration => tool !== undefined);
      const fallbackTools = entry.tools
        .map((tool) => makeMcpTool(this.manager, entry, tool, false))
        .filter((tool): tool is ToolRegistration => tool !== undefined);
      const pair = {
        codemode: defineExtension({ name: `mcp:${entry.record.id}:cm`, namespace, tools: codemodeTools }),
        fallback: defineExtension({ name: `mcp:${entry.record.id}:df`, tools: fallbackTools }),
      };
      this.#installed.set(entry.record.id, pair);
      if (this.#registry) {
        this.#registry.install(pair.codemode);
        this.#registry.install(pair.fallback);
      }
    }

    for (const [id, pair] of [...this.#installed]) {
      if (keep.has(id)) continue;
      this.#installed.delete(id);
      if (this.#registry) {
        this.#registry.uninstall(pair.codemode);
        this.#registry.uninstall(pair.fallback);
      }
    }
  }

  /** Plans the Durable extensions and tool offer for one conversation's enabled connector IDs. */
  plan(enabledIds: readonly string[], codemodeEnabled: boolean): ConnectorPlan {
    this.syncExtensions();
    const wanted = new Set(enabledIds);
    const extensions: Extension[] = [];
    const tools: ConnectorPlan["tools"] = [];
    const needsAuth: ConnectorPlan["needsAuth"] = [];
    let hasResources = false;
    let needsToolSearch = false;

    for (const entry of this.manager.entries()) {
      if (!wanted.has(entry.record.id)) continue;
      if (entry.state === "needs-auth") {
        needsAuth.push({ id: entry.record.id, name: entry.record.name });
      }
      if (entry.hasResources) hasResources = true;
      const pair = this.#installed.get(entry.record.id);
      if (!pair) continue;
      const ext = codemodeEnabled ? pair.codemode : pair.fallback;
      const pending = entry.record.defaultEnabled
        && (entry.state === "idle" || entry.state === "connecting" || entry.state === "disconnected");
      if (ext.tools?.length || (ext.namespace !== undefined && pending)) {
        extensions.push(ext);
        for (const tool of ext.tools ?? []) {
          if (tool.deferred === true && (!tool.callers || tool.callers.includes("model"))) {
            needsToolSearch = true;
          }
          tools.push({
            tool,
            connectorId: entry.record.id,
            connectorName: entry.record.name,
            defaultEnabled: entry.record.defaultEnabled,
          });
        }
      }
    }

    if (hasResources) {
      extensions.push(this.resources);
      for (const tool of this.resources.tools ?? []) {
        tools.push({ tool, connectorId: "mcp-resources", connectorName: "MCP Resources", defaultEnabled: true });
      }
    }
    if (needsToolSearch) extensions.push(this.toolSearch);
    return { extensions, tools, needsAuth, needsToolSearch };
  }

  /** Renders the `mcp_servers` prompt section for one conversation's enabled connectors. */
  promptSection(enabledIds: readonly string[], codemodeEnabled: boolean): string | undefined {
    const wanted = new Set(enabledIds);
    const active = this.manager.entries().filter((entry) => wanted.has(entry.record.id));
    return renderMcpServersSection(active, codemodeEnabled);
  }
}
