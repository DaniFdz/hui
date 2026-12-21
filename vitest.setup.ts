import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// Runs in each Vitest worker before its tests. CI reports through Datadog's tracer in Vitest's main process only
// (no-worker-init mode, see test.yml), so a worker never loads it; drop NODE_OPTIONS anyway so the gateways, workers and
// CLIs the tests spawn are code under test, not test runners, and start as they do for users.
delete process.env["NODE_OPTIONS"];

// server/paths.ts fixes HUI's folder when it is first imported, often before a test points HOME elsewhere: start every
// test file on an empty folder of its own so no test can write the operator's ~/.config/hui.
const configHome = mkdtempSync(join(tmpdir(), "hui-test-config-"));
process.env["XDG_CONFIG_HOME"] = configHome;
delete process.env["HUI_CONFIG_DIR"];
// The factory's state root is its own directory (`server/paths.ts`), not a `CONFIG_DIR` child, so it needs its own
// redirection: no test may read or write the operator's ~/.hui/factory, however it boots a gateway.
process.env["HUI_FACTORY_DIR"] = join(configHome, "factory");
// A background model catalog refresh never reaches pi.dev from a test: a test that needs one serves its own catalog.
process.env["HUI_MODEL_CATALOG_URL"] = "http://127.0.0.1:9/";
afterAll(() => rmSync(configHome, { recursive: true, force: true }));
