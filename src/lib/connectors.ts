/**
 * Pure client helpers for HUI MCP connectors: Global → Group → Chat `+` precedence,
 * override diffing, auth-needed detection for the in-chat Sign-in card, and key/value parsing.
 */
import type { ConnectorState, ConnectorView } from "../api/connectors.ts";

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

/** Connectors currently enabled for the open chat that require OAuth sign-in. */
export function sessionConnectorsNeedingAuth(
  connectors: readonly ConnectorView[],
  options: {
    isBot?: boolean;
    groupOverrides?: Readonly<Record<string, boolean>>;
    sessionOverrides?: Readonly<Record<string, boolean>>;
  } = {},
): ConnectorView[] {
  return connectors.filter((connector) => {
    if (connector.state !== "needs-auth") return false;
    if (options.isBot) return true;
    return effectiveSessionConnectorEnabled(connector, options.groupOverrides, options.sessionOverrides);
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
