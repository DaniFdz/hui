/**
 * The Software Factory's read of a lane's pull request. The gateway writes nothing to GitHub for an answered decision
 * card: an option's `action` (`mark-ready` or `merge`) records what the operator approved and the gateway hands that
 * step to the lane's agent, which performs it with the repository's own documented procedure (its `AGENTS.md`,
 * `CONTRIBUTING.md` or a repo-provided skill know the merge method, required checks, branch protection or merge queue
 * the gateway cannot). What is left for the gateway is deterministic: read the lane's pull request back so the answer,
 * the lane note and the leader's brief say what GitHub reports now, and settle the lane when that read already says
 * `MERGED`.
 *
 * `lanePullRequestUrl` finds the pull request of a lane: the newest `pr` artifact in the ledger whose href is an
 * https GitHub pull request URL. `createGitHubPullRequestObserver` builds the port the engine calls, running the
 * operator's own GitHub CLI (`HUI_GITHUB_CLI`, else `gh`) with an argument array — never a shell — and answering what
 * GitHub reports (`state`, `draft`, `merged`) or why the read did not go through, as one clipped line of gh's own
 * error. Nothing is written or changed on GitHub, whatever the pull request's state.
 */
import { execFile } from "node:child_process";

import { GH_ENV, GITHUB_CLI_REQUIRED } from "../integrations/github.ts";
import { isPullRequestUrl } from "./pull-request-url.ts";
import type { FactoryState } from "./state-machine.ts";

/** How long one `gh` call may take before it is killed and reported as a failure. */
export const GITHUB_READ_TIMEOUT_MS = 60_000;
/** How much of gh's failure line is kept in an answer or a lane note. */
export const GITHUB_READ_ERROR_LIMIT = 300;

/** What GitHub reports for one pull request: its state, whether it is a draft and whether it is merged, or why the
 * read did not go through. */
export type FactoryPullRequestObservation =
  | { ok: true; state: string; draft: boolean; merged: boolean }
  | { ok: false; error: string };

/** What the engine may ask GitHub about a lane: read one pull request. It never writes. */
export type FactoryGitHubPort = {
  observe(input: { prUrl: string }): Promise<FactoryPullRequestObservation>;
};

/**
 * The lane's pull request: the href of its newest `pr` artifact that is an https GitHub pull request URL, or
 * undefined when the lane has recorded none. The ledger's artifacts are in record order, so the last match wins and
 * a loop-back's updated pull request is the one read.
 */
export function lanePullRequestUrl(state: Pick<FactoryState, "artifacts">, laneId: string): string | undefined {
  for (let index = state.artifacts.length - 1; index >= 0; index -= 1) {
    const artifact = state.artifacts[index]!;
    if (artifact.laneId !== laneId || artifact.kind !== "pr") continue;
    const href = artifact.href?.trim();
    if (href !== undefined && isPullRequestUrl(href)) return href;
  }
  return undefined;
}

/** One `gh` invocation: its exit status and both streams, whether or not the command exited non-zero. */
type GhRun = { code: number; stdout: string; stderr: string; spawnError?: string };

function runGh(command: string, env: NodeJS.ProcessEnv, args: readonly string[], timeoutMs: number): Promise<GhRun> {
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { env: { ...env, ...GH_ENV }, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ code: 0, stdout, stderr });
          return;
        }
        const code = (error as NodeJS.ErrnoException & { code?: number | string }).code;
        if (typeof code === "number") {
          resolve({ code, stdout, stderr });
          return;
        }
        // The executable itself could not be run: report it the way the integrations do, without a stack.
        const spawn = code === "ENOENT" ? GITHUB_CLI_REQUIRED : error.message;
        resolve({ code: 1, stdout, stderr, spawnError: spawn });
      },
    );
  });
}

/** The first meaningful line of gh's failure output, its marker stripped and the line clipped. */
export function ghFailureLine(stdout: string, stderr: string, fallback: string): string {
  const lines = `${stderr}\n${stdout}`
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/gu, "")
    .split("\n")
    .map((line) => line.replace(/^[!X✗]\s*/u, "").trim())
    .filter((line) => line !== "");
  const line = lines[0] ?? fallback;
  return line.length <= GITHUB_READ_ERROR_LIMIT ? line : `${line.slice(0, GITHUB_READ_ERROR_LIMIT - 1).trimEnd()}…`;
}

/** What `gh pr view <url> --json state,isDraft` answered: the pull request's state and whether it is a draft. */
type PullRequestView = { state: string; draft: boolean };

function parsePullRequestView(stdout: string): PullRequestView | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const record = parsed as { state?: unknown; isDraft?: unknown };
  if (typeof record.state !== "string" || record.state.trim() === "") return undefined;
  return { state: record.state.trim().toUpperCase(), draft: record.isDraft === true };
}

/**
 * Build the engine's GitHub port: one read of a pull request through the operator's GitHub CLI. `command` defaults
 * to `HUI_GITHUB_CLI` and then `gh`; tests and the E2E gateway point it at a fake. Only `gh pr view <url> --json
 * state,isDraft` ever runs: no pull request is marked ready, merged, closed or otherwise written.
 */
export function createGitHubPullRequestObserver(options: {
  command?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
} = {}): FactoryGitHubPort {
  const command = options.command ?? process.env["HUI_GITHUB_CLI"] ?? "gh";
  const env = options.env ?? process.env;
  const timeoutMs = options.timeoutMs ?? GITHUB_READ_TIMEOUT_MS;

  const gh = async (args: readonly string[]): Promise<GhRun> => await runGh(command, env, args, timeoutMs);

  return {
    async observe({ prUrl }): Promise<FactoryPullRequestObservation> {
      const url = prUrl.trim();
      if (!isPullRequestUrl(url)) {
        return { ok: false, error: `Not an https://github.com/<owner>/<repo>/pull/<number> URL: "${url.slice(0, 120)}".` };
      }
      const result = await gh(["pr", "view", url, "--json", "state,isDraft"]);
      if (result.spawnError !== undefined) return { ok: false, error: result.spawnError };
      if (result.code !== 0) {
        return { ok: false, error: ghFailureLine(result.stdout, result.stderr, `gh pr view exited with code ${String(result.code)}.`) };
      }
      const parsed = parsePullRequestView(result.stdout);
      if (parsed === undefined) return { ok: false, error: "gh pr view did not answer a pull request state." };
      return { ok: true, state: parsed.state, draft: parsed.draft, merged: parsed.state === "MERGED" };
    },
  };
}
