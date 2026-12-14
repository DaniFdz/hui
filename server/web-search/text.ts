/**
 * The small text work both halves of the toolset need: turning a feed's or a page's escaped characters back into the
 * characters they stand for, folding whitespace, cutting a string at a bound without splitting a surrogate pair,
 * reading the visible text out of an HTML fragment, and choosing a code fence a body cannot close early.
 *
 * Markup that carries meaning — which block is a heading, which link points where — belongs to `readable.ts`; this only
 * owns the character and whitespace level, which is the same for an RSS description and for a paragraph.
 */

/** The named entities that appear in feeds and page prose, beyond the numeric ones. Anything else is left as it is. */
const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", laquo: "«", raquo: "»",
  copy: "©", reg: "®", trade: "™", middot: "·", bull: "•", deg: "°", euro: "€", pound: "£", yen: "¥", sect: "§",
};

/** One entity: a name, or a decimal or hex code point. Literal and non-nesting, so it cannot backtrack. */
const ENTITY = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,31}));/gu;
/** A run of spaces, tabs and newlines, which both a feed and a page may use where one space was meant. */
const SPACES = /[ \t\r\n\f\v]+/gu;

/** The characters an entity stands for. A code point outside Unicode, or an unknown name, is left as it was. */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(ENTITY, (whole, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name !== undefined) return NAMED[name.toLowerCase()] ?? whole;
    const code = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex ?? "", 16);
    // A lone surrogate or an unassigned plane has no character to be, so the caller keeps the text it wrote.
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return whole;
    return String.fromCodePoint(code);
  });
}

/** One line's worth of text: every run of whitespace becomes one space, and the ends are trimmed. */
export function collapse(text: string): string {
  return text.replace(SPACES, " ").trim();
}

/** `text` cut to at most `max` UTF-16 units without splitting a surrogate pair, with no ellipsis: callers say their own. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  // A high surrogate at the cut would be left without its pair, so the cut moves back one unit.
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/**
 * A Markdown code fence a body cannot break out of: at least three backticks, and always one more than the longest run
 * of backticks the body already holds, so a body holding ```` opens no fence of its own.
 */
export function fenceFor(body: string): string {
  let longest = 0;
  for (const run of body.matchAll(/`+/gu)) longest = Math.max(longest, run[0].length);
  return "`".repeat(Math.max(3, longest + 1));
}

/** The visible text of an HTML fragment: its tags dropped, its entities decoded, its whitespace folded. */
export function plainText(html: string): string {
  return collapse(decodeEntities(html.replace(/<[^>]*>/gu, " ")));
}
