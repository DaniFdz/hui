/**
 * How a generic tool card shows its arguments and output, adapted from affectUI's Tool Call Card
 * (`components/tool-call-card`): a value as readable text with a flag saying whether it is JSON, and the tokens that
 * colour that JSON. Pure, with no DOM or Lit: the web's code block (`components/tool-code-block.ts`) and read card
 * (`views/chat/read-tool-card.ts`) render the tokens, and anything else can read the same text.
 */

/** A value as the card prints it: JSON pretty-printed for objects and JSON-looking strings, plain text otherwise. */
export type ToolDisplayValue = { text: string; json: boolean };

/** JSON's own token kinds; a token without `kind` is punctuation or whitespace the card leaves uncoloured. */
export type JsonTokenKind = "key" | "string" | "number" | "literal";

export type JsonToken = { text: string; kind?: JsonTokenKind };

export function toolDisplayValue(value: unknown): ToolDisplayValue {
  if (typeof value === "string") {
    // Only a string that looks like an object or array is parsed: a sentence that starts with a letter stays text.
    if (/^\s*[[{]/u.test(value)) {
      try {
        const text = JSON.stringify(JSON.parse(value), null, 2);
        if (text !== undefined) return { text, json: true };
      } catch {
        // Not JSON after all: keep the model's own text.
      }
    }
    return { text: value, json: false };
  }
  if (value !== null && typeof value === "object") {
    let text: string | undefined;
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      // A cycle or a BigInt has no JSON form: fall back to its string.
    }
    return text === undefined ? { text: String(value), json: false } : { text, json: true };
  }
  // Primitives print as themselves: JSON.stringify would turn a non-finite number into "null" and throw on a bigint.
  if (typeof value === "number" || typeof value === "bigint") return { text: String(value), json: false };
  const text = JSON.stringify(value, null, 2);
  return { text: text ?? String(value), json: false };
}

// One JSON token: a quoted string (with its escapes) and any colon that follows it, a literal, or a number.
const JSON_TOKEN = /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*")(\s*:)?|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/gu;

/** Splits pretty-printed JSON into the spans a card colours, leaving punctuation and whitespace plain. */
export function jsonTokens(text: string): JsonToken[] {
  const tokens: JsonToken[] = [];
  // Punctuation and whitespace between tokens join into one plain run, so the text has as few nodes as it can.
  const pushPlain = (plain: string) => {
    const last = tokens.at(-1);
    if (last && last.kind === undefined) last.text += plain;
    else tokens.push({ text: plain });
  };
  let last = 0;
  for (const match of text.matchAll(JSON_TOKEN)) {
    const index = match.index ?? 0;
    if (index > last) pushPlain(text.slice(last, index));
    const [whole, quoted, colon] = match;
    if (quoted !== undefined && colon === undefined) {
      tokens.push({ text: whole, kind: "string" });
    } else if (quoted !== undefined) {
      // The key keeps its colour; the colon and spacing after it stay plain, as in the source.
      tokens.push({ text: quoted, kind: "key" });
      pushPlain(colon!);
    } else if (whole === "true" || whole === "false" || whole === "null") {
      tokens.push({ text: whole, kind: "literal" });
    } else {
      tokens.push({ text: whole, kind: "number" });
    }
    last = index + whole.length;
  }
  if (last < text.length) pushPlain(text.slice(last));
  return tokens;
}
