/**
 * HUI-owned MCP connector storage (`~/.config/hui/connectors.json`) and private static secrets
 * (`~/.config/hui/connectors-secrets.json`, mode 0600). Owns input validation, secret masking,
 * async `${ENV}` / `!command` value resolution, tool-exposure glob matching, and the
 * Global → Group → Chat precedence helper.
 */
import { exec } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type {
  ConnectorExposure,
  ConnectorOAuthView,
  ConnectorSecretPatch,
  ConnectorToolExposure,
  ConnectorTransport,
} from "../api/connectors.ts";
import { CONNECTORS_FILE, CONNECTORS_SECRETS_FILE } from "../paths.ts";

const STORE_VERSION = 1;
const MAX_CONNECTORS = 100;
const MAX_NAME_CHARS = 80;
const MAX_DESCRIPTION_CHARS = 500;
const MAX_ARGS = 100;
const MAX_MAP_ENTRIES = 100;
const MAX_VALUE_CHARS = 16_384;
const COMMAND_TIMEOUT_MS = 10_000;
const DEFAULT_TIMEOUT_SECONDS = 60;
const MIN_TIMEOUT_SECONDS = 5;
const MAX_TIMEOUT_SECONDS = 600;
const CONNECTOR_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const RESERVED_IDS = new Set(["__proto__", "constructor", "prototype", "oauth"]);
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;
const EXPOSURES = new Set<ConnectorExposure>(["codemode", "deferred", "direct"]);
const TOOL_EXPOSURES = new Set<ConnectorToolExposure>(["codemode", "deferred", "direct", "hidden"]);
const CLIENT_REGISTRATIONS = new Set(["auto", "dcr", "cimd"]);

export class ConnectorInputError extends Error {
  override name = "ConnectorInputError";
}

export type ConnectorOAuthRecord = {
  clientId?: string;
  callbackPort?: number;
  callbackUrl?: string;
  scope?: string;
  clientName?: string;
  clientRegistration?: "auto" | "dcr" | "cimd";
  authServerMetadataUrl?: string;
};

export type ConnectorRecord = {
  id: string;
  name: string;
  description?: string;
  /** Optional preset brand/glyph key or emoji; absent auto-detects from URL/name/transport. */
  icon?: string;
  transport: ConnectorTransport;
  url?: string;
  headers?: Record<string, string>;
  oauth?: ConnectorOAuthRecord;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  defaultEnabled: boolean;
  exposure: ConnectorExposure;
  toolExposure: Record<string, ConnectorToolExposure>;
  timeout: number;
  createdAt: string;
  updatedAt: string;
};

export type ConnectorSecretRecord = {
  headers?: Record<string, string>;
  env?: Record<string, string>;
  oauthClientSecret?: string;
};

type ConnectorsFileData = { version: number; connectors: ConnectorRecord[] };
type SecretsFileData = { version: number; secrets: Record<string, ConnectorSecretRecord> };

export function slugifyConnectorId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^[^a-z0-9]+|[-_]+$/gu, "")
    .slice(0, 64);
  return slug && !RESERVED_IDS.has(slug) ? slug : "";
}

export function validateConnectorId(raw: unknown): string {
  if (typeof raw !== "string") throw new ConnectorInputError("Connector id must be text.");
  const id = raw.trim().toLowerCase();
  if (!CONNECTOR_ID.test(id) || RESERVED_IDS.has(id)) {
    throw new ConnectorInputError("Connector id must be 1–64 lowercase letters, digits, hyphens or underscores.");
  }
  return id;
}

export function isLoopbackUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

function validateServerUrl(raw: unknown, label = "Server URL"): string {
  if (typeof raw !== "string" || !raw.trim()) throw new ConnectorInputError(`${label} is required.`);
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new ConnectorInputError(`${label} must be a valid URL.`);
  }
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackUrl(parsed))) {
    throw new ConnectorInputError(`${label} must use https:// (or http:// on localhost / 127.0.0.1).`);
  }
  return parsed.toString();
}

function validateCallbackUrl(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw new ConnectorInputError("Callback URL must be a valid loopback http:// URL.");
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new ConnectorInputError("Callback URL must be a valid URL.");
  }
  if (parsed.protocol !== "http:" || !isLoopbackUrl(parsed)) {
    throw new ConnectorInputError("Callback URL must use http:// on localhost, 127.0.0.1 or [::1].");
  }
  return parsed.toString();
}

function validateStringMap(
  raw: unknown,
  label: string,
  keyPattern: RegExp,
): Record<string, string> | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConnectorInputError(`${label} must be a key/value object.`);
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_MAP_ENTRIES) throw new ConnectorInputError(`${label} may have at most ${MAX_MAP_ENTRIES} entries.`);
  const out: Record<string, string> = {};
  for (const [key, value] of entries) {
    const trimmedKey = key.trim();
    if (!trimmedKey || !keyPattern.test(trimmedKey) || RESERVED_IDS.has(trimmedKey)) {
      throw new ConnectorInputError(`Invalid ${label.toLowerCase()} key: ${key}`);
    }
    if (typeof value !== "string" || value.length > MAX_VALUE_CHARS || /[\r\n]/u.test(value)) {
      throw new ConnectorInputError(`Invalid value for ${label.toLowerCase()} "${trimmedKey}".`);
    }
    out[trimmedKey] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

function validateSecretPatchMap(
  raw: unknown,
  existing: Record<string, string> | undefined,
  label: string,
  keyPattern: RegExp,
): Record<string, string> | undefined {
  if (raw === undefined) return existing ? { ...existing } : undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConnectorInputError(`${label} must be an object.`);
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_MAP_ENTRIES) throw new ConnectorInputError(`${label} may have at most ${MAX_MAP_ENTRIES} entries.`);
  const out: Record<string, string> = {};
  for (const [key, patch] of entries) {
    const trimmedKey = key.trim();
    if (!trimmedKey || !keyPattern.test(trimmedKey) || RESERVED_IDS.has(trimmedKey)) {
      throw new ConnectorInputError(`Invalid ${label.toLowerCase()} key: ${key}`);
    }
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new ConnectorInputError(`Invalid secret patch for "${trimmedKey}".`);
    }
    const candidate = patch as Partial<ConnectorSecretPatch> & Record<string, unknown>;
    if ("keep" in candidate && candidate.keep === true) {
      if (existing && Object.hasOwn(existing, trimmedKey)) out[trimmedKey] = existing[trimmedKey]!;
      else throw new ConnectorInputError(`Cannot keep missing secret "${trimmedKey}".`);
    } else if (typeof candidate.value === "string") {
      if (!candidate.value || candidate.value.length > MAX_VALUE_CHARS || /[\r\n]/u.test(candidate.value)) {
        throw new ConnectorInputError(`Secret "${trimmedKey}" must be non-empty single-line text.`);
      }
      out[trimmedKey] = candidate.value;
    } else {
      throw new ConnectorInputError(`Secret "${trimmedKey}" must provide a value or keep: true.`);
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function validateToolExposure(raw: unknown): Record<string, ConnectorToolExposure> {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConnectorInputError("toolExposure must be an object.");
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 500) throw new ConnectorInputError("At most 500 tool exposure overrides are allowed.");
  const out: Record<string, ConnectorToolExposure> = {};
  for (const [pattern, mode] of entries) {
    const key = pattern.trim();
    if (!key || key.length > 120 || RESERVED_IDS.has(key)) throw new ConnectorInputError(`Invalid tool pattern: ${pattern}`);
    if (typeof mode !== "string" || !TOOL_EXPOSURES.has(mode as ConnectorToolExposure)) {
      throw new ConnectorInputError(`Invalid tool exposure for "${key}".`);
    }
    out[key] = mode as ConnectorToolExposure;
  }
  return out;
}

function validateOAuth(
  raw: unknown,
  existing: ConnectorOAuthRecord | undefined,
  existingSecret: string | undefined,
): { oauth?: ConnectorOAuthRecord; clientSecret?: string } {
  if (raw === undefined) return { oauth: existing, clientSecret: existingSecret };
  if (raw === null) return { oauth: undefined, clientSecret: undefined };
  if (typeof raw !== "object" || Array.isArray(raw)) throw new ConnectorInputError("oauth must be an object or null.");
  const input = raw as Record<string, unknown>;
  const oauth: ConnectorOAuthRecord = {};
  if (input["clientId"] !== undefined) {
    if (typeof input["clientId"] !== "string" || input["clientId"].trim().length > 256) {
      throw new ConnectorInputError("OAuth clientId must be 1–256 characters.");
    }
    if (input["clientId"].trim()) oauth.clientId = input["clientId"].trim();
  }
  if (input["callbackPort"] !== undefined) {
    const port = input["callbackPort"];
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new ConnectorInputError("OAuth callbackPort must be an integer between 1 and 65535.");
    }
    oauth.callbackPort = port;
  }
  if (input["callbackUrl"] !== undefined && input["callbackUrl"] !== "") {
    oauth.callbackUrl = validateCallbackUrl(input["callbackUrl"]);
  }
  if (input["scope"] !== undefined) {
    if (typeof input["scope"] !== "string" || input["scope"].length > 500 || /[\r\n]/u.test(input["scope"])) {
      throw new ConnectorInputError("OAuth scope must be single-line text up to 500 characters.");
    }
    if (input["scope"].trim()) oauth.scope = input["scope"].trim();
  }
  if (input["clientName"] !== undefined) {
    if (typeof input["clientName"] !== "string" || input["clientName"].trim().length > 100) {
      throw new ConnectorInputError("OAuth clientName must be up to 100 characters.");
    }
    if (input["clientName"].trim()) oauth.clientName = input["clientName"].trim();
  }
  if (input["clientRegistration"] !== undefined) {
    if (typeof input["clientRegistration"] !== "string" || !CLIENT_REGISTRATIONS.has(input["clientRegistration"])) {
      throw new ConnectorInputError("OAuth clientRegistration must be auto, dcr or cimd.");
    }
    oauth.clientRegistration = input["clientRegistration"] as "auto" | "dcr" | "cimd";
  }
  if (input["authServerMetadataUrl"] !== undefined && input["authServerMetadataUrl"] !== "") {
    oauth.authServerMetadataUrl = validateServerUrl(input["authServerMetadataUrl"], "OAuth metadata URL");
  }
  let clientSecret: string | undefined;
  if ("clientSecret" in input) {
    const patch = input["clientSecret"];
    if (patch === undefined || patch === null) {
      clientSecret = undefined;
    } else if (typeof patch === "object" && !Array.isArray(patch)) {
      const p = patch as Record<string, unknown>;
      if (p["keep"] === true) {
        if (!existingSecret) throw new ConnectorInputError("No stored OAuth clientSecret to keep.");
        clientSecret = existingSecret;
      } else if (typeof p["value"] === "string" && p["value"] && p["value"].length <= MAX_VALUE_CHARS && !/[\r\n]/u.test(p["value"])) {
        clientSecret = p["value"];
      } else {
        throw new ConnectorInputError("OAuth clientSecret must provide a value or keep: true.");
      }
    } else {
      throw new ConnectorInputError("Invalid OAuth clientSecret patch.");
    }
  } else {
    clientSecret = existingSecret;
  }
  return {
    oauth: Object.keys(oauth).length || clientSecret ? oauth : undefined,
    clientSecret,
  };
}

/** Matches a tool name against a connector's `toolExposure` rules (exact match wins, else first `*` glob, else server exposure). */
export function matchToolExposure(
  connector: Pick<ConnectorRecord, "exposure" | "toolExposure">,
  toolName: string,
): ConnectorToolExposure {
  if (Object.hasOwn(connector.toolExposure, toolName)) return connector.toolExposure[toolName]!;
  for (const [pattern, mode] of Object.entries(connector.toolExposure)) {
    if (!pattern.includes("*")) continue;
    const regex = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/gu, "\\$&").replace(/\*/gu, ".*")}$`, "u");
    if (regex.test(toolName)) return mode;
  }
  return connector.exposure;
}

/** Tool namespace matching PI's convention (`mcp__<id>` with `-` replaced by `_`). */
export function connectorNamespace(id: string): string {
  return `mcp__${id.replace(/-/gu, "_")}`;
}

/** Full Durable tool name (`mcp__<id>__<tool>`), bounded to providers' 64-char `[A-Za-z0-9_-]` limit. */
export function connectorToolName(connectorId: string, toolName: string): string {
  const raw = `${connectorNamespace(connectorId)}__${toolName}`.replace(/[^A-Za-z0-9_-]/gu, "_");
  return raw.slice(0, 64);
}

/** Resolves a value that may be a `!command` or contain `${ENV_VAR}` references, asynchronously so the event loop never blocks. */
export async function resolveConnectorValue(
  value: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  if (value.startsWith("!")) {
    const command = value.slice(1).trim();
    if (!command) return "";
    return await new Promise<string>((resolve, reject) => {
      exec(command, { env, timeout: COMMAND_TIMEOUT_MS, maxBuffer: 1024 * 1024, encoding: "utf8" }, (error, stdout) => {
        if (error) reject(new Error(`Secret command failed: ${error.message}`));
        else resolve(stdout.replace(/[\r\n]+$/u, ""));
      });
    });
  }
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/gu, (_match, name: string) => env[name] ?? "");
}

/** Resolves a connector's effective headers (non-secret references + literal secrets, secrets win on same key). */
export async function resolveConnectorHeaders(
  connector: ConnectorRecord,
  secrets: ConnectorSecretRecord | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(connector.headers ?? {})) {
    out[key] = await resolveConnectorValue(value, env);
  }
  for (const [key, value] of Object.entries(secrets?.headers ?? {})) {
    out[key] = value;
  }
  return out;
}

/** Resolves a connector's effective stdio environment (non-secret references + literal secrets). */
export async function resolveConnectorEnv(
  connector: ConnectorRecord,
  secrets: ConnectorSecretRecord | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(connector.env ?? {})) {
    out[key] = await resolveConnectorValue(value, baseEnv);
  }
  for (const [key, value] of Object.entries(secrets?.env ?? {})) {
    out[key] = value;
  }
  return out;
}

/**
 * Normal-chat precedence: Global `defaultEnabled` → Sidebar Group overrides → Per-chat `+` overrides.
 * Returns the ordered IDs of enabled connectors.
 */
export function resolveEffectiveConnectorIds(
  connectors: readonly Pick<ConnectorRecord, "id" | "defaultEnabled">[],
  groupOverrides?: Readonly<Record<string, boolean>>,
  sessionOverrides?: Readonly<Record<string, boolean>>,
): string[] {
  const enabled: string[] = [];
  for (const connector of connectors) {
    let on = connector.defaultEnabled;
    if (groupOverrides && Object.hasOwn(groupOverrides, connector.id)) on = groupOverrides[connector.id]!;
    if (sessionOverrides && Object.hasOwn(sessionOverrides, connector.id)) on = sessionOverrides[connector.id]!;
    if (on) enabled.push(connector.id);
  }
  return enabled;
}

export function oauthViewOf(record: ConnectorRecord, secrets: ConnectorSecretRecord | undefined): ConnectorOAuthView | undefined {
  if (!record.oauth && !secrets?.oauthClientSecret) return undefined;
  return {
    ...(record.oauth?.clientId ? { clientId: record.oauth.clientId } : {}),
    hasClientSecret: Boolean(secrets?.oauthClientSecret),
    ...(record.oauth?.callbackPort !== undefined ? { callbackPort: record.oauth.callbackPort } : {}),
    ...(record.oauth?.callbackUrl ? { callbackUrl: record.oauth.callbackUrl } : {}),
    ...(record.oauth?.scope ? { scope: record.oauth.scope } : {}),
    ...(record.oauth?.clientName ? { clientName: record.oauth.clientName } : {}),
    ...(record.oauth?.clientRegistration ? { clientRegistration: record.oauth.clientRegistration } : {}),
    ...(record.oauth?.authServerMetadataUrl ? { authServerMetadataUrl: record.oauth.authServerMetadataUrl } : {}),
  };
}

async function writeAtomicJson(path: string, data: unknown, mode: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, { mode });
  await chmod(temp, mode).catch(() => {});
  try {
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

export type ConnectorSeed = {
  id: string;
  name: string;
  description: string;
  icon: string;
  url: string;
  defaultEnabled?: boolean;
  exposure?: ConnectorExposure;
};

/** The current official Atlassian remote MCP endpoint; v1 and its OAuth credentials do not carry over to v2. */
export const ATLASSIAN_MCP_V2_URL = "https://mcp.atlassian.com/v2/mcp";
/** Timestamp carried by records materialized from the built-in seeds, so migrations can tell an untouched seed. */
export const SEEDED_CONNECTOR_TIMESTAMP = "2026-12-14T00:00:00.000Z";

/** Preconfigured official public Streamable HTTP MCP connectors seeded when `~/.config/hui/connectors.json` does not exist yet. */
export const DEFAULT_CONNECTOR_SEEDS: readonly ConnectorSeed[] = [
  {
    id: "github",
    name: "GitHub",
    description: "Repositories, pull requests, issues and code search",
    icon: "github",
    url: "https://api.githubcopilot.com/mcp/",
  },
  {
    id: "atlassian",
    name: "Atlassian",
    description: "Jira work items and Confluence pages",
    icon: "atlassian",
    url: ATLASSIAN_MCP_V2_URL,
    defaultEnabled: true,
  },
  {
    id: "datadog",
    name: "Datadog",
    description: "Logs, metrics, monitors, traces and incidents",
    icon: "datadog",
    url: "https://mcp.datadoghq.com/api/unstable/mcp-server/mcp",
  },
  {
    id: "figma",
    name: "Figma",
    description: "Design files, components and Dev Mode context",
    icon: "figma",
    url: "https://mcp.figma.com/mcp",
  },
];

export class ConnectorStore {
  readonly file: string;
  readonly secretsFile: string;
  readonly #defaults: readonly ConnectorSeed[];
  #writes: Promise<unknown> = Promise.resolve();

  constructor(
    file = CONNECTORS_FILE,
    secretsFile = CONNECTORS_SECRETS_FILE,
    defaults: readonly ConnectorSeed[] = [],
  ) {
    this.file = file;
    this.secretsFile = secretsFile;
    this.#defaults = defaults;
  }

  #serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#writes.then(fn);
    this.#writes = next.catch(() => {});
    return next;
  }

  async readAll(): Promise<{ connectors: ConnectorRecord[]; secrets: Record<string, ConnectorSecretRecord> }> {
    const [connectors, secrets] = await Promise.all([this.#readConnectors(), this.#readSecrets()]);
    return { connectors, secrets };
  }

  async list(): Promise<ConnectorRecord[]> {
    return this.#readConnectors();
  }

  async get(id: string): Promise<{ connector: ConnectorRecord; secrets?: ConnectorSecretRecord } | undefined> {
    const { connectors, secrets } = await this.readAll();
    const connector = connectors.find((item) => item.id === id);
    return connector ? { connector, secrets: secrets[id] } : undefined;
  }

  async create(raw: Record<string, unknown>): Promise<{ connector: ConnectorRecord; secrets?: ConnectorSecretRecord }> {
    return this.#serialize(async () => {
      const { connectors, secrets } = await this.readAll();
      if (connectors.length >= MAX_CONNECTORS) {
        throw new ConnectorInputError(`At most ${MAX_CONNECTORS} connectors are supported.`);
      }
      const name = this.#validateName(raw["name"]);
      const id = raw["id"] !== undefined && raw["id"] !== "" ? validateConnectorId(raw["id"]) : this.#uniqueId(name, connectors);
      if (connectors.some((item) => item.id === id)) {
        throw new ConnectorInputError(`A connector with id "${id}" already exists.`);
      }
      const now = new Date().toISOString();
      const { record, secret } = this.#buildRecord(id, raw, undefined, undefined, now);
      const nextConnectors = [...connectors, record];
      const nextSecrets = { ...secrets };
      if (secret) nextSecrets[id] = secret;
      await this.#writeBoth(nextConnectors, nextSecrets);
      return { connector: record, secrets: secret };
    });
  }

  async update(id: string, raw: Record<string, unknown>): Promise<{ connector: ConnectorRecord; secrets?: ConnectorSecretRecord; previous: ConnectorRecord }> {
    return this.#serialize(async () => {
      const { connectors, secrets } = await this.readAll();
      const index = connectors.findIndex((item) => item.id === id);
      if (index === -1) throw new ConnectorInputError(`Unknown connector: ${id}`);
      const previous = connectors[index]!;
      const now = new Date().toISOString();
      const merged: Record<string, unknown> = {
        name: raw["name"] ?? previous.name,
        description: "description" in raw ? raw["description"] : previous.description,
        icon: "icon" in raw ? raw["icon"] : previous.icon,
        transport: raw["transport"] ?? previous.transport,
        url: "url" in raw ? raw["url"] : previous.url,
        headers: "headers" in raw ? raw["headers"] : previous.headers,
        secretHeaders: "secretHeaders" in raw ? raw["secretHeaders"] : undefined,
        oauth: "oauth" in raw ? raw["oauth"] : undefined,
        command: "command" in raw ? raw["command"] : previous.command,
        args: "args" in raw ? raw["args"] : previous.args,
        cwd: "cwd" in raw ? raw["cwd"] : previous.cwd,
        env: "env" in raw ? raw["env"] : previous.env,
        secretEnv: "secretEnv" in raw ? raw["secretEnv"] : undefined,
        defaultEnabled: "defaultEnabled" in raw ? raw["defaultEnabled"] : previous.defaultEnabled,
        exposure: "exposure" in raw ? raw["exposure"] : previous.exposure,
        toolExposure: "toolExposure" in raw ? raw["toolExposure"] : previous.toolExposure,
        timeout: "timeout" in raw ? raw["timeout"] : previous.timeout,
      };
      const { record, secret } = this.#buildRecord(id, merged, previous, secrets[id], now);
      const nextConnectors = connectors.map((item, i) => (i === index ? record : item));
      const nextSecrets = { ...secrets };
      if (secret) nextSecrets[id] = secret;
      else delete nextSecrets[id];
      await this.#writeBoth(nextConnectors, nextSecrets);
      return { connector: record, secrets: secret, previous };
    });
  }

  async remove(id: string): Promise<ConnectorRecord | undefined> {
    return this.#serialize(async () => {
      const { connectors, secrets } = await this.readAll();
      const existing = connectors.find((item) => item.id === id);
      if (!existing) return undefined;
      const nextConnectors = connectors.filter((item) => item.id !== id);
      const nextSecrets = { ...secrets };
      delete nextSecrets[id];
      await this.#writeBoth(nextConnectors, nextSecrets);
      return existing;
    });
  }

  #uniqueId(name: string, existing: readonly ConnectorRecord[]): string {
    const base = slugifyConnectorId(name) || "connector";
    const taken = new Set(existing.map((item) => item.id));
    if (!taken.has(base)) return base;
    for (let suffix = 2; suffix < 1000; suffix += 1) {
      const candidate = `${base.slice(0, 60)}-${suffix}`;
      if (!taken.has(candidate)) return candidate;
    }
    return `connector-${randomUUID().slice(0, 8)}`;
  }

  #validateName(raw: unknown): string {
    if (typeof raw !== "string") throw new ConnectorInputError("Connector name is required.");
    const name = raw.trim();
    if (!name || name.length > MAX_NAME_CHARS || /[\r\n]/u.test(name)) {
      throw new ConnectorInputError(`Connector name must be 1–${MAX_NAME_CHARS} single-line characters.`);
    }
    return name;
  }

  #buildRecord(
    id: string,
    raw: Record<string, unknown>,
    previous: ConnectorRecord | undefined,
    previousSecret: ConnectorSecretRecord | undefined,
    now: string,
  ): { record: ConnectorRecord; secret?: ConnectorSecretRecord } {
    const name = this.#validateName(raw["name"]);
    let description: string | undefined;
    if (raw["description"] !== undefined && raw["description"] !== null) {
      if (typeof raw["description"] !== "string" || raw["description"].trim().length > MAX_DESCRIPTION_CHARS) {
        throw new ConnectorInputError(`Description must be at most ${MAX_DESCRIPTION_CHARS} characters.`);
      }
      const trimmed = raw["description"].trim();
      if (trimmed) description = trimmed;
    }
    let icon: string | undefined;
    if (raw["icon"] !== undefined && raw["icon"] !== null) {
      if (typeof raw["icon"] !== "string" || [...raw["icon"].trim()].length > 24 || /[\r\n]/u.test(raw["icon"])) {
        throw new ConnectorInputError("Icon must be a short icon key or emoji.");
      }
      const trimmedIcon = raw["icon"].trim();
      if (trimmedIcon) icon = trimmedIcon;
    }
    const transport = raw["transport"];
    if (transport !== "http" && transport !== "stdio") {
      throw new ConnectorInputError('Transport must be "http" or "stdio".');
    }
    const defaultEnabled = raw["defaultEnabled"] === undefined ? true : Boolean(raw["defaultEnabled"]);
    const exposureRaw = raw["exposure"] ?? "codemode";
    if (typeof exposureRaw !== "string" || !EXPOSURES.has(exposureRaw as ConnectorExposure)) {
      throw new ConnectorInputError('Exposure must be "codemode", "deferred" or "direct".');
    }
    const exposure = exposureRaw as ConnectorExposure;
    const toolExposure = validateToolExposure(raw["toolExposure"]);
    const timeoutRaw = raw["timeout"] ?? DEFAULT_TIMEOUT_SECONDS;
    if (typeof timeoutRaw !== "number" || !Number.isFinite(timeoutRaw) || timeoutRaw < MIN_TIMEOUT_SECONDS || timeoutRaw > MAX_TIMEOUT_SECONDS) {
      throw new ConnectorInputError(`Timeout must be between ${MIN_TIMEOUT_SECONDS} and ${MAX_TIMEOUT_SECONDS} seconds.`);
    }
    const timeout = Math.round(timeoutRaw);

    const record: ConnectorRecord = {
      id,
      name,
      ...(description ? { description } : {}),
      ...(icon ? { icon } : {}),
      transport,
      defaultEnabled,
      exposure,
      toolExposure,
      timeout,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    };
    const secret: ConnectorSecretRecord = {};

    if (transport === "http") {
      record.url = validateServerUrl(raw["url"]);
      const headers = validateStringMap(raw["headers"], "Headers", HEADER_NAME);
      if (headers) record.headers = headers;
      const secretHeaders = validateSecretPatchMap(
        raw["secretHeaders"],
        previous?.transport === "http" ? previousSecret?.headers : undefined,
        "Secret headers",
        HEADER_NAME,
      );
      if (secretHeaders) secret.headers = secretHeaders;
      const oauthResult = validateOAuth(
        raw["oauth"],
        previous?.transport === "http" ? previous.oauth : undefined,
        previous?.transport === "http" ? previousSecret?.oauthClientSecret : undefined,
      );
      if (oauthResult.oauth) record.oauth = oauthResult.oauth;
      if (oauthResult.clientSecret) secret.oauthClientSecret = oauthResult.clientSecret;
    } else {
      if (typeof raw["command"] !== "string" || !raw["command"].trim() || /[\r\n]/u.test(raw["command"])) {
        throw new ConnectorInputError("Command is required for stdio connectors.");
      }
      record.command = raw["command"].trim();
      if (raw["args"] !== undefined) {
        if (!Array.isArray(raw["args"]) || raw["args"].length > MAX_ARGS || !raw["args"].every((arg) => typeof arg === "string" && arg.length <= MAX_VALUE_CHARS)) {
          throw new ConnectorInputError(`Args must be an array of at most ${MAX_ARGS} strings.`);
        }
        if (raw["args"].length) record.args = [...raw["args"]];
      }
      if (raw["cwd"] !== undefined && raw["cwd"] !== null && raw["cwd"] !== "") {
        if (typeof raw["cwd"] !== "string" || /[\r\n]/u.test(raw["cwd"])) {
          throw new ConnectorInputError("Working directory must be a single-line path.");
        }
        record.cwd = raw["cwd"].trim();
      }
      const env = validateStringMap(raw["env"], "Environment", ENV_NAME);
      if (env) record.env = env;
      const secretEnv = validateSecretPatchMap(
        raw["secretEnv"],
        previous?.transport === "stdio" ? previousSecret?.env : undefined,
        "Secret environment",
        ENV_NAME,
      );
      if (secretEnv) secret.env = secretEnv;
    }

    const hasSecret = Boolean(secret.headers || secret.env || secret.oauthClientSecret);
    return { record, ...(hasSecret ? { secret } : {}) };
  }

  async #readConnectors(): Promise<ConnectorRecord[]> {
    try {
      const text = await readFile(this.file, "utf8");
      const parsed = JSON.parse(text) as Partial<ConnectorsFileData>;
      if (!parsed || !Array.isArray(parsed.connectors)) return [];
      return parsed.connectors.filter((item): item is ConnectorRecord => (
        Boolean(item) && typeof item === "object" && typeof item.id === "string" && typeof item.name === "string"
        && (item.transport === "http" || item.transport === "stdio")
      ));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return this.#defaults.map((seed) => ({
          id: seed.id,
          name: seed.name,
          description: seed.description,
          icon: seed.icon,
          transport: "http" as const,
          url: seed.url,
          defaultEnabled: seed.defaultEnabled ?? false,
          exposure: seed.exposure ?? "codemode",
          toolExposure: {},
          timeout: DEFAULT_TIMEOUT_SECONDS,
          createdAt: SEEDED_CONNECTOR_TIMESTAMP,
          updatedAt: SEEDED_CONNECTOR_TIMESTAMP,
        }));
      }
      throw error;
    }
  }

  async #readSecrets(): Promise<Record<string, ConnectorSecretRecord>> {
    try {
      const text = await readFile(this.secretsFile, "utf8");
      const parsed = JSON.parse(text) as Partial<SecretsFileData>;
      if (!parsed || !parsed.secrets || typeof parsed.secrets !== "object" || Array.isArray(parsed.secrets)) return {};
      return parsed.secrets;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
  }

  async #writeBoth(connectors: ConnectorRecord[], secrets: Record<string, ConnectorSecretRecord>): Promise<void> {
    await writeAtomicJson(this.secretsFile, { version: STORE_VERSION, secrets } satisfies SecretsFileData, 0o600);
    await writeAtomicJson(this.file, { version: STORE_VERSION, connectors } satisfies ConnectorsFileData, 0o600);
  }
}
