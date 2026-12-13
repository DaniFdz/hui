/**
 * Formats pull-request references, states and accessible labels in the browser, and finds the pull requests a piece of
 * a session's own words names by number, so a card can link one where it is read.
 */
import type { PullRequestState, SessionPullRequest } from "../api/schema/github.ts";

export function pullRequestReference(pullRequest: Pick<SessionPullRequest, "repository" | "number">): string {
  return `${pullRequest.repository}#${pullRequest.number}`;
}

export function pullRequestStateLabel(state: PullRequestState | undefined): string {
  switch (state) {
    case "open": return "Open";
    case "draft": return "Draft";
    case "merged": return "Merged";
    case "closed": return "Closed";
    default: return "Status unavailable";
  }
}

export function pullRequestAccessibleLabel(pullRequest: SessionPullRequest): string {
  const title = pullRequest.title ? `: ${pullRequest.title}` : "";
  return `Pull request ${pullRequestReference(pullRequest)}, ${pullRequestStateLabel(pullRequest.state).toLocaleLowerCase()}${title}`;
}

/** One part of a question's words: its text, or a pull request the words name by number. */
export type PullRequestMention = { text: string } | { pullRequest: SessionPullRequest };

/** A number a question names with `#`, which has to stand alone: `#7` is not the start of `#70`. At most nine digits,
 * so a longer run of them never matches and the scan cannot backtrack past it. */
const NUMBER_MENTION = /#(\d{1,9})(?!\d)/gu;

/**
 * The parts of one question's words, split around the pull requests it names: `"PR #663 is open"` reads as its words,
 * the pull request #663, and its words again. Only a number one of the given pull requests carries is linked, and the
 * first pull request with that number is the one a mention links. Text that names none of them is the whole text as it
 * was, in one part; empty words are no parts at all.
 */
export function pullRequestMentions(text: string, pullRequests: readonly SessionPullRequest[]): readonly PullRequestMention[] {
  const byNumber = new Map<number, SessionPullRequest>();
  for (const pullRequest of pullRequests) if (!byNumber.has(pullRequest.number)) byNumber.set(pullRequest.number, pullRequest);
  const parts: PullRequestMention[] = [];
  // One pass over the words: every match is looked up once, and the words between matches are kept as they are.
  let at = 0;
  for (const match of text.matchAll(NUMBER_MENTION)) {
    const pullRequest = byNumber.get(Number(match[1]));
    if (!pullRequest) continue;
    if (match.index > at) parts.push({ text: text.slice(at, match.index) });
    parts.push({ pullRequest });
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}
