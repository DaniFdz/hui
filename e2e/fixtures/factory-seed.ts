/**
 * Seeds the disposable gateway's Software Factory state before it starts: one ledger (`factory.json`) with the waiting
 * lane, the finished lane the Control Room offers to close, the two-candidate decision, its artifacts and the two
 * follow-ups the shared tests draw, and a `workers.yaml` naming this machine. The finished lane's checkout really exists: a git
 * repository and its worktree under this run's workspace, holding one uncommitted file and one unpushed commit, so the
 * close route's worktree guard refuses it through the gateway's own inspection instead of a stubbed answer. The
 * launcher points `HUI_FACTORY_DIR` inside its own run directory, so nothing here reaches the operator's
 * `~/.hui/factory`. Run by `e2e/visual-verification.mjs launch --factory-fixture`.
 */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { factoryArtifacts, factoryDecision, factoryFinishedLane, factoryFollowup, factoryLane, factorySecondFollowup, factorySeedDrafts } from "./factory-state.ts";

const dir = process.env["HUI_FACTORY_DIR"];
if (!dir) throw new Error("HUI_FACTORY_DIR is required to seed the factory");
const workspace = process.env["HUI_E2E_WORKSPACE"];
if (!workspace) throw new Error("HUI_E2E_WORKSPACE is required to seed the finished lane's checkout");

/** Run one git command in `cwd`, failing loudly with the command and directory when git exits non-zero. */
function git(cwd: string, args: readonly string[]): void {
  try {
    execFileSync("git", args, { cwd, stdio: "ignore" });
  } catch (error) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}`, { cause: error });
  }
}

/** The finished lane's checkout: its own repository, a worktree on a `factory/` branch, and an uncommitted change the
 * inspection reads as `dirty`. `src/store.ts` is tracked by the base commit and edited in the worktree, so
 * `status --porcelain` names the file itself rather than the directory an untracked file would collapse into. The
 * repository has no remote, so its commit also counts as unpushed. */
const repository = join(workspace, "factory-close-repo");
const worktreePath = join(workspace, "factory-close-worktree");
const branch = "factory/close-the-old-reader";
await mkdir(repository, { recursive: true });
git(repository, ["init"]);
// The commit needs an identity of its own and no signing key, whatever the machine's git config says.
git(repository, ["config", "user.email", "factory-fixture@example.invalid"]);
git(repository, ["config", "user.name", "HUI Factory Fixture"]);
git(repository, ["config", "commit.gpgsign", "false"]);
await writeFile(join(repository, "README.md"), "# The reader repository\n\nThe inbox reads through one store module.\n");
await mkdir(join(repository, "src"), { recursive: true });
await writeFile(join(repository, "src", "store.ts"), "export const readers = [oldReader];\n");
git(repository, ["add", "README.md", "src/store.ts"]);
git(repository, ["commit", "-m", "Add the reader store"]);
git(repository, ["worktree", "add", "-b", branch, worktreePath]);
await writeFile(join(worktreePath, "src", "store.ts"), "export const readers = [newReader];\n");

await mkdir(dir, { recursive: true });
const state = {
  version: 1,
  revision: 7,
  lanes: [
    factoryLane(),
    factoryFinishedLane({ worktree: { path: worktreePath, branch, repository } }),
  ],
  decisions: [factoryDecision()],
  artifacts: factoryArtifacts(),
  followups: [factoryFollowup(), factorySecondFollowup()],
  drafts: factorySeedDrafts(),
  groupBindings: {},
};
await writeFile(join(dir, "factory.json"), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
await writeFile(join(dir, "workers.yaml"), [
  "version: 1",
  "pools:",
  "  - name: default",
  "    workers: [local]",
  "    strategy: least-loaded",
  "    max_lanes_per_worker: 3",
  "  - name: heavy",
  "    workers: [local]",
  "    strategy: pinned",
  "    max_lanes_per_worker: 1",
  "    fallback: default",
  "",
].join("\n"), { mode: 0o600 });
