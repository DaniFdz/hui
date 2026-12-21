/**
 * The Software Factory's GitHub write actions: what the gateway itself does on GitHub when the operator answers a
 * decision card whose option names one. Two actions exist and only two — `mark-ready`, which flips the lane's draft
 * pull request ready for review (`gh pr ready`), and `merge`, which marks it ready when it still is a draft and then
 * merges it (`gh pr merge --squash --delete-branch`, the same command the shepherd node runs once an approval is in).
 *
 * `lanePullRequestUrl` finds the pull request of a lane: the newest `pr` artifact in the ledger whose href is an
 * https GitHub pull request URL. `createGitHubPullRequestActions` builds the port the engine calls, running the
 * operator's own GitHub CLI (`HUI_GITHUB_CLI`, else `gh`) with an argument array — never a shell — and answering what
 * GitHub now reports (`state`, `draft`, `merged`) or why the write did not go through, as one clipped line of gh's
 * own error. Every step reads the pull request back before it writes: a merged pull request is left alone, a closed
 * one is refused rather than reopened, and a merge only counts once `gh pr view` says `MERGED`, so a queued or
 * refused merge is reported as what it is instead of assumed.
 */
import { execFile } from "node:child_process";

import { GH_ENV, GITHUB_CLI_REQUIRED } from "../integrations/github.ts";
import { isPullRequestUrl } from "./pull-request-url.ts";
import type { FactoryDecisionOptionAction, FactoryState } from "./state-machine.ts";

/** How long one `gh` call may take before it is killed and reported as a failure. */
export const GITHUB_ACTION_TIMEOUT_MS = 60_000;
/** How much of gh's failure line is kept in an answer or a lane note. */
export const GITHUB_ACTION_ERROR_LIMIT = 300;

/** What one GitHub action did: what GitHub reports now, or why it did not go through. */
export type FactoryGitHubActionResult =
  | { ok: true; state: string; draft: boolean; merged: boolean }
  | { ok: false; error: string; state?: string; draft?: boolean; merged?: boolean };

/** What the engine may ask GitHub to do: exactly these two writes, on exactly one pull request of the lane. */
export type FactoryGitHubPort = {
  perform(input: { action: FactoryDecisionOptionAction; prUrl: string }): Promise<FactoryGitHubActionResult>;
};

/**
 * The lane's pull request: the href of its newest `pr` artifact that is an https GitHub pull request URL, or
 * undefined when the lane has recorded none. The ledger's artifacts are in record order, so the last match wins and
 * a loop-back's updated pull request is the one acted on.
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
  return line.length <= GITHUB_ACTION_ERROR_LIMIT ? line : `${line.slice(0, GITHUB_ACTION_ERROR_LIMIT - 1).trimEnd()}…`;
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
 * Build the engine's GitHub port over the operator's GitHub CLI. `command` defaults to `HUI_GITHUB_CLI` and then
 * `gh`; tests and the E2E gateway point it at a fake. Nothing is written outside the pull request the caller named:
 * the view is a read, `ready` only un-drafts it, and `merge` runs `--squash --delete-branch` exactly once.
 */
export function createGitHubPullRequestActions(options: {
  command?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
} = {}): FactoryGitHubPort {
  const command = options.command ?? process.env["HUI_GITHUB_CLI"] ?? "gh";
  const env = options.env ?? process.env;
  const timeoutMs = options.timeoutMs ?? GITHUB_ACTION_TIMEOUT_MS;

  const gh = async (args: readonly string[]): Promise<GhRun> => await runGh(command, env, args, timeoutMs);

  const view = async (prUrl: string): Promise<{ ok: true; view: PullRequestView } | { ok: false; error: string; view?: PullRequestView }> => {
    const result = await gh(["pr", "view", prUrl, "--json", "state,isDraft"]);
    if (result.spawnError !== undefined) return { ok: false, error: result.spawnError };
    if (result.code !== 0) {
      return { ok: false, error: ghFailureLine(result.stdout, result.stderr, `gh pr view exited with code ${String(result.code)}.`) };
    }
    const parsed = parsePullRequestView(result.stdout);
    if (parsed === undefined) return { ok: false, error: "gh pr view did not answer a pull request state." };
    return { ok: true, view: parsed };
  };

  return {
    async perform({ action, prUrl }): Promise<FactoryGitHubActionResult> {
      const url = prUrl.trim();
      if (!isPullRequestUrl(url)) {
        return { ok: false, error: `Not an https://github.com/<owner>/<repo>/pull/<number> URL: "${url.slice(0, 120)}".` };
      }
      const before = await view(url);
      if (!before.ok) return { ok: false, error: before.error };
      const current = before.view;
      if (current.state === "MERGED") return { ok: true, state: current.state, draft: false, merged: true };
      if (current.state === "CLOSED") {
        return { ok: false, error: "GitHub reports the pull request closed without merging.", state: current.state, draft: current.draft, merged: false };
      }
      if (current.draft) {
        const ready = await gh(["pr", "ready", url]);
        if (ready.spawnError !== undefined) return { ok: false, error: ready.spawnError, state: current.state, draft: current.draft, merged: false };
        if (ready.code !== 0) {
          return {
            ok: false,
            error: ghFailureLine(ready.stdout, ready.stderr, `gh pr ready exited with code ${String(ready.code)}.`),
            state: current.state,
            draft: current.draft,
            merged: false,
          };
        }
      }
      if (action === "merge") {
        const merged = await gh(["pr", "merge", url, "--squash", "--delete-branch"]);
        if (merged.spawnError !== undefined) return { ok: false, error: merged.spawnError };
        if (merged.code !== 0) {
          return {
            ok: false,
            error: ghFailureLine(merged.stdout, merged.stderr, `gh pr merge exited with code ${String(merged.code)}.`),
            state: current.state,
            draft: false,
            merged: false,
          };
        }
      }
      const after = await view(url);
      if (!after.ok) return { ok: false, error: after.error };
      const now = after.view;
      if (action === "merge" && now.state !== "MERGED") {
        return {
          ok: false,
          error: `GitHub reports the pull request ${now.state} after the merge command.`,
          state: now.state,
          draft: now.draft,
          merged: false,
        };
      }
      return { ok: true, state: now.state, draft: now.draft, merged: now.state === "MERGED" };
    },
  };
}
