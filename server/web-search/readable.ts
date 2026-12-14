/**
 * What this owns: turning the HTML one `web_fetch` downloaded into the Markdown a conversation reads — the page's title,
 * its publication day, its main content as Markdown, and whether the document was an empty application shell instead of
 * prose. One hand-written tokenizer, one linear pass per job, no library and no regex over the whole document.
 *
 * What bounds it: at most `MAX_CHARS` (1,000,000) characters of the HTML are examined and at most `MAX_TOKENS`
 * (250,000) tokens are kept, so a 10 MB document costs what a 1 MB one does; the Markdown it renders stops at
 * `MAX_RENDERED_CHARS` (the page cache's cap plus a margin, so the fetcher stores a cut copy and reports it as cut);
 * a title and a `<noscript>` verdict are read from their first three candidates, at most `TITLE_CHARS` (4,096) and
 * `NOSCRIPT_CHARS` (4,096) characters each; a blockquote or list prefix is drawn at most `MAX_PREFIX_DEPTH` (16)
 * deep; and every other job is one linear pass over the tokens. Everything past a cap is ignored, and the module never
 * throws — a document it cannot read is the empty page below.
 *
 * What it leaves to another module: entity decoding, whitespace folding and clipping are `./text.ts`'s; the shape it
 * returns is `./types.ts`'s; the download, its size limit, the anti-bot check and the clipping of the Markdown that
 * reaches the model belong to the fetcher and the tool that calls it.
 *
 * `looksLikeShell` is exactly: the rendered Markdown's non-whitespace text, with its heading, list, quote, emphasis and
 * link punctuation removed, is under `SHELL_PROSE_CHARS` (400) characters, **and** at least one of these holds — an
 * element whose `id` is `root`, `app`, `__next` or `___gatsby` holds no visible text at all (only scripts, comments and
 * whitespace); a `<noscript>` mentions JavaScript; or the document has more than three `<script>` elements and fewer
 * than three `<p>` elements. A page with 400 characters of prose is never a shell, whatever its markup.
 *
 * The title is `<title>`, else the first `<h1>`, else the URL's last path segment or its host. The one rewriting of a
 * title is its trailing site suffix: ` | Example Site` is dropped, and only when that suffix names the page's own host.
 * The URL fallback names a document that has something to name, so a document that renders nothing keeps an empty
 * title.
 */

import { clip, collapse, decodeEntities, fenceFor } from "./text.ts";
import { PAGE_CACHE_CHARS } from "./types.ts";
import type { ExtractedPage } from "./types.ts";

/** The characters of HTML this module examines; the rest of a larger document is never read. */
const MAX_CHARS = 1_000_000;
/** The tokens this module keeps; a document that needs more is cut here rather than growing without a bound. */
const MAX_TOKENS = 250_000;
/** Under this much rendered prose a document may be an application shell rather than a page. */
const SHELL_PROSE_CHARS = 400;
/**
 * The most Markdown one page renders: the page cache's own cap plus a small margin. The margin is what makes the cut
 * visible — the fetcher stores `PAGE_CACHE_CHARS` of a page and calls it cut when the Markdown is longer, so a document
 * that reaches this bound is one the conversation is told was cut, not one that quietly ends early.
 */
export const MAX_RENDERED_CHARS = PAGE_CACHE_CHARS + 4_096;
/**
 * The `<h1>`s read as title candidates: a logo heading or an empty wrapper commonly comes before the real one, and the
 * fourth heading of a real page is not its title. Bounding the count is what keeps an unclosed `<h1>` document from
 * being scanned once per heading.
 */
const TITLE_CANDIDATES = 3;
/** The characters one heading may hand to the title: a title is one line a reader sees, so a few kilobytes is already
 *  far past one, and the bound stops a candidate's text from costing the rest of the document. */
const TITLE_CHARS = 4_096;
/** The `<noscript>`s read for a JavaScript mention: a page has one, or one per head and body, and a document that
 *  repeats them is answered by the first few. */
const NOSCRIPT_CANDIDATES = 3;
/** The characters one `<noscript>` may contribute to that check, for the same reason as `TITLE_CHARS`. */
const NOSCRIPT_CHARS = 4_096;
/**
 * The deepest blockquote or list prefix a line is drawn with. Past this a document is not a page anyone reads, and a
 * prefix repeated per line would let its nesting, not its text, decide how much Markdown it costs.
 */
const MAX_PREFIX_DEPTH = 16;

/** The page a document that renders nothing yields: no title, no date, no Markdown, not a shell. */
const EMPTY: ExtractedPage = { title: "", publishedAt: null, markdown: "", looksLikeShell: false };

type Attrs = Record<string, string>;

/**
 * One piece of the document, in the order it was written. `raw` is the text of a raw-text element — the content of
 * `script`, `style`, `textarea` or `title` — kept apart so it can never leak into the Markdown.
 */
type Token =
  | { kind: "text"; text: string }
  | { kind: "open"; name: string; attrs: Attrs; selfClosing: boolean }
  | { kind: "close"; name: string }
  | { kind: "raw"; name: string; attrs: Attrs; text: string };

/** Elements with no content of their own, so an open tag is a whole element and never opens a range. */
const VOID = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

/**
 * Elements whose content is text, not markup: the tokenizer reads it up to the closing tag instead of tokenizing it,
 * which is also why a `<` inside one can never start a tag. All four are dropped from the Markdown; their text is read
 * only for the title and for the JSON-LD date.
 */
const RAW_TEXT = new Set(["script", "style", "textarea", "title"]);

/**
 * What never becomes Markdown, in one table so the decision reads in one place. `tags` are dropped by name, `roles` by
 * a word in the `role` attribute, and `hints` by a word-ish part of `class` or `id`: the attribute is split on anything
 * that is not alphanumeric and on camelCase, so `cookie-banner`, `cookieBanner` and `site_cookie_notice` all name the
 * `cookie` hint. Headings and paragraphs inside a dropped element are dropped with it.
 */
const CHROME: { tags: readonly string[]; roles: readonly string[]; hints: readonly string[] } = {
  tags: [
    "script", "style", "noscript", "template", "svg", "canvas", "iframe", "object", "embed", "form", "input", "button",
    "select", "textarea", "dialog", "head", "nav", "header", "footer", "aside",
  ],
  roles: ["navigation", "banner", "contentinfo", "complementary"],
  hints: [
    "cookie", "consent", "gdpr", "banner", "sidebar", "footer", "nav", "menu", "breadcrumb", "share", "social",
    "newsletter", "subscribe", "advert", "promo", "skip-link", "modal",
  ],
};

/** Block containers whose content is a paragraph of its own: a blank line around them. */
const BLOCKS = new Set(["p", "div", "section", "article", "main", "body", "html", "figure"]);

/** The mount points a single-page application renders into. */
const MOUNT_IDS = new Set(["root", "app", "__next", "___gatsby"]);

/** The separators a title uses before its site's name. The suffix is only ever dropped when it names the host. */
const SITE_SEPARATORS = [" | ", " - ", " — ", " – ", " · ", " :: ", " » ", " / "];

// ---------------------------------------------------------------------------------------------------------------
// One linear tokenizer
// ---------------------------------------------------------------------------------------------------------------

function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

function isLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isNameChar(code: number): boolean {
  return isLetter(code) || (code >= 48 && code <= 57) || code === 45 || code === 58 || code === 95 || code === 46;
}

type Tag = { name: string; attrs: Attrs; selfClosing: boolean; end: number };

/**
 * One tag, read attribute by attribute from `from` (just past `<` or `</`) up to and including its `>`. Returns null for
 * a `<` that starts no name, which the caller keeps as text; an unterminated tag ends at the cap.
 */
function readTag(html: string, from: number, limit: number): Tag | null {
  let i = from;
  const nameStart = i;
  while (i < limit && isNameChar(html.charCodeAt(i))) i++;
  if (i === nameStart) return null;
  const name = html.slice(nameStart, i).toLowerCase();
  const attrs: Attrs = {};
  let selfClosing = false;
  while (i < limit) {
    const code = html.charCodeAt(i);
    if (code === 62) {
      // A tag is self-closing when the last thing before its `>` was the `/`, which `<br/>` and `<br />` both are.
      let back = i - 1;
      while (back >= from && isSpace(html.charCodeAt(back))) back--;
      selfClosing = back >= from && html.charCodeAt(back) === 47;
      i++;
      return { name, attrs, selfClosing, end: i };
    }
    if (isSpace(code)) {
      i++;
      continue;
    }
    // An attribute name runs to `=`, a space, a quote or the end of the tag; a stray `=` or quote is skipped.
    const attrStart = i;
    while (i < limit) {
      const char = html.charCodeAt(i);
      if (char === 47 || char === 61 || char === 62 || char === 34 || char === 39 || isSpace(char)) break;
      i++;
    }
    if (i === attrStart) {
      i++;
      continue;
    }
    const attrName = html.slice(attrStart, i).toLowerCase();
    let value = "";
    let cursor = i;
    while (cursor < limit && isSpace(html.charCodeAt(cursor))) cursor++;
    if (cursor < limit && html.charCodeAt(cursor) === 61) {
      cursor++;
      while (cursor < limit && isSpace(html.charCodeAt(cursor))) cursor++;
      const quote = cursor < limit ? html.charCodeAt(cursor) : 0;
      if (quote === 34 || quote === 39) {
        const close = html.indexOf(String.fromCharCode(quote), cursor + 1);
        const stop = close < 0 || close > limit ? limit : close;
        value = html.slice(cursor + 1, stop);
        cursor = stop < limit ? stop + 1 : limit;
      } else {
        const valueStart = cursor;
        while (cursor < limit) {
          const char = html.charCodeAt(cursor);
          if (char === 62 || isSpace(char)) break;
          cursor++;
        }
        value = html.slice(valueStart, cursor);
      }
      i = cursor;
    }
    // The first spelling of an attribute wins, as it does in a browser; its value is entity-decoded here, once.
    if (attrs[attrName] === undefined) attrs[attrName] = decodeEntities(value);
  }
  return { name, attrs, selfClosing, end: i };
}

/** Where a raw-text element's own closing tag starts, or -1 when it never closes. A `</scriptx>` is another element's
 *  close, so the name has to end where the tag's does: `>`, `/`, whitespace or the end of the document. */
function findCloseTag(html: string, from: number, name: string, limit: number): number {
  let at = from;
  for (;;) {
    const found = html.indexOf("</", at);
    if (found < 0 || found >= limit) return -1;
    const after = found + 2 + name.length;
    if (html.slice(found + 2, after).toLowerCase() === name) {
      const next = html.charAt(after);
      if (next === "" || next === ">" || next === "/" || /\s/u.test(next)) return found;
    }
    at = found + 2;
  }
}

/**
 * The whole document as tokens, in one left-to-right scan: text, open tags, close tags, and the content of a raw-text
 * element. Comments, doctypes and processing instructions are skipped here, their content never becoming a token. A
 * stray `<` is text, an unclosed tag ends at the cap, and an unclosed element is simply never closed.
 */
function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  const limit = Math.min(html.length, MAX_CHARS);
  let i = 0;
  while (i < limit && tokens.length < MAX_TOKENS) {
    const lt = html.indexOf("<", i);
    const stop = lt < 0 || lt >= limit ? limit : lt;
    if (stop > i) tokens.push({ kind: "text", text: html.slice(i, stop) });
    if (stop >= limit) {
      i = limit;
      break;
    }
    if (html.startsWith("<!--", stop)) {
      const end = html.indexOf("-->", stop + 4);
      i = end < 0 || end + 3 > limit ? limit : end + 3;
      continue;
    }
    const marker = html.charCodeAt(stop + 1);
    if (marker === 33 || marker === 63) {
      const end = html.indexOf(">", stop + 2);
      i = end < 0 || end >= limit ? limit : end + 1;
      continue;
    }
    const closing = marker === 47;
    const tagStart = closing ? stop + 2 : stop + 1;
    // A `<` that starts no name — `<3`, `a < b` — is text, and the scan resumes just after it.
    if (!isLetter(html.charCodeAt(tagStart))) {
      tokens.push({ kind: "text", text: "<" });
      i = stop + 1;
      continue;
    }
    const tag = readTag(html, tagStart, limit);
    if (tag === null) {
      tokens.push({ kind: "text", text: "<" });
      i = stop + 1;
      continue;
    }
    i = tag.end;
    if (closing) {
      tokens.push({ kind: "close", name: tag.name });
      continue;
    }
    tokens.push({ kind: "open", name: tag.name, attrs: tag.attrs, selfClosing: tag.selfClosing });
    if (!tag.selfClosing && RAW_TEXT.has(tag.name)) {
      const close = findCloseTag(html, i, tag.name, limit);
      tokens.push({ kind: "raw", name: tag.name, attrs: tag.attrs, text: html.slice(i, close < 0 ? limit : close) });
      if (close < 0) {
        i = limit;
        continue;
      }
      const closeTag = readTag(html, close + 2, limit);
      tokens.push({ kind: "close", name: tag.name });
      i = closeTag === null ? limit : closeTag.end;
    }
  }
  return tokens;
}

/**
 * For every open token, the index of the close token that ends it, or the token count when it never closes. One pass
 * over the tokens with a stack, and a close tag closes the nearest matching open one, so stray and missing tags cost
 * nothing but the frames they close. The stack position of every open element of a name is kept beside the stack, so a
 * close tag is one lookup: a close whose name is open nowhere is a lookup that finds nothing, and pairing costs what
 * the token count says rather than what a document's nesting says.
 */
function pairTags(tokens: Token[]): Int32Array {
  const ends = new Int32Array(tokens.length).fill(tokens.length);
  const stack: { name: string; index: number }[] = [];
  /** For each name open on the stack, the stack positions it is open at, lowest first. */
  const positions = new Map<string, number[]>();
  const openAt = (name: string): void => {
    const at = positions.get(name);
    if (at === undefined) positions.set(name, [stack.length]);
    else at.push(stack.length);
  };
  const closeAt = (name: string): void => {
    positions.get(name)?.pop();
  };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) continue;
    if (token.kind === "open") {
      if (token.selfClosing || VOID.has(token.name)) {
        ends[i] = i;
        continue;
      }
      openAt(token.name);
      stack.push({ name: token.name, index: i });
    } else if (token.kind === "close") {
      // The nearest open frame of this name, or nothing at all when the name is not open.
      const depth = positions.get(token.name)?.pop();
      if (depth === undefined) continue;
      // The frame it matches, and every frame left open above it, end at this close.
      for (let frame = stack.length - 1; frame >= depth; frame--) {
        const open = stack[frame];
        if (open === undefined) continue;
        ends[open.index] = i;
        // A frame above the match is off the stack now, so its own name loses the position it was open at.
        if (frame > depth) closeAt(open.name);
      }
      stack.length = depth;
    }
  }
  return ends;
}

/**
 * The raw, undecoded text of the tokens in `[from, to)`, at most `maxChars` of it: a title or a `<noscript>` is read
 * from the first few kilobytes of its element, never from the rest of a document that never closes it.
 */
function textBetween(tokens: Token[], from: number, to: number, maxChars: number): string {
  const stop = Math.min(to, tokens.length);
  const pieces: string[] = [];
  let length = 0;
  for (let i = Math.max(0, from); i < stop && length < maxChars; i++) {
    const token = tokens[i];
    if (token === undefined || token.kind !== "text") continue;
    const room = maxChars - length;
    const piece = ` ${token.text}`;
    pieces.push(piece.length > room ? clip(piece, room) : piece);
    length += Math.min(piece.length, room);
  }
  return pieces.join("");
}

/** A `<div >` is chrome when its class or id names one of the hints; the words are the attribute split word-ish. */
function chromeWords(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word !== "");
}

/** Whether one element is dropped with everything inside it, per `CHROME`. */
function isDropped(token: Token & { kind: "open" }): boolean {
  if (CHROME.tags.includes(token.name)) return true;
  const roles = (token.attrs["role"] ?? "").toLowerCase().split(/\s+/u);
  if (CHROME.roles.some((role) => roles.includes(role))) return true;
  const words = chromeWords(`${token.attrs["class"] ?? ""} ${token.attrs["id"] ?? ""}`);
  return words.some((word) => CHROME.hints.some((hint) => word === hint || word.startsWith(hint)));
}

// ---------------------------------------------------------------------------------------------------------------
// Markdown rendering
// ---------------------------------------------------------------------------------------------------------------

type ListFrame = { ordered: boolean; next: number; marker: string };
type TableState = { rows: string[][]; row: string[] | null; cell: Run | null };

/**
 * A line of text being built. It answers the two questions a marker asks of it — is it empty or does it end in a
 * space, and can a trailing space be taken back — without reading what it holds, and it keeps trailing spaces aside
 * until something follows them, so a long line of markup costs what its length says instead of the square of it.
 */
class Run {
  private committed = "";
  private trailing = 0;

  /** The characters written so far. */
  get text(): string {
    return this.trailing === 0 ? this.committed : `${this.committed}${" ".repeat(this.trailing)}`;
  }

  get length(): number {
    return this.committed.length + this.trailing;
  }

  /** True while nothing is written or the last character written is a space: a following chunk drops its own lead. */
  get open(): boolean {
    return this.committed === "" || this.trailing > 0;
  }

  append(chunk: string): void {
    if (chunk === "") return;
    let end = chunk.length;
    while (end > 0 && chunk.charCodeAt(end - 1) === 32) end--;
    if (end > 0) {
      // The text before the chunk's own trailing spaces joins what is committed, and the spaces held back go first.
      const body = chunk.slice(0, end);
      this.committed += this.trailing === 0 ? body : `${" ".repeat(this.trailing)}${body}`;
      this.trailing = 0;
    }
    this.trailing += chunk.length - end;
  }

  /** One trailing space taken back, and whether there was one to take. */
  dropSpace(): boolean {
    if (this.trailing === 0) return false;
    this.trailing--;
    return true;
  }
}

/** The schemes a reader can follow. An address with any other — `javascript:`, `data:`, `vbscript:`, `file:` — is
 * page text: the link's words stay and its target is dropped, since HUI cannot promise a reader lands anywhere safe.
 * An allowlist, not a list of refusals: a scheme nobody has thought of yet is refused by being absent. */
const FOLLOWABLE = new Set(["http:", "https:", "mailto:"]);

/** An `href` or `src` resolved against the page, or null when it is not an address a reader can follow. */
function absoluteUrl(raw: string | undefined, base: string): string | null {
  if (raw === undefined) return null;
  const href = raw.trim();
  if (href === "" || href.startsWith("#")) return null;
  try {
    const resolved = new URL(href, base === "" ? undefined : base);
    return FOLLOWABLE.has(resolved.protocol) ? resolved.toString() : null;
  } catch {
    return null;
  }
}

/**
 * The Markdown being built, line by line, with the state a line needs: how deep a blockquote or list it sits in, which
 * inline marker is open, whether the text belongs to a link, a table cell or a fenced block. It owns the shape of the
 * output only; which element means which block is the caller's dispatch below.
 */
class Markdown {
  private readonly lines: string[] = [];
  private inline = new Run();
  private quote = 0;
  private readonly lists: ListFrame[] = [];
  private link: { href: string; text: Run } | null = null;
  private anchors = 0;
  private pre: string | null = null;
  private table: TableState | null = null;
  private hanging = "";
  private trimNext = false;
  /** The characters already pushed into `lines`, each line counted with its newline. */
  private spent = 0;
  /** True once the rendered Markdown reached `MAX_RENDERED_CHARS`: nothing more is rendered. */
  private stopped = false;
  /** The page's address, which every relative `href` and `src` is resolved against. */
  private readonly base: string;

  constructor(base: string) {
    this.base = base;
  }

  /** True when the document's own size no longer decides how much Markdown is built from it. */
  get full(): boolean {
    return this.stopped;
  }

  /**
   * One finished line, or the part of it that still fits, after which nothing else is rendered: the Markdown a
   * document can make a reader wait for is bounded by the page cache's cap, not by how deeply it nests.
   */
  private push(line: string): void {
    if (this.stopped) return;
    const room = MAX_RENDERED_CHARS - this.spent;
    if (line.length + 1 > room) {
      const kept = Math.max(0, room - 1);
      if (kept > 0) this.lines.push(clip(line, kept));
      this.stopped = true;
      // Nothing pending can reach the output any more, so the buffers it was being built in are let go.
      this.inline = new Run();
      this.link = null;
      this.table = null;
      this.pre = null;
      return;
    }
    this.lines.push(line);
    this.spent += line.length + 1;
  }

  /** Folded text from the document, or verbatim text inside a `<pre>`. */
  text(raw: string): void {
    if (this.stopped) return;
    if (this.pre !== null) {
      this.pre += decodeEntities(raw);
      return;
    }
    this.write(decodeEntities(raw).replace(/[ \t\r\n\f\v]+/gu, " "));
  }

  /** One run of inline text, put where the innermost open element keeps it. */
  write(chunk: string): void {
    if (chunk === "" || this.stopped) return;
    if (this.pre !== null) {
      this.pre += chunk;
      return;
    }
    let value = chunk;
    if (this.trimNext) {
      value = value.replace(/^ /u, "");
      this.trimNext = false;
    }
    if (value === "") return;
    if (this.link !== null) {
      if (this.link.text.open) value = value.replace(/^ /u, "");
      this.link.text.append(value);
      return;
    }
    if (this.table !== null && this.table.cell !== null) {
      if (this.table.cell.length === 0) value = value.replace(/^ /u, "");
      this.table.cell.append(value);
      return;
    }
    if (this.inline.open) value = value.replace(/^ /u, "");
    this.inline.append(value);
  }

  /** An inline marker opens just before its text, so a space before it is moved outside it. */
  openMarker(marker: string): void {
    if (this.pre !== null) return;
    this.write(marker);
    this.trimNext = true;
  }

  /** The same marker closing, with a space that was inside the emphasis moved back out after it. */
  closeMarker(marker: string): void {
    if (this.pre !== null) return;
    const space = this.trimEnd();
    this.write(marker);
    if (space) this.write(" ");
  }

  /** The current line as one output line, with its blockquote, list and hanging prefixes. Empty stays empty. */
  flush(): void {
    const text = this.inline.text.trim();
    this.inline = new Run();
    if (text === "") return;
    const frame = this.lists.at(-1);
    // A prefix is drawn from the first `MAX_PREFIX_DEPTH` levels only: deeper than that the content keeps the depth it
    // had, rather than the document spending a new prefix per line on nesting no reader follows.
    const indent = "  ".repeat(Math.max(0, Math.min(MAX_PREFIX_DEPTH, this.lists.length - 1)));
    const marker = frame !== undefined && frame.marker !== "" ? frame.marker : this.hanging;
    this.push(`${"> ".repeat(Math.min(MAX_PREFIX_DEPTH, this.quote))}${indent}${marker}${text}`);
  }

  /** One blank line, at most one in a row: a block boundary, never a run of them. */
  blank(): void {
    this.flush();
    // A `#` prefix left open by an unclosed heading never leaks into the block that follows it.
    if (this.hanging.startsWith("#")) this.hanging = "";
    if (this.lines.length > 0 && this.lines.at(-1) !== "") this.push("");
  }

  /** A line that is already Markdown, such as a fence or a table row, after whatever was being written. */
  line(text: string): void {
    this.flush();
    this.push(text);
  }

  startPre(): void {
    this.blank();
    this.pre = "";
  }

  /** The fenced block a `<pre>` becomes: its text as written, in a fence longer than any run of backticks inside it. */
  endPre(): void {
    const body = (this.pre ?? "").replace(/^\n/u, "").replace(/\s+$/u, "");
    this.pre = null;
    const fence = fenceFor(body);
    this.blank();
    this.line(fence);
    if (!this.stopped) for (const line of body.split("\n")) this.push(line);
    this.line(fence);
    this.blank();
  }

  startTable(): void {
    this.blank();
    this.table = { rows: [], row: null, cell: null };
  }

  startRow(): void {
    if (this.table !== null) this.table.row = [];
  }

  endRow(): void {
    const table = this.table;
    if (table === null) return;
    this.endCell();
    if (table.row !== null) table.rows.push(table.row);
    table.row = null;
  }

  startCell(): void {
    if (this.table === null) return;
    this.table.row ??= [];
    this.table.cell = new Run();
  }

  endCell(): void {
    const table = this.table;
    if (table === null || table.cell === null) return;
    // A cell's own backslashes are doubled before its pipes are escaped: escaping only the pipe would let text
    // ending in a backslash swallow the separator the reader needs to see the column boundary.
    const cell = collapse(table.cell.text).replace(/\\/gu, "\\\\").replace(/\|/gu, "\\|");
    table.row ??= [];
    table.row.push(cell);
    table.cell = null;
  }

  /** The table as pipe rows: one cell per column of the widest row, the first row repeated as its separator. The
   * padding is drawn per row as it is written, never as a grid of `rows × columns` strings in memory: a page whose one
   * wide row is followed by thousands of narrow ones is a page anyone can write, and a table that allocates its widest
   * row against every row it holds is how a 300 KB document became a gigabyte of strings. The loop also stops once the
   * Markdown is full, so a table costs what the answer can hold and not what the document asked for. */
  endTable(): void {
    const table = this.table;
    this.table = null;
    if (table === null) return;
    this.endCell();
    if (table.row !== null && table.row.length > 0) table.rows.push(table.row);
    const rows = table.rows.filter((row) => row.length > 0);
    if (rows.length === 0) {
      this.blank();
      return;
    }
    const width = Math.max(...rows.map((row) => row.length));
    /** One pipe row of `columns` cells: a row shorter than the widest one is padded with empty cells as it is drawn. */
    const line = (row: readonly string[], columns: number): string => {
      let text = "|";
      for (let column = 0; column < columns; column++) text += ` ${row[column] ?? ""} |`;
      return text;
    };
    // The separator needs the header's own columns, so a wide body row does not widen it.
    const header = Math.max(1, rows[0]?.length ?? 1);
    this.blank();
    this.line(line(rows[0] ?? [], header));
    this.line(`| ${Array.from({ length: header }, () => "---").join(" | ")} |`);
    for (let index = 1; index < rows.length; index++) {
      if (this.full) return;
      this.line(line(rows[index] ?? [], width));
    }
    this.blank();
  }

  startLink(token: Token & { kind: "open" }): void {
    this.anchors++;
    if (this.anchors > 1) return;
    const href = token.attrs["href"]?.trim() ?? "";
    if (href !== "") this.link = { href, text: new Run() };
  }

  /** A link's text and target as one piece of Markdown; text that already is the address is written as the address. */
  endLink(): void {
    if (this.anchors === 0) return;
    this.anchors--;
    if (this.anchors > 0) return;
    const link = this.link;
    this.link = null;
    if (link === null) return;
    const text = collapse(link.text.text);
    const target = absoluteUrl(link.href, this.base);
    if (target === null) {
      if (text !== "") this.write(text);
      return;
    }
    if (text === "" || text === target || text === link.href) {
      this.write(target);
      return;
    }
    this.write(`[${text}](${target})`);
  }

  image(token: Token & { kind: "open" }): void {
    const alt = collapse(token.attrs["alt"] ?? "");
    // An image with no alt is decoration: a reader gets nothing from its address, so it is dropped.
    if (alt === "") return;
    const src = token.attrs["src"];
    const target = absoluteUrl(src, this.base);
    if (target === null) return;
    this.write(`![${alt}](${target})`);
  }

  startList(ordered: boolean): void {
    // A nested list follows its item's text directly: the flush that keeps it inside the item is the item's own.
    if (this.lists.length === 0) this.blank();
    else this.flush();
    this.lists.push({ ordered, next: 1, marker: "" });
  }

  startItem(): void {
    this.flush();
    const frame = this.lists.at(-1);
    if (frame === undefined) return;
    frame.marker = frame.ordered ? `${frame.next}. ` : "- ";
    frame.next++;
  }

  endItem(): void {
    this.flush();
    const frame = this.lists.at(-1);
    if (frame !== undefined) frame.marker = "";
  }

  endList(): void {
    this.flush();
    this.lists.pop();
    if (this.lists.length === 0) this.blank();
  }

  startQuote(): void {
    this.blank();
    this.quote++;
  }

  endQuote(): void {
    this.blank();
    this.quote = Math.max(0, this.quote - 1);
  }

  startHeading(level: number): void {
    this.blank();
    this.hanging = "#".repeat(level) + " ";
  }

  endHeading(): void {
    this.flush();
    this.hanging = "";
    this.blank();
  }

  /** A definition: its text is indented under the term it explains. */
  startDefinition(): void {
    this.blank();
    this.hanging = "  ";
  }

  endDefinition(): void {
    this.flush();
    this.hanging = "";
  }

  rule(): void {
    this.blank();
    this.line("---");
    this.blank();
  }

  /** The finished Markdown: one blank line where there were several, nothing blank at either end. */
  finish(): string {
    this.flush();
    const out: string[] = [];
    // Inside a fenced block the lines are the caller's text, so a blank line there is kept, and only a closing fence at
    // least as long as the opening one ends it: a body holding ``` does not close the fence the block opened with.
    let fence: number | null = null;
    for (const line of this.lines) {
      const ticks = /^`{3,}/u.exec(line)?.[0];
      if (fence === null) {
        if (ticks !== undefined) fence = ticks.length;
      } else if (ticks !== undefined && ticks === line && ticks.length >= fence) {
        fence = null;
      }
      if (fence === null && line === "" && (out.length === 0 || out.at(-1) === "")) continue;
      out.push(line);
    }
    while (out.length > 0 && out.at(-1) === "") out.pop();
    return out.join("\n");
  }

  /** A space at the end of the buffer is taken off, and the caller is told it has to be put back after a marker. */
  private trimEnd(): boolean {
    if (this.link !== null) return this.link.text.dropSpace();
    if (this.table !== null && this.table.cell !== null) return this.table.cell.dropSpace();
    return this.inline.dropSpace();
  }
}

/** One element's effect on the Markdown being built, by name. Unknown elements are transparent. */
function openElement(md: Markdown, token: Token & { kind: "open" }): void {
  const name = token.name;
  if (BLOCKS.has(name)) {
    md.blank();
    return;
  }
  switch (name) {
    case "br":
      md.flush();
      return;
    case "hr":
      md.rule();
      return;
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      md.startHeading(Number(name.slice(1)));
      return;
    case "ul":
      md.startList(false);
      return;
    case "ol":
      md.startList(true);
      return;
    case "li":
      md.startItem();
      return;
    case "blockquote":
      md.startQuote();
      return;
    case "pre":
      md.startPre();
      return;
    case "code":
      md.openMarker("`");
      return;
    case "strong":
    case "b":
      md.openMarker("**");
      return;
    case "em":
    case "i":
      md.openMarker("*");
      return;
    case "a":
      md.startLink(token);
      return;
    case "img":
      md.image(token);
      return;
    case "table":
      md.startTable();
      return;
    case "tr":
      md.startRow();
      return;
    case "th":
    case "td":
      md.startCell();
      return;
    case "dl":
      md.blank();
      return;
    case "dt":
      md.blank();
      return;
    case "dd":
      md.startDefinition();
      return;
    default:
      return;
  }
}

/** The same element closing; a close tag with no open one does nothing. */
function closeElement(md: Markdown, name: string): void {
  if (BLOCKS.has(name)) {
    md.flush();
    md.blank();
    return;
  }
  switch (name) {
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      md.endHeading();
      return;
    case "ul":
    case "ol":
      md.endList();
      return;
    case "li":
      md.endItem();
      return;
    case "blockquote":
      md.endQuote();
      return;
    case "pre":
      md.endPre();
      return;
    case "code":
      md.closeMarker("`");
      return;
    case "strong":
    case "b":
      md.closeMarker("**");
      return;
    case "em":
    case "i":
      md.closeMarker("*");
      return;
    case "a":
      md.endLink();
      return;
    case "tr":
      md.endRow();
      return;
    case "table":
      md.endTable();
      return;
    case "th":
    case "td":
      md.endCell();
      return;
    case "dl":
      md.blank();
      return;
    case "dt":
      md.flush();
      return;
    case "dd":
      md.endDefinition();
      return;
    default:
      return;
  }
}

/**
 * The tokens in `[start, end]` as Markdown: a dropped element is jumped over whole, one step, so its subtree is never
 * rendered or even visited.
 */
function renderMarkdown(tokens: Token[], ends: Int32Array, start: number, end: number, base: string): string {
  const md = new Markdown(base);
  const stop = Math.min(end, tokens.length - 1);
  let i = Math.max(0, start);
  while (i <= stop) {
    // The page's Markdown is full: the rest of the document cannot add a character a reader would be given.
    if (md.full) break;
    const token = tokens[i];
    if (token === undefined) break;
    if (token.kind === "text") {
      md.text(token.text);
      i++;
      continue;
    }
    if (token.kind === "raw") {
      i++;
      continue;
    }
    if (token.kind === "close") {
      closeElement(md, token.name);
      i++;
      continue;
    }
    if (isDropped(token)) {
      const jump = Math.min(ends[i] ?? stop, stop);
      i = Math.max(i, jump) + 1;
      continue;
    }
    openElement(md, token);
    i++;
  }
  return md.finish();
}

// ---------------------------------------------------------------------------------------------------------------
// The main content, the title, the date and the shell
// ---------------------------------------------------------------------------------------------------------------

/** The range of tokens that is the page's content: the first `<main>`, else a single `<article>`, else the body. */
function mainRegion(tokens: Token[], ends: Int32Array): { start: number; end: number } {
  let main = -1;
  let body = -1;
  const articles: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined || token.kind !== "open") continue;
    if (token.name === "main" && main < 0) main = i;
    else if (token.name === "article") articles.push(i);
    else if (token.name === "body" && body < 0) body = i;
  }
  const whole = { start: 0, end: tokens.length - 1 };
  const range = (index: number) => ({ start: index, end: Math.min(ends[index] ?? tokens.length - 1, tokens.length - 1) });
  if (main >= 0) return range(main);
  if (articles.length === 1 && articles[0] !== undefined) return range(articles[0]);
  if (body >= 0) return range(body);
  return whole;
}

/** The host's first label and the words of a suffix, folded to letters and digits, for the site-suffix comparison. */
function labelOf(host: string): string {
  const first = host.split(".")[0] ?? "";
  return first.replace(/[^a-z0-9]/gu, "");
}

/** Whether a title's trailing segment names the host: "Example" for example.com, "Example Site" for example.com. */
function namesHost(segment: string, host: string): boolean {
  const words = chromeWords(segment);
  if (words.length === 0) return false;
  const label = labelOf(host);
  if (label === "") return false;
  const joined = words.join("");
  return words[0] === label || joined === label || joined === host.replace(/[^a-z0-9]/gu, "");
}

/** A title with its trailing site suffix dropped, and only when that suffix names the page's own host. */
function trimSiteSuffix(title: string, url: string): string {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./u, "");
  } catch {
    return title;
  }
  if (host === "") return title;
  for (const separator of SITE_SEPARATORS) {
    const at = title.lastIndexOf(separator);
    if (at <= 0) continue;
    const segment = title.slice(at + separator.length).trim();
    if (!namesHost(segment, host)) continue;
    const head = title.slice(0, at).trim();
    if (head !== "") return head;
  }
  return title;
}

/** The last path segment of the URL, else its host: the name a page has when its markup gives none. */
function urlTitle(url: string): string {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter((segment) => segment !== "");
    const last = segments.at(-1);
    if (last !== undefined) return collapse(decodeURIComponent(last.replace(/\.(?:html?|php|aspx?)$/iu, "")));
    return parsed.hostname;
  } catch {
    return "";
  }
}

/** The title: `<title>`, else the first few `<h1>`, else the URL — and a URL only names a document that shows something. */
function titleOf(tokens: Token[], ends: Int32Array, url: string, hasContent: boolean): string {
  for (const token of tokens) {
    if (token.kind !== "raw" || token.name !== "title") continue;
    const title = collapse(decodeEntities(token.text));
    if (title !== "") return trimSiteSuffix(title, url);
  }
  let candidates = 0;
  for (let i = 0; i < tokens.length && candidates < TITLE_CANDIDATES; i++) {
    const token = tokens[i];
    if (token === undefined || token.kind !== "open" || token.name !== "h1") continue;
    candidates++;
    const text = collapse(decodeEntities(textBetween(tokens, i + 1, ends[i] ?? tokens.length, TITLE_CHARS)));
    if (text !== "") return trimSiteSuffix(text, url);
  }
  return hasContent ? urlTitle(url) : "";
}

/** The date forms a page states its publication day in, in the order a page's own data is trusted. */
const META_DATES: readonly (readonly [string, string])[] = [
  ["property", "article:published_time"],
  ["name", "date"],
  ["property", "og:article:published_time"],
  ["itemprop", "datepublished"],
];

/** `YYYY-MM-DD` from whatever a page wrote, or null when it is not a day this century. */
function dayOf(raw: string): string | null {
  const text = raw.trim();
  if (text === "") return null;
  const day = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/u.exec(text);
  if (day !== null) {
    const candidate = `${day[1]}-${day[2]}-${day[3]}`;
    if (!Number.isNaN(Date.parse(`${candidate}T00:00:00Z`))) return candidate;
  }
  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) return null;
  const date = new Date(parsed);
  const year = date.getUTCFullYear();
  // A page's "date" is a publication day, not a timestamp from 1970 or a typo far in the future.
  if (year < 1990 || year > 2100) return null;
  return `${year}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

/** The publication day: the page's meta forms, then a `<time datetime>` in the content, then a JSON-LD `datePublished`. */
function publishedAtOf(tokens: Token[], region: { start: number; end: number }): string | null {
  for (const [attribute, wanted] of META_DATES) {
    for (const token of tokens) {
      if (token.kind !== "open" || token.name !== "meta") continue;
      const value = token.attrs[attribute];
      if (value === undefined || value.trim().toLowerCase() !== wanted) continue;
      const day = dayOf(token.attrs["content"] ?? "");
      if (day !== null) return day;
    }
  }
  const stop = Math.min(region.end, tokens.length - 1);
  for (let i = Math.max(0, region.start); i <= stop; i++) {
    const token = tokens[i];
    if (token === undefined || token.kind !== "open" || token.name !== "time") continue;
    const day = dayOf(token.attrs["datetime"] ?? "");
    if (day !== null) return day;
  }
  for (const token of tokens) {
    if (token.kind !== "raw" || token.name !== "script") continue;
    const match = /"datePublished"\s*:\s*"([^"]{4,60})"/u.exec(token.text);
    if (match === null || match[1] === undefined) continue;
    const day = dayOf(match[1]);
    if (day !== null) return day;
  }
  return null;
}

/** The rendered Markdown's text: what is left once its whitespace and its own punctuation are gone. */
function proseLength(markdown: string): number {
  const punctuation = "#>*_`~[]()!|\\-";
  let length = 0;
  for (const character of markdown) {
    if (/\s/u.test(character)) continue;
    if (punctuation.includes(character)) continue;
    length++;
  }
  return length;
}

/**
 * Whether a mount point holds any visible text; scripts, comments and whitespace are not content. One reverse pass
 * records, for every token, the first token at or after it that is visible text, so each mount element costs one
 * comparison instead of a scan of its own subtree. `visibleFrom[i]` is tokens.length when nothing from `i` on is text.
 */
function hasEmptyMount(tokens: Token[], ends: Int32Array): boolean {
  const visibleFrom = new Int32Array(tokens.length + 1).fill(tokens.length);
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i];
    const visible = token !== undefined && token.kind === "text" && collapse(token.text) !== "";
    visibleFrom[i] = visible ? i : visibleFrom[i + 1] ?? tokens.length;
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined || token.kind !== "open") continue;
    const id = (token.attrs["id"] ?? "").trim().toLowerCase();
    if (id === "" || !MOUNT_IDS.has(id)) continue;
    const stop = Math.min(ends[i] ?? tokens.length, tokens.length);
    if ((visibleFrom[i + 1] ?? tokens.length) >= stop) return true;
  }
  return false;
}

/** Whether a `<noscript>` tells the reader to turn JavaScript on, which is a page that needs it to render. */
function noscriptMentionsJavaScript(tokens: Token[], ends: Int32Array): boolean {
  let candidates = 0;
  for (let i = 0; i < tokens.length && candidates < NOSCRIPT_CANDIDATES; i++) {
    const token = tokens[i];
    if (token === undefined || token.kind !== "open" || token.name !== "noscript") continue;
    candidates++;
    const stop = Math.min(ends[i] ?? tokens.length, tokens.length);
    if (textBetween(tokens, i + 1, stop, NOSCRIPT_CHARS).toLowerCase().includes("javascript")) return true;
  }
  return false;
}

/**
 * Whether the document was an application shell: too little prose to read, plus one of the three marks of a page that
 * expects JavaScript to build it. Documented exactly in this module's header.
 */
function shellOf(tokens: Token[], ends: Int32Array, markdown: string): boolean {
  if (markdown !== "" && proseLength(markdown) >= SHELL_PROSE_CHARS) return false;
  let scripts = 0;
  let paragraphs = 0;
  for (const token of tokens) {
    if (token.kind === "raw" && token.name === "script") scripts++;
    else if (token.kind === "open" && token.name === "p") paragraphs++;
  }
  return hasEmptyMount(tokens, ends) || noscriptMentionsJavaScript(tokens, ends) || (scripts > 3 && paragraphs < 3);
}

/**
 * One downloaded page as the Markdown a conversation reads. Never throws: a document it cannot read is the empty page.
 */
export function extractReadable(html: string, url: string): ExtractedPage {
  try {
    if (typeof html !== "string" || html === "") return EMPTY;
    const tokens = tokenize(html);
    if (tokens.length === 0) return EMPTY;
    const ends = pairTags(tokens);
    const region = mainRegion(tokens, ends);
    const markdown = renderMarkdown(tokens, ends, region.start, region.end, url);
    const looksLikeShell = shellOf(tokens, ends, markdown);
    return {
      title: titleOf(tokens, ends, url, markdown !== "" || looksLikeShell),
      publishedAt: publishedAtOf(tokens, region),
      markdown,
      looksLikeShell,
    };
  } catch {
    return EMPTY;
  }
}
