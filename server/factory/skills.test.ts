/** Every bundled node skill says the same thing about the `state.yaml` manifest the gateway actually validates: every
 * manifest key is named, every list says what its entries are, and `blocked_by` is one line of text written only when
 * the node is blocked — the plan node of a real run wrote `blocked_by: []` and a `memory_notes` entry of the wrong shape
 * because no list's element type was stated, and the gateway refused its manifest. The skills checked are the ones the
 * bundled directory holds, so a new node skill is covered without anyone remembering this file, and a node skill that
 * loses the sentence fails the test instead of silently dropping out of it. */
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "vitest";

import { BUNDLED_SKILL_ROOT } from "./leader.ts";
import { NODE_MANIFEST_KEYS } from "./manifest.ts";

/** The phrase a node skill describes the manifest with: the `state.yaml` bullet of the two files a node writes. */
const MANIFEST_PHRASE = "`state.yaml`: the manifest the Leader reads";

/** The manifest keys a manifest may carry as a list, each of which must say what its entries are. */
const LIST_KEYS = ["artifacts", "checks", "findings", "escalations", "followups", "memory_notes"] as const;

/** The node skills a pipeline stage can run: every bundled `factory-*` skill directory. Derived from the directory
 * alone, never from the phrase asserted below, so a node skill that stops describing the manifest fails here instead
 * of quietly leaving the list. */
async function nodeSkills(): Promise<string[]> {
  const entries = await readdir(BUNDLED_SKILL_ROOT, { withFileTypes: true });
  const skills = entries.filter((entry) => entry.isDirectory() && entry.name.startsWith("factory-")).map((entry) => entry.name);
  assert.ok(skills.length >= 6, `the bundled skills hold the factory node skills (found ${skills.join(", ") || "none"})`);
  return skills.sort();
}

/** The one sentence a node skill describes the manifest in: the `state.yaml` bullet of the two files a node writes,
 * from its own key to the end of its paragraph. Whitespace is folded so the assertions read the sentence, not the
 * line wrapping. */
async function manifestSentence(skill: string): Promise<string> {
  const source = await readFile(join(BUNDLED_SKILL_ROOT, skill, "SKILL.md"), "utf8");
  const paragraphs = source.split(/\n\s*\n/u).map((each) => each.trim());
  const matches = paragraphs.filter((each) => each.includes(MANIFEST_PHRASE));
  assert.equal(matches.length, 1, `${skill} describes the manifest in exactly one paragraph`);
  const paragraph = matches[0]!;
  const start = paragraph.indexOf(MANIFEST_PHRASE);
  assert.notEqual(start, -1);
  return paragraph.slice(start).replace(/\s+/gu, " ");
}

test("every node skill names each manifest key with its shape, and all of them say the same thing", async () => {
  const node = await nodeSkills();
  assert.ok(node.length > 0, "the bundled skills hold the node skills that write a manifest");
  const paragraphs = await Promise.all(node.map(manifestSentence));
  for (const [index, skill] of node.entries()) {
    const paragraph = paragraphs[index]!;
    for (const key of NODE_MANIFEST_KEYS) {
      assert.ok(paragraph.includes(`\`${key}\``), `${skill} names the manifest key ${key}`);
    }
    for (const key of LIST_KEYS) {
      assert.match(paragraph, new RegExp(`\`${key}\` \\(a list`, "u"), `${skill} states what its \`${key}\` entries are`);
    }
    assert.match(paragraph, /Write `\[\]` for a list you have nothing for/u, `${skill} says how to write an empty list`);
    assert.match(paragraph, /`blocked_by`,? which is one line of text naming what blocked you/u, `${skill} states blocked_by is text`);
    assert.match(paragraph, /written ONLY when `status: blocked` and omitted otherwise/u, `${skill} says when blocked_by is written`);
    assert.match(paragraph, /never `\[\]`, `""` or an empty key/u, `${skill} refuses the shapes a blocked node tried`);
    assert.match(paragraph, /should be double-quoted/u, `${skill} says a plain scalar YAML would misread should be quoted`);
    assert.match(paragraph, /ref: "vitest: command not found"/u, `${skill} shows a quoted scalar the parser accepts`);
    assert.equal(/`blocked_by` \(a list/u.test(paragraph), false, `${skill} never describes blocked_by as a list`);
  }
  assert.equal(new Set(paragraphs).size, 1, "every node skill describes the manifest with the same sentence");
});
