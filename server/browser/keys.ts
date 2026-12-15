/**
 * Agent-friendly key names ("Enter", "Shift+Tab", "Control+A", "a") mapped to
 * CDP `Input.dispatchKeyEvent` fields. Only keys a page can observe through
 * ordinary keyboard events are supported; browser shortcuts are not.
 *
 * `characterStroke` answers the other question: what Chrome on a US layout
 * reports for one character of text, so text can be typed as the keys a person
 * presses instead of pasted in.
 */

export type KeyStroke = {
  key: string;
  code: string;
  keyCode: number;
  /** Printable text inserted by the key, absent for control keys and shortcuts. */
  text?: string;
  /** CDP bit mask: Alt 1, Control 2, Meta 4, Shift 8. */
  modifiers: number;
};

type KeyDefinition = { key: string; code: string; keyCode: number; text?: string };

const NAMED_KEYS: Record<string, KeyDefinition> = {
  enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", keyCode: 9 },
  escape: { key: "Escape", code: "Escape", keyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  delete: { key: "Delete", code: "Delete", keyCode: 46 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  home: { key: "Home", code: "Home", keyCode: 36 },
  end: { key: "End", code: "End", keyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  space: { key: " ", code: "Space", keyCode: 32, text: " " },
};

const ALIASES: Record<string, string> = {
  return: "enter", esc: "escape", del: "delete", up: "arrowup", down: "arrowdown", left: "arrowleft", right: "arrowright",
};

const MODIFIERS: Record<string, number> = {
  alt: 1, option: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8,
};

export class KeyParseError extends Error {}

function definition(name: string): KeyDefinition | undefined {
  const lower = name.toLowerCase();
  const named = NAMED_KEYS[ALIASES[lower] ?? lower];
  if (named) return named;
  const functionKey = /^f([1-9]|1[0-2])$/u.exec(lower);
  if (functionKey) {
    const number = Number(functionKey[1]);
    return { key: `F${number}`, code: `F${number}`, keyCode: 111 + number };
  }
  if ([...name].length !== 1) return undefined;
  if (/^[a-z]$/iu.test(name)) {
    const upper = name.toUpperCase();
    return { key: name, code: `Key${upper}`, keyCode: upper.charCodeAt(0), text: name };
  }
  if (/^[0-9]$/u.test(name)) return { key: name, code: `Digit${name}`, keyCode: name.charCodeAt(0), text: name };
  return { key: name, code: "", keyCode: 0, text: name };
}

export function parseKey(input: string): KeyStroke {
  const value = input.trim();
  if (!value || value.length > 40) throw new KeyParseError("key must be a key name such as Enter, Tab, ArrowDown, a or Control+A.");
  // A trailing "+" names the plus key itself ("Control++").
  const parts = value.endsWith("++") ? [...value.slice(0, -2).split("+"), "+"] : value.split("+");
  const name = parts.pop() ?? "";
  let modifiers = 0;
  for (const part of parts) {
    const bit = MODIFIERS[part.trim().toLowerCase()];
    if (!bit) throw new KeyParseError(`Unknown modifier "${part}". Use Alt, Control, Meta or Shift.`);
    modifiers |= bit;
  }
  const key = definition(name.trim() || name);
  if (!key) throw new KeyParseError(`Unknown key "${name}".`);
  const shifted = (modifiers & 8) !== 0 && key.text && /^[a-z]$/u.test(key.text);
  const text = (modifiers & (1 | 2 | 4)) !== 0 ? undefined : shifted ? key.text!.toUpperCase() : key.text;
  return {
    key: shifted ? key.key.toUpperCase() : key.key,
    code: key.code,
    keyCode: key.keyCode,
    ...(text ? { text } : {}),
    modifiers,
  };
}

/** The punctuation of a US keyboard, unshifted and shifted: both forms share the
 * key's `code` and its legacy `keyCode`, which is what a page reads. */
/** The punctuation a US layout reaches with Shift held. */
const SHIFTED_PUNCTUATION = /[_+{}|:"<>?~]/u;

const PUNCTUATION: Record<string, [code: string, keyCode: number]> = {
  "-": ["Minus", 189], "_": ["Minus", 189],
  "=": ["Equal", 187], "+": ["Equal", 187],
  "[": ["BracketLeft", 219], "{": ["BracketLeft", 219],
  "]": ["BracketRight", 221], "}": ["BracketRight", 221],
  "\\": ["Backslash", 220], "|": ["Backslash", 220],
  ";": ["Semicolon", 186], ":": ["Semicolon", 186],
  "'": ["Quote", 222], "\"": ["Quote", 222],
  ",": ["Comma", 188], "<": ["Comma", 188],
  ".": ["Period", 190], ">": ["Period", 190],
  "/": ["Slash", 191], "?": ["Slash", 191],
  "`": ["Backquote", 192], "~": ["Backquote", 192],
};

/** The digit row: `1` and `!` are the same physical key, so they share `code`
 * and `keyCode` (49 for `!`, but 48 for `)`). */
const DIGIT_ROW: Record<string, string> = {
  "!": "Digit1", "@": "Digit2", "#": "Digit3", "$": "Digit4", "%": "Digit5",
  "^": "Digit6", "&": "Digit7", "*": "Digit8", "(": "Digit9", ")": "Digit0",
};

/** CDP's Shift bit: held for every character a US layout reaches with Shift. */
const SHIFT = 8;

/** The `{ key, code, keyCode, text, modifiers }` Chrome on a US layout reports for
 * one printable ASCII character, or undefined for anything a key does not produce
 * (non-ASCII text, control characters, emoji and whole strings). A capital and a
 * shifted symbol are typed with Shift held, as a person types them: a page that
 * sees `key: "H"` without `shiftKey` has seen a keyboard that cannot exist. */
export function characterStroke(character: string): KeyStroke | undefined {
  if ([...character].length !== 1) return undefined;
  if (/^[a-z]$/iu.test(character)) {
    const upper = character.toUpperCase();
    return { key: character, code: `Key${upper}`, keyCode: upper.charCodeAt(0), text: character, modifiers: character === upper ? SHIFT : 0 };
  }
  if (/^[0-9]$/u.test(character)) return { key: character, code: `Digit${character}`, keyCode: character.charCodeAt(0), text: character, modifiers: 0 };
  if (character === " ") return { key: " ", code: "Space", keyCode: 32, text: " ", modifiers: 0 };
  const shiftedDigit = DIGIT_ROW[character];
  if (shiftedDigit) return { key: character, code: shiftedDigit, keyCode: Number(shiftedDigit.slice("Digit".length)) + 48, text: character, modifiers: SHIFT };
  const punctuation = PUNCTUATION[character];
  if (punctuation) return { key: character, code: punctuation[0], keyCode: punctuation[1], text: character, modifiers: SHIFTED_PUNCTUATION.test(character) ? SHIFT : 0 };
  return undefined;
}
