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

/** A number a question names with `#`, which has to stand alone: `#7` is not the start of `#70`, `#7a` or `#7_1`. At
 * most nine digits, so a longer run of them never matches and the scan cannot backtrack past it. */
const NUMBER_MENTION = /#(\d{1,9})(?![0-9A-Za-z_])/gu;

/**
 * The parts of one question's words, split around the pull requests it names: `"PR #663 is open"` reads as its words,
 * the pull request #663, and its words again. A mention has to stand alone — not the first digits of a longer word such
 * as `#1a2b3c` — and its digits have to be that pull request's number written plainly, so `#007` stays the question's
 * own words instead of becoming a link reading `#7`. Only a number one of the given pull requests carries is linked,
 * and the first pull request with that number is the one a mention links. Text that names none of them is the whole
 * text as it was, in one part; empty words are no parts at all.
 */
export function pullRequestMentions(text: string, pullRequests: readonly SessionPullRequest[]): readonly PullRequestMention[] {
  const byNumber = new Map<number, SessionPullRequest>();
  for (const pullRequest of pullRequests) if (!byNumber.has(pullRequest.number)) byNumber.set(pullRequest.number, pullRequest);
  const parts: PullRequestMention[] = [];
  // One pass over the words: every match is looked up once, and the words between matches are kept as they are.
  let at = 0;
  for (const match of text.matchAll(NUMBER_MENTION)) {
    const digits = match[1]!;
    // The link draws the pull request's number, so the question's digits have to be that number already: linking `#007`
    // would change the number the question wrote.
    if (String(Number(digits)) !== digits) continue;
    const pullRequest = byNumber.get(Number(digits));
    if (!pullRequest) continue;
    if (match.index > at) parts.push({ text: text.slice(at, match.index) });
    parts.push({ pullRequest });
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}
