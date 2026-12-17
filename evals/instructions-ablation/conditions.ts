/**
 * The three text sets a replicate can run under. A condition is a list of instruction files that survive plus the
 * files removed, so the only thing that differs between A, B and C is the text an agent is given.
 *
 * A is rebuilt from `git show <base>:<path>`, so it stays the text that shipped even after the working tree is
 * pruned. B keeps the pruned text and drops skills. C keeps one short root file and nothing else.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export type ConditionId = "A" | "B" | "C";

export type Condition = {
  id: ConditionId;
  label: string;
  /** Files written into the worktree, path -> contents. */
  write: Map<string, string>;
  /** Paths deleted from the worktree so the condition carries no other instruction text. */
  remove: string[];
  /** Extra `pi` flags for this condition. */
  flags: string[];
};

/** Instruction text as it exists in a commit: the guides plus, for A and B, the repo-owned skills. */
const GUIDE_PATHS = ["AGENTS.md", "e2e/AGENTS.md", "server/AGENTS.md", "src/AGENTS.md", "docs/AGENTS.md"];

/** The one root file condition C gets. Nothing an automated check already states is repeated here. */
const MINIMAL = `# HUI

Build: \`npm run build\`. Tests: \`npm test\` (one file: \`npm test -- <path>\`). Types: \`npm run typecheck\`.
Browser payload types are generated: after changing a route schema, run \`npm run api:schema\`.

The browser (\`src/\`) reaches the gateway only through \`/__hui/\` JSON routes. No code is shared between \`src/\` and
\`server/\`, \`cli/\` or \`desktop/\`. \`scripts/boundaries.test.mjs\` enforces the dependency rules and names them.
Every source module opens with a header comment saying what it owns. \`docs/map.md\` maps areas to modules;
\`docs/api.md\` and \`SPEC.md\` are the product contracts.
`;

export type Source = { read: (path: string) => Promise<string>; base: string; working: (path: string) => Promise<string> };

export async function conditions(source: Source): Promise<Condition[]> {
  const a = new Map<string, string>();
  for (const path of GUIDE_PATHS) a.set(path, await source.read(path));

  // B is the pruned working tree; reading the working copy is the point, so it is what a reviewer will read.
  const b = new Map<string, string>();
  for (const path of GUIDE_PATHS) b.set(path, await source.working(path));

  return [
    { id: "A", label: "full text", write: a, remove: [], flags: [] },
    { id: "B", label: "domain only, no skills", write: b, remove: [], flags: ["--no-skills"] },
    { id: "C", label: "minimal root, no skills", write: new Map([["AGENTS.md", MINIMAL]]), remove: [], flags: ["--no-skills"] },
  ];
}

/** Every instruction file present at the base commit, so a condition that should not carry it can delete it. */
export async function instructionFiles(git: (args: string[]) => Promise<string>, base: string): Promise<string[]> {
  const listing = await git(["ls-tree", "-r", "--name-only", base]);
  return listing
    .split("\n")
    .filter((path) => path !== "")
    .filter((path) => /(?:^|\/)AGENTS\.md$/u.test(path) || path.startsWith(".agents/skills/") || path.startsWith("skills/"));
}

export const readFrom = (root: string, base: string, git: (args: string[]) => Promise<string>): Source => ({
  base,
  read: (path) => git(["show", `${base}:${path}`]),
  working: (path) => readFile(join(root, path), "utf8"),
});
