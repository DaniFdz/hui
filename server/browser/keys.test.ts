import assert from "node:assert/strict";
import { test } from "vitest";
import { KeyParseError, characterStroke, parseKey } from "./keys.ts";

test("named keys, characters and modifiers map to CDP key events", () => {
  assert.deepEqual(parseKey("Enter"), { key: "Enter", code: "Enter", keyCode: 13, text: "\r", modifiers: 0 });
  assert.deepEqual(parseKey("esc"), { key: "Escape", code: "Escape", keyCode: 27, modifiers: 0 });
  assert.deepEqual(parseKey("Shift+Tab"), { key: "Tab", code: "Tab", keyCode: 9, modifiers: 8 });
  assert.deepEqual(parseKey("Control+a"), { key: "a", code: "KeyA", keyCode: 65, modifiers: 2 });
  assert.deepEqual(parseKey("Shift+a"), { key: "A", code: "KeyA", keyCode: 65, text: "A", modifiers: 8 });
  assert.deepEqual(parseKey("7"), { key: "7", code: "Digit7", keyCode: 55, text: "7", modifiers: 0 });
  assert.deepEqual(parseKey("F12"), { key: "F12", code: "F12", keyCode: 123, modifiers: 0 });
  assert.deepEqual(parseKey("Meta++"), { key: "+", code: "", keyCode: 0, modifiers: 4 });
  assert.deepEqual(parseKey("Space"), { key: " ", code: "Space", keyCode: 32, text: " ", modifiers: 0 });
});

test("unknown keys and modifiers are rejected with guidance", () => {
  assert.throws(() => parseKey(""), KeyParseError);
  assert.throws(() => parseKey("Hyper+a"), /Unknown modifier "Hyper"/u);
  assert.throws(() => parseKey("Enterprise"), /Unknown key "Enterprise"/u);
  assert.throws(() => parseKey("x".repeat(41)), KeyParseError);
});

test("a printable character names the key a US layout presses for it", () => {
  // The unshifted keys report no modifier; everything Shift reaches reports Shift held,
  // because `key: "H"` with `shiftKey: false` is a keyboard that does not exist.
  assert.deepEqual(characterStroke("a"), { key: "a", code: "KeyA", keyCode: 65, text: "a", modifiers: 0 });
  assert.deepEqual(characterStroke("H"), { key: "H", code: "KeyH", keyCode: 72, text: "H", modifiers: 8 });
  assert.deepEqual(characterStroke("7"), { key: "7", code: "Digit7", keyCode: 55, text: "7", modifiers: 0 });
  assert.deepEqual(characterStroke(" "), { key: " ", code: "Space", keyCode: 32, text: " ", modifiers: 0 });
  // Shifted punctuation keeps the code and keyCode of the key it sits on.
  assert.deepEqual(characterStroke("!"), { key: "!", code: "Digit1", keyCode: 49, text: "!", modifiers: 8 });
  assert.deepEqual(characterStroke("("), { key: "(", code: "Digit9", keyCode: 57, text: "(", modifiers: 8 });
  assert.deepEqual(characterStroke(")"), { key: ")", code: "Digit0", keyCode: 48, text: ")", modifiers: 8 });
  assert.deepEqual(characterStroke("?"), { key: "?", code: "Slash", keyCode: 191, text: "?", modifiers: 8 });
  assert.deepEqual(characterStroke("_"), { key: "_", code: "Minus", keyCode: 189, text: "_", modifiers: 8 });
  assert.deepEqual(characterStroke("\\"), { key: "\\", code: "Backslash", keyCode: 220, text: "\\", modifiers: 0 });
  assert.deepEqual(characterStroke("\""), { key: "\"", code: "Quote", keyCode: 222, text: "\"", modifiers: 8 });
  // Its unshifted partner holds nothing down.
  assert.equal(characterStroke("-")?.modifiers, 0);
  assert.equal(characterStroke(";")?.modifiers, 0);
  assert.equal(characterStroke("/")?.modifiers, 0);
});

test("a character no key produces has no stroke", () => {
  assert.equal(characterStroke("é"), undefined);
  assert.equal(characterStroke("😀"), undefined);
  assert.equal(characterStroke("\n"), undefined);
  assert.equal(characterStroke("ab"), undefined);
  assert.equal(characterStroke(""), undefined);
});
