/**
 * Seeds the disposable gateway's Software Factory state before it starts: one ledger (`factory.json`) with the waiting
 * lane, the finished lane the Control Room offers to close, the two-candidate decision, its artifacts and its follow-up
 * the shared tests draw, and a `workers.yaml` naming this machine. The launcher points `HUI_FACTORY_DIR` inside its own
 * run directory, so nothing here reaches the operator's `~/.hui/factory`. Run by
 * `e2e/visual-verification.mjs launch --factory-fixture`.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { factoryArtifacts, factoryDecision, factoryFinishedLane, factoryFollowup, factoryLane, factorySeedDrafts } from "./factory-state.ts";

const dir = process.env["HUI_FACTORY_DIR"];
if (!dir) throw new Error("HUI_FACTORY_DIR is required to seed the factory");

await mkdir(dir, { recursive: true });
const state = {
  version: 1,
  revision: 7,
  lanes: [factoryLane(), factoryFinishedLane()],
  decisions: [factoryDecision()],
  artifacts: factoryArtifacts(),
  followups: [factoryFollowup()],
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
