import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "vitest";
import { ProviderAccounts } from "./provider-accounts.ts";

async function directory(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "hui-provider-accounts-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("peek reads accounts without creating files and falls back to a stored auth credential", async (t) => {
  const dir = await directory(t);
  await writeFile(join(dir, "auth.json"), JSON.stringify({ "opencode-go": { type: "api_key", key: "sk-fixture" } }), { mode: 0o600 });
  const accounts = new ProviderAccounts(dir);
  assert.deepEqual(await accounts.peek("opencode-go"), [{ id: "default", name: "Account 1" }]);
  assert.deepEqual(await accounts.peek("anthropic"), []);
  assert.deepEqual(await readdir(dir), ["auth.json"], "peek creates no accounts.json");
  const empty = await directory(t);
  assert.deepEqual(await new ProviderAccounts(empty).peek("opencode-go"), []);
  assert.deepEqual(await readdir(empty), [], "peek creates nothing in an empty directory");
});

test("peek returns listed accounts and rejects an invalid registry", async (t) => {
  const dir = await directory(t);
  const accountId = "77777777-7777-4777-8777-777777777777";
  await writeFile(join(dir, "accounts.json"), JSON.stringify({
    "opencode-go": [{ id: "default", name: "Account 1", cooldownUntil: 123 }, { id: accountId, name: "Account 2" }],
  }), { mode: 0o600 });
  assert.deepEqual(await new ProviderAccounts(dir).peek("opencode-go"), [
    { id: "default", name: "Account 1", cooldownUntil: 123 }, { id: accountId, name: "Account 2" },
  ]);
  await writeFile(join(dir, "accounts.json"), JSON.stringify({ "opencode-go": [{ id: "bad id", name: "Account 1" }] }), { mode: 0o600 });
  await assert.rejects(new ProviderAccounts(dir).peek("opencode-go"), /Invalid account registry/);
});
