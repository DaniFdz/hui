/**
 * The `summarize` tool: one link in, the source's own words out. A YouTube video is read through its caption
 * tracks (the player response names them; the watch page does not always hand them over), a web page through its
 * article text, a podcast feed through the transcript it publishes, and any other text response as it arrives.
 * The gateway does the fetching and the bounding; the conversation's own model writes the summary. Media without
 * captions or a published transcript is refused rather than guessed at.
 */
/** A whole read, including YouTube's player and caption requests, has to end well inside the tool's own deadline. */
export const SUMMARIZE_TIMEOUT_MS = 25_000;
/** One response's bytes: a long article is a few hundred KB, a caption track about as much. */
export const SUMMARIZE_MAX_BODY_BYTES = 8 * 1024 * 1024;
export const SUMMARIZE_MAX_REDIRECTS = 5;
export const SUMMARIZE_DEFAULT_CHARS = 40_000;
export const SUMMARIZE_MIN_CHARS = 1_000;
export const SUMMARIZE_MAX_CHARS = 200_000;

const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const YOUTUBE_HOSTS = new Set([
  "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com",
  "youtube-nocookie.com", "www.youtube-nocookie.com", "youtu.be",
]);
const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/u;
/** Android first: it serves captions as srv3 (`<p t d>`), which needs no guessing. iOS serves srv1. */
const YOUTUBE_CLIENTS = [
  { clientName: "ANDROID", clientVersion: "20.10.38", androidSdkVersion: 30 },
  { clientName: "IOS", clientVersion: "20.10.4", deviceModel: "iPhone16,2" },
] as const;

export type SummarizeKind = "youtube" | "article" | "podcast" | "text";

export type SummarizeChapter = { startSeconds: number; title: string };

/** What the chat card draws. The extracted words are the tool result's content, not repeated here. */
export type SummarizeDetails = {
  url: string;
  finalUrl: string;
  kind: SummarizeKind;
  title: string;
  author?: string;
  publishedAt?: string;
  durationSeconds?: number;
  language?: string;
  /** Where the words came from, in the operator's terms: "auto-generated en captions", "page text". */
  textSource: string;
  wordCount: number;
  /** Characters the source held before the cap, so a card can say what it is showing. */
  totalChars: number;
  truncated: boolean;
  startSeconds: number;
  /** When a media transcript was capped: the second to continue from. */
  nextStartSeconds?: number;
  chapters: SummarizeChapter[];
  /** The opening of the text, so a card shows what the model read without the whole transcript. */
  preview: string;
};

export type SummarizeResult = { text: string; details: SummarizeDetails };

export type SummarizeOptions = {
  signal?: AbortSignal;
  /** Tests replace it; nothing else passes one. */
  fetch?: typeof fetch;
};

export class SummarizeInputError extends Error {}

/** One paragraph of a transcript, with the second it starts at (0 when the source has no timing). */
export type TranscriptBlock = { startSeconds: number; text: string };

type Fetched = { response: Response; url: URL; body: Buffer };

function clip(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const end = /[\uD800-\uDBFF]/u.test(value[limit - 1] ?? "") && /[\uDC00-\uDFFF]/u.test(value[limit] ?? "") ? limit - 1 : limit;
  return value.slice(0, end);
}

/** `1234567` as `1,234,567`, without a locale in the way of a stable test. */
function grouped(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
}

function wholeNumber(value: unknown, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined || value === null) return fallback;
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number) || !Number.isInteger(number) || number < min || number > max) {
    throw new SummarizeInputError(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return number;
}

function normalizeUrl(value: unknown): URL {
  if (typeof value !== "string" || !value.trim()) throw new SummarizeInputError("summarize needs a url: a web page, a YouTube video or a podcast feed.");
  const raw = value.trim();
  if (raw.length > 2_048) throw new SummarizeInputError("That link is longer than 2048 characters.");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SummarizeInputError(`"${clip(raw, 80)}" is not a link.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SummarizeInputError("summarize reads http and https links only.");
  }
  if (url.username || url.password) throw new SummarizeInputError("A link carrying credentials cannot be read.");
  url.hash = "";
  return url;
}

/** The video a YouTube link names, in every shape YouTube hands out. */
export function youtubeVideoId(url: URL): string | undefined {
  const host = url.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return undefined;
  if (host === "youtu.be") {
    const id = url.pathname.split("/").filter(Boolean)[0] ?? "";
    return YOUTUBE_VIDEO_ID.test(id) ? id : undefined;
  }
  const fromQuery = url.searchParams.get("v") ?? "";
  if (YOUTUBE_VIDEO_ID.test(fromQuery)) return fromQuery;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length >= 2 && ["shorts", "embed", "live", "v"].includes(parts[0]!) && YOUTUBE_VIDEO_ID.test(parts[1]!)) {
    return parts[1];
  }
  return undefined;
}

function timeoutSignal(signal: AbortSignal | undefined): AbortSignal {
  const deadline = AbortSignal.timeout(SUMMARIZE_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

async function readBounded(response: Response, limit = SUMMARIZE_MAX_BODY_BYTES): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  // A web ReadableStream is async-iterable on Node; the cast keeps the DOM types out of the server build.
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > limit) throw new SummarizeInputError(`That source is larger than ${Math.round(limit / 1_048_576)} MB.`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function charsetOf(contentType: string | null): string {
  const declared = /charset=["']?([\w-]+)/iu.exec(contentType ?? "")?.[1]?.toLowerCase();
  // Only the encodings an article or feed plausibly uses are honoured; everything else is UTF-8.
  return declared === "iso-8859-1" || declared === "windows-1252" || declared === "latin1" ? "windows-1252" : "utf-8";
}

function decodeBody(body: Buffer, contentType: string | null): string {
  try {
    return new TextDecoder(charsetOf(contentType)).decode(body);
  } catch {
    return body.toString("utf8");
  }
}

/** One request, bounded, following at most `SUMMARIZE_MAX_REDIRECTS` hops to another http(s) address. */
async function fetchFollowing(fetcher: typeof fetch, url: URL, init: RequestInit, signal: AbortSignal): Promise<Fetched> {
  let current = url;
  for (let hop = 0; hop <= SUMMARIZE_MAX_REDIRECTS; hop++) {
    let response: Response;
    try {
      response = await fetcher(current, { ...init, redirect: "manual", signal });
    } catch (error) {
      if (signal.aborted) throw new SummarizeInputError(`Reading ${current.hostname} took longer than ${SUMMARIZE_TIMEOUT_MS / 1_000} seconds.`);
      throw new SummarizeInputError(`${current.hostname} could not be reached: ${(error as Error).message}`);
    }
    const location = [301, 302, 303, 307, 308].includes(response.status) ? response.headers.get("location") : null;
    if (!location) {
      if (!response.ok) throw new SummarizeInputError(`${current.hostname} answered ${response.status}.`);
      return { response, url: current, body: await readBounded(response) };
    }
    await response.body?.cancel().catch(() => undefined);
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new SummarizeInputError(`${current.hostname} redirected to an address that is not a link.`);
    }
    if (next.protocol !== "http:" && next.protocol !== "https:") {
      throw new SummarizeInputError(`${current.hostname} redirected to something that is not a web page.`);
    }
    current = next;
  }
  throw new SummarizeInputError(`That link redirects more than ${SUMMARIZE_MAX_REDIRECTS} times.`);
}

/** Inline markup sits inside words, so removing it must not leave a space behind ("And <b>again</b>."). */
const INLINE_TAGS = /<\/?(?:a|abbr|b|cite|code|em|font|i|mark|q|s|small|span|strong|sub|sup|time|u|wbr)\b[^>]*>/giu;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…",
  rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", middot: "·", bull: "•",
  copy: "©", reg: "®", trade: "™", deg: "°", eacute: "é", egrave: "è", agrave: "à", ccedil: "ç",
};

/** Markup text as a reader sees it. Captions arrive double-encoded (`&amp;#39;`), so two passes settle it. */
export function decodeEntities(value: string): string {
  let text = value;
  for (let pass = 0; pass < 2; pass++) {
    text = text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/gu, (match, name: string) => {
      if (name.startsWith("#")) {
        const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      return Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name]! : match;
    });
  }
  return text;
}

function words(text: string): number {
  const found = text.match(/[^\s]+/gu);
  return found ? found.length : 0;
}

export function formatTimestamp(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3_600);
  const minutes = Math.floor((whole % 3_600) / 60);
  const rest = whole % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}` : `${minutes}:${String(rest).padStart(2, "0")}`;
}

/** One caption segment, as either of YouTube's timedtext formats describes it. */
export type CaptionSegment = { startSeconds: number; text: string };

/**
 * Every caption format YouTube serves: srv3 (`<p t="ms" d="ms">` with `<s>` runs), srv1
 * (`<transcript><text start="s">`), the older `<text>`-only body, and WebVTT when a track is translated.
 * Text is decoded and whitespace-collapsed; segments with no words are dropped.
 */
export function parseCaptionTrack(body: string): CaptionSegment[] {
  const segments: CaptionSegment[] = [];
  const cleaned = body.replace(/<s\b[^>]*>/gu, "").replace(/<\/s>/gu, "");
  for (const match of cleaned.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/gu)) {
    const start = /\bt="(\d+)"/u.exec(match[1] ?? "");
    if (!start) continue;
    segments.push({ startSeconds: Number(start[1]) / 1_000, text: decodeEntities(match[2] ?? "") });
  }
  if (!segments.length) {
    for (const match of cleaned.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gu)) {
      const start = /\bstart="([\d.]+)"/u.exec(match[1] ?? "");
      if (!start) continue;
      segments.push({ startSeconds: Number(start[1]), text: decodeEntities(match[2] ?? "") });
    }
  }
  if (!segments.length) {
    for (const block of body.split(/\r?\n\r?\n/u)) {
      const lines = block.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
      const timingLine = lines.findIndex((line) => line.includes("-->"));
      const timing = timingLine < 0 ? null : /^(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})\s*-->/u.exec(lines[timingLine]!);
      if (timingLine < 0 || !timing) continue;
      segments.push({
        startSeconds: Number(timing[1] ?? 0) * 3_600 + Number(timing[2]) * 60 + Number(timing[3]) + Number(timing[4]) / 1_000,
        text: lines.slice(timingLine + 1).join(" ").replace(INLINE_TAGS, "").replace(/<[^>]+>/gu, " "),
      });
    }
  }
  return segments
    .map((segment) => ({ startSeconds: segment.startSeconds, text: segment.text.replace(/\s+/gu, " ").trim() }))
    .filter((segment) => segment.text && /[\p{L}\p{N}]/u.test(segment.text));
}

/** Caption segments gathered into paragraphs of about 320 characters, each with the second it starts at. */
export function transcriptBlocks(segments: readonly CaptionSegment[], startSeconds = 0): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  let block: TranscriptBlock | undefined;
  for (const segment of segments) {
    if (segment.startSeconds < startSeconds) continue;
    if (!block) block = { startSeconds: segment.startSeconds, text: segment.text };
    else block.text = `${block.text} ${segment.text}`;
    if (block.text.length >= 320 || /[.!?]["'”’)]?$/u.test(segment.text)) {
      blocks.push(block);
      block = undefined;
    }
  }
  if (block) blocks.push(block);
  return blocks;
}

/**
 * The blocks that fit in `maxChars`, the second the first block left out starts at, and whether anything was left
 * out at all. A single block longer than the cap is cut, which leaves no second to continue from.
 */
export function paginateBlocks(blocks: readonly TranscriptBlock[], maxChars: number): { text: string; nextStartSeconds?: number; clipped: boolean } {
  let text = "";
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]!;
    const addition = text ? `\n\n${block.text}` : block.text;
    if (text.length + addition.length > maxChars) {
      if (!text) return { text: clip(block.text, maxChars), clipped: true };
      return { text, nextStartSeconds: block.startSeconds, clipped: true };
    }
    text += addition;
  }
  return { text, clipped: false };
}

/** Chapters a video's description lists, e.g. `12:34 Deployment`. Two at least, else it is not a chapter list. */
export function chaptersFromDescription(description: string): SummarizeChapter[] {
  const chapters: SummarizeChapter[] = [];
  for (const line of description.split(/\r?\n/u)) {
    const match = /^\s*[•\-–—*]?\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*[-–—:.]?\s+(\S.{0,120})$/u.exec(line);
    if (!match) continue;
    const startSeconds = Number(match[1] ?? 0) * 3_600 + Number(match[2]) * 60 + Number(match[3]);
    const title = match[4]!.trim();
    if (chapters.length && startSeconds <= chapters.at(-1)!.startSeconds) continue;
    chapters.push({ startSeconds, title });
  }
  return chapters.length >= 2 ? chapters : [];
}

type PlayerResult = {
  title: string;
  author?: string;
  durationSeconds?: number;
  description: string;
  tracks: { language: string; name: string; automatic: boolean; url: URL }[];
};

async function youtubePlayer(fetcher: typeof fetch, id: string, signal: AbortSignal): Promise<PlayerResult> {
  let lastStatus = "";
  for (const client of YOUTUBE_CLIENTS) {
    let response: Response;
    try {
      response = await fetcher("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        redirect: "manual",
        signal,
        headers: { "content-type": "application/json", "user-agent": USER_AGENT, "accept-language": "en-US,en;q=0.9" },
        body: JSON.stringify({
          videoId: id,
          contentCheckOk: true,
          racyCheckOk: true,
          context: { client: { ...client, hl: "en", gl: "US" } },
        }),
      });
    } catch (error) {
      if (signal.aborted) throw new SummarizeInputError(`Reading the YouTube video took longer than ${SUMMARIZE_TIMEOUT_MS / 1_000} seconds.`);
      throw new SummarizeInputError(`YouTube could not be reached: ${(error as Error).message}`);
    }
    const payload = JSON.parse((await readBounded(response)).toString("utf8") || "{}") as Record<string, unknown>;
    const playability = payload["playabilityStatus"] as { status?: string; reason?: string } | undefined;
    const video = payload["videoDetails"] as Record<string, unknown> | undefined;
    if (!response.ok || playability?.status !== "OK" || !video) {
      lastStatus = playability?.reason ?? playability?.status ?? `HTTP ${response.status}`;
      continue;
    }
    const renderer = (payload["captions"] as {
      playerCaptionsTracklistRenderer?: { captionTracks?: Record<string, unknown>[] };
    } | undefined)?.playerCaptionsTracklistRenderer;
    const tracks = (renderer?.captionTracks ?? []).flatMap((track) => {
      const base = typeof track["baseUrl"] === "string" ? track["baseUrl"] : "";
      const language = typeof track["languageCode"] === "string" ? track["languageCode"] : "";
      if (!base || !language) return [];
      let url: URL;
      try {
        url = new URL(base);
      } catch {
        return [];
      }
      if (url.protocol !== "https:" && url.protocol !== "http:") return [];
      const named = (track["name"] as { simpleText?: string } | undefined)?.simpleText;
      return [{ language, name: typeof named === "string" ? named : language, automatic: track["kind"] === "asr", url }];
    });
    return {
      title: typeof video["title"] === "string" ? video["title"] : "YouTube video",
      ...(typeof video["author"] === "string" ? { author: video["author"] } : {}),
      ...(Number(video["lengthSeconds"]) ? { durationSeconds: Number(video["lengthSeconds"]) } : {}),
      description: typeof video["shortDescription"] === "string" ? video["shortDescription"] : "",
      tracks,
    };
  }
  throw new SummarizeInputError(`YouTube would not play that video${lastStatus ? `: ${clip(lastStatus, 160)}` : "."}`);
}

/** The track to read: one in the requested language if asked for, else published over automatic, English over others. */
export function pickCaptionTrack<T extends { language: string; automatic: boolean }>(tracks: readonly T[], language?: string): T | undefined {
  const base = (value: string) => value.toLowerCase().split(/[-_]/u)[0]!;
  const wanted = language ? base(language) : undefined;
  const matches = (track: T) => !wanted || base(track.language) === wanted;
  return tracks.find((track) => matches(track) && !track.automatic)
    ?? tracks.find((track) => matches(track))
    ?? tracks.find((track) => !track.automatic && track.language.toLowerCase().startsWith("en"))
    ?? tracks.find((track) => track.language.toLowerCase().startsWith("en"))
    ?? tracks.find((track) => !track.automatic)
    ?? tracks[0];
}

async function readYoutube(
  fetcher: typeof fetch,
  url: URL,
  id: string,
  options: { language?: string; startSeconds: number; maxChars: number; signal: AbortSignal },
): Promise<SummarizeResult> {
  const player = await youtubePlayer(fetcher, id, options.signal);
  const track = pickCaptionTrack(player.tracks, options.language);
  if (!track) throw new SummarizeInputError(`That video (${player.title}) has no captions, so there is no text to summarize.`);
  if (options.language && !player.tracks.some((candidate) => candidate.language.toLowerCase().startsWith(options.language!.toLowerCase()))) {
    throw new SummarizeInputError(`That video has no ${options.language} captions; it has ${player.tracks.map(({ language }) => language).slice(0, 8).join(", ")}.`);
  }
  const trackResponse = await fetchFollowing(
    fetcher,
    track.url,
    { headers: { "user-agent": USER_AGENT, "accept-language": "en-US,en;q=0.9" } },
    options.signal,
  );
  const segments = parseCaptionTrack(decodeBody(trackResponse.body, trackResponse.response.headers.get("content-type")));
  if (!segments.length) throw new SummarizeInputError(`YouTube's ${track.name} captions for that video came back empty.`);
  const startSeconds = Math.min(options.startSeconds, Math.max(0, segments.at(-1)?.startSeconds ?? 0));
  const blocks = transcriptBlocks(segments, startSeconds);
  if (!blocks.length) throw new SummarizeInputError(`That video's captions end before ${formatTimestamp(startSeconds)}.`);
  const paginated = paginateBlocks(blocks, options.maxChars);
  const totalChars = blocks.reduce((sum, block) => sum + block.text.length + (sum ? 2 : 0), 0);
  const details: SummarizeDetails = {
    url: url.href,
    finalUrl: `https://www.youtube.com/watch?v=${id}`,
    kind: "youtube",
    title: player.title,
    ...(player.author ? { author: player.author } : {}),
    ...(player.durationSeconds ? { durationSeconds: Math.round(player.durationSeconds) } : {}),
    language: track.language,
    textSource: `${track.automatic ? "auto-generated" : "published"} ${track.language} captions`,
    wordCount: words(paginated.text),
    totalChars,
    truncated: paginated.clipped,
    startSeconds,
    ...(paginated.nextStartSeconds !== undefined ? { nextStartSeconds: Math.round(paginated.nextStartSeconds) } : {}),
    chapters: startSeconds ? [] : chaptersFromDescription(player.description),
    preview: previewOf(paginated.text),
  };
  return { text: renderText(details, paginated.text), details };
}

/** Named lines worth having from an article: its own description of itself. */
function metaContent(html: string, ...names: string[]): string | undefined {
  for (const name of names) {
    const patterns = [
      new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]+content=["']([^"']*)["']`, "iu"),
      new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${name}["']`, "iu"),
    ];
    for (const pattern of patterns) {
      const value = pattern.exec(html)?.[1]?.trim();
      if (value) return decodeEntities(value).replace(/\s+/gu, " ");
    }
  }
  return undefined;
}

/** The largest `<article>`, else `<main>`, else the body: chrome on the outside of an article is not its words. */
function articleHtml(html: string): string {
  const candidates = [...html.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/giu)].map((match) => match[1] ?? "");
  if (candidates.length) return candidates.sort((a, b) => b.length - a.length)[0]!;
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/iu.exec(html)?.[1];
  if (main && main.length > 400) return main;
  return /<body\b[^>]*>([\s\S]*?)<\/body>/iu.exec(html)?.[1] ?? html;
}

/** An article's readable text: block boundaries become lines, lists keep their dashes, headings their level. */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(/<(script|style|noscript|template|svg|iframe|form|button|select|textarea|canvas)\b[^>]*>[\s\S]*?<\/\1>/giu, " ")
    .replace(/<(nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/giu, " ")
    .replace(/<br\s*\/?>/giu, "\n")
    .replace(/<li\b[^>]*>/giu, "- ")
    .replace(/<h([1-6])\b[^>]*>/giu, (_match, level: string) => `\n\n${"#".repeat(Number(level))} `)
    .replace(/<\/h[1-6]>/giu, "\n\n")
    .replace(INLINE_TAGS, "")
    .replace(/<\/(p|div|section|article|main|li|tr|blockquote|pre|table|ul|ol)>/giu, "\n")
    .replace(/<[^>]+>/gu, " ");
  const lines: string[] = [];
  for (const raw of decodeEntities(text).split("\n")) {
    const line = raw.replace(/[ \t\u00a0]+/gu, " ").trim();
    if (!line) {
      if (lines.length && lines.at(-1) !== "") lines.push("");
      continue;
    }
    if (line.length < 2) continue;
    if (lines.at(-1) === line) continue;
    lines.push(line);
  }
  return lines.join("\n").replace(/\n{3,}/gu, "\n\n").trim();
}

/** Plain text keeps its own paragraphs; a response with no blank lines is one paragraph. */
export function textBlocks(text: string): TranscriptBlock[] {
  return text
    .split(/\n\s*\n/u)
    .map((block) => block.replace(/[ \t\u00a0]+/gu, " ").trim())
    .filter(Boolean)
    .map((block) => ({ startSeconds: 0, text: block }));
}

function pageResult(fetched: Fetched, url: URL, fields: {
  kind: SummarizeKind; title: string; author?: string; publishedAt?: string; textSource: string; blocks: TranscriptBlock[]; maxChars: number;
}): SummarizeResult {
  const paginated = paginateBlocks(fields.blocks, fields.maxChars);
  const totalChars = fields.blocks.reduce((sum, block) => sum + block.text.length + (sum ? 2 : 0), 0);
  const details: SummarizeDetails = {
    url: url.href,
    finalUrl: fetched.url.href,
    kind: fields.kind,
    title: fields.title,
    ...(fields.author ? { author: fields.author } : {}),
    ...(fields.publishedAt ? { publishedAt: fields.publishedAt } : {}),
    textSource: fields.textSource,
    wordCount: words(paginated.text),
    totalChars,
    truncated: paginated.clipped,
    startSeconds: 0,
    chapters: [],
    preview: previewOf(paginated.text),
  };
  return { text: renderText(details, paginated.text), details };
}

async function readPage(fetcher: typeof fetch, url: URL, fetched: Fetched, maxChars: number, options: SummarizeOptions): Promise<SummarizeResult> {
  const contentType = fetched.response.headers.get("content-type") ?? "";
  const body = decodeBody(fetched.body, contentType);
  const isFeed = /<(?:rss|feed)\b/iu.test(body.slice(0, 2_000)) || /(?:rss|atom)\+xml/iu.test(contentType);
  if (isFeed) return readFeed(fetcher, url, fetched, body, maxChars, options);
  if (/^(?:audio|video)\//iu.test(contentType)) {
    throw new SummarizeInputError("That link is media, not text. summarize reads captions and published transcripts, never audio itself: a podcast episode needs a transcript the feed publishes.");
  }
  if (/pdf/iu.test(contentType) || /\.pdf(?:$|\?)/iu.test(fetched.url.pathname)) {
    throw new SummarizeInputError("That link is a PDF, which summarize does not read. Open it in the Files view, or read it yourself.");
  }
  const isHtml = /html/iu.test(contentType) || /^\s*<(?:!doctype|html|head|body)/iu.test(body.slice(0, 200));
  const title = (isHtml ? metaContent(body, "og:title") : undefined)
    ?? decodeEntities(/<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(body)?.[1] ?? "").replace(/<[^>]+>/gu, " ").replace(/\s+/gu, " ").trim();
  const description = isHtml ? metaContent(body, "og:description", "description", "twitter:description") : undefined;
  // A site name is not an author: a page that names no author gets none.
  const author = isHtml ? metaContent(body, "author", "article:author") : undefined;
  const publishedAt = isHtml ? metaContent(body, "article:published_time", "date", "pubdate", "og:updated_time") : undefined;
  let text = isHtml ? htmlToText(articleHtml(body)) : body.trim();
  if (isHtml && description && !text.slice(0, 800).toLowerCase().includes(description.slice(0, 60).toLowerCase())) {
    text = `${description}\n\n${text}`;
  }
  if (!text) throw new SummarizeInputError(`That page returned no readable text${title ? ` (${clip(title, 80)})` : ""}.`);
  return pageResult(fetched, url, {
    kind: isHtml ? "article" : "text",
    title: title || fetched.url.hostname.replace(/^www\./u, ""),
    ...(author ? { author: clip(author, 120) } : {}),
    ...(publishedAt ? { publishedAt: clip(publishedAt, 40) } : {}),
    textSource: isHtml ? "page text" : "response text",
    blocks: textBlocks(text),
    maxChars,
  });
}

type FeedTranscript = { url: URL; type: string; title: string; author?: string; publishedAt?: string };

function feedTitle(block: string): string {
  return decodeEntities(/<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(block)?.[1] ?? "").replace(/<!\[CDATA\[|\]\]>/gu, "").trim();
}

function feedAuthor(block: string): string | undefined {
  const value = decodeEntities(/<(?:itunes:author|author)>([\s\S]*?)<\/(?:itunes:author|author)>/iu.exec(block)?.[1] ?? "").replace(/<!\[CDATA\[|\]\]>/gu, "").trim();
  return value || undefined;
}

function transcriptUrls(block: string, base: URL): { url: URL; type: string }[] {
  const found: { url: URL; type: string }[] = [];
  for (const match of block.matchAll(/<(?:podcast:)?transcript\b([^>]*?)\/?>/giu)) {
    const attributes = match[1] ?? "";
    const href = /\burl=["']([^"']+)["']/iu.exec(attributes)?.[1];
    const type = /\btype=["']([^"']+)["']/iu.exec(attributes)?.[1] ?? "";
    if (!href) continue;
    let url: URL;
    try {
      url = new URL(decodeEntities(href), base);
    } catch {
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    if (!/^(?:text\/plain|text\/vtt|application\/srt|application\/json|text\/html)/iu.test(type)) continue;
    found.push({ url, type: type.toLowerCase() });
  }
  return found;
}

/** A podcast feed's newest published transcript: the encoder names it, and its type says how to read it. */
export function podcastTranscript(feed: string, base: URL): FeedTranscript | undefined {
  const preference = (candidate: { type: string }) =>
    candidate.type === "text/plain" ? 0 : candidate.type === "text/vtt" ? 1 : candidate.type === "application/srt" ? 2 : candidate.type === "application/json" ? 3 : 4;
  for (const match of feed.matchAll(/<item\b[\s\S]*?<\/item>/giu)) {
    const item = match[0];
    const chosen = transcriptUrls(item, base).sort((a, b) => preference(a) - preference(b))[0];
    if (!chosen) continue;
    const author = feedAuthor(item);
    const publishedAt = decodeEntities(/<pubDate>([\s\S]*?)<\/pubDate>/iu.exec(item)?.[1] ?? "").trim();
    return {
      ...chosen,
      title: feedTitle(item) || "Podcast episode",
      ...(author ? { author } : {}),
      ...(publishedAt ? { publishedAt } : {}),
    };
  }
  const channel = transcriptUrls(feed, base).sort((a, b) => preference(a) - preference(b))[0];
  if (!channel) return undefined;
  const author = feedAuthor(feed);
  return { ...channel, title: feedTitle(feed) || "Podcast", ...(author ? { author } : {}) };
}

/** VTT, SRT, JSON or plain text, as transcript blocks with their timestamps kept where they exist. */
export function parseTranscriptFile(body: string, type: string): TranscriptBlock[] {
  if (type === "application/json" || /^\s*[{[]/u.test(body)) {
    try {
      const parsed = JSON.parse(body) as { segments?: { start?: number; startTime?: number; text?: string; body?: string }[] };
      const segments = Array.isArray(parsed?.segments) ? parsed.segments : [];
      const mapped = segments.flatMap((segment) => {
        const start = Number(segment.start ?? segment.startTime ?? 0);
        const text = String(segment.text ?? segment.body ?? "").replace(/\s+/gu, " ").trim();
        return text ? [{ startSeconds: Number.isFinite(start) ? start : 0, text }] : [];
      });
      if (mapped.length) return transcriptBlocks(mapped);
    } catch {
      // Not the segmented JSON some encoders publish; fall through to the text parsers.
    }
  }
  const captioned = parseCaptionTrack(body);
  if (captioned.length) return transcriptBlocks(captioned);
  return textBlocks(body
    .split(/\r?\n/u)
    .filter((line) => !/^\s*(?:WEBVTT|NOTE\b|\d+\s*$)/u.test(line) && !/-->/u.test(line))
    .join("\n")
    .replace(/<[^>]+>/gu, " "));
}

async function readFeed(fetcher: typeof fetch, url: URL, fetched: Fetched, body: string, maxChars: number, options: SummarizeOptions): Promise<SummarizeResult> {
  const transcript = podcastTranscript(body, fetched.url);
  if (!transcript) {
    const named = decodeEntities(/<channel\b[\s\S]*?<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(body)?.[1] ?? "")
      .replace(/<!\[CDATA\[|\]\]>/gu, "").trim();
    throw new SummarizeInputError(`That podcast feed${named ? ` (${clip(named, 80)})` : ""} publishes no transcript, and summarize does not transcribe audio itself.`);
  }
  const transcriptResponse = await fetchFollowing(
    fetcher,
    transcript.url,
    { headers: { "user-agent": USER_AGENT } },
    timeoutSignal(options.signal),
  );
  const raw = decodeBody(transcriptResponse.body, transcriptResponse.response.headers.get("content-type"));
  const blocks = transcript.type === "text/html" ? textBlocks(htmlToText(raw)) : parseTranscriptFile(raw, transcript.type);
  if (!blocks.length) throw new SummarizeInputError(`That podcast's published transcript${transcript.title ? ` for "${clip(transcript.title, 80)}"` : ""} came back empty.`);
  return pageResult(fetched, url, {
    kind: "podcast",
    title: transcript.title,
    ...(transcript.author ? { author: transcript.author } : {}),
    ...(transcript.publishedAt ? { publishedAt: transcript.publishedAt } : {}),
    textSource: `published transcript (${transcript.type})`,
    blocks,
    maxChars,
  });
}

/** The opening of a text as prose for the card: headings are structure for the model, not words a reader wants. */
function previewOf(text: string): string {
  const prose = text.split("\n").filter((line) => !/^#{1,6}\s/u.test(line)).join("\n");
  return clip(prose.trim(), 600);
}

function renderText(details: SummarizeDetails, body: string): string {
  const kindLabel = details.kind === "youtube" ? "YouTube video" : details.kind === "podcast" ? "Podcast episode" : details.kind === "article" ? "Web page" : "Text";
  const lines = [`${kindLabel} · ${details.textSource}`, `Title: ${details.title}`];
  if (details.author) lines.push(`Author: ${details.author}`);
  if (details.publishedAt) lines.push(`Published: ${details.publishedAt}`);
  if (details.durationSeconds) lines.push(`Length: ${formatTimestamp(details.durationSeconds)}`);
  lines.push(`URL: ${details.finalUrl}`, `Words: ${grouped(details.wordCount)}`);
  if (details.startSeconds) lines.push(`Starting at: ${formatTimestamp(details.startSeconds)}`);
  if (details.chapters.length) {
    lines.push("Chapters:");
    for (const chapter of details.chapters) lines.push(`- ${formatTimestamp(chapter.startSeconds)} ${chapter.title}`);
  }
  if (details.truncated) {
    lines.push(details.nextStartSeconds !== undefined
      ? `Truncated: the source holds ${grouped(details.totalChars)} characters. Call summarize again with startSeconds=${details.nextStartSeconds} for what follows.`
      : `Truncated: the source holds ${grouped(details.totalChars)} characters. Raise maxChars for more.`);
  }
  return `${lines.join("\n")}\n\n${body}`;
}

/** What `summarize` answers: the words the model summarizes, and the small facts the chat card draws. */
export async function summarizeLink(params: Record<string, unknown>, options: SummarizeOptions = {}): Promise<SummarizeResult> {
  const url = normalizeUrl(params["url"]);
  const maxChars = wholeNumber(params["maxChars"], SUMMARIZE_DEFAULT_CHARS, SUMMARIZE_MIN_CHARS, SUMMARIZE_MAX_CHARS, "maxChars");
  const startSeconds = wholeNumber(params["startSeconds"], 0, 0, 24 * 3_600, "startSeconds");
  const language = typeof params["language"] === "string" && params["language"].trim()
    ? clip(params["language"].trim().toLowerCase(), 20)
    : undefined;
  const fetcher = options.fetch ?? fetch;
  const signal = timeoutSignal(options.signal);
  const id = youtubeVideoId(url);
  if (id) return readYoutube(fetcher, url, id, { startSeconds, maxChars, ...(language ? { language } : {}), signal });
  const fetched = await fetchFollowing(
    fetcher,
    url,
    { headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5" } },
    signal,
  );
  return readPage(fetcher, url, fetched, maxChars, { ...options, signal });
}
