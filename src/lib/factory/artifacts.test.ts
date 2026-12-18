/**
 * The Software Factory adapter onto the shared Artifacts renderer: which Factory artifact and evidence item becomes
 * which shared payload (a PR embed, a link card, zoomable media, a Markdown body), the stable identity and stamps
 * every adapted payload carries, the items the shared renderer has nothing to draw for, the fence a diff is wrapped in,
 * and the href rule a plain fallback anchor uses.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { FactoryArtifact, FactoryDecisionEvidence } from "../../api/schema/factory.ts";
import { factoryArtifactBody, factoryEvidenceBody, safeLinkHref } from "./artifacts.ts";

const AT = "2026-12-17T10:00:00.000Z";

function artifact(overrides: Partial<FactoryArtifact> = {}): FactoryArtifact {
  return { id: "art-1", laneId: "lane-1", stageId: "verify", kind: "note", label: "Note", createdAt: AT, ...overrides };
}

function evidence(overrides: Partial<FactoryDecisionEvidence> = {}): FactoryDecisionEvidence {
  return { kind: "screenshot", label: "Inbox after merge", ...overrides };
}

test("a pull request artifact adapts to the shared PR embed and a preview to a link card, both stamped from its own id", () => {
  const pr = factoryArtifactBody(artifact({ kind: "pr", label: "Pull request", href: "https://github.com/owner/repo/pull/42" }));
  assert.deepEqual(pr, {
    id: "art-1",
    kind: "pr",
    title: "Pull request",
    url: "https://github.com/owner/repo/pull/42",
    version: 1,
    createdAt: AT,
    updatedAt: AT,
  });

  const preview = factoryArtifactBody(artifact({ kind: "preview", label: "Preview", href: "https://preview.example.com/lane-1" }));
  assert.equal(preview?.kind, "link", "a preview draws through the shared link card");
  assert.equal(preview?.url, "https://preview.example.com/lane-1");

  for (const href of ["/artifacts/lane-1/preview.html", "file:///tmp/preview.html", ""]) {
    assert.equal(factoryArtifactBody(artifact({ kind: "preview", href })), undefined, `${href || "an empty href"} is not an embeddable link`);
  }
});

test("a staged screenshot becomes zoomable media when the gateway stages it or inlines it, and a remote image is never auto-loaded", () => {
  for (const href of ["/__hui/media/m1/inbox.png", "data:image/png;base64,AAAA"]) {
    const body = factoryArtifactBody(artifact({ kind: "screenshot", label: "Inbox after merge", href }));
    assert.equal(body?.kind, "media", `${href} is an image the shared renderer draws`);
    assert.equal(body?.title, "Inbox after merge", "the row's label stays the title");
    assert.deepEqual(body?.media && { kind: body.media.kind, mimeType: body.media.mimeType, size: body.media.size, url: body.media.url }, {
      kind: "image",
      mimeType: "image/png",
      size: 0,
      url: href,
    });
    assert.ok(body?.media?.name, "the media has a filename for the viewer to show");
  }
  assert.equal(
    factoryArtifactBody(artifact({ kind: "screenshot", label: "Shot", href: "https://cdn.example.com/shots/inbox.png?v=2" })),
    undefined,
    "a remote screenshot is not auto-loaded: drawing the card puts no third-party image request on the page",
  );
  assert.equal(
    factoryArtifactBody(artifact({ kind: "screenshot", label: "Shot", href: "/__hui/media/m1/inbox.png?v=2" }))?.media?.name,
    "inbox.png",
    "a media route names the image from its own basename, without its query",
  );
  assert.equal(factoryArtifactBody(artifact({ kind: "screenshot", label: "Shot", href: "data:image/png;base64,AAAA" }))?.media?.name, "Shot");
  assert.equal(factoryArtifactBody(artifact({ kind: "screenshot", href: "/artifacts/lane-1/verify/shot.png" })), undefined, "a screenshot the browser cannot draw stays the row's own fallback");
});

test("an artifact with a body adapts to Markdown, and a diff is fenced as a diff once", () => {
  for (const kind of ["plan", "test-report", "review", "note"] as const) {
    const body = factoryArtifactBody(artifact({ kind, label: `Report ${kind}`, content: "## Suites\n\nAll passed." }));
    assert.equal(body?.kind, "markdown", `${kind} draws through the shared Markdown body`);
    assert.equal(body?.content, "## Suites\n\nAll passed.", "the content is handed over as it arrived");
  }

  const diff = factoryArtifactBody(artifact({ kind: "diff", label: "store.diff", content: "--- a/store.ts\n+++ b/store.ts\n" }));
  assert.equal(diff?.kind, "markdown");
  assert.equal(diff?.content, "```diff\n--- a/store.ts\n+++ b/store.ts\n```");

  const fenced = factoryArtifactBody(artifact({ kind: "diff", label: "store.diff", content: "```diff\n-old\n+new\n```" }));
  assert.equal(fenced?.content, "```diff\n-old\n+new\n```", "an already fenced diff is not fenced twice");

  const inner = factoryArtifactBody(artifact({ kind: "diff", label: "store.diff", content: "+```ts\n+const store = 1;\n+```\n+tail" }));
  assert.equal(
    inner?.content,
    "````diff\n+```ts\n+const store = 1;\n+```\n+tail\n````",
    "a diff carrying its own fences is wrapped in a longer one, so the rest is not left as Markdown prose",
  );
  assert.equal(
    factoryArtifactBody(artifact({ kind: "diff", label: "store.diff", content: "````diff\n```ts\nconst store = 1;\n```\n````" }))?.content,
    "````diff\n```ts\nconst store = 1;\n```\n````",
    "a complete fenced block closing at its own length is left as it arrived",
  );
  assert.equal(
    factoryArtifactBody(artifact({ kind: "diff", label: "store.diff", content: "```ts\nconst store = 1;" }))?.content,
    "````diff\n```ts\nconst store = 1;\n````",
    "an opener with no closing fence is not treated as a fenced block",
  );
});

test("a plain fallback anchor only ever gets an http(s) or root-relative href", () => {
  for (const href of ["https://preview.example.com/lane-1", "http://localhost:4310/x", "/__hui/media/m1/inbox.png", "/artifacts/lane-1/store.diff"]) {
    assert.equal(safeLinkHref(href), href, `${href} is safe to put in an anchor`);
  }
  assert.equal(safeLinkHref("  https://preview.example.com/lane-1  "), "https://preview.example.com/lane-1", "the href is trimmed");
  for (const href of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html;base64,AAAA", "vbscript:msgbox(1)", "file:///tmp/x.png", "//evil.example.com/x", "artifacts/lane-1/store.diff", "", "   ", undefined]) {
    assert.equal(safeLinkHref(href), undefined, `${href === undefined ? "an absent href" : JSON.stringify(href)} is never an anchor`);
  }
});

test("an artifact with neither a usable link nor content adapts to nothing, so its row keeps the plain fallback", () => {
  assert.equal(factoryArtifactBody(artifact({ path: "/artifacts/lane-1/verify/1/report.md" })), undefined);
  assert.equal(factoryArtifactBody(artifact({ content: "   \n\n" })), undefined, "whitespace is not a body");
});

test("evidence adapts a staged screenshot to media and a diff or preview link to a link card, and nothing else", () => {
  const shot = factoryEvidenceBody(evidence({ href: "/__hui/media/m1/inbox.png" }));
  assert.equal(shot?.kind, "media");
  assert.equal(shot?.media?.kind, "image");
  assert.equal(shot?.media?.url, "/__hui/media/m1/inbox.png");
  assert.equal(shot?.title, "Inbox after merge");
  assert.match(shot?.id ?? "", /^evidence-screenshot-/u, "evidence carries no id, so its own kind and link name it");

  for (const kind of ["diff", "preview"] as const) {
    const link = factoryEvidenceBody(evidence({ kind, label: "Preview build", href: "https://preview.example.com/lane-1" }));
    assert.equal(link?.kind, "link", `${kind} draws through the shared link card`);
    assert.equal(link?.url, "https://preview.example.com/lane-1");
  }

  assert.equal(factoryEvidenceBody(evidence({ kind: "diff", label: "store.diff", href: "/artifacts/lane-1/store.diff" })), undefined, "a path is the card's own link");
  assert.equal(factoryEvidenceBody(evidence({ href: "https://cdn.example.com/shots/inbox.png" })), undefined, "an evidence screenshot never auto-loads a remote image");
  assert.equal(factoryEvidenceBody(evidence({ kind: "diff", label: "store.diff", summary: "+120 -40" })), undefined, "a summary stays the card's own Markdown");
  assert.equal(factoryEvidenceBody(evidence({ kind: "arena-option", label: "Candidate B", href: "https://github.com/owner/repo/pull/42" })), undefined);
  assert.equal(factoryEvidenceBody(evidence({ kind: "screenshot", label: "Inbox" })), undefined, "a screenshot with no image draws nothing here");
});

test("an evidence id is stable for the same item and distinct for two different ones", () => {
  const first = factoryEvidenceBody(evidence({ href: "/__hui/media/m1/a b.png" }));
  const same = factoryEvidenceBody(evidence({ href: "/__hui/media/m1/a b.png" }));
  const other = factoryEvidenceBody(evidence({ href: "/__hui/media/m1/other.png" }));
  assert.equal(first?.id, same?.id);
  assert.notEqual(first?.id, other?.id);
  assert.match(first?.id ?? "", /^[A-Za-z0-9._-]+$/u, "the id is a plain token, never raw URL punctuation");
});
