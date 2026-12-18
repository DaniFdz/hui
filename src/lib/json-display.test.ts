import assert from "node:assert/strict";
import { test } from "vitest";
import { jsonTokens, toolDisplayValue } from "./json-display.ts";

test("a tool value is pretty-printed JSON when it is JSON, and its own text otherwise", () => {
  assert.deepEqual(toolDisplayValue({ path: "a.ts", count: 2 }), { text: '{\n  "path": "a.ts",\n  "count": 2\n}', json: true });
  assert.deepEqual(toolDisplayValue('[1,2,3]'), { text: "[\n  1,\n  2,\n  3\n]", json: true });
  assert.deepEqual(toolDisplayValue('  {"a": true}\n'), { text: '{\n  "a": true\n}', json: true });
  assert.deepEqual(toolDisplayValue("plain words"), { text: "plain words", json: false });
  assert.deepEqual(toolDisplayValue("{not json}"), { text: "{not json}", json: false });
  assert.deepEqual(toolDisplayValue("42"), { text: "42", json: false });
  assert.deepEqual(toolDisplayValue(42), { text: "42", json: false });
  assert.deepEqual(toolDisplayValue(true), { text: "true", json: false });
  assert.deepEqual(toolDisplayValue(null), { text: "null", json: false });
  assert.deepEqual(toolDisplayValue(undefined), { text: "undefined", json: false });
  // A value with no JSON form still prints something readable.
  const cyclic: Record<string, unknown> = {};
  cyclic["self"] = cyclic;
  assert.equal(toolDisplayValue(cyclic).json, false);
  assert.equal(toolDisplayValue(cyclic).text, String(cyclic));
});

test("non-finite numbers and bigints print themselves without throwing or reading null", () => {
  assert.deepEqual(toolDisplayValue(Number.NaN), { text: "NaN", json: false });
  assert.deepEqual(toolDisplayValue(Number.POSITIVE_INFINITY), { text: "Infinity", json: false });
  assert.deepEqual(toolDisplayValue(Number.NEGATIVE_INFINITY), { text: "-Infinity", json: false });
  assert.deepEqual(toolDisplayValue(1n), { text: "1", json: false });
  // An object holding a bigint has no JSON form either, and stays its own text.
  assert.deepEqual(toolDisplayValue({ value: 1n }), { text: "[object Object]", json: false });
});

test("JSON tokens colour keys, strings, numbers and literals, and keep punctuation plain", () => {
  const text = '{\n  "path": "src/a.ts",\n  "count": -12.5,\n  "ok": true,\n  "none": null\n}';
  assert.deepEqual(jsonTokens(text), [
    { text: "{\n  " },
    { text: '"path"', kind: "key" },
    { text: ": " },
    { text: '"src/a.ts"', kind: "string" },
    { text: ",\n  " },
    { text: '"count"', kind: "key" },
    { text: ": " },
    { text: "-12.5", kind: "number" },
    { text: ",\n  " },
    { text: '"ok"', kind: "key" },
    { text: ": " },
    { text: "true", kind: "literal" },
    { text: ",\n  " },
    { text: '"none"', kind: "key" },
    { text: ": " },
    { text: "null", kind: "literal" },
    { text: "\n}" },
  ]);
  // The tokens always rebuild the text they came from.
  assert.equal(jsonTokens(text).map((token) => token.text).join(""), text);
});

test("escaped quotes, unicode escapes and exponents stay inside their token", () => {
  const text = '{\n  "say \\"hi\\"": "a\\u00e9b\\\\",\n  "big": 1e+21\n}';
  const tokens = jsonTokens(text);
  assert.deepEqual(tokens, [
    { text: "{\n  " },
    { text: '"say \\"hi\\""', kind: "key" },
    { text: ": " },
    { text: '"a\\u00e9b\\\\"', kind: "string" },
    { text: ",\n  " },
    { text: '"big"', kind: "key" },
    { text: ": " },
    { text: "1e+21", kind: "number" },
    { text: "\n}" },
  ]);
  assert.equal(tokens.map((token) => token.text).join(""), text);
  // A string may contain a brace or a word that looks like a literal; it stays one string.
  assert.deepEqual(jsonTokens('"a { true } null": 1'), [
    { text: '"a { true } null"', kind: "key" },
    { text: ": " },
    { text: "1", kind: "number" },
  ]);
});

test("negative decimals, exponents and literals tokenize as their own kinds and rebuild plain text", () => {
  const text = "[-1, 2.5, 3e-4, false]";
  const tokens = jsonTokens(text);
  assert.deepEqual(tokens, [
    { text: "[" },
    { text: "-1", kind: "number" },
    { text: ", " },
    { text: "2.5", kind: "number" },
    { text: ", " },
    { text: "3e-4", kind: "number" },
    { text: ", " },
    { text: "false", kind: "literal" },
    { text: "]" },
  ]);
  assert.equal(tokens.map((token) => token.text).join(""), text);
  assert.deepEqual(jsonTokens("plain text"), [{ text: "plain text" }]);
});
