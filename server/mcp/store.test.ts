import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";
import {
  ConnectorInputError,
  ConnectorStore,
  DEFAULT_CONNECTOR_SEEDS,
  connectorToolName,
  matchToolExposure,
  resolveConnectorEnv,
  resolveConnectorHeaders,
  resolveConnectorValue,
  resolveEffectiveConnectorIds,
} from "./store.ts";

const temps: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "hui-connectors-store-"));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("ConnectorStore", () => {
  it("persists HTTP and stdio connectors with separate 0600 secrets and supports keep/replace/clear", async () => {
    const dir = await tempDir();
    const store = new ConnectorStore(join(dir, "connectors.json"), join(dir, "connectors-secrets.json"));

    const created = await store.create({
      name: "Linear Issues",
      description: "Track issues",
      transport: "http",
      url: "https://mcp.linear.app/mcp",
      headers: { "X-Env": "${MY_ENV}" },
      secretHeaders: { Authorization: { value: "Bearer top-secret" } },
      defaultEnabled: true,
      exposure: "codemode",
      toolExposure: { "delete_*": "hidden", list_issues: "direct" },
    });

    assert.equal(created.connector.id, "linear-issues");
    assert.equal(created.connector.defaultEnabled, true);
    assert.equal(created.secrets?.headers?.["Authorization"], "Bearer top-secret");

    const configText = await readFile(store.file, "utf8");
    assert.equal(configText.includes("top-secret"), false, "secret must never be written to connectors.json");
    assert.equal((await stat(store.secretsFile)).mode & 0o777, 0o600);

    // Keep secret on update, change exposure.
    const updated = await store.update("linear-issues", {
      exposure: "deferred",
      secretHeaders: { Authorization: { keep: true } },
    });
    assert.equal(updated.connector.exposure, "deferred");
    assert.equal(updated.secrets?.headers?.["Authorization"], "Bearer top-secret");

    // Clear secret on update.
    const cleared = await store.update("linear-issues", { secretHeaders: {} });
    assert.equal(cleared.secrets, undefined);

    // Stdio connector with env secret.
    const stdio = await store.create({
      name: "Local FS",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
      env: { MODE: "${FS_MODE}" },
      secretEnv: { API_TOKEN: { value: "tok-123" } },
      defaultEnabled: false,
    });
    assert.equal(stdio.connector.id, "local-fs");
    assert.equal(stdio.connector.defaultEnabled, false);

    const env = await resolveConnectorEnv(stdio.connector, stdio.secrets, { FS_MODE: "ro" });
    assert.deepEqual(env, { MODE: "ro", API_TOKEN: "tok-123" });

    assert.ok(await store.remove("linear-issues"));
    assert.equal((await store.list()).map((c) => c.id).join(","), "local-fs");
  });

  it("rejects insecure non-loopback http URLs and reserved ids", async () => {
    const dir = await tempDir();
    const store = new ConnectorStore(join(dir, "connectors.json"), join(dir, "connectors-secrets.json"));
    await assert.rejects(
      store.create({ name: "Bad", transport: "http", url: "http://example.com/mcp" }),
      ConnectorInputError,
    );
    await assert.rejects(
      store.create({ id: "__proto__", name: "Bad", transport: "http", url: "https://example.com/mcp" }),
      ConnectorInputError,
    );
    const local = await store.create({ name: "Local Dev", transport: "http", url: "http://127.0.0.1:8080/mcp" });
    assert.equal(local.connector.url, "http://127.0.0.1:8080/mcp");
  });

  it("resolves ${ENV} and async !command values and header precedence", async () => {
    assert.equal(await resolveConnectorValue("Bearer ${TOKEN}", { TOKEN: "abc" }), "Bearer abc");
    assert.equal(await resolveConnectorValue("!printf 'hello-cmd\\n'"), "hello-cmd");
    const headers = await resolveConnectorHeaders(
      {
        id: "x", name: "X", transport: "http", url: "https://x.test/mcp",
        headers: { "X-Tag": "${TAG}", Authorization: "Bearer fallback" },
        defaultEnabled: true, exposure: "codemode", toolExposure: {}, timeout: 60,
        createdAt: "", updatedAt: "",
      },
      { headers: { Authorization: "Bearer secret-wins" } },
      { TAG: "v1" },
    );
    assert.deepEqual(headers, { "X-Tag": "v1", Authorization: "Bearer secret-wins" });
  });

  it("applies exact > first-glob > server exposure and Global -> Group -> Chat precedence", () => {
    const cfg = { exposure: "codemode" as const, toolExposure: { "delete_*": "hidden" as const, delete_draft: "deferred" as const, "list_*": "direct" as const } };
    assert.equal(matchToolExposure(cfg, "delete_draft"), "deferred");
    assert.equal(matchToolExposure(cfg, "delete_repo"), "hidden");
    assert.equal(matchToolExposure(cfg, "list_repos"), "direct");
    assert.equal(matchToolExposure(cfg, "get_repo"), "codemode");

    assert.equal(connectorToolName("my-server", "search.docs"), "mcp__my_server__search_docs");

    const connectors = [
      { id: "a", defaultEnabled: true },
      { id: "b", defaultEnabled: false },
      { id: "c", defaultEnabled: true },
    ];
    assert.deepEqual(resolveEffectiveConnectorIds(connectors), ["a", "c"]);
    assert.deepEqual(resolveEffectiveConnectorIds(connectors, { a: false, b: true }), ["b", "c"]);
    assert.deepEqual(resolveEffectiveConnectorIds(connectors, { a: false, b: true }, { a: true, c: false }), ["a", "b"]);
  });

  it("seeds default preconfigured connectors when connectors.json is absent and never resurrects deleted ones", async () => {
    const dir = await tempDir();
    const store = new ConnectorStore(join(dir, "connectors.json"), join(dir, "connectors-secrets.json"), DEFAULT_CONNECTOR_SEEDS);
    const seeded = await store.list();
    assert.deepEqual(seeded.map((c) => c.id), ["github", "atlassian", "datadog", "figma"]);
    const atlassian = seeded.find((c) => c.id === "atlassian")!;
    assert.equal(atlassian.url, "https://mcp.atlassian.com/v2/mcp");
    assert.equal(atlassian.defaultEnabled, true);
    assert.ok(seeded.filter((c) => c.id !== "atlassian").every((c) => c.defaultEnabled === false && c.exposure === "codemode"));

    assert.ok(await store.remove("figma"));
    const afterDelete = await store.list();
    assert.deepEqual(afterDelete.map((c) => c.id), ["github", "atlassian", "datadog"]);
  });
});
