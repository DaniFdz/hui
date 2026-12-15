/**
 * `hui doctor`: connectors saved on Atlassian MCP v1, and OAuth state cached for a v1 URL. Atlassian's v2 server
 * (`https://mcp.atlassian.com/v2/mcp`) is a separate OAuth resource whose credentials do not carry over, so `--fix`
 * moves legacy URLs to v2, turns on the untouched seeded Atlassian connector's new default, discards stale v1 OAuth
 * state, and leaves signing in again to the operator on the Connectors page.
 */
import { CONNECTORS_AUTH_FILE, CONNECTORS_FILE, CONNECTORS_SECRETS_FILE } from "../server/paths.ts";
import { ConnectorAuthStore } from "../server/mcp/oauth.ts";
import {
  ATLASSIAN_MCP_V2_URL,
  ConnectorStore,
  SEEDED_CONNECTOR_TIMESTAMP,
  type ConnectorRecord,
} from "../server/mcp/store.ts";
import type { DoctorCheck, DoctorItem, DoctorResult } from "./doctor-types.ts";

const ID = "connectors";
const TITLE = "MCP connectors";

const NOTES = [
  "Atlassian MCP v2 is a separate OAuth resource: cached v1 clients and tokens do not carry over. After --fix, sign in to Atlassian again on the Connectors page.",
];

/** The v1 endpoints Atlassian's upgrade guide replaces with v2; bearer/basic-token v1 setups are still reported here. */
export function atlassianMcpV1Url(url: string | undefined): string | undefined {
  if (!url) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "mcp.atlassian.com") return undefined;
  const path = parsed.pathname.replace(/\/+$/u, "");
  return path === "/v1/mcp" || path === "/v1/mcp/authv2" ? url : undefined;
}

/** The same endpoint on v2, keeping query parameters such as `?tools=all`. */
export function atlassianMcpV2Url(url: string): string {
  const parsed = new URL(url);
  parsed.pathname = "/v2/mcp";
  parsed.hash = "";
  return parsed.toString();
}

function untouchedSeededAtlassian(connector: ConnectorRecord): boolean {
  return connector.id === "atlassian"
    && connector.createdAt === SEEDED_CONNECTOR_TIMESTAMP
    && connector.updatedAt === SEEDED_CONNECTOR_TIMESTAMP;
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

type LegacyConnector = { connector: ConnectorRecord; enableDefault: boolean };
type AuthEntry = { connectorId: string; serverUrl: string };
type Blocked = { id: string; label: string; detail: string };
type Scan = { connectors: LegacyConnector[]; oauth: AuthEntry[]; blocked: Blocked[] };

export type ConnectorsCheckOptions = {
  file?: string;
  secretsFile?: string;
  authFile?: string;
};

async function scan(options: ConnectorsCheckOptions): Promise<Scan> {
  const file = options.file ?? CONNECTORS_FILE;
  const secretsFile = options.secretsFile ?? CONNECTORS_SECRETS_FILE;
  const authFile = options.authFile ?? CONNECTORS_AUTH_FILE;
  const connectors: LegacyConnector[] = [];
  const oauth: AuthEntry[] = [];
  const blocked: Blocked[] = [];

  try {
    const records = await new ConnectorStore(file, secretsFile).list();
    for (const connector of records) {
      if (!atlassianMcpV1Url(connector.url)) continue;
      connectors.push({
        connector,
        enableDefault: untouchedSeededAtlassian(connector) && !connector.defaultEnabled,
      });
    }
  } catch (error) {
    blocked.push({ id: "connectors.json", label: "connectors.json", detail: message(error) });
  }

  try {
    for (const entry of await new ConnectorAuthStore(authFile).entries()) {
      if (atlassianMcpV1Url(entry.serverUrl)) oauth.push(entry);
    }
  } catch (error) {
    blocked.push({ id: "connectors-auth.json", label: "connectors-auth.json", detail: message(error) });
  }

  return { connectors, oauth, blocked };
}

function summaryOf(scan: Scan): string {
  const parts: string[] = [];
  if (scan.connectors.length) {
    parts.push(`${plural(scan.connectors.length, "connector")} still ${scan.connectors.length === 1 ? "uses" : "use"} Atlassian MCP v1`);
  }
  if (scan.oauth.length) parts.push(`${plural(scan.oauth.length, "cached v1 OAuth state")} left behind`);
  for (const item of scan.blocked) parts.push(`${item.label} could not be read`);
  return parts.length ? parts.join("; ") : "no connector is left on Atlassian MCP v1";
}

function resultOf(scan: Scan): DoctorResult {
  const items: DoctorItem[] = [
    ...scan.connectors.map(({ connector, enableDefault }): DoctorItem => ({
      id: `connector:${connector.id}`,
      label: connector.name,
      status: "issue",
      detail: enableDefault
        ? `uses Atlassian MCP v1 (${connector.url}) and is still HUI's untouched off-by-default seed; v2 is ${ATLASSIAN_MCP_V2_URL} and enabled by default`
        : `uses Atlassian MCP v1 (${connector.url}); v2 is ${ATLASSIAN_MCP_V2_URL}`,
    })),
    ...scan.oauth.map((entry): DoctorItem => ({
      id: `oauth:${entry.connectorId}:${entry.serverUrl}`,
      label: `${entry.connectorId} OAuth state`,
      status: "issue",
      detail: `cached v1 credentials for ${entry.serverUrl}; v2 requires a fresh sign-in`,
    })),
    ...scan.blocked.map((item): DoctorItem => ({
      id: item.id,
      label: item.label,
      status: "blocked",
      detail: item.detail,
    })),
  ];
  const hasWork = scan.connectors.length > 0 || scan.oauth.length > 0;
  return {
    id: ID,
    title: TITLE,
    status: items.length ? "issue" : "ok",
    summary: summaryOf(scan),
    items,
    notes: hasWork ? [...NOTES] : [],
  };
}

function fixedSummary(moved: number, enabled: number, removed: number): string {
  const parts: string[] = [];
  if (moved) {
    const enabledNote = enabled === 0 ? ""
      : enabled === moved ? " (enabled by default)" : ` (${enabled} enabled by default)`;
    parts.push(`moved ${plural(moved, "connector")} to Atlassian MCP v2${enabledNote}`);
  }
  if (removed) parts.push(`removed ${plural(removed, "cached v1 OAuth state")}`);
  return `${parts.join("; ")}; sign in again on the Connectors page`;
}

export function createConnectorsCheck(options: ConnectorsCheckOptions = {}): DoctorCheck {
  const check: DoctorCheck = {
    id: ID,
    title: TITLE,
    async inspect() {
      return resultOf(await scan(options));
    },
    async fix() {
      const before = await scan(options);
      const store = new ConnectorStore(options.file ?? CONNECTORS_FILE, options.secretsFile ?? CONNECTORS_SECRETS_FILE);
      const auth = new ConnectorAuthStore(options.authFile ?? CONNECTORS_AUTH_FILE);
      const items: DoctorItem[] = [];
      let moved = 0;
      let enabled = 0;

      for (const { connector, enableDefault } of before.connectors) {
        const itemId = `connector:${connector.id}`;
        try {
          await store.update(connector.id, {
            url: atlassianMcpV2Url(connector.url!),
            ...(enableDefault ? { defaultEnabled: true } : {}),
          });
          moved += 1;
          if (enableDefault) enabled += 1;
          items.push({
            id: itemId,
            label: connector.name,
            status: "fixed",
            detail: `moved to ${ATLASSIAN_MCP_V2_URL}${enableDefault ? " and enabled by default" : ""}; sign in again on the Connectors page`,
          });
        } catch (error) {
          items.push({ id: itemId, label: connector.name, status: "failed", detail: message(error) });
        }
      }

      let removed = 0;
      for (const entry of before.oauth) {
        const itemId = `oauth:${entry.connectorId}:${entry.serverUrl}`;
        try {
          await auth.remove(entry.connectorId, entry.serverUrl);
          removed += 1;
          items.push({
            id: itemId,
            label: `${entry.connectorId} OAuth state`,
            status: "fixed",
            detail: "removed cached v1 credentials; sign in again for v2",
          });
        } catch (error) {
          items.push({ id: itemId, label: `${entry.connectorId} OAuth state`, status: "failed", detail: message(error) });
        }
      }

      const after = await scan(options);
      for (const item of after.blocked) {
        if (!items.some((existing) => existing.id === item.id)) {
          items.push({ id: item.id, label: item.label, status: "blocked", detail: item.detail });
        }
      }
      const remaining = after.connectors.length + after.oauth.length + after.blocked.length;
      const hasNotes = moved > 0 || removed > 0;
      return {
        id: ID,
        title: TITLE,
        status: remaining === 0 ? "fixed" : "issue",
        summary: remaining === 0 ? fixedSummary(moved, enabled, removed) : summaryOf(after),
        items,
        notes: hasNotes ? [...NOTES] : [],
      };
    },
  };
  return check;
}

export const connectorsCheck = createConnectorsCheck();
