/**
 * Pure client helpers for HUI MCP connectors: Global → Group → Chat `+` precedence, override diffing, key/value
 * parsing, and the in-chat Sign-in card's rule — a connector's card is drawn only after the chat's latest call of
 * one of its tools failed for missing sign-in, never merely because the connector is signed out.
 */
import type { ConnectorState, ConnectorView } from "../api/connectors.ts";
import type { TranscriptItem } from "../api/sessions.ts";

/** Whether `connector` is enabled for a normal chat under `Global default → Group default → Chat +`. */
export function effectiveSessionConnectorEnabled(
  connector: Pick<ConnectorView, "id" | "defaultEnabled">,
  groupOverrides?: Readonly<Record<string, boolean>>,
  sessionOverrides?: Readonly<Record<string, boolean>>,
): boolean {
  let on = connector.defaultEnabled;
  if (groupOverrides && Object.hasOwn(groupOverrides, connector.id)) on = groupOverrides[connector.id]!;
  if (sessionOverrides && Object.hasOwn(sessionOverrides, connector.id)) on = sessionOverrides[connector.id]!;
  return on;
}

/** Inherited default for a chat before per-chat `+` overrides (`Global → Group`). */
export function inheritedConnectorEnabled(
  connector: Pick<ConnectorView, "id" | "defaultEnabled">,
  groupOverrides?: Readonly<Record<string, boolean>>,
): boolean {
  return groupOverrides && Object.hasOwn(groupOverrides, connector.id)
    ? groupOverrides[connector.id]!
    : connector.defaultEnabled;
}

/** Next group overrides map after toggling `connector` to `enabled` in a group's New session defaults.
 * Drops an override that matches the global default, so the group follows Settings again. */
export function nextGroupConnectorOverrides(
  connector: Pick<ConnectorView, "id" | "defaultEnabled">,
  enabled: boolean,
  currentOverrides?: Readonly<Record<string, boolean>>,
): Record<string, boolean> {
  const next: Record<string, boolean> = { ...(currentOverrides ?? {}) };
  if (enabled === connector.defaultEnabled) delete next[connector.id];
  else next[connector.id] = enabled;
  return next;
}

/** Next per-session overrides map after toggling `connector` to `enabled` in the composer `+` menu.
 * Drops redundant overrides that match the inherited Global → Group default. */
export function nextSessionConnectorOverrides(
  connector: Pick<ConnectorView, "id" | "defaultEnabled">,
  enabled: boolean,
  groupOverrides?: Readonly<Record<string, boolean>>,
  currentOverrides?: Readonly<Record<string, boolean>>,
): Record<string, boolean> {
  const next: Record<string, boolean> = { ...(currentOverrides ?? {}) };
  const inherited = inheritedConnectorEnabled(connector, groupOverrides);
  if (enabled === inherited) delete next[connector.id];
  else next[connector.id] = enabled;
  return next;
}

/** A finished tool row the sign-in rule reads: a transcript tool entry or a streamed `tool_end` event. */
export type ConnectorToolRow = {
  name: string;
  output?: string;
  details?: unknown;
  failed?: boolean;
  status?: "running" | "succeeded" | "failed";
};

/** The phrase `connectorAuthRequiredMessage` in `server/mcp/durable.ts` writes into a failed connector call's error;
 * the portable `connector-auth.fixture.json` keeps this matcher and that message in step. */
const AUTH_REQUIRED_PHRASE = "requires OAuth sign-in";
const CODEMODE_TOOL = "codemode";
const outcomeCache = new WeakMap<readonly TranscriptItem[], { connectors: readonly ConnectorView[]; ids: readonly string[] }>();

/** Mirrors `connectorToolName(connectorId, "")` in `server/mcp/store.ts`: `mcp__<id>__`, `-` as `_`, cut to 64. */
function toolNameBelongsToConnector(connectorId: string, toolName: string): boolean {
  const prefix = `mcp__${connectorId.replace(/-/gu, "_")}__`;
  return prefix.length > 64 ? toolName === prefix.slice(0, 64) : toolName.startsWith(prefix);
}

function connectorOfTool(connectors: readonly ConnectorView[], toolName: string): ConnectorView | undefined {
  for (const connector of connectors) {
    if (connector.tools.some((tool) => tool.fullName === toolName)) return connector;
  }
  return connectors.find((connector) => toolNameBelongsToConnector(connector.id, toolName));
}

function isAuthRequired(text: string | undefined): boolean {
  return typeof text === "string" && text.includes(AUTH_REQUIRED_PHRASE);
}

type ConnectorCallOutcome = { connectorId: string; auth: boolean };

/** Every finished call in `row`, direct or inside a codemode script, mapped to its connector and whether it failed
 * for missing sign-in. Running calls have no outcome yet and are left out. */
function toolRowOutcomes(connectors: readonly ConnectorView[], row: ConnectorToolRow): ConnectorCallOutcome[] {
  const outcomes: ConnectorCallOutcome[] = [];
  if (row.name === CODEMODE_TOOL) {
    const details = row.details && typeof row.details === "object" ? row.details as { calls?: unknown } : undefined;
    const calls = Array.isArray(details?.calls) ? details.calls : [];
    for (const raw of calls) {
      if (!raw || typeof raw !== "object") continue;
      const call = raw as { name?: unknown; status?: unknown; error?: unknown };
      if (typeof call.name !== "string" || call.status === "running") continue;
      const connector = connectorOfTool(connectors, call.name);
      if (!connector) continue;
      outcomes.push({
        connectorId: connector.id,
        auth: call.status === "error" && isAuthRequired(typeof call.error === "string" ? call.error : undefined),
      });
    }
    return outcomes;
  }
  if (row.status === "running") return outcomes;
  const connector = connectorOfTool(connectors, row.name);
  if (!connector) return outcomes;
  const failed = row.failed === true || row.status === "failed";
  outcomes.push({ connectorId: connector.id, auth: failed && isAuthRequired(row.output) });
  return outcomes;
}

/** Connector ids a finished tool row (or a codemode script's finished calls inside it) failed for missing sign-in. */
export function toolRowAuthFailureIds(connectors: readonly ConnectorView[], row: ConnectorToolRow): string[] {
  const ids = new Set<string>();
  for (const outcome of toolRowOutcomes(connectors, row)) if (outcome.auth) ids.add(outcome.connectorId);
  return [...ids];
}

/** Connector ids whose latest finished tool call in `transcript` failed for missing sign-in. */
export function connectorAuthFailureIds(
  connectors: readonly ConnectorView[],
  transcript: readonly TranscriptItem[],
): string[] {
  const cached = outcomeCache.get(transcript);
  if (cached?.connectors === connectors) return [...cached.ids];
  const latest = new Map<string, boolean>();
  for (const item of transcript) {
    if (item.kind !== "tool") continue;
    for (const outcome of toolRowOutcomes(connectors, item)) latest.set(outcome.connectorId, outcome.auth);
  }
  const ids = connectors.filter((connector) => latest.get(connector.id) === true).map((connector) => connector.id);
  outcomeCache.set(transcript, { connectors, ids });
  return [...ids];
}

/** A connector already signed in hides the card even though the chat still holds the failed call that drew it. */
function connectorSignedIn(connector: ConnectorView): boolean {
  return connector.state === "connected" || (connector.authenticated && connector.state !== "needs-auth");
}

/** Connectors whose sign-in card the open chat draws: its latest call of the connector's tools failed for missing
 * sign-in, the connector is enabled for this chat, and it is not signed in. A signed-out connector that the chat
 * never called draws nothing. */
export function connectorsNeedingSignIn(
  connectors: readonly ConnectorView[],
  transcript: readonly TranscriptItem[],
  options: {
    isBot?: boolean;
    groupOverrides?: Readonly<Record<string, boolean>>;
    sessionOverrides?: Readonly<Record<string, boolean>>;
  } = {},
): ConnectorView[] {
  const failed = new Set(connectorAuthFailureIds(connectors, transcript));
  if (!failed.size) return [];
  return connectors.filter((connector) => failed.has(connector.id)
    && !connectorSignedIn(connector)
    && (options.isBot === true || effectiveSessionConnectorEnabled(connector, options.groupOverrides, options.sessionOverrides)));
}

/** Whether the connector snapshot must be re-read to know if these failures still need sign-in: the failed call
 * itself turns the gateway's connector `needs-auth`, after the page last read the list. */
export function connectorsNeedRefresh(connectors: readonly ConnectorView[], ids: readonly string[]): boolean {
  return ids.some((id) => {
    const connector = connectors.find((candidate) => candidate.id === id);
    return connector !== undefined && connector.state !== "needs-auth";
  });
}

export function connectorStateLabel(state: ConnectorState): string {
  switch (state) {
    case "connected": return "Connected";
    case "connecting": return "Connecting…";
    case "needs-auth": return "Sign-in required";
    case "failed": return "Failed";
    case "disconnected": return "Disconnected";
    case "idle": return "Idle";
  }
}

export function connectorStateTone(state: ConnectorState): "ok" | "warn" | "danger" | "muted" {
  switch (state) {
    case "connected": return "ok";
    case "connecting":
    case "needs-auth": return "warn";
    case "failed": return "danger";
    case "disconnected":
    case "idle": return "muted";
  }
}

/** Parses `KEY=VALUE` or `Key: Value` lines into a string map, skipping blank lines. */
export function parseKeyValueLines(text: string, separator: ":" | "="): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    const index = line.indexOf(separator);
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    if (key) out[key] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

export function formatKeyValueLines(map: Readonly<Record<string, string>> | undefined, separator: ":" | "="): string {
  if (!map) return "";
  const joiner = separator === ":" ? ": " : "=";
  return Object.entries(map).map(([k, v]) => `${k}${joiner}${v}`).join("\n");
}
