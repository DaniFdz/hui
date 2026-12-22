/**
 * The shared questionnaire preview resolver: proof precedence (image, video, Mermaid, sandboxed HTML, Markdown), and
 * the media URL rule that keeps a card from fetching a remote image or video (the same rule `lib/factory/artifacts.ts`
 * enforces for artifact screenshots).
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import { isPreviewImageUrl, isPreviewVideoUrl, questionnairePreview } from "./questionnaire-preview.ts";

test("a preview offers its richest proof: image, video, Mermaid, sandboxed HTML or Markdown", () => {
  assert.equal(questionnairePreview(undefined), undefined);
  assert.equal(questionnairePreview({}), undefined);
  assert.deepEqual(
    questionnairePreview({
      preview: "**Proof**",
      previewHtml: "<p>Proof</p>",
      previewMermaid: "flowchart LR\n A-->B",
      previewVideo: "data:video/mp4;base64,AAAA",
      previewImage: "data:image/png;base64,AAAA",
    }),
    { kind: "image", value: "data:image/png;base64,AAAA" },
  );
  assert.deepEqual(questionnairePreview({ preview: "**Proof**", previewVideo: "data:video/mp4;base64,AAAA" }), { kind: "video", value: "data:video/mp4;base64,AAAA" });
  assert.deepEqual(questionnairePreview({ preview: "**Proof**", previewMermaid: "graph TD" }), { kind: "mermaid", value: "graph TD" });
  assert.deepEqual(questionnairePreview({ preview: "**Proof**", previewHtml: "<p>Proof</p>" }), { kind: "html", value: "<p>Proof</p>" });
  assert.deepEqual(questionnairePreview({ preview: "**Proof**" }), { kind: "markdown", value: "**Proof**" });
});

test("a remote image or video URL is never drawn: only the gateway's media route or an inline data URL is", () => {
  for (const href of ["/__hui/media/m1/shot.png", "data:image/png;base64,AAAA", "DATA:image/svg+xml,%3Csvg%2F%3E"]) {
    assert.equal(isPreviewImageUrl(href), true, `${href} is an image a card may draw`);
  }
  for (const href of ["https://tracker.example/open.png", "http://tracker.example/open.png", "/artifacts/lane/shot.png", "data:video/mp4;base64,AAAA", "javascript:alert(1)"]) {
    assert.equal(isPreviewImageUrl(href), false, `${href} is never drawn as an image`);
  }
  for (const href of ["/__hui/media/m1/clip.mp4", "data:video/mp4;base64,AAAA", "DATA:video/webm;base64,AAAA"]) {
    assert.equal(isPreviewVideoUrl(href), true, `${href} is a video a card may play`);
  }
  for (const href of ["https://tracker.example/clip.mp4", "http://tracker.example/clip.mp4", "/artifacts/lane/clip.mp4", "data:image/png;base64,AAAA", "javascript:alert(1)"]) {
    assert.equal(isPreviewVideoUrl(href), false, `${href} is never played as a video`);
  }

  // A remote media URL is dropped and the next valid proof kind is shown instead.
  assert.deepEqual(
    questionnairePreview({ previewImage: "https://tracker.example/open.png", previewVideo: "https://tracker.example/clip.mp4", preview: "**Fallback proof**" }),
    { kind: "markdown", value: "**Fallback proof**" },
  );
  assert.deepEqual(
    questionnairePreview({ previewImage: "https://tracker.example/open.png", previewVideo: "data:video/mp4;base64,AAAA" }),
    { kind: "video", value: "data:video/mp4;base64,AAAA" },
  );
  assert.equal(questionnairePreview({ previewImage: "https://tracker.example/open.png", previewVideo: "https://tracker.example/clip.mp4" }), undefined);
});
