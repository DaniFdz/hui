/**
 * Tests the pull request checks: the title types CONTRIBUTING.md accepts, the sections the template defines, a
 * Checks section that names a command, and a body or template that cites an npm script the repository dropped.
 * The real template and the real package.json are checked too, so template rot fails here and not only in CI.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "vitest";
import { fileURLToPath } from "node:url";
import { checkBody, checkScripts, checkTemplate, checkTitle, SECTIONS, TYPES } from "./pr-checks.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const scripts = JSON.parse(await readFile(join(root, "package.json"), "utf8")).scripts as Record<string, string>;

const body = [
  "## What changed",
  "Adds the counts route.",
  "## Why",
  "A summary is cheaper than listing.",
  "## Checks",
  "- [x] `npm test`",
  "## Visual evidence",
  "Not a UI change.",
].join("\n");

test("accepts every Conventional Commit type and a scoped or breaking one", () => {
  for (const type of TYPES) assert.deepEqual(checkTitle(`${type}: do a thing`), [], type);
  assert.deepEqual(checkTitle("feat(sessions): add a route"), []);
  assert.deepEqual(checkTitle("chore!: drop it"), []);
});

test("rejects a title that is not Conventional Commits", () => {
  assert.match(checkTitle("Add a route")[0]!, /does not start with a Conventional Commits type/u);
  assert.match(checkTitle("Feat: capitalize")[0]!, /type "Feat" is not one of/u);
  assert.match(checkTitle("feature: too long")[0]!, /not one of/u);
  assert.match(checkTitle("feat:")[0]!, /no description/u);
  assert.deepEqual(checkTitle("  "), ["title is empty"]);
});

test("rejects a body missing a section the template defines", () => {
  for (const section of SECTIONS) {
    const without = body.replace(section, "## Something else");
    assert.ok(
      checkBody(without, scripts).some((problem) => problem.includes(section.slice(3))),
      `dropping ${section} must be reported`,
    );
  }
});

test("rejects a Checks section that keeps only the template comment", () => {
  const placeholder = body.replace("- [x] `npm test`", "<!-- List the exact commands that ran. -->");
  assert.ok(checkBody(placeholder, scripts).some((problem) => problem.includes("names no command")));
});

test("rejects a Checks section that cites an npm script the repository does not have", () => {
  const stale = body.replace("- [x] `npm test`", "- [x] `npm test`\n- [x] `npm run ios:build`");
  assert.deepEqual(checkScripts(stale, scripts), ["`npm run ios:build` is not in package.json"]);
  assert.ok(checkBody(stale, scripts).some((problem) => problem.includes("ios:build")));
});

test("allows a body to quote a dropped script while explaining that it was dropped", () => {
  const explaining = body.replace(
    "Adds the counts route.",
    "Adds the counts route. Removes the stale `npm run ios:build` line, which names a script this repository dropped.",
  );
  assert.deepEqual(checkBody(explaining, scripts), [], "prose about a removal is not a claim that it ran");
});

test("accepts a body that satisfies every rule", () => {
  assert.deepEqual(checkBody(body, scripts), []);
});

test("the real pull request template still satisfies its own rules", async () => {
  const template = await readFile(join(root, ".github/pull_request_template.md"), "utf8");
  assert.deepEqual(checkTemplate(template, scripts), [], "the template cites a script or section that moved");
});

test("flags a template that cites a script removed from package.json", () => {
  const stale = `${SECTIONS.join("\n\n")}\n\n- [ ] \`npm run e2e:ios\` (after \`npm run ios:build\`)\n`;
  const problems = checkTemplate(stale, scripts);
  assert.ok(problems.some((problem) => problem.includes("ios:build")), problems.join(", "));
});
