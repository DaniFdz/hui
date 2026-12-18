/**
 * A bounded reader for the two feed shapes a search engine answers with — RSS 2.0's `<item>` and Atom's `<entry>` — down
 * to the four fields a hit needs: title, link, description and a publication day.
 *
 * It owns the feed's markup only. How an engine words its query and what a hit looks like to the fusion belong to
 * `adapters.ts`; character and whitespace work is `text.ts`'s. Reading is linear and capped, and nothing here throws on
 * junk: a malformed or truncated document returns the items it did read, which is why a source can parse a body a
 * challenge page or a proxy cut in half.
 */
import { decodeEntities, plainText } from "./text.ts";

export type FeedItem = { title: string; link: string; description: string; pubDate: string | null };

/** The most items one document may contribute: a feed that lists its whole archive is read to here and no further. */
const MAX_ITEMS = 200;
/** The most characters one document may be read to: past this a feed is cut off rather than trusted to be short. */
const MAX_CHARS = 8_000_000;
/**
 * The most elements of one item that are read as fields. A real item has a handful; the bound is here because finding
 * one field's end scans to it, and a hostile item that repeats `<title>` forever would otherwise cost a scan per repeat.
 */
const MAX_FIELDS = 32;

/** The elements that are one item, in RSS and in Atom. */
const ITEM_NAMES = new Set(["item", "entry"]);
/** The elements whose text is the item's title. */
const TITLE_PRIORITY: Record<string, number> = { title: 1 };
/** The elements whose text is the item's snippet, the closest thing to a summary the feed has. */
const DESCRIPTION_PRIORITY: Record<string, number> = { description: 3, summary: 2, content: 1, "content:encoded": 1 };
/** The elements that carry an item's address, by text (RSS) or by `href` (Atom). */
const LINK_NAMES = new Set(["link", "atom:link"]);
/**
 * The elements that carry a date, and which one wins. A publication date beats a modification date — an Atom `updated`
 * that says when a typo was fixed must not make an old page look new — and `dc:date` is the fallback of an old feed.
 */
const DATE_PRIORITY: Record<string, number> = { pubdate: 5, published: 4, updated: 3, "dc:date": 2, date: 2 };

/** Every text field of one item, before the character-level cleanup: the winning value and how much it was wanted. */
type Slot = { value: string; priority: number };
type RawItem = { title: Slot; description: Slot; link: Slot; fallbackLink: Slot; date: Slot };

/** One tag's attributes: a name, then `="…"`, `='…'` or `=unquoted`. Literal, so it cannot backtrack on junk. */
const ATTRIBUTE = /(?:^|\s)([a-zA-Z:_.-][a-zA-Z0-9:._-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gu;
/** A year, which every parseable date the feeds use has: without one `Date.parse` would happily read `1` as a day. */
const YEAR = /\d{4}/u;

/** The marker a CDATA section opens with. What sits inside one is text, so no tag written there is markup. */
const CDATA_OPEN = "<![CDATA[";

/**
 * The items of an RSS or Atom document, in document order, capped at `MAX_ITEMS` and read to `MAX_CHARS`. A malformed or
 * truncated document gives the items before the damage, and never a throw.
 */
export function rssItems(xml: string): FeedItem[] {
  const text = xml.length > MAX_CHARS ? xml.slice(0, MAX_CHARS) : xml;
  const items: FeedItem[] = [];
  let cursor = 0;
  while (items.length < MAX_ITEMS) {
    const element = nextItem(text, cursor);
    if (element === null) break;
    cursor = element.after;
    const raw = readFields(text, element.bodyStart, element.bodyEnd);
    const title = visible(raw.title.value);
    const link = decodeEntities(unwrapCdata(raw.link.priority >= 0 ? raw.link.value : raw.fallbackLink.value)).trim();
    // An item with neither a title nor an address is not a result: a feed's own furniture, or a truncated stub.
    if (title === "" && link === "") continue;
    items.push({ title, link, description: visible(raw.description.value), pubDate: day(unwrapCdata(raw.date.value)) });
  }
  return items;
}

/** Where the text after a CDATA section that starts at `at` begins: past its `]]>`, or the end of the document. */
function afterCdata(text: string, at: number): number {
  const end = text.indexOf("]]>", at + CDATA_OPEN.length);
  return end < 0 ? text.length : end + 3;
}

/** The next `<item>` or `<entry>`, with the bounds of its content; `after` is where the next scan starts. */
function nextItem(text: string, from: number): { bodyStart: number; bodyEnd: number; after: number } | null {
  let at = from;
  for (;;) {
    const lt = text.indexOf("<", at);
    if (lt < 0) return null;
    // A CDATA section is text, never markup: an `<item>` written inside one does not open an item.
    if (text.startsWith(CDATA_OPEN, lt)) {
      at = afterCdata(text, lt);
      continue;
    }
    const name = nameAt(text, lt);
    if (name !== null && ITEM_NAMES.has(name)) {
      const open = text.indexOf(">", lt);
      if (open < 0) return null;
      const bodyStart = open + 1;
      const close = findClose(text, name, bodyStart);
      // A truncated document has no closing tag: what it did write is still an item, so the read ends with it.
      if (close < 0) return { bodyStart, bodyEnd: text.length, after: text.length };
      const gt = text.indexOf(">", close);
      return { bodyStart, bodyEnd: close, after: gt < 0 ? text.length : gt + 1 };
    }
    at = lt + 1;
  }
}

/** One pass over an item's own content, keeping the field each element carries. Nested markup is skipped with it. */
function readFields(text: string, from: number, to: number): RawItem {
  const raw: RawItem = { title: empty(), description: empty(), link: empty(), fallbackLink: empty(), date: empty() };
  let at = from;
  let fields = 0;
  while (at < to) {
    const lt = text.indexOf("<", at);
    if (lt < 0 || lt >= to) break;
    const name = nameAt(text, lt);
    const tagEnd = name === null ? -1 : text.indexOf(">", lt);
    if (name === null || tagEnd < 0 || tagEnd >= to) {
      at = lt + 1;
      continue;
    }
    const titlePriority = TITLE_PRIORITY[name];
    const descriptionPriority = DESCRIPTION_PRIORITY[name];
    const datePriority = DATE_PRIORITY[name];
    const isLink = LINK_NAMES.has(name);
    if (titlePriority === undefined && descriptionPriority === undefined && datePriority === undefined && !isLink) {
      // Markup this reader does not keep — a `guid`, a `category`, an enclosure — is walked past tag by tag, which is
      // linear and does not need the element's end found.
      at = tagEnd + 1;
      continue;
    }
    if (fields >= MAX_FIELDS) break;
    fields += 1;
    const attributes = text.slice(lt + 1 + name.length, tagEnd);
    if (text.charAt(tagEnd - 1) === "/") {
      // `<link href="…"/>`: Atom's usual shape, the one a self-closing field arrives in.
      if (isLink) takeLink(raw, attributes, "");
      at = tagEnd + 1;
      continue;
    }
    const close = findClose(text, name, tagEnd + 1);
    const bodyEnd = close < 0 || close > to ? to : close;
    const body = text.slice(tagEnd + 1, bodyEnd);
    if (titlePriority !== undefined) offer(raw.title, body, titlePriority);
    else if (descriptionPriority !== undefined) offer(raw.description, body, descriptionPriority);
    else if (datePriority !== undefined) offer(raw.date, body, datePriority);
    else takeLink(raw, attributes, body);
    if (close < 0 || close > to) break;
    const gt = text.indexOf(">", close);
    at = gt < 0 || gt >= to ? to : gt + 1;
  }
  return raw;
}

/**
 * Reads one `<link>`: an Atom link's `href`, or an RSS link's text. A link that says it points somewhere else — a
 * `rel="self"` feed address, a `rel="replies"` comment feed — is only a fallback, so the item keeps the page it is.
 */
function takeLink(raw: RawItem, attributes: string, body: string): void {
  const href = attribute(attributes, "href");
  const rel = attribute(attributes, "rel").toLowerCase();
  const value = href !== "" ? href : body;
  const preferred = href === "" || rel === "" || rel === "alternate";
  offer(preferred ? raw.link : raw.fallbackLink, value, preferred ? 1 : 0);
}

/** Keeps a field's best candidate: the highest priority wins, and the first of an equal priority is kept as it is. */
function offer(slot: Slot, value: string, priority: number): void {
  if (value.trim() === "" || priority <= slot.priority) return;
  slot.value = value;
  slot.priority = priority;
}

/** The lowercased name of the tag that starts at `lt`, or null when the character there is not one. */
function nameAt(text: string, lt: number): string | null {
  let end = lt + 1;
  if (!NAME_CHAR.test(text.charAt(end))) return null;
  while (end < text.length && NAME_CHAR.test(text.charAt(end))) end += 1;
  return text.slice(lt + 1, end).toLowerCase();
}

/** A character a tag or attribute name may hold: `content:encoded` and `atom:link` both appear in real feeds. */
const NAME_CHAR = /[a-zA-Z0-9:._-]/u;

/**
 * The index of `</name` — the element's own closing tag, folded — at or after `from`, or -1 when there is none. A close
 * tag written inside a CDATA section is the element's own text and never ends it, and the name has to end where a tag's
 * does: `>`, `/`, whitespace or the end of the document, so `</itemx>` is another element entirely.
 */
function findClose(text: string, name: string, from: number): number {
  let at = from;
  let cdata = text.indexOf(CDATA_OPEN, at);
  for (;;) {
    const close = text.indexOf("</", at);
    if (cdata >= 0 && (close < 0 || cdata < close)) {
      at = afterCdata(text, cdata);
      cdata = text.indexOf(CDATA_OPEN, at);
      continue;
    }
    if (close < 0) return -1;
    const after = close + 2 + name.length;
    if (text.slice(close + 2, after).toLowerCase() === name) {
      const next = text.charAt(after);
      if (next === "" || next === ">" || next === "/" || /\s/u.test(next)) return close;
    }
    at = close + 2;
  }
}

/** One attribute of an opening tag, entity-decoded; `""` when the tag does not carry it. */
function attribute(attributes: string, name: string): string {
  for (const match of attributes.matchAll(ATTRIBUTE)) {
    if ((match[1] ?? "").toLowerCase() !== name) continue;
    return decodeEntities((match[2] ?? match[3] ?? match[4] ?? "").trim());
  }
  return "";
}

/** A field's text with the CDATA wrapper taken off, so a feed that wraps its HTML is read like one that escapes it. */
function unwrapCdata(raw: string): string {
  const text = raw.trim();
  if (text.startsWith("<![CDATA[") && text.endsWith("]]>")) return text.slice(9, -3);
  return text;
}

/**
 * A title's or a description's visible text: the CDATA wrapper off, the entities decoded, and then the markup that turned
 * out to be behind them stripped. The order matters and it costs something: a feed that escapes its markup — Google
 * News' description is an escaped anchor, Hacker News' story text an escaped paragraph — is the common case, so its HTML
 * has to be decoded before it can be stripped, and text that meant to show angle brackets (`Array<string>` in a
 * description) loses them. A feed whose headings read as HTML is worse than a snippet that reads slightly flatter.
 */
function visible(raw: string): string {
  return plainText(decodeEntities(unwrapCdata(raw)));
}

/** The UTC calendar day of a feed's date, or null when it is absent, unparseable or not a day at all. */
function day(raw: string): string | null {
  const text = raw.trim();
  if (text.length < 8 || !YEAR.test(text)) return null;
  const milliseconds = Date.parse(text);
  if (!Number.isFinite(milliseconds)) return null;
  const date = new Date(milliseconds);
  const year = date.getUTCFullYear();
  // A feed that says `1` or `0000` is not dating an article: `Date.parse` would still answer with a day.
  if (!Number.isFinite(year) || year < 1990 || year > 2100) return null;
  return date.toISOString().slice(0, 10);
}

/** An unset field: a value nothing offered yet, and a priority every offer beats. */
function empty(): Slot {
  return { value: "", priority: -1 };
}
