/** The present_media tool result text: the model sees each artifact URL and learns that a Markdown link or image to it
 * embeds the media where HUI renders Markdown, including a pull request description. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { presentedMediaText } from "./agent-tools-extension.mjs";

test("present_media returns every artifact URL and how to reference it", () => {
  const text = presentedMediaText({
    media: [
      { name: "desktop.png", url: "/__hui/media/12345678-1234-4123-8123-123456789abc/desktop.png" },
      { name: "clip.mp4", url: "/__hui/media/12345678-1234-4123-8123-123456789abd/clip.mp4" },
    ],
  });
  assert.match(text, /^Presented 2 media items in HUI\./u);
  assert.match(text, /- desktop\.png: \/__hui\/media\/12345678-1234-4123-8123-123456789abc\/desktop\.png/u);
  assert.match(text, /- clip\.mp4: \/__hui\/media\/12345678-1234-4123-8123-123456789abd\/clip\.mp4/u);
  assert.match(text, /\[label\]\(url\)/u);
  assert.match(text, /pull request description/u);
  assert.equal(presentedMediaText({ media: [] }), "Presented 0 media items in HUI.");
});
