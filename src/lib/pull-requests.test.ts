import assert from "node:assert/strict";
import { test } from "vitest";

import { pullRequestAccessibleLabel, pullRequestMentions, pullRequestReference } from "./pull-requests.ts";
import type { SessionPullRequest } from "../api/schema/github.ts";

const pr = (number: number, patch: Partial<SessionPullRequest> = {}): SessionPullRequest => ({
  repository: "acme/web", number, url: `https://github.com/acme/web/pull/${number}`, ...patch,
});

test("labels expose repo#number, confirmed state and title", () => {
  assert.equal(pullRequestReference(pr(12)), "acme/web#12");
  assert.equal(pullRequestAccessibleLabel(pr(12, { state: "merged", title: "Add badges" })), "Pull request acme/web#12, merged: Add badges");
  assert.equal(pullRequestAccessibleLabel(pr(3)), "Pull request acme/web#3, status unavailable");
});

test("a question's words split around the pull request they name by number", () => {
  assert.deepEqual(pullRequestMentions("PR #663 is open, draft and mergeable. How should I proceed?", [pr(663)]), [
    { text: "PR " },
    { pullRequest: pr(663) },
    { text: " is open, draft and mergeable. How should I proceed?" },
  ], "the number becomes a link and the words around it stay as they were");
  assert.deepEqual(pullRequestMentions("#663", [pr(663)]), [{ pullRequest: pr(663) }], "a question that is only the number links it");
});

test("a number that only starts with one of the session's is not linked", () => {
  assert.deepEqual(pullRequestMentions("PR #70 is open", [pr(7)]), [{ text: "PR #70 is open" }],
    "#70 is another pull request, so the #7 inside it names nothing of this session's");
  assert.deepEqual(pullRequestMentions("#7", [pr(7)]), [{ pullRequest: pr(7) }], "the number itself still links");
});

test("a number no pull request of the session names stays the question's own words", () => {
  assert.deepEqual(pullRequestMentions("PR #900 is open", [pr(663)]), [{ text: "PR #900 is open" }]);
  assert.deepEqual(pullRequestMentions("Which scope should the retry cover?", [pr(663)]),
    [{ text: "Which scope should the retry cover?" }], "words that name none of them are one part, drawn as they were");
  assert.deepEqual(pullRequestMentions("PR #900 is open", []), [{ text: "PR #900 is open" }],
    "a session that opened nothing links nothing");
});

test("each of the session's pull requests is linked where the question names it", () => {
  assert.deepEqual(pullRequestMentions("Land #12 before #663, then the follow-up #12", [pr(663), pr(12, { repository: "acme/docs" })]), [
    { text: "Land " },
    { pullRequest: pr(12, { repository: "acme/docs" }) },
    { text: " before " },
    { pullRequest: pr(663) },
    { text: ", then the follow-up " },
    { pullRequest: pr(12, { repository: "acme/docs" }) },
  ], "every number the session opened links, in the order it is named");
});

test("empty words make no parts, and a number opened twice links its first pull request", () => {
  assert.deepEqual(pullRequestMentions("", [pr(663)]), []);
  assert.deepEqual(pullRequestMentions("", []), []);
  assert.deepEqual(pullRequestMentions("#663", [pr(663), pr(663, { repository: "acme/docs" })]), [{ pullRequest: pr(663) }]);
});
