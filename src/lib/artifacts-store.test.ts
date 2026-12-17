import assert from "node:assert/strict";
import { afterEach, test } from "vitest";
import {
  clearArtifactSummaries,
  consumeArtifactReveal,
  loadSessionArtifacts,
  onArtifactReveal,
  onSessionArtifacts,
  recordArtifactSummaries,
  requestArtifactReveal,
  sessionArtifactCount,
  sessionArtifactSignature,
  sessionArtifactSummaries,
  sessionArtifactSummary,
} from "./artifacts-store.ts";

afterEach(() => {
  clearArtifactSummaries();
});

test("artifacts-store notifies listeners only when summaries actually change", () => {
  const notified: string[] = [];
  const stop = onSessionArtifacts((id) => notified.push(id));
  try {
    const first = [{
      id: "pr",
      kind: "pr" as const,
      title: "PR #1",
      url: "https://github.com/org/repo/pull/1",
      version: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    }];
    recordArtifactSummaries("s1", first);
    assert.equal(sessionArtifactCount("s1"), 1);
    assert.equal(sessionArtifactSummaries("s1")[0]?.id, "pr");
    assert.deepEqual(notified, ["s1"]);

    // Identical snapshot does not fire a redundant notification
    recordArtifactSummaries("s1", first);
    assert.deepEqual(notified, ["s1"]);

    // Version bump notifies listeners
    const updated = [{ ...first[0]!, version: 2, updatedAt: "2026-01-01T00:01:00.000Z" }];
    recordArtifactSummaries("s1", updated);
    assert.equal(notified.length, 2);
    assert.notEqual(sessionArtifactSignature("s1"), "");

    // Empty clears the session entry and notifies once
    recordArtifactSummaries("s1", []);
    assert.equal(sessionArtifactCount("s1"), 0);
    assert.equal(sessionArtifactSignature("s1"), "");
    assert.equal(notified.length, 3);
  } finally {
    stop();
  }
});

test("artifacts-store deduplicates full loads per signature and hands off reveal requests", async () => {
  let calls = 0;
  const artifact = {
    id: "poc",
    kind: "html" as const,
    title: "POC",
    content: "<div>Hi</div>",
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  recordArtifactSummaries("s1", [{
    id: artifact.id,
    kind: artifact.kind,
    title: artifact.title,
    version: artifact.version,
    createdAt: artifact.createdAt,
    updatedAt: artifact.updatedAt,
  }]);
  assert.equal(sessionArtifactSummary("s1", "poc")?.title, "POC");

  const fetcher = async () => {
    calls += 1;
    return [artifact];
  };
  const [a, b] = await Promise.all([
    loadSessionArtifacts("s1", { fetcher }),
    loadSessionArtifacts("s1", { fetcher }),
  ]);
  assert.equal(calls, 1);
  assert.equal(a.length, 1);
  assert.equal(b.length, 1);

  const reveals: Array<[string, string]> = [];
  const stopReveal = onArtifactReveal((sid, aid) => reveals.push([sid, aid]));
  try {
    requestArtifactReveal("s1", "poc");
    assert.deepEqual(reveals, [["s1", "poc"]]);
    assert.equal(consumeArtifactReveal("s1"), "poc");
    assert.equal(consumeArtifactReveal("s1"), undefined);
  } finally {
    stopReveal();
  }
});
