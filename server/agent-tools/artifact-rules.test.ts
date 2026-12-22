/** Acceptance rules for the Artifacts store: canonical GitHub pull-request URLs, collapsed URL identity and the Mermaid diagram-type header. */
import assert from "node:assert/strict";
import { test } from "vitest";
import {
  artifactUrlIdentity,
  canonicalGitHubPullUrl,
  isReservedArtifactId,
  mermaidDiagramType,
} from "./artifact-rules.ts";

test("canonicalGitHubPullUrl accepts GitHub pull-request URLs and returns one spelling", () => {
  assert.equal(canonicalGitHubPullUrl("https://github.com/org/repo/pull/42"), "https://github.com/org/repo/pull/42");
  assert.equal(canonicalGitHubPullUrl("http://www.github.com/Org/Repo/pull/7/files?w=1#diff"), "https://github.com/Org/Repo/pull/7");
  assert.equal(canonicalGitHubPullUrl("https://github.com/org/repo/pull/42/commits"), "https://github.com/org/repo/pull/42");
  for (const raw of [
    "https://github.com/org/repo/issues/42",
    "https://github.com/org/repo",
    "https://github.com/org/repo/pulls/42",
    "https://github.com/org/repo/pull/0",
    "https://github.com/org/repo/pull/abc",
    "https://gitlab.com/org/repo/-/merge_requests/42",
    "https://example.com/org/repo/pull/42",
    "ftp://github.com/org/repo/pull/42",
    "https://user:pass@github.com/org/repo/pull/42",
    "not a url",
  ]) {
    assert.equal(canonicalGitHubPullUrl(raw), undefined, `${raw} is not a GitHub pull request URL`);
  }
});

test("artifactUrlIdentity collapses GitHub spellings and leaves other URLs in their URL form", () => {
  assert.equal(artifactUrlIdentity("https://github.com/org/repo/pull/42"), "github:org/repo#42");
  assert.equal(artifactUrlIdentity("http://www.github.com/ORG/REPO/pull/42/files?w=1#diff"), "github:org/repo#42");
  assert.equal(artifactUrlIdentity("https://github.com/org/repo/issues/42"), "github:org/repo#42");
  assert.equal(artifactUrlIdentity("https://github.com/Org/Repo"), "github:org/repo");
  assert.equal(artifactUrlIdentity("https://www.github.com/org/repo/"), "github:org/repo");
  assert.equal(artifactUrlIdentity("https://github.com/org/repo/blob/main/README.md"), "github:org/repo/blob/main/README.md");
  assert.notEqual(artifactUrlIdentity("https://example.com/A"), artifactUrlIdentity("https://example.com/a"));
  assert.equal(artifactUrlIdentity("https://example.com"), artifactUrlIdentity("https://example.com/"));
  assert.equal(artifactUrlIdentity("https://example.com/a"), "url:https://example.com/a");
});

test("mermaidDiagramType reads the header past comments, directives and front matter and refuses unknown types", () => {
  assert.equal(mermaidDiagramType("flowchart LR\n  A --> B"), "flowchart");
  assert.equal(mermaidDiagramType("\n graph TD\nA-->B"), "graph");
  assert.equal(mermaidDiagramType("%% a note\nsequenceDiagram\n  A->>B: hi"), "sequenceDiagram");
  assert.equal(mermaidDiagramType("%%{init: {'theme': 'dark'}}%%\n%% two\nclassDiagram\n  class A"), "classDiagram");
  assert.equal(mermaidDiagramType("---\ntitle: Status\n---\nstateDiagram-v2\n  [*] --> Ready"), "stateDiagram-v2");
  assert.equal(mermaidDiagramType("C4Context\n  title System"), "C4Context");
  assert.equal(mermaidDiagramType("xychart-beta\n  bar [1, 2]"), "xychart-beta");
  for (const source of [
    "",
    "%% only a comment\n",
    "flowchrt LR\n  A --> B",
    "just some prose",
    "flowchartxyz LR\n A --> B",
    "---\ntitle: Unclosed\nflowchart LR",
  ]) {
    assert.equal(mermaidDiagramType(source), undefined, `${JSON.stringify(source)} has no known diagram type`);
  }
});

test("factory- ids are reserved for the Factory mirror", () => {
  assert.equal(isReservedArtifactId("factory-e1060f9d"), true);
  assert.equal(isReservedArtifactId("pr"), false);
  assert.equal(isReservedArtifactId("Factory-e1060f9d"), false);
});
