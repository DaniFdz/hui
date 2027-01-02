/**
 * The one shape the Software Factory accepts for a pull request: an https GitHub pull request URL. The shepherd
 * watcher's command runs only against a URL of that shape, so validation lives in one place that both read it — the
 * watcher glue (`shepherd.ts`) and the pull request read an answered card's GitHub step makes
 * (`github-actions.ts`) — and the label a card or a lane note shows for one (`owner/repo#number`) is the same read.
 * It also owns the `SHEPHERD_PURPOSE_PREFIX` every shepherd watcher's purpose starts with, so leaf modules that
 * recognise a shepherd watcher (`shepherd.ts`, `settle-guard.ts`) share it without importing the watcher glue.
 */
const GITHUB_PR_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[0-9]+$/u;

/** Whether a string is an https GitHub pull request URL: the only pull request a Factory watcher or an answered
 * card's read accepts. */
export function isPullRequestUrl(url: string): boolean {
  return GITHUB_PR_URL.test(url.trim());
}

function clip(value: string, max: number): string {
  const clean = value.trim();
  if (clean.length <= max) return clean;
  return max <= 1 ? clean.slice(0, max) : `${clean.slice(0, max - 1).trimEnd()}…`;
}

/** The watcher purpose every shepherd watcher's starts with, so the lane's own watcher is recognisable. */
export const SHEPHERD_PURPOSE_PREFIX = "Shepherd PR";

/** The `owner/repo#number` a GitHub pull request URL names, or the URL itself when it cannot be read. */
export function pullRequestLabel(prUrl: string): string {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/([0-9]+)$/u.exec(prUrl.trim());
  return match ? `${match[1]}#${match[2]}` : clip(prUrl, 200);
}
