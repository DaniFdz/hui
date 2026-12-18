/**
 * Keeps agent-facing prose honest: a citation in an instruction file must still resolve. It checks the test
 * titles an instruction quotes, the repo paths it backticks, the dependency rule ids it names and the npm
 * scripts it tells an agent to run. This is what lets the guides describe behaviour by pointing at its test
 * instead of restating it: the pointer is now checked, so it cannot rot.
 *
 * It does not judge whether a quoted test still proves the claim beside it, and it does not read prose for
 * rules that no check can express. Those stay a review matter.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { test } from "vitest";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The files an agent is told to follow. Everything else in `docs/` is reference material, not a rule. */
const GUIDES = ["AGENTS.md", "docs/AGENTS.md", "e2e/AGENTS.md", "mobile/AGENTS.md", "server/AGENTS.md", "src/AGENTS.md"];

/**
 * Text whose citations name paths in THIS checkout, so a missing one is rot. `skills/` is excluded on purpose:
 * those skills ship to other projects and their paths describe the project they run in (a generated feature
 * map, an `artifacts/` folder), not this repository. `.agents/skills` is repo-owned, so it is checked.
 */
const CHECKED = [...GUIDES, ...(await markdown(".agents/skills"))].sort();

/** Only the AGENTS.md guides quote test titles; a skill quotes UI labels and commands instead. */
const QUOTES_TITLES = new Set(GUIDES);

/** A directory a backticked path may be written relative to: the repo root, the citing file, or a source area. */
const ANCHORS = ["", "src", "server", "cli", "docs", "e2e", "scripts", "build", "themes", "public"];

/** Paths inside a sentence is prose about a directory that may legitimately be absent in a checkout. */
const SOURCE = /\.(?:ts|mts|cts|mjs|cjs|js|json|md|css|html|yml|yaml)$/u;
/** A shared e2e test is a test: the guides quote its title the same way. */
const TEST_FILE = /\.(?:test|e2e)\.(?:ts|mjs|js)$/u;
const PLACEHOLDER = /[<>*{}$…]|\.\.\./u;

/** Generated output the checkout does not carry: naming it is not a broken citation. */
const ignored = (await readFile(join(root, ".gitignore"), "utf8"))
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line !== "" && !line.startsWith("#") && !line.startsWith("!"))
  .filter((line) => line.endsWith("/") || !line.includes("*"))
  .map((line) => line.replace(/^\//u, "").replace(/\/$/u, ""));

async function markdown(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = posix.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await markdown(path)));
    else if (entry.name.endsWith(".md")) found.push(path);
  }
  return found;
}


const packages = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
const map = await readFile(join(root, "docs/map.md"), "utf8");
const ruleIds = new Set([...map.matchAll(/^- (R\d+)\./gmu)].map((match) => match[1]!));

async function testSources(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = posix.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") found.push(...(await testSources(path)));
    } else if (TEST_FILE.test(entry.name)) found.push(path);
  }
  return found;
}

const testFiles = (await Promise.all(["bin", "cli", "desktop", "evals", "e2e", "scripts", "server", "src"].map(testSources))).flat();
const testBodies = await Promise.all(testFiles.map(async (file) => readFile(join(root, file), "utf8")));

/** A quoted test title is a truncated title when the guide copies only its start. */
const titleResolves = (quoted: string): boolean => {
  const title = quoted.replace(/(?:…|\.\.\.)$/u, "").trim();
  return testBodies.some((body) => body.includes(title));
};

/** Whether a backticked token names a file or directory, rather than an identifier, a URL or a value. */
function asPath(token: string): boolean {
  if (token.length === 0 || PLACEHOLDER.test(token)) return false;
  if (/^(?:https?:|~|\/|@|#)/u.test(token) || token.includes(" ")) return false;
  // A bare `://` or a percent-encoded fragment is syntax, not a path.
  if (!/[A-Za-z]/u.test(token) || token.includes("://")) return false;
  if (token.endsWith("/")) return true;
  return token.includes("/") && SOURCE.test(token);
}

/** Only a token that starts inside the checkout can be a repo path; `Android/data/…` lives on a device. */
function couldBeRepoPath(token: string): boolean {
  const first = token.replace(/[.,;:]$/u, "").split("/")[0]!;
  return TOP_LEVEL.has(first);
}

function pathResolves(token: string, citing: string): boolean {
  const clean = token.replace(/[.,;:]$/u, "");
  // A generated path (.e2e/, dist/, build/) is named, not committed, so its absence is not rot.
  if (ignored.some((entry) => clean === entry || clean.startsWith(`${entry}/`))) return true;
  const fromFile = posix.join(posix.dirname(citing), clean);
  if (ANCHORS.some((anchor) => existsSync(join(root, anchor === "" ? clean : posix.join(anchor, clean))))) return true;
  if (existsSync(join(root, fromFile))) return true;
  // A guide often names only the tail of a path (`openclaw-reference/settings.css`); any real file may match.
  return clean.includes("/") && repositoryFiles.some((file) => file === clean || file.endsWith(`/${clean}`));
}

/** Every tracked path, so a guide that names only the tail of a path still resolves. */
async function repositoryPaths(directory = "."): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    if (["node_modules", ".git", "build", "dist"].includes(entry.name)) continue;
    const path = directory === "." ? entry.name : posix.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await repositoryPaths(path)));
    else found.push(path);
  }
  return found;
}

const repositoryFiles = await repositoryPaths();
const TOP_LEVEL = new Set(await readdir(root));

/** A path named inside parentheses describes a fixture or a variation, not a file this checkout owns. */
function insideParentheses(line: string, index: number): boolean {
  let depth = 0;
  for (const character of line.slice(0, index)) {
    if (character === "(") depth += 1;
    else if (character === ")") depth = Math.max(0, depth - 1);
  }
  return depth > 0;
}

type Violation = { file: string; line: number; kind: string; detail: string };

const violations: Violation[] = [];
const push = (file: string, line: number, kind: string, detail: string) => violations.push({ file, line, kind, detail });

for (const file of CHECKED) {
  const lines = (await readFile(join(root, file), "utf8")).split("\n");
  for (const [index, line] of lines.entries()) {
    const at = index + 1;

    if (QUOTES_TITLES.has(file)) {
      // A quoted string is a test title only when the same line cites the test file that holds it; otherwise it is
      // UI copy or a spec anchor, which no test can vouch for.
      const citesTest = /`[^`\n]+\.(?:test|e2e)\.(?:ts|mjs|js)`/u.test(line);
      if (citesTest) {
        for (const match of line.matchAll(/"([^"\n]{15,})"/gu)) {
          const quoted = match[1]!;
          if (!titleResolves(quoted)) push(file, at, "quoted test title", `no test contains "${quoted}"`);
        }
      }
    }

    for (const match of line.matchAll(/`([^`\n]+)`/gu)) {
      const token = match[1]!;
      if (!asPath(token) || insideParentheses(line, match.index ?? 0)) continue;
      // Resolving by suffix covers a path a guide names by its tail; a token that starts outside the checkout
      // names something a device or another project owns, which this check cannot vouch for either way.
      if (!couldBeRepoPath(token) && !pathResolves(token, file)) continue;
      if (!pathResolves(token, file)) push(file, at, "path", `\`${token}\` does not exist`);
    }

    for (const match of line.matchAll(/R(\d+)\b/gu)) {
      const id = `R${match[1]}`;
      if (ruleIds.has(id)) continue;
      // A rule id is only a citation when the line marks it as one; "R2" inside a word is not.
      if (!/(?:^|[\s(])R\d+\b/u.test(line)) continue;
      push(file, at, "rule id", `${id} is not defined in docs/map.md`);
    }

    for (const match of line.matchAll(/npm run ([a-z][a-z0-9:-]*)/gu)) {
      const script = match[1]!;
      if (!(script in packages.scripts)) push(file, at, "npm script", `\`npm run ${script}\` is not in package.json`);
    }

    for (const match of line.matchAll(/npm test -- (\S+)/gu)) {
      const cited = match[1]!.replace(/[`.,;:]/gu, "");
      if (PLACEHOLDER.test(cited)) continue;
      if (!existsSync(join(root, cited))) push(file, at, "test file", `\`${cited}\` does not exist`);
    }
  }
}

const byFile = new Map<string, Violation[]>();
for (const violation of violations) byFile.set(violation.file, [...(byFile.get(violation.file) ?? []), violation]);

test("every citation in an instruction file still resolves", () => {
  const report = [...byFile.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, found]) => `${file}\n${found.map((v) => `  ${v.line}: ${v.kind}: ${v.detail}`).join("\n")}`)
    .join("\n");
  assert.equal(violations.length, 0, `fix or delete these citations:\n${report}`);
});

test("every AGENTS.md in the tree is one this check reads, so a new guide cannot be skipped", async () => {
  const scoped = (await guideFiles()).filter((file) => file !== "AGENTS.md").sort();
  assert.deepEqual(scoped, GUIDES.filter((file) => file !== "AGENTS.md").sort(), "add the new AGENTS.md to GUIDES");
});

async function guideFiles(directory = "."): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    if (["node_modules", ".git", "build", "dist"].includes(entry.name)) continue;
    const path = directory === "." ? entry.name : posix.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await guideFiles(path)));
    else if (entry.name === "AGENTS.md") found.push(path);
  }
  return found;
}
