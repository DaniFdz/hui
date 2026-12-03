import assert from "node:assert/strict";
import { test } from "vitest";
import {
  chaptersFromDescription,
  decodeEntities,
  formatTimestamp,
  htmlToText,
  paginateBlocks,
  parseCaptionTrack,
  parseTranscriptFile,
  podcastTranscript,
  pickCaptionTrack,
  summarizeLink,
  transcriptBlocks,
  youtubeVideoId,
} from "./summarize.ts";

const PLAYER = (tracks: Record<string, unknown>[], extra: Record<string, unknown> = {}) => JSON.stringify({
  playabilityStatus: { status: "OK" },
  videoDetails: {
    title: "I Stole the Best Part of Every AI Agent",
    author: "Nick Vasilescu",
    lengthSeconds: "2186",
    shortDescription: "The whole prompt is on screen.\n0:00 Cold open\n2:14 The tour\n36:26 Live tests",
  },
  captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } },
  ...extra,
});

const TRACK = (language: string, automatic: boolean, url = `https://www.youtube.com/api/timedtext?lang=${language}`) => ({
  baseUrl: url,
  languageCode: language,
  ...(automatic ? { kind: "asr" } : {}),
  name: { simpleText: automatic ? `${language} (auto-generated)` : language },
});

const SRV3 = `<?xml version="1.0" encoding="utf-8" ?><timedtext format="3"><body>
<p t="560" d="4880"><s ac="0">In</s><s t="320"> this</s><s t="480"> video,</s><s t="720"> I</s><s t="960"> explain</s><s t="1200"> the</s><s t="1500"> plan.</s></p>
<p t="6000" d="3000"><s>Claude&amp;#39;s</s><s> Duet</s><s> is</s><s> next.</s></p>
</body></timedtext>`;

const SRV1 = `<?xml version="1.0" encoding="utf-8" ?><transcript><text start="0.56" dur="4.88">In this video, I use T3 to combine all</text><text start="3.2" dur="6.08">the different things I love from Muse.</text></transcript>`;

type Request = { url: URL; init: RequestInit };

/** A fetch that answers by host and path, and records what the tool asked for. */
function fakeFetch(answers: Record<string, (request: Request) => Response | Promise<Response>>) {
  const seen: Request[] = [];
  const fetcher = (async (input: URL | string, init: RequestInit = {}) => {
    const url = input instanceof URL ? input : new URL(String(input));
    const request = { url, init };
    seen.push(request);
    const answer = answers[`${url.hostname}${url.pathname}`] ?? answers[url.hostname] ?? answers["*"];
    if (!answer) throw new Error(`unexpected request to ${url.href}`);
    return answer(request);
  }) as unknown as typeof fetch;
  return { fetcher, seen };
}

const html = (body: string, contentType = "text/html; charset=utf-8") => new Response(body, { headers: { "content-type": contentType } });

test("every YouTube link shape names its video, and nothing else does", () => {
  assert.equal(youtubeVideoId(new URL("https://www.youtube.com/watch?v=ceU0tS6sXbU")), "ceU0tS6sXbU");
  assert.equal(youtubeVideoId(new URL("https://youtu.be/ceU0tS6sXbU?t=30")), "ceU0tS6sXbU");
  assert.equal(youtubeVideoId(new URL("https://m.youtube.com/watch?app=desktop&v=ceU0tS6sXbU")), "ceU0tS6sXbU");
  assert.equal(youtubeVideoId(new URL("https://www.youtube.com/shorts/ceU0tS6sXbU")), "ceU0tS6sXbU");
  assert.equal(youtubeVideoId(new URL("https://www.youtube.com/live/ceU0tS6sXbU")), "ceU0tS6sXbU");
  assert.equal(youtubeVideoId(new URL("https://www.youtube.com/embed/ceU0tS6sXbU")), "ceU0tS6sXbU");
  assert.equal(youtubeVideoId(new URL("https://www.youtube.com/@someone/videos")), undefined);
  assert.equal(youtubeVideoId(new URL("https://example.com/watch?v=ceU0tS6sXbU")), undefined);
  assert.equal(youtubeVideoId(new URL("https://youtu.be/short")), undefined);
});

test("both of YouTube's caption formats become segments, with entities decoded once", () => {
  const srv3 = parseCaptionTrack(SRV3);
  assert.deepEqual(srv3.map((segment) => segment.text), ["In this video, I explain the plan.", "Claude's Duet is next."]);
  assert.equal(srv3[0]!.startSeconds, 0.56);
  const srv1 = parseCaptionTrack(SRV1);
  assert.equal(srv1.length, 2);
  assert.equal(srv1[0]!.startSeconds, 0.56);
  assert.equal(srv1[1]!.text, "the different things I love from Muse.");
  const vtt = parseCaptionTrack("WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello there.\n\n00:00:04.000 --> 00:00:06.000\nAnd <b>again</b>.");
  assert.deepEqual(vtt.map((segment) => segment.text), ["Hello there.", "And again."]);
  assert.deepEqual(parseCaptionTrack(""), []);
  assert.equal(decodeEntities("Claude&amp;#39;s &amp; Duet"), "Claude's & Duet");
});

test("a published track beats an automatic one, and the requested language wins", () => {
  const tracks = [
    { language: "pt", automatic: true },
    { language: "en", automatic: true },
    { language: "en", automatic: false },
    { language: "de", automatic: false },
  ];
  assert.deepEqual(pickCaptionTrack(tracks), { language: "en", automatic: false });
  assert.deepEqual(pickCaptionTrack(tracks, "de"), { language: "de", automatic: false });
  assert.deepEqual(pickCaptionTrack(tracks, "pt-br"), { language: "pt", automatic: true });
  assert.deepEqual(pickCaptionTrack([{ language: "en", automatic: true }]), { language: "en", automatic: true });
  assert.equal(pickCaptionTrack([]), undefined);
});

test("chapters come from the description's timestamps, in order, and only when there are two", () => {
  assert.deepEqual(chaptersFromDescription("Intro\n0:00 Cold open\n2:14 The tour\n36:26 Live tests"), [
    { startSeconds: 0, title: "Cold open" },
    { startSeconds: 134, title: "The tour" },
    { startSeconds: 2186, title: "Live tests" },
  ]);
  assert.deepEqual(chaptersFromDescription("1:02:03 - A long one\n1:02:04 - Then\n0:05 - Back to the start"), [
    { startSeconds: 3723, title: "A long one" },
    { startSeconds: 3724, title: "Then" },
  ]);
  assert.deepEqual(chaptersFromDescription("0:00 only one"), []);
  assert.equal(formatTimestamp(2_186), "36:26");
  assert.equal(formatTimestamp(3_723), "1:02:03");
});

test("paragraphs break on sentence ends and the cap pages a video transcript by the second", () => {
  const segments = Array.from({ length: 60 }, (_, index) => ({ startSeconds: index * 5, text: `Line number ${index} of the talk.` }));
  const blocks = transcriptBlocks(segments);
  assert.equal(blocks.length, 60);
  const page = paginateBlocks(blocks, 1_000);
  assert.equal(page.text.startsWith("Line number 0 of the talk.\n\nLine number 1"), true);
  assert.equal(page.clipped, true);
  assert.ok(page.nextStartSeconds !== undefined && page.nextStartSeconds > 0);
  const rest = paginateBlocks(transcriptBlocks(segments, page.nextStartSeconds!), 1_000);
  assert.equal(rest.text.startsWith(`Line number ${page.nextStartSeconds! / 5} of the talk.`), true);
  // A single paragraph over the cap is cut, and there is no second to name.
  assert.equal(paginateBlocks([{ startSeconds: 0, text: "x".repeat(2_000) }], 1_000).nextStartSeconds, undefined);
});

test("an article is read as its own words: og title, author, paragraphs, no chrome", async () => {
  const page = `<!doctype html><html><head><title>Fallback</title>
    <meta property="og:title" content="The real title">
    <meta name="author" content="Ada Lovelace">
    <meta property="article:published_time" content="2026-01-02T03:04:05Z">
    <meta property="og:description" content="A page about sums.">
    </head><body><nav>Home · About · Pricing</nav>
    <article><h1>The real title</h1><p>First paragraph of the piece.</p><p>Second paragraph &amp; more.</p><ul><li>One item</li><li>Another</li></ul></article>
    <footer>Copyright 2026</footer><script>tracker()</script></body></html>`;
  const { fetcher, seen } = fakeFetch({ "example.com/page": () => html(page) });
  const result = await summarizeLink({ url: "https://example.com/page" }, { fetch: fetcher });
  assert.equal(result.details.kind, "article");
  assert.equal(result.details.title, "The real title");
  assert.equal(result.details.author, "Ada Lovelace");
  assert.equal(result.details.publishedAt, "2026-01-02T03:04:05Z");
  assert.equal(result.details.finalUrl, "https://example.com/page");
  assert.equal(result.details.truncated, false);
  assert.match(result.details.preview, /^A page about sums\./u);
  assert.match(result.text, /Title: The real title/u);
  assert.match(result.text, /First paragraph of the piece\./u);
  assert.match(result.text, /Second paragraph & more\./u);
  assert.match(result.text, /- One item\n- Another/u);
  assert.doesNotMatch(result.text, /Home · About|Copyright 2026|tracker\(\)/u);
  assert.equal(seen.length, 1);
});

test("htmlToText keeps headings, lists and paragraphs, and drops repeated chrome", () => {
  const text = htmlToText("<h2>Title</h2><p>One.</p><p>One.</p><ul><li>A</li><li>B</li></ul><p>Two &mdash; done.</p>");
  assert.equal(text, "## Title\n\nOne.\n- A\n- B\n\nTwo — done.");
});

test("a YouTube video hands back its captions, chapters, length and a capped transcript that pages", async () => {
  const many = Array.from({ length: 60 }, (_, index) => `Line number ${index} of the talk.`);
  const captions = `<?xml version="1.0" encoding="utf-8" ?><timedtext format="3"><body>${many
    .map((line, index) => `<p t="${index * 5_000}" d="4000"><s>${line}</s></p>`)
    .join("")}</body></timedtext>`;
  const { fetcher, seen } = fakeFetch({
    "www.youtube.com/youtubei/v1/player": () => new Response(PLAYER([TRACK("en", true)]), { headers: { "content-type": "application/json" } }),
    "www.youtube.com/api/timedtext": () => new Response(captions, { headers: { "content-type": "text/xml" } }),
  });
  const result = await summarizeLink({ url: "https://www.youtube.com/watch?v=ceU0tS6sXbU", maxChars: 1_000 }, { fetch: fetcher });
  assert.equal(result.details.kind, "youtube");
  assert.equal(result.details.title, "I Stole the Best Part of Every AI Agent");
  assert.equal(result.details.author, "Nick Vasilescu");
  assert.equal(result.details.durationSeconds, 2_186);
  assert.equal(result.details.language, "en");
  assert.equal(result.details.textSource, "auto-generated en captions");
  assert.equal(result.details.truncated, true);
  assert.ok(result.details.nextStartSeconds !== undefined);
  assert.deepEqual(result.details.chapters, [
    { startSeconds: 0, title: "Cold open" },
    { startSeconds: 134, title: "The tour" },
    { startSeconds: 2_186, title: "Live tests" },
  ]);
  assert.match(result.text, /YouTube video · auto-generated en captions/u);
  assert.match(result.text, /Length: 36:26/u);
  assert.match(result.text, /Chapters:\n- 0:00 Cold open/u);
  assert.match(result.text, /Call summarize again with startSeconds=\d+ for what follows\./u);
  // The player request names the video; the caption request goes to the track's own URL.
  assert.equal(seen.length, 2);
  assert.match(String(seen[0]!.init.body), /"videoId":"ceU0tS6sXbU"/u);

  const rest = await summarizeLink({ url: "https://youtu.be/ceU0tS6sXbU", startSeconds: result.details.nextStartSeconds! }, { fetch: fetcher });
  assert.equal(rest.details.startSeconds, result.details.nextStartSeconds);
  assert.match(rest.text, new RegExp(`Line number ${result.details.nextStartSeconds! / 5} of the talk`, "u"));
  assert.deepEqual(rest.details.chapters, []);
});

test("a video without captions is refused with a sentence a model can act on", async () => {
  const { fetcher } = fakeFetch({
    "www.youtube.com/youtubei/v1/player": () => new Response(PLAYER([]), { headers: { "content-type": "application/json" } }),
  });
  await assert.rejects(
    summarizeLink({ url: "https://www.youtube.com/watch?v=ceU0tS6sXbU" }, { fetch: fetcher }),
    /has no captions, so there is no text to summarize/u,
  );
});

test("the second YouTube client answers when the first will not play the video", async () => {
  let calls = 0;
  const { fetcher } = fakeFetch({
    "www.youtube.com/youtubei/v1/player": () => {
      calls++;
      return calls === 1
        ? new Response(JSON.stringify({ playabilityStatus: { status: "LOGIN_REQUIRED", reason: "Sign in to confirm you're not a bot" } }), { headers: { "content-type": "application/json" } })
        : new Response(PLAYER([TRACK("en", false)]), { headers: { "content-type": "application/json" } });
    },
    "www.youtube.com/api/timedtext": () => new Response(SRV3, { headers: { "content-type": "text/xml" } }),
  });
  const result = await summarizeLink({ url: "https://www.youtube.com/watch?v=ceU0tS6sXbU" }, { fetch: fetcher });
  assert.equal(calls, 2);
  assert.equal(result.details.textSource, "published en captions");
  assert.match(result.text, /In this video, I explain the plan\./u);
});

test("a podcast feed is read through the transcript it publishes, and refused when it publishes none", async () => {
  const feed = `<?xml version="1.0"?><rss><channel><title>The Show</title>
    <item><title>Episode 7: Sums</title><itunes:author>Host</itunes:author><pubDate>Mon, 01 Jan 2026 10:00:00 GMT</pubDate>
    <podcast:transcript url="https://cdn.example/7.vtt" type="text/vtt"/></item></channel></rss>`;
  const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nWelcome back to the show.\n\n00:00:04.000 --> 00:00:08.000\nToday we add things up.";
  const { fetcher } = fakeFetch({
    "podcast.example/feed.xml": () => html(feed, "application/rss+xml"),
    "cdn.example/7.vtt": () => html(vtt, "text/vtt"),
  });
  const result = await summarizeLink({ url: "https://podcast.example/feed.xml" }, { fetch: fetcher });
  assert.equal(result.details.kind, "podcast");
  assert.equal(result.details.title, "Episode 7: Sums");
  assert.equal(result.details.author, "Host");
  assert.equal(result.details.publishedAt, "Mon, 01 Jan 2026 10:00:00 GMT");
  assert.equal(result.details.textSource, "published transcript (text/vtt)");
  assert.match(result.text, /Welcome back to the show\.\n\nToday we add things up\./u);

  const { fetcher: silent } = fakeFetch({ "podcast.example/feed.xml": () => html("<rss><channel><title>Silent</title></channel></rss>", "application/rss+xml") });
  await assert.rejects(
    summarizeLink({ url: "https://podcast.example/feed.xml" }, { fetch: silent }),
    /publishes no transcript, and summarize does not transcribe audio itself/u,
  );
});

test("a feed names its newest transcript, preferring plain text", () => {
  const feed = `<rss><channel><title>Show</title><item><title>One</title>
    <podcast:transcript url="/one.srt" type="application/srt"/>
    <podcast:transcript url="https://cdn.example/one.txt" type="text/plain"/>
    <podcast:transcript url="https://cdn.example/one.pdf" type="application/pdf"/>
    </item></channel></rss>`;
  const transcript = podcastTranscript(feed, new URL("https://podcast.example/feed.xml"))!;
  assert.equal(transcript.title, "One");
  assert.equal(transcript.type, "text/plain");
  assert.equal(transcript.url.href, "https://cdn.example/one.txt");
  assert.equal(podcastTranscript("<rss><channel><title>None</title></channel></rss>", new URL("https://x.example/")), undefined);
});

test("plain text keeps its paragraphs and JSON segments keep their timing", () => {
  assert.deepEqual(parseTranscriptFile("First paragraph.\n\nSecond paragraph.", "text/plain"), [
    { startSeconds: 0, text: "First paragraph." },
    { startSeconds: 0, text: "Second paragraph." },
  ]);
  // Segments are gathered into paragraphs the way captions are.
  assert.deepEqual(parseTranscriptFile(JSON.stringify({ segments: [{ start: 1.5, text: " Hello " }, { start: 3, body: "there" }] }), "application/json"), [
    { startSeconds: 1.5, text: "Hello there" },
  ]);
  assert.deepEqual(parseTranscriptFile("plain words only", "text/plain"), [{ startSeconds: 0, text: "plain words only" }]);
});

test("links it cannot read are refused by name, without a request", async () => {
  const refuse = async (params: Record<string, unknown>, message: RegExp) => {
    const { fetcher, seen } = fakeFetch({});
    await assert.rejects(summarizeLink(params, { fetch: fetcher }), message);
    assert.equal(seen.length, 0);
  };
  await refuse({}, /needs a url/u);
  await refuse({ url: "not a link" }, /is not a link/u);
  await refuse({ url: "ftp://example.com/file" }, /http and https links only/u);
  await refuse({ url: "https://user:secret@example.com/" }, /credentials cannot be read/u);
  await refuse({ url: "https://example.com/", maxChars: 10 }, /maxChars must be a whole number from 1000 to 200000/u);
});

test("media and PDFs are refused instead of transcribed", async () => {
  for (const [type, message] of [["audio/mpeg", /media, not text/u], ["video/mp4", /media, not text/u], ["application/pdf", /is a PDF/u]] as const) {
    const { fetcher } = fakeFetch({ "example.com/file": () => new Response("bytes", { headers: { "content-type": type } }) });
    await assert.rejects(summarizeLink({ url: "https://example.com/file" }, { fetch: fetcher }), message);
  }
});

test("redirects are followed to a web page and stopped when they leave the web", async () => {
  const { fetcher } = fakeFetch({
    "example.com/old": () => new Response(null, { status: 301, headers: { location: "/new" } }),
    "example.com/new": () => html("<title>New</title><p>Moved here.</p>"),
  });
  const result = await summarizeLink({ url: "https://example.com/old" }, { fetch: fetcher });
  assert.equal(result.details.finalUrl, "https://example.com/new");
  assert.match(result.text, /Moved here\./u);

  const { fetcher: away } = fakeFetch({
    "example.com/old": () => new Response(null, { status: 302, headers: { location: "file:///etc/passwd" } }),
  });
  await assert.rejects(summarizeLink({ url: "https://example.com/old" }, { fetch: away }), /not a web page/u);

  const { fetcher: loop } = fakeFetch({ "example.com/loop": () => new Response(null, { status: 307, headers: { location: "/loop" } }) });
  await assert.rejects(summarizeLink({ url: "https://example.com/loop" }, { fetch: loop }), /redirects more than 5 times/u);
});

test("a response larger than the cap is refused, not loaded", async () => {
  const huge = new Uint8Array(9 * 1024 * 1024);
  const { fetcher } = fakeFetch({
    "example.com/huge": () => new Response(huge, { headers: { "content-type": "text/plain" } }),
  });
  await assert.rejects(summarizeLink({ url: "https://example.com/huge" }, { fetch: fetcher }), /larger than 8 MB/u);
});

test("a page that answers with nothing readable says so", async () => {
  const { fetcher } = fakeFetch({ "example.com/empty": () => html("<html><body><nav>Home</nav></body></html>") });
  await assert.rejects(summarizeLink({ url: "https://example.com/empty" }, { fetch: fetcher }), /returned no readable text/u);
});
