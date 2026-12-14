import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { configuredResourceId } from "../runtimes/resource-policy.ts";
import { readPiCommandsAt } from "./commands.ts";

/** A throwaway project and PI agent directory, so a probe never touches the real `~/.pi`. */
async function fixture(options: { extension?: string; template?: string; settings?: unknown } = {}) {
  const root = await mkdtemp(join(tmpdir(), "hui-pi-commands-"));
  const cwd = join(root, "project");
  const agentDir = join(root, "agent");
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  if (options.extension) {
    await mkdir(join(cwd, ".pi", "extensions"), { recursive: true });
    await writeFile(join(cwd, ".pi", "extensions", "project.js"), options.extension, "utf8");
  }
  if (options.template) {
    await mkdir(join(cwd, ".pi", "prompts"), { recursive: true });
    await writeFile(join(cwd, ".pi", "prompts", "project.md"), options.template, "utf8");
  }
  if (options.settings) {
    await mkdir(join(cwd, ".pi"), { recursive: true });
    await writeFile(join(cwd, ".pi", "settings.json"), JSON.stringify(options.settings), "utf8");
  }
  return { cwd, agentDir, cleanup: () => rm(root, { recursive: true, force: true }) };
}

const command = (name: string, description: string) => `export default function (pi) {
  pi.registerCommand("${name}", { description: "${description}", handler: async () => undefined });
}
`;

test("lists a directory's extension commands and prompt templates with their sources", async () => {
  const f = await fixture({
    extension: command("project-action", "Runs the project action"),
    template: "---\ndescription: The project template\n---\nSay hello.\n",
  });
  assert.deepEqual(await readPiCommandsAt(f.cwd, f.agentDir), [
    { name: "project-action", description: "Runs the project action", source: "extension" },
    { name: "project", description: "The project template", source: "prompt" },
  ]);
  await f.cleanup();
});

test("a plugin HUI disabled is not offered", async () => {
  const f = await fixture();
  const extension = join(f.cwd, ".pi", "team-tools.js");
  await mkdir(join(f.cwd, ".pi"), { recursive: true });
  await writeFile(extension, command("team-action", "Runs the team action"), "utf8");
  await writeFile(join(f.cwd, ".pi", "settings.json"), JSON.stringify({ extensions: [extension] }), "utf8");
  assert.deepEqual((await readPiCommandsAt(f.cwd, f.agentDir)).map((entry) => entry.name), ["team-action"]);
  assert.deepEqual(await readPiCommandsAt(f.cwd, f.agentDir, new Set([configuredResourceId("extension", extension)])), []);
  await f.cleanup();
});

test("one directory's commands are loaded once and shared", async () => {
  const f = await fixture();
  const marker = join(f.cwd, "loads.txt");
  await mkdir(join(f.cwd, ".pi", "extensions"), { recursive: true });
  await writeFile(join(f.cwd, ".pi", "extensions", "counting.js"), `import { appendFileSync } from "node:fs";
export default function (pi) {
  appendFileSync(${JSON.stringify(marker)}, "load\\n");
  pi.registerCommand("counted", { description: "Loaded once", handler: async () => undefined });
}
`, "utf8");
  const [first, second] = await Promise.all([readPiCommandsAt(f.cwd, f.agentDir), readPiCommandsAt(f.cwd, f.agentDir)]);
  assert.deepEqual(first.map((entry) => entry.name), ["counted"]);
  assert.deepEqual(second, first);
  assert.deepEqual(await readPiCommandsAt(f.cwd, f.agentDir), first);
  assert.equal(await readFile(marker, "utf8"), "load\n");
  await f.cleanup();
});
