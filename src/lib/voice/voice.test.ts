import assert from "node:assert/strict";
import { test } from "vitest";
import { pickerRows } from "../picker-options.ts";
import { formatCallTime, formatPause, languageOptions, medianPause, microphoneContext, microphoneErrorMessage } from "./voice.ts";

test("call times read like a phone's", () => {
  assert.equal(formatCallTime(0), "0:00");
  assert.equal(formatCallTime(-5), "0:00");
  assert.equal(formatCallTime(65_400), "1:05");
  assert.equal(formatCallTime(3_725_000), "1:02:05");
});

test("a pause reads in milliseconds, and the call's median is the middle of what it measured", () => {
  assert.equal(formatPause(410), "410 ms");
  assert.equal(formatPause(409.6), "410 ms");
  assert.equal(formatPause(-5), "0 ms");
  assert.equal(medianPause([]), undefined, "nothing measured, nothing to show");
  assert.equal(medianPause([900]), 900);
  assert.equal(medianPause([900, 300, 600]), 600);
  assert.equal(medianPause([500, 400]), 450, "an even count takes the middle of the two");
});

test("the language picker offers Auto and the languages pi-speech speaks, sorted by name", () => {
  const options = languageOptions();
  assert.equal(options.length, 32);
  assert.deepEqual(options[0], { value: "", label: "Auto (detect)" });
  const labels = options.slice(1).map((option) => option.label);
  assert.deepEqual(labels, [...labels].sort((a, b) => a.localeCompare(b, "en")), "sorted by name");
  const byCode = new Map(options.map((option) => [option.value, option]));
  assert.deepEqual(byCode.get("es"), { value: "es", label: "Spanish", description: "es" });
  assert.deepEqual(byCode.get("de"), { value: "de", label: "German", description: "de" });
  assert.equal(byCode.has("haw"), false);
  const search = (query: string) => pickerRows(options, query).map((option) => option.value);
  assert.deepEqual(search("spanish"), ["es"], "by name");
  assert.ok(search("es").includes("es"), "by code");
  assert.deepEqual(search("auto"), [""]);
});

test("microphone failures say what to do", () => {
  const secure = { secure: true, desktop: false };
  assert.match(microphoneErrorMessage(new DOMException("denied", "NotAllowedError"), secure), /denied\. Allow it for this site/u);
  assert.match(microphoneErrorMessage(new DOMException("none", "NotFoundError"), secure), /No microphone was found/u);
  assert.match(microphoneErrorMessage(new DOMException("busy", "NotReadableError"), secure), /busy or unavailable/u);
  assert.equal(microphoneErrorMessage(new Error("weird"), secure), "The microphone could not be opened: weird");
  assert.match(microphoneErrorMessage(new DOMException("denied", "NotAllowedError"), { secure: false, desktop: false }), /secure pages: open HUI on https:\/\//u);
  assert.equal(microphoneErrorMessage(undefined, { secure: true, desktop: true }), 'The microphone could not be opened.');
  assert.deepEqual(microphoneContext(), { secure: true, desktop: false }, "outside a browser nothing withholds it");
});
