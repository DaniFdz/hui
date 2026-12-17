import assert from "node:assert/strict";
import { test } from "vitest";
import {
  artifactKindLabel,
  artifactLinkHost,
  artifactSignature,
  formatArtifactBytes,
  formatRelativeArtifactTime,
  inlineArtifactCall,
  isGitHubArtifactUrl,
  parseArtifactReference,
} from "./artifacts.ts";

test("artifactKindLabel describes every artifact and media kind", () => {
  assert.equal(artifactKindLabel("pr"), "Pull request");
  assert.equal(artifactKindLabel("mermaid"), "Mermaid");
  assert.equal(artifactKindLabel("html"), "HTML POC");
  assert.equal(artifactKindLabel("markdown"), "Markdown");
  assert.equal(artifactKindLabel("link"), "Link");
  assert.equal(artifactKindLabel("media", "image"), "Image");
  assert.equal(artifactKindLabel("media", "video"), "Video");
  assert.equal(artifactKindLabel("media", "audio"), "Audio");
  assert.equal(artifactKindLabel("media", "file"), "File");
});

test("artifactSignature changes when ids, versions or timestamps change", () => {
  const base = [{ id: "pr", version: 1, updatedAt: "2026-01-01T00:00:00.000Z" }];
  assert.notEqual(artifactSignature(base), artifactSignature([{ ...base[0]!, version: 2 }]));
  assert.equal(artifactSignature([]), "");
});

test("formatArtifactBytes and formatRelativeArtifactTime produce compact labels", () => {
  assert.equal(formatArtifactBytes(512), "512 B");
  assert.equal(formatArtifactBytes(1536), "1.50 KB");
  assert.equal(formatArtifactBytes(5 * 1024 * 1024), "5 MB");

  const now = Date.parse("2026-01-02T12:00:00.000Z");
  assert.equal(formatRelativeArtifactTime("2026-01-02T11:59:55.000Z", now), "just now");
  assert.equal(formatRelativeArtifactTime("2026-01-02T11:59:30.000Z", now), "30s ago");
  assert.equal(formatRelativeArtifactTime("2026-01-02T11:45:00.000Z", now), "15m ago");
  assert.equal(formatRelativeArtifactTime("2026-01-02T09:00:00.000Z", now), "3h ago");
  assert.equal(formatRelativeArtifactTime("2026-01-01T00:00:00.000Z", now), "1d ago");
});

test("URL helpers identify GitHub links and extract hosts safely", () => {
  assert.equal(artifactLinkHost("https://github.com/org/repo/pull/42"), "github.com");
  assert.equal(isGitHubArtifactUrl("https://github.com/org/repo/pull/42"), true);
  assert.equal(isGitHubArtifactUrl("https://example.com/preview"), false);
  assert.equal(isGitHubArtifactUrl(undefined), false);
});

test("parseArtifactReference and inlineArtifactCall recognize artifact chips and inline tool calls", () => {
  assert.equal(parseArtifactReference("artifact:poc"), "poc");
  assert.equal(parseArtifactReference("artifact:pr-12_v2.0"), "pr-12_v2.0");
  assert.equal(parseArtifactReference("artifact:bad slug"), undefined);
  assert.equal(parseArtifactReference("src/lib/x.ts"), undefined);

  // Silent background upsert stays folded
  assert.equal(inlineArtifactCall({
    kind: "tool", name: "artifact", status: "succeeded",
    args: { action: "upsert", id: "pr" },
    details: { status: "updated", artifact: { id: "pr", kind: "pr", title: "PR #1" } },
  }), undefined);

  // Upsert with inline: true or action: "show" becomes an inline live preview
  assert.deepEqual(inlineArtifactCall({
    kind: "tool", name: "artifact", status: "succeeded",
    args: { action: "show", id: "poc" },
    details: { status: "shown", inline: true, artifact: { id: "poc", kind: "html", title: "POC" } },
  }), { artifactId: "poc", title: "POC", kind: "html", pending: false });

  // Running show / inline upsert shows pending preview
  assert.deepEqual(inlineArtifactCall({
    kind: "tool", name: "artifact", status: "running",
    args: { action: "upsert", id: "poc", kind: "html", title: "POC", inline: true },
  }), { artifactId: "poc", title: "POC", kind: "html", pending: true });

  // Failed call stays an ordinary failed tool row
  assert.equal(inlineArtifactCall({
    kind: "tool", name: "artifact", status: "failed", failed: true,
    args: { action: "show", id: "missing" },
  }), undefined);
});
