/**
 * Shared MCP connector pool for a `DurableHost` (gateway or remote worker). Owns live `@earendil-works/pi-mcp`
 * client connections, lazy stdio/HTTP bring-up, cached tool catalogs, exponential failure backoff, OAuth 2.1
 * sign-in orchestration, and `notifications/tools/list_changed` refreshes.
 */
import { randomUUID } from "node:crypto";
import {
  McpAuthRequiredError,
  McpClient,
  StdioTransport,
  StreamableHttpTransport,
  type AuthProvider,
  type CallToolResult,
  type McpRequestOptions,
  type McpTransport,
  type ReadResourceResult,
  type Resource,
  type ResourceTemplate,
  type Tool as McpTool,
} from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError, type OAuthChallenge } from "@earendil-works/pi-mcp/oauth";
import type { ConnectorLogin, ConnectorsSnapshot, ConnectorState, ConnectorToolView, ConnectorView } from "../api/connectors.ts";
import { GitHubCli } from "../integrations/github.ts";
import { CONNECTORS_AUTH_FILE, CONNECTORS_FILE, CONNECTORS_SECRETS_FILE } from "../paths.ts";
import {
  GitHubCliAuthRequiredError,
  createGitHubCliAuthProvider,
  readGitHubCliToken,
  usesGitHubCliAuth,
  type GitHubCliTokenResult,
} from "./github-auth.ts";
import { ConnectorAuthStore, ConnectorOAuthService } from "./oauth.ts";
import {
  ConnectorInputError,
  ConnectorStore,
  DEFAULT_CONNECTOR_SEEDS,
  connectorToolName,
  matchToolExposure,
  oauthViewOf,
  resolveConnectorEnv,
  resolveConnectorHeaders,
  type ConnectorRecord,
  type ConnectorSecretRecord,
} from "./store.ts";

const CLIENT_INFO = { name: "hui", version: "0.1.5" } as const;
const MAX_INSTRUCTIONS_CHARS = 2_000;
const INITIAL_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 10 * 60_000;

export type McpCachedTool = {
  name: string;
  fullName: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  readOnly?: boolean;
  destructive?: boolean;
};

export type ConnectorRuntimeState = {
  record: ConnectorRecord;
  secrets?: ConnectorSecretRecord;
  state: ConnectorState;
  error?: string;
  instructions?: string;
  hasResources: boolean;
  tools: McpCachedTool[];
  lastConnectedAt?: string;
  challenge?: OAuthChallenge;
  client?: McpClient;
  connecting?: Promise<McpClient>;
  failures: number;
  retryAfter: number;
};

export type ResolvedTransportConfig = {
  headers?: Record<string, string>;
  env?: Record<string, string>;
};

export type McpTransportFactory = (
  connector: ConnectorRecord,
  resolved: ResolvedTransportConfig,
  authProvider: AuthProvider | undefined,
) => McpTransport;

export function createDefaultTransport(
  connector: ConnectorRecord,
  resolved: ResolvedTransportConfig,
  authProvider: AuthProvider | undefined,
): McpTransport {
  if (connector.transport === "http") {
    return new StreamableHttpTransport({
      url: connector.url!,
      ...(resolved.headers && Object.keys(resolved.headers).length ? { headers: resolved.headers } : {}),
      ...(authProvider ? { authProvider } : {}),
    });
  }
  const env = resolved.env && Object.keys(resolved.env).length
    ? {
      ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
      ...resolved.env,
    }
    : undefined;
  return new StdioTransport({
    command: connector.command!,
    ...(connector.args?.length ? { args: connector.args } : {}),
    ...(connector.cwd ? { cwd: connector.cwd } : {}),
    ...(env ? { env } : {}),
  });
}

function trimInstructions(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  return trimmed.length <= MAX_INSTRUCTIONS_CHARS ? trimmed : `${trimmed.slice(0, MAX_INSTRUCTIONS_CHARS - 1).trimEnd()}…`;
}

function hasAuthorizationHeader(headers: Record<string, string> | undefined): boolean {
  if (!headers) return false;
  return Object.keys(headers).some((key) => key.toLowerCase() === "authorization");
}

function isAuthError(error: unknown): boolean {
  return error instanceof McpOAuthAuthorizationRequiredError || error instanceof McpAuthRequiredError;
}

function cacheTool(connectorId: string, tool: McpTool): McpCachedTool {
  const inputSchema = tool.inputSchema && typeof tool.inputSchema === "object"
    ? { ...tool.inputSchema, type: "object", properties: tool.inputSchema.properties ?? {} }
    : { type: "object", properties: {} };
  const outputSchema = tool.outputSchema && typeof tool.outputSchema === "object" ? { ...tool.outputSchema } : undefined;
  return {
    name: tool.name,
    fullName: connectorToolName(connectorId, tool.name),
    ...(tool.title ? { title: tool.title } : {}),
    ...(tool.description ? { description: tool.description } : {}),
    inputSchema,
    ...(outputSchema ? { outputSchema } : {}),
    ...(tool.annotations?.readOnlyHint !== undefined ? { readOnly: tool.annotations.readOnlyHint } : {}),
    ...(tool.annotations?.destructiveHint !== undefined ? { destructive: tool.annotations.destructiveHint } : {}),
  };
}

function configIdentity(record: ConnectorRecord, secrets: ConnectorSecretRecord | undefined): string {
  return JSON.stringify({
    transport: record.transport,
    url: record.url,
    headers: record.headers,
    oauth: record.oauth,
    command: record.command,
    args: record.args,
    cwd: record.cwd,
    env: record.env,
    secrets,
  });
}

export type McpManagerOptions = {
  file?: string;
  secretsFile?: string;
  authFile?: string;
  /** Seed HUI's built-in preconfigured connectors when `connectors.json` does not exist yet. */
  seedDefaults?: boolean;
  createTransport?: McpTransportFactory;
  onChange?: () => void;
  /** Shared gateway `GitHubCli` instance for `gh auth login --web` on GitHub MCP sign-in. */
  githubCli?: GitHubCli;
  /** Executable to invoke for `gh auth token` (defaults to `HUI_GITHUB_CLI` or `"gh"`). */
  ghCommand?: string;
  /** Override token reader for tests. */
  readGitHubToken?: () => Promise<GitHubCliTokenResult>;
};

export class McpManager {
  readonly store: ConnectorStore;
  readonly oauth: ConnectorOAuthService;
  readonly #createTransport: McpTransportFactory;
  readonly #ghCommand: string | undefined;
  readonly #readGitHubToken: () => Promise<GitHubCliTokenResult>;
  readonly #listeners = new Set<() => void>();
  #githubCli?: GitHubCli;
  #ownedGitHubCli?: GitHubCli;
  #githubLogin?: ConnectorLogin;
  #lastLoginKind?: "oauth" | "github";
  #entries = new Map<string, ConnectorRuntimeState>();
  #loaded?: Promise<void>;
  #closed = false;

  constructor(options: McpManagerOptions = {}) {
    this.store = new ConnectorStore(
      options.file ?? CONNECTORS_FILE,
      options.secretsFile ?? CONNECTORS_SECRETS_FILE,
      options.seedDefaults ? DEFAULT_CONNECTOR_SEEDS : [],
    );
    this.oauth = new ConnectorOAuthService(new ConnectorAuthStore(options.authFile ?? CONNECTORS_AUTH_FILE), (id) => {
      void this.#onOAuthSignedIn(id);
    });
    this.#createTransport = options.createTransport ?? createDefaultTransport;
    this.#ghCommand = options.ghCommand;
    this.#githubCli = options.githubCli;
    this.#readGitHubToken = options.readGitHubToken ?? (() => readGitHubCliToken(this.#ghCommand ? { command: this.#ghCommand } : {}));
    if (options.onChange) this.#listeners.add(options.onChange);
  }

  /** Shares the gateway's `GitHubCli` so Settings and Connectors coordinate one `gh auth login` at a time. */
  setGitHubCli(cli: GitHubCli): void {
    this.#githubCli = cli;
  }

  #getGitHubCli(): GitHubCli {
    if (this.#githubCli) return this.#githubCli;
    this.#ownedGitHubCli ??= new GitHubCli({ command: this.#ghCommand ?? process.env["HUI_GITHUB_CLI"] ?? "gh" });
    return this.#ownedGitHubCli;
  }

  #currentLogin(): ConnectorLogin | undefined {
    const oauthLogin = this.oauth.currentLogin();
    if (this.#githubLogin?.phase === "pending") return structuredClone(this.#githubLogin);
    if (oauthLogin?.phase === "pending") return oauthLogin;
    if (this.#lastLoginKind === "github" && this.#githubLogin) return structuredClone(this.#githubLogin);
    return oauthLogin ?? (this.#githubLogin ? structuredClone(this.#githubLogin) : undefined);
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  #emitChanged(): void {
    for (const listener of this.#listeners) {
      try { listener(); } catch { /* listener failure must not break pool */ }
    }
  }

  /** Ensures `connectors.json` has been loaded into memory once. */
  async ready(): Promise<void> {
    this.#loaded ??= this.reload();
    return this.#loaded;
  }

  /** Reopens a closed pool for an in-process backend restart or a Durable store recovery; a no-op while open. */
  async reopen(): Promise<void> {
    if (this.#closed) {
      this.#closed = false;
      this.oauth.reopen();
      this.#loaded = undefined;
      this.#ownedGitHubCli = undefined;
      this.#githubLogin = undefined;
      this.#lastLoginKind = undefined;
    }
    return this.ready();
  }

  /** Re-reads `connectors.json` & secrets (used at boot and after a worker sync). Closes removed or changed
   * connections while preserving unchanged live connections and their cached tool catalogs. */
  async reload(): Promise<void> {
    const { connectors, secrets } = await this.store.readAll();
    const next = new Map<string, ConnectorRuntimeState>();
    const closing: Promise<void>[] = [];

    for (const record of connectors) {
      const secret = secrets[record.id];
      const existing = this.#entries.get(record.id);
      if (existing && configIdentity(existing.record, existing.secrets) === configIdentity(record, secret)) {
        existing.record = record;
        existing.secrets = secret;
        next.set(record.id, existing);
      } else {
        if (existing) closing.push(this.#dropClient(existing));
        next.set(record.id, {
          record,
          secrets: secret,
          state: "idle",
          hasResources: false,
          tools: [],
          failures: 0,
          retryAfter: 0,
        });
      }
    }
    for (const [id, existing] of this.#entries) {
      if (!next.has(id)) closing.push(this.#dropClient(existing));
    }
    const prevKeys = [...this.#entries.keys()].join("\0");
    this.#entries = next;
    await Promise.all(closing);
    const nextKeys = [...next.keys()].join("\0");
    if (closing.length > 0 || prevKeys !== nextKeys) this.#emitChanged();
  }

  entries(): readonly ConnectorRuntimeState[] {
    return [...this.#entries.values()];
  }

  entry(id: string): ConnectorRuntimeState | undefined {
    return this.#entries.get(id);
  }

  async snapshot(): Promise<ConnectorsSnapshot> {
    await this.ready();
    const connectors = await Promise.all([...this.#entries.values()].map((entry) => this.#toView(entry)));
    const login = this.#currentLogin();
    return { connectors, ...(login ? { login } : {}) };
  }

  async create(raw: Record<string, unknown>): Promise<ConnectorView> {
    await this.ready();
    const { connector, secrets } = await this.store.create(raw);
    const entry: ConnectorRuntimeState = {
      record: connector,
      secrets,
      state: "idle",
      hasResources: false,
      tools: [],
      failures: 0,
      retryAfter: 0,
    };
    this.#entries.set(connector.id, entry);
    this.#emitChanged();
    return this.#toView(entry);
  }

  async update(id: string, raw: Record<string, unknown>): Promise<ConnectorView> {
    await this.ready();
    const { connector, secrets } = await this.store.update(id, raw);
    const existing = this.#entries.get(id);
    const sameTransport = existing && configIdentity(existing.record, existing.secrets) === configIdentity(connector, secrets);
    if (existing && sameTransport) {
      existing.record = connector;
      existing.secrets = secrets;
      this.#emitChanged();
      return this.#toView(existing);
    }
    if (existing) await this.#dropClient(existing);
    const entry: ConnectorRuntimeState = {
      record: connector,
      secrets,
      state: "idle",
      hasResources: false,
      tools: [],
      failures: 0,
      retryAfter: 0,
    };
    this.#entries.set(id, entry);
    this.#emitChanged();
    return this.#toView(entry);
  }

  async remove(id: string): Promise<boolean> {
    await this.ready();
    const existing = this.#entries.get(id);
    const removed = await this.store.remove(id);
    if (!removed && !existing) return false;
    if (existing) {
      this.#entries.delete(id);
      await this.#dropClient(existing);
    }
    await this.oauth.signOut(id, removed?.url).catch(() => {});
    if (this.#githubLogin?.connectorId === id) {
      if (this.#githubLogin.phase === "pending") {
        await this.cancelOAuth(this.#githubLogin.id).catch(() => {});
      }
      this.#githubLogin = undefined;
    }
    this.#emitChanged();
    return true;
  }

  /** Connects or reconnects a connector immediately (clearing backoff) and refreshes its tools/resources. */
  async probe(id: string): Promise<ConnectorView> {
    await this.ready();
    const entry = this.#entries.get(id);
    if (!entry) throw new ConnectorInputError(`Unknown connector: ${id}`);
    entry.failures = 0;
    entry.retryAfter = 0;
    await this.#dropClient(entry);
    await this.ensureConnected(id, { force: true }).catch(() => undefined);
    return this.#toView(entry);
  }

  async startOAuth(id: string): Promise<ConnectorLogin> {
    await this.ready();
    const entry = this.#entries.get(id);
    if (!entry) throw new ConnectorInputError(`Unknown connector: ${id}`);
    if (usesGitHubCliAuth(entry.record, entry.secrets)) {
      return this.#startGitHubCliSignIn(entry);
    }
    if (this.#githubLogin?.phase === "pending") {
      throw new ConnectorInputError("Finish or cancel the current connector sign-in first.");
    }
    this.#lastLoginKind = "oauth";
    return this.oauth.start(entry.record, entry.secrets, entry.challenge);
  }

  async submitOAuthRedirect(loginId: string, redirectUrl: string): Promise<ConnectorLogin> {
    return this.oauth.submitRedirect(loginId, redirectUrl);
  }

  async cancelOAuth(loginId: string): Promise<void> {
    if (this.#githubLogin?.id === loginId && this.#githubLogin.phase === "pending") {
      this.#githubLogin.phase = "cancelled";
      this.#githubLogin.message = "Sign-in cancelled.";
      delete this.#githubLogin.url;
      delete this.#githubLogin.userCode;
      await this.#getGitHubCli().cancelLogin().catch(() => {});
      this.#emitChanged();
      return;
    }
    await this.oauth.cancel(loginId);
  }

  async signOutOAuth(id: string): Promise<ConnectorView> {
    await this.ready();
    const entry = this.#entries.get(id);
    if (!entry) throw new ConnectorInputError(`Unknown connector: ${id}`);
    await this.oauth.signOut(id, entry.record.url);
    await this.#dropClient(entry);
    entry.state = "idle";
    entry.error = undefined;
    entry.challenge = undefined;
    this.#emitChanged();
    return this.#toView(entry);
  }

  /** Lazily connects a connector if not connected, respecting exponential backoff unless `force` is true. */
  async ensureConnected(id: string, options: { force?: boolean } = {}): Promise<McpClient> {
    await this.ready();
    const entry = this.#entries.get(id);
    if (!entry) throw new Error(`Unknown connector: ${id}`);
    if (this.#closed) throw new Error("Connector pool is closed.");
    if (entry.client && entry.client.connectionState === "connected") return entry.client;
    if (entry.connecting) return entry.connecting;
    if (!options.force && entry.state === "needs-auth") {
      throw new McpOAuthAuthorizationRequiredError();
    }
    if (!options.force && entry.retryAfter > Date.now()) {
      throw new Error(entry.error || `Connector "${entry.record.name}" is backing off after a connection failure.`);
    }
    const opening = this.#connect(entry).finally(() => {
      if (entry.connecting === opening) entry.connecting = undefined;
    });
    entry.connecting = opening;
    return opening;
  }

  /** Ensures every listed connector has attempted connection once (non-throwing; used when a conversation enables them). */
  async warm(ids: readonly string[]): Promise<void> {
    await this.ready();
    await Promise.all(ids.map((id) => {
      const entry = this.#entries.get(id);
      if (!entry || entry.client?.connectionState === "connected" || entry.state === "needs-auth") return;
      if (entry.retryAfter > Date.now()) return;
      return this.ensureConnected(id).catch(() => undefined);
    }));
  }

  async callTool(id: string, toolName: string, args: Record<string, unknown>, options: McpRequestOptions = {}): Promise<CallToolResult> {
    const entry = this.#entries.get(id);
    if (!entry) throw new Error(`Unknown connector: ${id}`);
    const client = await this.ensureConnected(id);
    try {
      return await client.callTool(toolName, args, {
        timeoutMs: entry.record.timeout * 1000,
        ...options,
      });
    } catch (error) {
      if (isAuthError(error)) {
        entry.state = "needs-auth";
        entry.error = error instanceof GitHubCliAuthRequiredError ? error.message : "Sign-in required.";
        await this.#dropClient(entry);
        this.#emitChanged();
      }
      throw error;
    }
  }

  async listResources(id: string, options: McpRequestOptions = {}): Promise<Resource[]> {
    const client = await this.ensureConnected(id);
    return client.listResources(options);
  }

  async listResourceTemplates(id: string, options: McpRequestOptions = {}): Promise<ResourceTemplate[]> {
    const client = await this.ensureConnected(id);
    return client.listResourceTemplates(options);
  }

  async readResource(id: string, uri: string, options: McpRequestOptions = {}): Promise<ReadResourceResult> {
    const client = await this.ensureConnected(id);
    return client.readResource(uri, options);
  }

  async close(): Promise<void> {
    this.#closed = true;
    // First: the auth store settles its queued writes and refuses new ones while this close finishes.
    await this.oauth.close();
    if (this.#githubLogin?.phase === "pending") {
      await this.cancelOAuth(this.#githubLogin.id).catch(() => {});
    }
    this.#ownedGitHubCli?.dispose();
    await Promise.all([...this.#entries.values()].map((entry) => this.#dropClient(entry)));
  }

  async #startGitHubCliSignIn(entry: ConnectorRuntimeState): Promise<ConnectorLogin> {
    const id = entry.record.id;
    if (this.#githubLogin?.phase === "pending") {
      if (this.#githubLogin.connectorId === id) return structuredClone(this.#githubLogin);
      throw new ConnectorInputError("Finish or cancel the current connector sign-in first.");
    }
    if (this.oauth.currentLogin()?.phase === "pending") {
      throw new ConnectorInputError("Finish or cancel the current connector sign-in first.");
    }

    // Reuse an active `gh` login (or GITHUB_TOKEN/GH_TOKEN) immediately when available.
    const existing = await this.#readGitHubToken();
    if (existing.ok) {
      await this.probe(id);
      if (entry.state === "connected") {
        const done: ConnectorLogin = {
          id: randomUUID(),
          connectorId: id,
          phase: "complete",
          message: "Connected using GitHub CLI.",
        };
        this.#githubLogin = done;
        this.#lastLoginKind = "github";
        this.#emitChanged();
        return structuredClone(done);
      }
      if (entry.state === "failed") {
        throw new ConnectorInputError(entry.error || "Could not connect to GitHub MCP.");
      }
      // `needs-auth` means the stored token was rejected by GitHub MCP — fall through to `gh auth login --web`.
    }

    const cli = this.#getGitHubCli();
    let conn;
    try {
      conn = await cli.startLogin();
    } catch (error) {
      throw new ConnectorInputError(error instanceof Error ? error.message : "Could not start GitHub CLI sign-in.");
    }

    if (conn.login.phase === "pending") {
      const login: ConnectorLogin = {
        id: randomUUID(),
        connectorId: id,
        phase: "pending",
        url: conn.login.verificationUri,
        userCode: conn.login.userCode,
        message: `Enter one-time code ${conn.login.userCode} on GitHub, then wait a moment for HUI to connect.`,
      };
      this.#githubLogin = login;
      this.#lastLoginKind = "github";
      this.#emitChanged();
      void this.#watchGitHubLogin(login, cli);
      return structuredClone(login);
    }

    if (conn.login.phase === "failed") {
      throw new ConnectorInputError(conn.login.message);
    }

    if (conn.status === "connected") {
      await this.probe(id).catch(() => undefined);
      const done: ConnectorLogin = {
        id: randomUUID(),
        connectorId: id,
        phase: "complete",
        message: "Signed in with GitHub CLI.",
      };
      this.#githubLogin = done;
      this.#lastLoginKind = "github";
      this.#emitChanged();
      return structuredClone(done);
    }

    throw new ConnectorInputError(conn.message || "Could not start GitHub CLI sign-in.");
  }

  async #watchGitHubLogin(login: ConnectorLogin, cli: GitHubCli): Promise<void> {
    await cli.whenLoginSettled();
    if (this.#githubLogin?.id !== login.id || login.phase !== "pending") return;
    const settled = await cli.connection().catch(() => undefined);
    if (this.#githubLogin?.id !== login.id || login.phase !== "pending") return;
    delete login.url;
    delete login.userCode;
    if (settled?.status === "connected") {
      login.phase = "complete";
      login.message = "Signed in with GitHub CLI.";
      this.#emitChanged();
      await this.probe(login.connectorId).catch(() => undefined);
      return;
    }
    if (settled?.login.phase === "failed") {
      login.phase = "failed";
      login.message = settled.login.message;
    } else {
      login.phase = "cancelled";
      login.message = "Sign-in cancelled.";
    }
    this.#emitChanged();
  }

  async #onOAuthSignedIn(id: string): Promise<void> {
    const entry = this.#entries.get(id);
    if (!entry) return;
    entry.challenge = undefined;
    entry.failures = 0;
    entry.retryAfter = 0;
    await this.probe(id).catch(() => undefined);
  }

  async #connect(entry: ConnectorRuntimeState): Promise<McpClient> {
    entry.state = "connecting";
    entry.error = undefined;
    this.#emitChanged();

    const record = entry.record;
    let resolved: ResolvedTransportConfig;
    try {
      if (record.transport === "http") {
        resolved = { headers: await resolveConnectorHeaders(record, entry.secrets) };
      } else {
        resolved = { env: await resolveConnectorEnv(record, entry.secrets) };
      }
    } catch (error) {
      this.#markFailed(entry, error);
      throw error;
    }

    const useAuthProvider = record.transport === "http" && !hasAuthorizationHeader(resolved.headers);
    const authProvider = !useAuthProvider
      ? undefined
      : usesGitHubCliAuth(record, entry.secrets)
        ? createGitHubCliAuthProvider(this.#readGitHubToken)
        : this.oauth.authProviderFor(record, entry.secrets, (challenge) => { entry.challenge = challenge; });

    const client = new McpClient({
      ...CLIENT_INFO,
      requestTimeoutMs: record.timeout * 1000,
    });
    const transport = this.#createTransport(record, resolved, authProvider);

    try {
      await client.connect(transport);
      const caps = client.serverCapabilities;
      const tools = caps?.tools ? (await client.listTools()).map((tool) => cacheTool(record.id, tool)) : [];
      if (this.#closed || this.#entries.get(record.id) !== entry) {
        await client.close().catch(() => {});
        throw new Error("Connector was closed during connect.");
      }
      entry.client = client;
      entry.tools = tools;
      entry.hasResources = Boolean(caps?.resources);
      entry.instructions = trimInstructions(client.instructions);
      entry.state = "connected";
      entry.error = undefined;
      entry.failures = 0;
      entry.retryAfter = 0;
      entry.lastConnectedAt = new Date().toISOString();

      client.onNotification("notifications/tools/list_changed", () => {
        void this.#refreshTools(entry, client);
      });
      client.onClose(() => {
        if (entry.client === client) {
          entry.client = undefined;
          if (entry.state === "connected") {
            entry.state = "disconnected";
            this.#emitChanged();
          }
        }
      });
      this.#emitChanged();
      return client;
    } catch (error) {
      await client.close().catch(() => {});
      if (isAuthError(error)) {
        entry.state = "needs-auth";
        entry.error = error instanceof GitHubCliAuthRequiredError ? error.message : "Sign-in required.";
        entry.failures = 0;
        entry.retryAfter = 0;
        this.#emitChanged();
      } else {
        this.#markFailed(entry, error);
      }
      throw error;
    }
  }

  async #refreshTools(entry: ConnectorRuntimeState, client: McpClient): Promise<void> {
    if (entry.client !== client) return;
    try {
      entry.tools = (await client.listTools()).map((tool) => cacheTool(entry.record.id, tool));
      this.#emitChanged();
    } catch {
      /* keep last known catalog until next call/probe */
    }
  }

  #markFailed(entry: ConnectorRuntimeState, error: unknown): void {
    entry.failures += 1;
    const delay = Math.min(MAX_BACKOFF_MS, INITIAL_BACKOFF_MS * 2 ** (entry.failures - 1));
    entry.retryAfter = Date.now() + delay;
    entry.state = "failed";
    entry.error = error instanceof Error ? error.message : String(error);
    this.#emitChanged();
  }

  async #dropClient(entry: ConnectorRuntimeState): Promise<void> {
    const client = entry.client;
    entry.client = undefined;
    if (client) await client.close().catch(() => {});
  }

  async #toView(entry: ConnectorRuntimeState): Promise<ConnectorView> {
    const { record, secrets } = entry;
    const authenticated = record.transport === "http" && record.url
      ? await this.oauth.store.hasTokens(record.id, record.url)
      : false;
    const oauth = oauthViewOf(record, secrets);
    const tools: ConnectorToolView[] = entry.tools.map((tool) => ({
      name: tool.name,
      fullName: tool.fullName,
      ...(tool.title ? { title: tool.title } : {}),
      ...(tool.description ? { description: tool.description } : {}),
      exposure: matchToolExposure(record, tool.name),
      ...(tool.readOnly !== undefined ? { readOnly: tool.readOnly } : {}),
      ...(tool.destructive !== undefined ? { destructive: tool.destructive } : {}),
    }));
    return {
      id: record.id,
      name: record.name,
      ...(record.description ? { description: record.description } : {}),
      ...(record.icon ? { icon: record.icon } : {}),
      transport: record.transport,
      ...(record.url ? { url: record.url } : {}),
      ...(record.headers ? { headers: record.headers } : {}),
      secretHeaders: Object.keys(secrets?.headers ?? {}).sort(),
      ...(oauth ? { oauth } : {}),
      ...(record.command ? { command: record.command } : {}),
      ...(record.args ? { args: record.args } : {}),
      ...(record.cwd ? { cwd: record.cwd } : {}),
      ...(record.env ? { env: record.env } : {}),
      secretEnv: Object.keys(secrets?.env ?? {}).sort(),
      defaultEnabled: record.defaultEnabled,
      exposure: record.exposure,
      toolExposure: record.toolExposure,
      timeout: record.timeout,
      state: entry.state,
      authenticated,
      ...(entry.error ? { error: entry.error } : {}),
      ...(entry.instructions ? { instructions: entry.instructions } : {}),
      hasResources: entry.hasResources,
      tools,
      ...(entry.lastConnectedAt ? { lastConnectedAt: entry.lastConnectedAt } : {}),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }
}
