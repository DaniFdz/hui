/**
 * Checks a pull request the way the repository's guides describe it: a Conventional Commits title, the description
 * sections the template defines, and a Checks section that names a command rather than keeping the template's
 * placeholder. It also fails when the template itself cites an npm script that no longer exists, which is how the
 * iOS checklist line rotted.
 *
 * Pure functions over data plus a thin CLI, so the rules are unit-testable.
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const TYPES = ["feat", "fix", "docs", "refactor", "test", "chore"] as const;

/** Sections the template defines and a pull request must keep. */
export const SECTIONS = ["## What changed", "## Why", "## Checks", "## Visual evidence"];

export function checkTitle(title: string): string[] {
  const trimmed = title.trim();
  if (trimmed === "") return ["title is empty"];
  // Split the type off first, so "feat:" is reported as a missing description rather than a missing type.
  const colon = trimmed.indexOf(":");
  if (colon < 0) {
    return [`title "${trimmed}" does not start with a Conventional Commits type (${TYPES.join(", ")}) followed by ": "`];
  }
  const head = trimmed.slice(0, colon);
  const subject = trimmed.slice(colon + 1).trim();
  const type = head.replace(/!$/u, "").replace(/\([^)]*\)$/u, "");
  const problems: string[] = [];
  if (!(TYPES as readonly string[]).includes(type)) problems.push(`title type "${type}" is not one of ${TYPES.join(", ")}`);
  if (subject === "") problems.push("title has no description after the type");
  return problems;
}

/** The Checks section must name a command; the template's comment alone is not a check. */
function checksSection(body: string): string | undefined {
  const start = body.indexOf("## Checks");
  if (start < 0) return undefined;
  const rest = body.slice(start + "## Checks".length);
  const end = rest.indexOf("\n## ");
  return end < 0 ? rest : rest.slice(0, end);
}

/** Drops HTML comment spans, so the template's instructions are not mistaken for something the author ran. */
function withoutComments(text: string): string {
  const kept: string[] = [];
  let index = 0;
  for (;;) {
    const open = text.indexOf("<!--", index);
    if (open < 0) {
      kept.push(text.slice(index));
      return kept.join("");
    }
    kept.push(text.slice(index, open));
    const close = text.indexOf("-->", open + 4);
    if (close < 0) return kept.join("");
    index = close + 3;
  }
}

function checksAreFilled(body: string): boolean {
  const section = checksSection(body);
  if (section === undefined) return false;
  return /(?:npm|node|npx|git|bun|pnpm)\s+\S+/u.test(withoutComments(section));
}

/**
 * A pull request must not claim to have run a script this repository does not have. Only the Checks section
 * makes that claim: elsewhere a body may quote a dropped script while explaining that it was dropped.
 */
export function checkScripts(text: string, scripts: Record<string, string>): string[] {
  const missing = new Set<string>();
  for (const match of text.matchAll(/npm run ([a-z][a-z0-9:-]*)/gu)) {
    const name = match[1]!;
    if (!(name in scripts)) missing.add(name);
  }
  return [...missing].map((name) => `\`npm run ${name}\` is not in package.json`);
}

export function checkBody(body: string, scripts: Record<string, string>): string[] {
  if (body.trim() === "") return ["description is empty"];
  const problems: string[] = [];
  for (const section of SECTIONS) {
    if (!body.includes(section)) problems.push(`description is missing the "${section.slice(3)}" section`);
  }
  const checks = checksSection(body);
  if (checks !== undefined) {
    if (!checksAreFilled(body)) problems.push("the Checks section names no command: list what ran, not the template comment");
    for (const problem of checkScripts(checks, scripts)) problems.push(`the Checks section cites ${problem}`);
  }
  return problems;
}

export function checkTemplate(template: string, scripts: Record<string, string>): string[] {
  const problems: string[] = [];
  for (const section of SECTIONS) if (!template.includes(section)) problems.push(`template lost its "${section.slice(3)}" section`);
  for (const problem of checkScripts(template, scripts)) problems.push(`template cites ${problem}`);
  return problems;
}

if (import.meta.filename === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const packages = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
  const title = process.env.PR_TITLE;
  const body = process.env.PR_BODY;

  const problems: string[] = [];
  if (title === undefined || body === undefined) {
    // Without the event payload this still checks the template, which is the part a local run can prove.
    console.log("PR_TITLE and PR_BODY are unset: checking the pull request template only.");
  } else {
    problems.push(...checkTitle(title), ...checkBody(body, packages.scripts));
  }
  // The template is checked every run, so it cannot rot between the moments someone notices.
  problems.push(...checkTemplate(await readFile(join(root, ".github/pull_request_template.md"), "utf8"), packages.scripts));

  if (problems.length > 0) {
    console.error(problems.map((problem) => `- ${problem}`).join("\n"));
    process.exit(1);
  }
  console.log("the pull request rules hold");
}
