/**
 * One motion language in CSS: every transition and animation eases with the shared tokens, a transition takes its
 * length from the duration tokens instead of a number of its own, the tokens keep the values base.css gives them, and
 * every keyframe a sheet animates with is one that sheet defines. The pinned OpenClaw snapshot keeps upstream's own
 * values and reference.test.ts guards that copy, so it is out of scope here. Scans the sheets the way
 * tools-padding.test.ts scans its own, so a hand-written curve cannot come back.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "vitest";

const root = new URL("./", import.meta.url);
// dashboard.css, usage.css and chat-run-status.css belong to a parallel change and join this scan when it lands.
const EXCLUDED = ["dashboard.css", "usage.css", "chat-run-status.css"];
const sheets = readdirSync(root, { recursive: true })
  .map(String)
  .filter((file) => file.endsWith(".css") && !file.startsWith("openclaw-reference/") && !EXCLUDED.includes(file));

const DECLARATION = /(?:^|[;{])\s*(transition|animation)\s*:\s*([^;}]*)/gmu;
const EASING = /(?<![\w-])(?:ease|ease-in|ease-out|ease-in-out)(?![\w-])/u;
const TIME = /(?<![\w-])(\d*\.?\d+)(?:ms|s)(?![\w-])/gu;
const ANIMATION_KEYWORDS = new Set([
  "alternate",
  "alternate-reverse",
  "backwards",
  "both",
  "cubic-bezier",
  "ease",
  "ease-in",
  "ease-in-out",
  "ease-out",
  "forwards",
  "inherit",
  "initial",
  "infinite",
  "linear",
  "none",
  "normal",
  "paused",
  "reverse",
  "revert",
  "running",
  "step-end",
  "step-start",
  "steps",
  "unset",
  "var",
]);

/** The value with every parenthesised group dropped, so a var() fallback or a steps() count never reads as a keyword. */
function bare(value: string): string {
  let depth = 0;
  let out = "";
  for (const char of value) {
    if (char === "(") {
      depth += 1;
      out += depth === 1 ? " " : "";
    } else if (char === ")") {
      depth -= 1;
    } else if (depth === 0) {
      out += char;
    }
  }
  return out;
}

function line(sheet: string, index: number): string {
  return String(sheet.slice(0, index).split("\n").length);
}

/** Where the declaration itself starts, since the match begins at the brace or semicolon before it. */
function declarationLine(sheet: string, match: RegExpMatchArray): string {
  return line(sheet, (match.index ?? 0) + match[0].indexOf(match[1] ?? ""));
}

function read(file: string): string {
  return readFileSync(new URL(file, root), "utf8");
}

test("every transition and animation eases with a shared token", () => {
  const offenders: string[] = [];
  for (const file of sheets) {
    const sheet = read(file);
    for (const match of sheet.matchAll(DECLARATION)) {
      const value = bare(match[2] ?? "");
      if (/cubic-bezier/u.test(value) || EASING.test(value)) {
        offenders.push(`${file}:${declarationLine(sheet, match)} declares ${value.trim()}`);
      }
    }
  }
  assert.deepEqual(offenders, [], "each names its easing as var(--ease-…), linear or steps()");
});

test("a transition takes its length from the duration tokens", () => {
  const offenders: string[] = [];
  for (const file of sheets) {
    const sheet = read(file);
    for (const match of sheet.matchAll(DECLARATION)) {
      if (match[1] !== "transition") continue;
      for (const time of bare(match[2] ?? "").matchAll(TIME)) {
        if (Number(time[1]) !== 0) offenders.push(`${file}:${declarationLine(sheet, match)} lasts ${time[0]}`);
      }
    }
  }
  assert.deepEqual(offenders, [], "a duration comes from var(--duration-…)");
});

test("base.css keeps the motion tokens and the reduced-motion reset", () => {
  const base = read("openclaw-reference/base.css");
  const tokens: Record<string, string> = {
    "--ease-out": "cubic-bezier(0.16, 1, 0.3, 1)",
    "--ease-in-out": "cubic-bezier(0.4, 0, 0.2, 1)",
    "--ease-spring": "cubic-bezier(0.34, 1.56, 0.64, 1)",
    "--duration-instant": "60ms",
    "--duration-fast": "100ms",
    "--duration-normal": "180ms",
    "--duration-slow": "300ms",
  };
  for (const [name, value] of Object.entries(tokens)) {
    assert.ok(base.includes(`${name}: ${value};`), `${name} stays the one value every sheet reads`);
  }
  const reset = /\*\s*,\s*\*::before\s*,\s*\*::after\s*\{([^}]*)\}/u.exec(base)?.[1] ?? "";
  assert.ok(reset, "the global reduced-motion reset is still there");
  for (const property of ["animation-duration", "animation-iteration-count", "transition-duration", "scroll-behavior"]) {
    assert.match(reset, new RegExp(`${property}:\\s*[^;]*!important`, "u"), `reduced motion still collapses ${property}`);
  }
});

test("every animation names a keyframe the loaded sheets define", () => {
  const defined = new Set<string>();
  for (const file of readdirSync(root, { recursive: true }).map(String).filter((file) => file.endsWith(".css"))) {
    for (const match of read(file).matchAll(/@keyframes\s+([\w-]+)/gu)) defined.add(match[1] ?? "");
  }
  const offenders: string[] = [];
  for (const file of sheets) {
    const sheet = read(file);
    for (const match of sheet.matchAll(DECLARATION)) {
      if (match[1] !== "animation") continue;
      for (const name of bare(match[2] ?? "").split(/[\s,]+/u)) {
        if (!/^[a-z][\w-]*$/iu.test(name) || ANIMATION_KEYWORDS.has(name)) continue;
        if (!defined.has(name)) offenders.push(`${file}:${declarationLine(sheet, match)} animates "${name}", which no loaded sheet defines`);
      }
    }
  }
  assert.deepEqual(offenders, [], "a renamed keyframe leaves its animation with nothing to run");
});
