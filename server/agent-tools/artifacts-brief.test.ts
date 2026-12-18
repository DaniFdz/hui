import assert from "node:assert/strict";
import { test } from "vitest";
import { ARTIFACTS_BRIEF_LIMIT, artifactsBriefSection } from "./artifacts-brief.ts";
import type { ArtifactSummary } from "../api/artifacts.ts";

const NOW = new Date("2026-05-01T12:00:00.000Z");

/** One artifact, `ageMs` old at NOW. */
function summary(id: string, ageMs: number, overrides: Partial<ArtifactSummary> = {}): ArtifactSummary {
  const updatedAt = new Date(NOW.getTime() - ageMs).toISOString();
  return {
    id, kind: "markdown", title: `Title of ${id}`, version: 1, createdAt: updatedAt, updatedAt, ...overrides,
  };
}

test("a conversation with no artifacts composes no section", () => {
  assert.equal(artifactsBriefSection([], NOW), undefined);
});

test("the section lists each artifact newest first with id, kind, version, title, summary and freshness", () => {
  const section = artifactsBriefSection([
    summary("status", 60_000, { title: "Status", summary: "Two checks passing.", version: 3 }),
    summary("pr", 10 * 60_000, { kind: "pr", title: "PR #42", url: "https://github.com/org/repo/pull/42" }),
  ], NOW);
  assert.ok(section);
  const lines = section.split("\n");
  assert.equal(lines[0], "## Artifacts");
  assert.match(section, /The operator follows this session from this conversation's Artifacts panel without reading its transcript/u);
  assert.match(section, /Keep them current with the `artifact` tool \(`action: "upsert"` and the same `id`\)/u);
  assert.equal(lines[3], "- `status` (markdown, v3, updated just now): Status — Two checks passing.");
  assert.equal(lines[4], "- `pr` (pr, v1, updated minutes ago): PR #42");
});

test("freshness is spelled in coarse words at each boundary", () => {
  const wordFor = (ageMs: number): string | undefined =>
    artifactsBriefSection([summary("status", ageMs)], NOW)?.split("\n").at(-1)?.match(/v1, ([^)]*)\)/u)?.[1];
  assert.equal(wordFor(-60_000), "updated just now", "a timestamp in the future reads as just updated");
  assert.equal(wordFor(4 * 60_000 + 59_000), "updated just now");
  assert.equal(wordFor(5 * 60_000), "updated minutes ago");
  assert.equal(wordFor(29 * 60_000 + 59_000), "updated minutes ago");
  assert.equal(wordFor(30 * 60_000), "updated over 30 minutes ago");
  assert.equal(wordFor(59 * 60_000 + 59_000), "updated over 30 minutes ago");
  assert.equal(wordFor(60 * 60_000), "updated over an hour ago");
  assert.equal(wordFor(5 * 60 * 60_000 + 59 * 60_000), "updated over an hour ago");
  assert.equal(wordFor(6 * 60 * 60_000), "updated over 6 hours ago");
  assert.equal(wordFor(23 * 60 * 60_000 + 59 * 60_000), "updated over 6 hours ago");
  assert.equal(wordFor(24 * 60 * 60_000), "updated over a day ago");
  assert.equal(artifactsBriefSection([summary("status", 0, { updatedAt: "not a date" })], NOW)?.split("\n").at(-1)?.match(/v1, ([^)]*)\)/u)?.[1], "updated just now");
});

test("an untouched panel keeps the same section until a freshness boundary, and changes word at it", () => {
  const artifacts = [summary("status", 20_000, { summary: "Running the tests." }), summary("pr", 40_000, { kind: "pr", url: "https://github.com/org/repo/pull/42" })];
  const first = artifactsBriefSection(artifacts, NOW);
  const sameBucket = artifactsBriefSection(artifacts, new Date(NOW.getTime() + 3 * 60_000));
  assert.ok(first);
  assert.equal(sameBucket, first, "no minute count, so nothing is upserted and the freshness words hold");
  const pastBoundary = artifactsBriefSection(artifacts, new Date(NOW.getTime() + 6 * 60_000));
  assert.ok(pastBoundary);
  assert.notEqual(pastBoundary, first, "the words are coarse, not constant: crossing five minutes rewrites them");
  assert.match(pastBoundary, /- `status` \(markdown, v1, updated minutes ago\): Title of status — Running the tests\./u);
});

test("a summary with a newline and a bullet, and an id with a newline, each stay on one line", () => {
  const section = artifactsBriefSection([
    summary("status", 60_000, { summary: "Tests running.\n- and then a bullet the model did not write." }),
    summary("bad\nid", 60_000, { title: "Injected title" }),
  ], NOW);
  assert.ok(section);
  const bullets = section.split("\n").filter((line) => line.startsWith("- "));
  assert.equal(bullets.length, 2, `one bullet line per artifact: ${bullets.join(" | ")}`);
  assert.match(section, /- `status` \(markdown, v1, updated just now\): Title of status — Tests running\. - and then a bullet the model did not write\./u);
  assert.match(section, /^- `bad id` \(markdown, v1, updated just now\): Injected title$/mu);
});

test("a conversation with thirty artifacts keeps whole lines, stays within the limit and says how many it hides", () => {
  const artifacts = Array.from({ length: 30 }, (_, index) => summary(`artifact-${index}`, index * 60_000, {
    title: `Artifact number ${index}`,
    summary: "A status note long enough that thirty of them cannot fit in one prompt section.",
  }));
  const section = artifactsBriefSection(artifacts, NOW);
  assert.ok(section);
  assert.ok(section.length <= ARTIFACTS_BRIEF_LIMIT, `${section.length} characters`);
  const lines = section.split("\n");
  const hidden = lines.at(-1)?.match(/^- and (\d+) more in the panel: `artifact` with `action: "list"` reads them\.$/u);
  assert.ok(hidden, `a tail counting the hidden artifacts: ${lines.at(-1)}`);
  const listed = lines.filter((line) => line.startsWith("- `artifact-"));
  assert.equal(listed.length + Number(hidden[1]), artifacts.length, "every artifact is either listed or counted");
  for (const line of listed) assert.match(line, /^- `artifact-\d+` \(markdown, v1, updated (just now|minutes ago|over 30 minutes ago|over an hour ago)\): Artifact number \d+ — A status note long enough that thirty of them cannot fit in one prompt section\.$/u);
});
