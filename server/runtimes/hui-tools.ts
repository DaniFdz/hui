/**
 * HUI-owned tool definitions, gathered from their extension modules. The same definitions power SDK
 * registration, CLI extensions and the catalog. Only HUI-owned code runs here; configured third-party extensions
 * never do.
 */
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import agentToolsExtension from "./agent-tools-extension.mjs";
import browserToolExtension from "./browser-tool-extension.mjs";
import screenToolExtension from "./screen-tool-extension.mjs";
import showWidgetExtension from "./show-widget-extension.mjs";
import webSearchToolExtension from "./web-search-tool-extension.mjs";

/** `browser` and `screen` are omitted when Settings → Tools turns that tool off; HUI's web tools are always offered. */
export function huiToolDefinitions(options: { browser?: boolean; screen?: boolean } = {}): ToolDefinition[] {
  const tools: ToolDefinition[] = [];
  const registry = { registerTool: (tool: ToolDefinition) => { tools.push(tool); } };
  agentToolsExtension(registry);
  webSearchToolExtension(registry);
  showWidgetExtension(registry);
  if (options.browser !== false) browserToolExtension(registry);
  if (options.screen !== false) screenToolExtension(registry);
  return tools;
}
