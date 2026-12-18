/**
 * GitHub CLI (`gh`) authentication for GitHub's hosted MCP server (`api.githubcopilot.com`).
 * GitHub's OAuth server does not support dynamic client registration, so when a GitHub MCP
 * connector has no explicit `Authorization` header and no custom OAuth `clientId`, HUI reuses
 * the operator's `GITHUB_TOKEN` / `GH_TOKEN` or `gh auth token --hostname github.com` credential.
 */
import { execFile } from "node:child_process";
import type { AuthProvider } from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import { GH_ENV, GITHUB_CLI_REQUIRED, GITHUB_HOST } from "../integrations/github.ts";
import type { ConnectorRecord, ConnectorSecretRecord } from "./store.ts";

export const GITHUB_MCP_HOST = "api.githubcopilot.com";
const GH_TOKEN_TIMEOUT_MS = 5_000;
const SIGN_IN_HINT = "Sign in to GitHub in Settings → Integrations (or run `gh auth login`) to connect GitHub MCP.";
const TOKEN_REJECTED_HINT = "Your GitHub CLI token was rejected by GitHub MCP. Sign in again in Settings → Integrations (or run `gh auth login`).";

export type GitHubCliTokenResult =
  | { ok: true; token: string; source: "env" | "gh" }
  | { ok: false; reason: "missing-cli" | "not-signed-in"; message: string };

/** Auth-required signal carrying an actionable GitHub CLI sign-in message for `needs-auth` state. */
export class GitHubCliAuthRequiredError extends McpOAuthAuthorizationRequiredError {
  constructor(message: string) {
    super();
    this.name = "GitHubCliAuthRequiredError";
    this.message = message;
  }
}

export function isGitHubMcpUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return new URL(url).hostname.toLowerCase() === GITHUB_MCP_HOST;
  } catch {
    return false;
  }
}

function hasHeader(headers: Record<string, string> | undefined, target: string): boolean {
  if (!headers) return false;
  const lower = target.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}

/** True when a connector should authenticate through `gh` / `GITHUB_TOKEN` instead of OAuth DCR. */
export function usesGitHubCliAuth(
  connector: Pick<ConnectorRecord, "transport" | "url" | "headers" | "oauth">,
  secrets?: ConnectorSecretRecord,
): boolean {
  if (connector.transport !== "http" || !isGitHubMcpUrl(connector.url)) return false;
  if (connector.oauth?.clientId) return false;
  if (hasHeader(connector.headers, "authorization") || hasHeader(secrets?.headers, "authorization")) return false;
  return true;
}

function singleLineToken(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed || /[\r\n]/u.test(trimmed)) return undefined;
  return trimmed;
}

/** Reads the active GitHub token from `GITHUB_TOKEN`, `GH_TOKEN`, or `gh auth token --hostname github.com`. */
export function readGitHubCliToken(options: {
  command?: string;
  env?: NodeJS.ProcessEnv;
} = {}): Promise<GitHubCliTokenResult> {
  const env = options.env ?? process.env;
  for (const name of ["GITHUB_TOKEN", "GH_TOKEN"] as const) {
    const token = singleLineToken(env[name]);
    if (token) return Promise.resolve({ ok: true, token, source: "env" });
  }
  const command = options.command ?? env["HUI_GITHUB_CLI"] ?? "gh";
  return new Promise((resolve) => {
    execFile(
      command,
      ["auth", "token", "--hostname", GITHUB_HOST],
      {
        env: { ...env, ...GH_ENV },
        timeout: GH_TOKEN_TIMEOUT_MS,
        maxBuffer: 64 * 1024,
        encoding: "utf8",
      },
      (error, stdout) => {
        if (error) {
          const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
          resolve({
            ok: false,
            reason: missing ? "missing-cli" : "not-signed-in",
            message: missing ? GITHUB_CLI_REQUIRED : SIGN_IN_HINT,
          });
          return;
        }
        const token = singleLineToken(stdout);
        if (!token) {
          resolve({ ok: false, reason: "not-signed-in", message: SIGN_IN_HINT });
          return;
        }
        resolve({ ok: true, token, source: "gh" });
      },
    );
  });
}

/**
 * `AuthProvider` for `StreamableHttpTransport` backed by `gh auth token` / `GITHUB_TOKEN`.
 * Caches the resolved token for the transport's lifetime and re-reads once on 401 in case the
 * operator ran `gh auth login` or `gh auth switch`.
 */
export function createGitHubCliAuthProvider(
  readToken: () => Promise<GitHubCliTokenResult> = () => readGitHubCliToken(),
): AuthProvider {
  let cached: string | undefined;
  return {
    async token() {
      if (cached) return cached;
      const resolved = await readToken();
      if (!resolved.ok) throw new GitHubCliAuthRequiredError(resolved.message);
      cached = resolved.token;
      return cached;
    },
    async onUnauthorized(context) {
      cached = undefined;
      const fresh = await readToken();
      if (!fresh.ok) throw new GitHubCliAuthRequiredError(fresh.message);
      if (fresh.token !== context.token) {
        cached = fresh.token;
        return;
      }
      throw new GitHubCliAuthRequiredError(TOKEN_REJECTED_HINT);
    },
  };
}
