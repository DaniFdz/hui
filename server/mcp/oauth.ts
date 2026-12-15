/**
 * OAuth 2.1 credential store (`~/.config/hui/connectors-auth.json`, mode 0600) and sign-in state machine
 * for HTTP MCP connectors. Wraps `@earendil-works/pi-mcp/oauth` with localhost loopback completion plus
 * a paste-redirect-URL fallback so remote desktop and mobile HUI browsers can finish sign-in.
 */
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AuthProvider } from "@earendil-works/pi-mcp";
import {
  adaptOAuthProvider,
  authorizeMcp,
  McpOAuthAuthorizationRequiredError,
  McpOAuthProvider,
  OAuthCallbackServer,
  parseWwwAuthenticate,
  stepUpScope,
  type McpOAuthState,
  type McpOAuthStateStore,
  type OAuthChallenge,
} from "@earendil-works/pi-mcp/oauth";
import type { ConnectorLogin } from "../api/connectors.ts";
import { CONNECTORS_AUTH_FILE } from "../paths.ts";
import { ConnectorInputError, type ConnectorRecord, type ConnectorSecretRecord } from "./store.ts";

const AUTH_VERSION = 1;
const LOGIN_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_CLIENT_NAME = "HUI MCP";

type AuthFileData = { version: number; states: Record<string, McpOAuthState> };

const stateKey = (connectorId: string, serverUrl: string) => `${connectorId}\0${serverUrl}`;

async function writeAtomicJson(path: string, data: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await chmod(temp, 0o600).catch(() => {});
  try {
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

/** Persistent per-connector OAuth state stored in `~/.config/hui/connectors-auth.json` (0600). */
export class ConnectorAuthStore {
  readonly file: string;
  #writes: Promise<unknown> = Promise.resolve();
  #closed = false;

  constructor(file = CONNECTORS_AUTH_FILE) {
    this.file = file;
  }

  #serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#writes.then(fn);
    this.#writes = next.catch(() => {});
    return next;
  }

  /** Stops accepting new state writes on shutdown; a save already queued still finishes. */
  close(): void {
    this.#closed = true;
  }

  /** Accepts state writes again when the owning pool reopens in this process. */
  reopen(): void {
    this.#closed = false;
  }

  /** Resolves once every write this store accepted before closing has finished. */
  async settled(): Promise<void> {
    await this.#writes;
  }

  async #read(): Promise<Record<string, McpOAuthState>> {
    try {
      const text = await readFile(this.file, "utf8");
      const parsed = JSON.parse(text) as Partial<AuthFileData>;
      if (!parsed || !parsed.states || typeof parsed.states !== "object" || Array.isArray(parsed.states)) return {};
      return parsed.states;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
  }

  forConnector(connectorId: string, serverUrl: string): McpOAuthStateStore {
    const key = stateKey(connectorId, serverUrl);
    return {
      load: async () => (await this.#read())[key],
      save: async (state) => {
        if (this.#closed) return;
        await this.#serialize(async () => {
          const states = await this.#read();
          states[key] = state;
          await writeAtomicJson(this.file, { version: AUTH_VERSION, states } satisfies AuthFileData);
        });
      },
    };
  }

  /** Every stored connector/server pair, so migrations can discard state cached for a retired server URL. */
  async entries(): Promise<{ connectorId: string; serverUrl: string }[]> {
    const states = await this.#read();
    const out: { connectorId: string; serverUrl: string }[] = [];
    for (const key of Object.keys(states)) {
      const separator = key.indexOf("\0");
      if (separator === -1) continue;
      out.push({ connectorId: key.slice(0, separator), serverUrl: key.slice(separator + 1) });
    }
    return out;
  }

  async hasTokens(connectorId: string, serverUrl: string): Promise<boolean> {
    const entry = (await this.#read())[stateKey(connectorId, serverUrl)];
    return Boolean(entry?.tokens?.access_token || entry?.tokens?.refresh_token);
  }

  async grantedScope(connectorId: string, serverUrl: string): Promise<string | undefined> {
    return (await this.#read())[stateKey(connectorId, serverUrl)]?.tokens?.scope;
  }

  async remove(connectorId: string, serverUrl?: string): Promise<boolean> {
    if (this.#closed) return false;
    return this.#serialize(async () => {
      const states = await this.#read();
      let removed = false;
      for (const key of Object.keys(states)) {
        if (serverUrl ? key === stateKey(connectorId, serverUrl) : key.startsWith(`${connectorId}\0`)) {
          delete states[key];
          removed = true;
        }
      }
      if (removed) await writeAtomicJson(this.file, { version: AUTH_VERSION, states } satisfies AuthFileData);
      return removed;
    });
  }
}

type PendingLogin = {
  state: ConnectorLogin;
  connectorId: string;
  serverUrl: string;
  expectedState: string;
  provider: McpOAuthProvider;
  callback: OAuthCallbackServer;
  abort: AbortController;
  timer: NodeJS.Timeout;
  challenge?: OAuthChallenge;
  scope?: string;
  authServerMetadataUrl?: URL;
  finishing?: Promise<ConnectorLogin>;
};

function renderCallbackHtml(page: { ok: true } | { ok: false; message: string; details?: string }): string {
  const esc = (s: string) => s.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
  const title = page.ok ? "Connector signed in" : "Sign-in failed";
  const body = page.ok
    ? "Authorization complete. You can close this tab and return to HUI."
    : `${page.message}${page.details ? ` (${page.details})` : ""}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title></head><body style="font-family:system-ui,sans-serif;max-width:480px;margin:64px auto;padding:0 20px;line-height:1.5"><h1>${esc(title)}</h1><p>${esc(body)}</p></body></html>`;
}

function callbackOptions(connector: ConnectorRecord): {
  host: string;
  redirectHost?: string;
  port?: number;
  path?: string;
  timeoutMs: number;
  renderPage: typeof renderCallbackHtml;
} {
  const oauth = connector.oauth;
  if (oauth?.callbackUrl) {
    const parsed = new URL(oauth.callbackUrl);
    const port = parsed.port ? Number(parsed.port) : oauth.callbackPort;
    return {
      host: parsed.hostname === "::1" || parsed.hostname === "[::1]" ? "::1" : "127.0.0.1",
      redirectHost: parsed.hostname,
      ...(port ? { port } : {}),
      path: parsed.pathname || "/callback",
      timeoutMs: LOGIN_TIMEOUT_MS,
      renderPage: renderCallbackHtml,
    };
  }
  return {
    host: "127.0.0.1",
    ...(oauth?.callbackPort ? { port: oauth.callbackPort } : {}),
    path: "/callback",
    timeoutMs: LOGIN_TIMEOUT_MS,
    renderPage: renderCallbackHtml,
  };
}

/** Coordinates interactive OAuth 2.1 sign-ins and runtime `AuthProvider` instances for HTTP connectors. */
export class ConnectorOAuthService {
  readonly store: ConnectorAuthStore;
  #pending?: PendingLogin;
  #last?: ConnectorLogin;
  #onSignedIn: (connectorId: string) => void;

  constructor(store = new ConnectorAuthStore(), onSignedIn: (connectorId: string) => void = () => {}) {
    this.store = store;
    this.#onSignedIn = onSignedIn;
  }

  currentLogin(): ConnectorLogin | undefined {
    const state = this.#pending?.state ?? this.#last;
    return state ? structuredClone(state) : undefined;
  }

  /** Runtime auth provider for background connections: uses stored tokens & refresh, never starts a browser flow. */
  authProviderFor(
    connector: ConnectorRecord,
    secrets: ConnectorSecretRecord | undefined,
    onChallenge: (challenge: OAuthChallenge) => void,
  ): AuthProvider {
    const serverUrl = connector.url!;
    const redirectUrl = connector.oauth?.callbackUrl ?? `http://127.0.0.1:${connector.oauth?.callbackPort ?? 0}/callback`;
    const provider = new McpOAuthProvider({
      serverUrl,
      redirectUrl,
      clientMetadata: { client_name: connector.oauth?.clientName ?? DEFAULT_CLIENT_NAME },
      ...(connector.oauth?.clientId ? { clientId: connector.oauth.clientId } : {}),
      ...(secrets?.oauthClientSecret ? { clientSecret: secrets.oauthClientSecret } : {}),
      store: this.store.forConnector(connector.id, serverUrl),
      onRedirect: () => {
        throw new McpOAuthAuthorizationRequiredError();
      },
    });
    const adapted = adaptOAuthProvider(provider);
    return {
      token: () => adapted.token(),
      onUnauthorized: async (context) => {
        const header = context.response.headers.get("www-authenticate");
        if (header) {
          const parsed = parseWwwAuthenticate(header);
          if (parsed) onChallenge(parsed);
        }
        await adapted.onUnauthorized?.(context);
      },
    };
  }

  async start(
    connector: ConnectorRecord,
    secrets: ConnectorSecretRecord | undefined,
    challenge?: OAuthChallenge,
  ): Promise<ConnectorLogin> {
    if (connector.transport !== "http" || !connector.url) {
      throw new ConnectorInputError("OAuth sign-in is only supported for Streamable HTTP connectors.");
    }
    if (this.#pending?.state.phase === "pending") {
      throw new ConnectorInputError("Finish or cancel the current connector sign-in first.");
    }
    const serverUrl = connector.url;
    const callback = await OAuthCallbackServer.listen(callbackOptions(connector));
    const abort = new AbortController();
    let authorizationUrl: URL | undefined;
    const provider = new McpOAuthProvider({
      serverUrl,
      redirectUrl: callback.redirectUrl,
      clientMetadata: { client_name: connector.oauth?.clientName ?? DEFAULT_CLIENT_NAME },
      ...(connector.oauth?.clientId ? { clientId: connector.oauth.clientId } : {}),
      ...(secrets?.oauthClientSecret ? { clientSecret: secrets.oauthClientSecret } : {}),
      store: this.store.forConnector(connector.id, serverUrl),
      onRedirect: (url) => { authorizationUrl = url; },
    });

    const granted = await this.store.grantedScope(connector.id, serverUrl);
    const scope = connector.oauth?.scope ?? stepUpScope(granted, challenge?.scope);
    const authServerMetadataUrl = connector.oauth?.authServerMetadataUrl ? new URL(connector.oauth.authServerMetadataUrl) : undefined;
    const loginId = randomUUID();

    try {
      const outcome = await authorizeMcp(provider, {
        serverUrl,
        ...(scope ? { scope } : {}),
        ...(challenge?.resourceMetadataUrl ? { resourceMetadataUrl: challenge.resourceMetadataUrl } : {}),
        ...(authServerMetadataUrl ? { authorizationServerMetadataUrl: authServerMetadataUrl } : {}),
        skipRefresh: Boolean(challenge),
        signal: abort.signal,
      });
      if (outcome === "AUTHORIZED") {
        await callback.close().catch(() => {});
        const done: ConnectorLogin = {
          id: loginId,
          connectorId: connector.id,
          phase: "complete",
          message: "Signed in.",
        };
        this.#last = done;
        this.#onSignedIn(connector.id);
        return structuredClone(done);
      }
      if (!authorizationUrl) throw new Error("Authorization server did not provide a sign-in URL.");
    } catch (error) {
      await callback.close().catch(() => {});
      const failed: ConnectorLogin = {
        id: loginId,
        connectorId: connector.id,
        phase: "failed",
        message: error instanceof Error ? error.message : "Could not start OAuth sign-in.",
      };
      this.#last = failed;
      throw new ConnectorInputError(failed.message);
    }

    const expectedState = await provider.state();
    const state: ConnectorLogin = {
      id: loginId,
      connectorId: connector.id,
      phase: "pending",
      url: authorizationUrl.toString(),
      redirectUrl: callback.redirectUrl,
      message: "Open the sign-in page. On a remote device or phone, paste the final redirect URL below after approving.",
    };
    const timer = setTimeout(() => { void this.#expire(loginId); }, LOGIN_TIMEOUT_MS);
    timer.unref();
    const pending: PendingLogin = {
      state,
      connectorId: connector.id,
      serverUrl,
      expectedState,
      provider,
      callback,
      abort,
      timer,
      ...(challenge ? { challenge } : {}),
      ...(scope ? { scope } : {}),
      ...(authServerMetadataUrl ? { authServerMetadataUrl } : {}),
    };
    this.#pending = pending;
    this.#last = state;

    // Background localhost loopback completion.
    void callback.waitForCallback(expectedState).then(
      ({ code, iss }) => this.#finish(pending, code, iss),
      () => { /* cancelled, timed out, or completed via pasted redirect URL */ },
    );

    return structuredClone(state);
  }

  /** Completes a pending OAuth sign-in from a pasted callback URL (remote desktop / phone fallback). */
  async submitRedirect(loginId: string, rawUrl: string): Promise<ConnectorLogin> {
    const pending = this.#pending;
    if (!pending || pending.state.id !== loginId || pending.state.phase !== "pending") {
      throw new ConnectorInputError("That connector sign-in is no longer active.");
    }
    if (typeof rawUrl !== "string" || !rawUrl.trim()) {
      throw new ConnectorInputError("Paste the full redirect URL from your browser's address bar.");
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      throw new ConnectorInputError("Enter a valid redirect URL.");
    }
    const oauthError = parsed.searchParams.get("error");
    if (oauthError) {
      const desc = parsed.searchParams.get("error_description");
      throw new ConnectorInputError(desc ? `${oauthError}: ${desc}` : oauthError);
    }
    const code = parsed.searchParams.get("code")?.trim();
    const returnedState = parsed.searchParams.get("state")?.trim();
    const iss = parsed.searchParams.get("iss")?.trim() || undefined;
    if (!code) throw new ConnectorInputError("The pasted URL does not contain an authorization code.");
    if (returnedState && returnedState !== pending.expectedState) {
      throw new ConnectorInputError("The pasted URL belongs to another sign-in attempt (state mismatch).");
    }
    return this.#finish(pending, code, iss);
  }

  async cancel(loginId: string): Promise<void> {
    const pending = this.#pending;
    if (!pending || pending.state.id !== loginId || pending.state.phase !== "pending") {
      throw new ConnectorInputError("No active sign-in matches that id.");
    }
    clearTimeout(pending.timer);
    pending.state.phase = "cancelled";
    pending.state.message = "Sign-in cancelled.";
    delete pending.state.url;
    delete pending.state.redirectUrl;
    this.#last = structuredClone(pending.state);
    this.#pending = undefined;
    pending.abort.abort();
    await pending.callback.close().catch(() => {});
  }

  async signOut(connectorId: string, serverUrl?: string): Promise<void> {
    if (this.#pending?.connectorId === connectorId && this.#pending.state.phase === "pending") {
      await this.cancel(this.#pending.state.id).catch(() => {});
    }
    await this.store.remove(connectorId, serverUrl);
    if (this.#last?.connectorId === connectorId) this.#last = undefined;
  }

  async close(): Promise<void> {
    // A connection being warmed can still finish OAuth discovery and persist state a moment later. Stop accepting
    // new writes now and wait for those already queued, so a stopped gateway leaves nothing writing behind.
    this.store.close();
    if (this.#pending?.state.phase === "pending") {
      await this.cancel(this.#pending.state.id).catch(() => {});
    }
    await this.store.settled();
  }

  /** Allows sign-ins to persist state again once a reopened pool starts in this process. */
  reopen(): void {
    this.store.reopen();
    this.#last = undefined;
  }

  async #expire(loginId: string): Promise<void> {
    if (this.#pending?.state.id !== loginId || this.#pending.state.phase !== "pending") return;
    await this.cancel(loginId).catch(() => {});
    if (this.#last?.id === loginId) this.#last.message = "Sign-in expired. Try again.";
  }

  #finish(pending: PendingLogin, code: string, iss: string | undefined): Promise<ConnectorLogin> {
    pending.finishing ??= (async () => {
      clearTimeout(pending.timer);
      try {
        await authorizeMcp(pending.provider, {
          serverUrl: pending.serverUrl,
          authorizationCode: code,
          ...(iss ? { iss } : {}),
          ...(pending.scope ? { scope: pending.scope } : {}),
          ...(pending.challenge?.resourceMetadataUrl ? { resourceMetadataUrl: pending.challenge.resourceMetadataUrl } : {}),
          ...(pending.authServerMetadataUrl ? { authorizationServerMetadataUrl: pending.authServerMetadataUrl } : {}),
          signal: pending.abort.signal,
        });
        pending.state.phase = "complete";
        pending.state.message = "Signed in.";
        delete pending.state.url;
        delete pending.state.redirectUrl;
        this.#last = structuredClone(pending.state);
        if (this.#pending === pending) this.#pending = undefined;
        await pending.callback.close().catch(() => {});
        this.#onSignedIn(pending.connectorId);
        return structuredClone(pending.state);
      } catch (error) {
        pending.state.phase = "failed";
        pending.state.message = error instanceof Error ? error.message : "Authorization code exchange failed.";
        delete pending.state.url;
        delete pending.state.redirectUrl;
        this.#last = structuredClone(pending.state);
        if (this.#pending === pending) this.#pending = undefined;
        await pending.callback.close().catch(() => {});
        return structuredClone(pending.state);
      }
    })();
    return pending.finishing;
  }
}
