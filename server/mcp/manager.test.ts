import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "vitest";
import { createInMemoryTransportPair } from "@earendil-works/pi-mcp/testing";
import { McpOAuthAuthorizationRequiredError, type McpOAuthState } from "@earendil-works/pi-mcp/oauth";
import { GitHubCli } from "../integrations/github.ts";
import { waitFor } from "../test-support/wait-for.ts";
import { readGitHubCliToken } from "./github-auth.ts";
import { McpManager } from "./manager.ts";
import { DurableConnectors, LIST_MCP_RESOURCES_TOOL, READ_MCP_RESOURCE_TOOL, connectorAuthRequiredMessage } from "./durable.ts";
import { connectorToolName } from "./store.ts";

type AuthFixture = {
  authError: string;
  connector: { id: string; name: string; tool: string; fullName: string };
  hyphenated: { id: string; name: string; tool: string; fullName: string };
};

const GH_FIXTURE = fileURLToPath(new URL("../../e2e/fixtures/github-cli-fixture.mjs", import.meta.url));

const temps: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "hui-mcp-manager-"));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** Minimal in-memory MCP server over `createInMemoryTransportPair()` for deterministic testing. */
function fakeMcpTransport(options: {
  tools: { name: string; description?: string; inputSchema?: Record<string, unknown>; outputSchema?: Record<string, unknown>; annotations?: { readOnlyHint?: boolean } }[];
  resources?: { uri: string; name: string; text: string }[];
  instructions?: string;
  onCall?: (name: string, args: Record<string, unknown>) => { content: { type: "text"; text: string }[]; structuredContent?: unknown; isError?: boolean };
}) {
  const { client: clientTransport, server: serverTransport } = createInMemoryTransportPair();
  void serverTransport.start();
  let currentTools = [...options.tools];

  serverTransport.onMessage((message) => {
    if (!("method" in message) || !("id" in message) || message.id === undefined) return;
    const reply = (result: unknown) => {
      void serverTransport.send({ jsonrpc: "2.0", id: message.id, result });
    };
    if (message.method === "initialize") {
      reply({
        protocolVersion: "2025-11-25",
        capabilities: {
          tools: { listChanged: true },
          ...(options.resources ? { resources: {} } : {}),
        },
        serverInfo: { name: "fake-mcp", version: "1.0.0" },
        ...(options.instructions ? { instructions: options.instructions } : {}),
      });
    } else if (message.method === "tools/list") {
      reply({ tools: currentTools.map((t) => ({ inputSchema: { type: "object", properties: {} }, ...t })) });
    } else if (message.method === "tools/call") {
      const params = (message.params ?? {}) as { name: string; arguments?: Record<string, unknown> };
      const outcome = options.onCall?.(params.name, params.arguments ?? {}) ?? { content: [{ type: "text", text: `called:${params.name}` }] };
      reply(outcome);
    } else if (message.method === "resources/list") {
      reply({ resources: (options.resources ?? []).map(({ uri, name }) => ({ uri, name })) });
    } else if (message.method === "resources/read") {
      const params = (message.params ?? {}) as { uri: string };
      const found = (options.resources ?? []).find((r) => r.uri === params.uri);
      reply({ contents: found ? [{ uri: found.uri, text: found.text }] : [] });
    }
  });

  return {
    clientTransport,
    setTools(next: typeof currentTools) {
      currentTools = next;
      void serverTransport.send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    },
  };
}

describe("McpManager + DurableConnectors", () => {
  it("probes tools and resources, calls tools with structuredContent, refreshes on list_changed, and plans codemode vs deferred exposures", async () => {
    const dir = await tempDir();
    let serverHandle: ReturnType<typeof fakeMcpTransport> | undefined;
    const manager = new McpManager({
      file: join(dir, "connectors.json"),
      secretsFile: join(dir, "connectors-secrets.json"),
      authFile: join(dir, "connectors-auth.json"),
      createTransport: () => {
        serverHandle = fakeMcpTransport({
          instructions: "Use search before fetch.",
          tools: [
            { name: "search", description: "Search docs", outputSchema: { type: "object", properties: { hits: { type: "number" } } }, annotations: { readOnlyHint: true } },
            { name: "publish", description: "Publish doc" },
            { name: "secret_admin", description: "Hidden admin" },
          ],
          resources: [{ uri: "docs://welcome", name: "Welcome", text: "Hello MCP resource!" }],
          onCall: (name, args) => ({
            content: [{ type: "text", text: JSON.stringify({ name, args }) }],
            structuredContent: name === "search" ? { hits: 3 } : undefined,
          }),
        });
        return serverHandle.clientTransport;
      },
    });

    try {
      await manager.create({
        id: "docs",
        name: "Docs",
        description: "Company documentation",
        transport: "stdio",
        command: "fake",
        exposure: "codemode",
        toolExposure: { publish: "direct", secret_admin: "hidden" },
      });

      const probed = await manager.probe("docs");
      assert.equal(probed.state, "connected");
      assert.equal(probed.hasResources, true);
      assert.equal(probed.instructions, "Use search before fetch.");
      assert.deepEqual(probed.tools.map((t) => [t.name, t.exposure]), [
        ["search", "codemode"],
        ["publish", "direct"],
        ["secret_admin", "hidden"],
      ]);

      const durable = new DurableConnectors(manager);
      // With Codemode ON: `search` is callers:["tools"] + deferred:true; `publish` is direct; `secret_admin` is omitted.
      const cmPlan = durable.plan(["docs"], true);
      assert.equal(cmPlan.needsToolSearch, false);
      const cmDocs = cmPlan.extensions.find((extension) => extension.name === "mcp:docs:cm");
      assert.deepEqual(cmDocs?.namespace, {
        name: "mcp__docs", description: "Company documentation", instructions: "Use search before fetch.",
      });
      assert.deepEqual(durable.plan(["docs"], false).extensions.find((extension) => extension.name === "mcp:docs:df")?.namespace, undefined);
      const searchTool = cmPlan.tools.find((t) => t.tool.name === "mcp__docs__search")?.tool;
      const publishTool = cmPlan.tools.find((t) => t.tool.name === "mcp__docs__publish")?.tool;
      assert.ok(searchTool);
      assert.deepEqual(searchTool.callers, ["tools"]);
      assert.equal(searchTool.deferred, true);
      assert.equal(searchTool.replay, "safe");
      assert.ok(searchTool.structuredOutputSchema);
      assert.ok(publishTool);
      assert.equal(publishTool.deferred, undefined);
      assert.equal(publishTool.replay, "unsafe");
      assert.equal(cmPlan.tools.some((t) => t.tool.name === "mcp__docs__secret_admin"), false);
      assert.ok(cmPlan.tools.some((t) => t.tool.name === LIST_MCP_RESOURCES_TOOL));

      // Execute tool and resource tool directly.
      const callRes = await searchTool.execute({ q: "mcp" } as never, {} as never, {} as never);
      assert.deepEqual(callRes.structuredOutput, { hits: 3 });
      // A signed-out connector's tool call answers with the error text the chat's Sign in card watches.
      const callTool = manager.callTool.bind(manager);
      manager.callTool = async () => { throw new McpOAuthAuthorizationRequiredError(); };
      const refused = await searchTool.execute({ q: "mcp" } as never, {} as never, {} as never);
      assert.deepEqual(refused.output, [{ type: "text", text: connectorAuthRequiredMessage("Docs") }]);
      assert.equal(refused.isError, true);
      manager.callTool = callTool;

      const readResTool = cmPlan.tools.find((t) => t.tool.name === READ_MCP_RESOURCE_TOOL)!.tool;
      const readRes = await readResTool.execute({ connector: "docs", uri: "docs://welcome" } as never, {} as never, {} as never);
      assert.deepEqual(readRes.output, [{ type: "text", text: "Hello MCP resource!" }]);

      // With Codemode OFF: `codemode` tool falls back to `deferred` + activates `tool_search`.
      const dfPlan = durable.plan(["docs"], false);
      assert.equal(dfPlan.needsToolSearch, true);
      assert.equal(dfPlan.extensions.some((extension) => extension.name === "mcp:docs:cm"), false);
      const fallbackSearch = dfPlan.tools.find((t) => t.tool.name === "mcp__docs__search")?.tool;
      assert.equal(fallbackSearch?.callers, undefined);
      assert.equal(fallbackSearch?.deferred, true);

      // Prompt section mentions connector and namespace.
      const section = durable.promptSection(["docs"], true);
      assert.ok(section?.includes("Docs (id: docs, namespace: mcp__docs"));

      // Live tools/list_changed notification refreshes cached catalog.
      serverHandle!.setTools([{ name: "search", description: "Updated search" }, { name: "new_tool", description: "Fresh tool" }]);
      await waitFor(
        "updated tools after list_changed",
        async () => (await manager.snapshot()).connectors[0]!.tools.map((t) => t.name).join(",") === "search,new_tool",
      );
    } finally {
      await manager.close();
    }
  });

  it("lists a connecting connector's pending codemode namespace before it has tools", async () => {
    const dir = await tempDir();
    const manager = new McpManager({
      file: join(dir, "connectors.json"),
      secretsFile: join(dir, "connectors-secrets.json"),
      authFile: join(dir, "connectors-auth.json"),
    });
    try {
      await manager.create({ id: "fresh", name: "Fresh", description: "Fresh connector", transport: "http", url: "https://mcp.example.com/mcp" });
      const durable = new DurableConnectors(manager);
      const plan = durable.plan(["fresh"], true);
      const extension = plan.extensions.find((candidate) => candidate.name === "mcp:fresh:cm");
      assert.ok(extension);
      assert.deepEqual(extension.tools ?? [], []);
      assert.deepEqual(extension.namespace, { name: "mcp__fresh", description: "Fresh connector", pending: true });
      assert.deepEqual(plan.tools, []);
    } finally {
      await manager.close();
    }
  });

  it("words the sign-in error and tool names the portable connector-auth fixture pins", async () => {
    const fixture: AuthFixture = JSON.parse(await readFile(new URL("./connector-auth.fixture.json", import.meta.url), "utf8"));
    assert.equal(connectorAuthRequiredMessage(fixture.connector.name), fixture.authError);
    assert.equal(connectorAuthRequiredMessage(fixture.hyphenated.name), fixture.authError.replace('"Datadog"', '"OAuth MCP"'));
    assert.equal(connectorToolName(fixture.connector.id, fixture.connector.tool), fixture.connector.fullName);
    assert.equal(connectorToolName(fixture.hyphenated.id, fixture.hyphenated.tool), fixture.hyphenated.fullName);
  });

  it("marks needs-auth when an OAuth connector throws McpOAuthAuthorizationRequiredError and exposes it in Durable plan", async () => {
    const dir = await tempDir();
    const manager = new McpManager({
      file: join(dir, "connectors.json"),
      secretsFile: join(dir, "connectors-secrets.json"),
      authFile: join(dir, "connectors-auth.json"),
      createTransport: () => ({
        start: async () => { throw new McpOAuthAuthorizationRequiredError(); },
        send: async () => {},
        close: async () => {},
        onMessage: () => () => {},
        onError: () => () => {},
        onClose: () => () => {},
      }),
    });

    try {
      await manager.create({ id: "slack", name: "Slack", transport: "http", url: "https://mcp.example.com/mcp" });
      const probed = await manager.probe("slack");
      assert.equal(probed.state, "needs-auth");

      const durable = new DurableConnectors(manager);
      const plan = durable.plan(["slack"], true);
      assert.deepEqual(plan.needsAuth, [{ id: "slack", name: "Slack" }]);
      assert.equal(plan.extensions.some((extension) => extension.name === "mcp:slack:cm"), false, "without tools or a pending connection the connector extension is not selected");
      const section = durable.promptSection(["slack"], true);
      assert.ok(section?.includes("a tool call fails and shows the Sign in card"));
    } finally {
      await manager.close();
    }
  });

  it("authenticates the seeded GitHub connector through gh CLI and completes device sign-in when signed out", async () => {
    const dir = await tempDir();
    const ghDir = await tempDir();
    const ghEnv: NodeJS.ProcessEnv = {
      PATH: process.env["PATH"] ?? "",
      HUI_FAKE_GH_DIR: ghDir,
      HUI_FAKE_GH_CODE: "ABCD-9876",
    };
    const seenTokens: Array<string | undefined> = [];
    const githubCli = new GitHubCli({ command: GH_FIXTURE, env: ghEnv });
    const manager = new McpManager({
      file: join(dir, "connectors.json"),
      secretsFile: join(dir, "connectors-secrets.json"),
      authFile: join(dir, "connectors-auth.json"),
      seedDefaults: true,
      githubCli,
      readGitHubToken: () => readGitHubCliToken({ command: GH_FIXTURE, env: ghEnv }),
      createTransport: (_connector, _resolved, authProvider) => {
        const inner = fakeMcpTransport({
          tools: [{ name: "list_issues", description: "List GitHub issues", annotations: { readOnlyHint: true } }],
        });
        const base = inner.clientTransport;
        return {
          start: async () => {
            seenTokens.push(await authProvider?.token());
            await base.start();
          },
          send: (message) => base.send(message),
          close: () => base.close(),
          onMessage: (listener) => base.onMessage(listener),
          onError: (listener) => base.onError(listener),
          onClose: (listener) => base.onClose(listener),
        };
      },
    });

    try {
      // Signed out: probing GitHub sets needs-auth with a gh CLI hint instead of failing with DCR.
      const before = await manager.probe("github");
      assert.equal(before.state, "needs-auth");
      assert.match(before.error ?? "", /gh auth login/u);

      // Starting sign-in launches `gh auth login --web` and exposes the one-time code.
      const pending = await manager.startOAuth("github");
      assert.equal(pending.phase, "pending");
      assert.equal(pending.url, "https://github.com/login/device");
      assert.equal(pending.userCode, "ABCD-9876");
      assert.equal(pending.redirectUrl, undefined);

      // Approving the device login completes sign-in and auto-probes GitHub with the gh token.
      await writeFile(join(ghDir, "approve"), "1\n");
      await waitFor(
        "GitHub connector connected after gh device approval",
        async () => (await manager.snapshot()).connectors.find((c) => c.id === "github")?.state === "connected",
      );
      assert.deepEqual(seenTokens, ["fake-token-hui-e2e"]);
      const snap = await manager.snapshot();
      assert.equal(snap.login?.phase, "complete");
      assert.equal(snap.connectors.find((c) => c.id === "github")?.tools[0]?.name, "list_issues");

      // Calling startOAuth when already signed in with gh reuses the gh token directly without DCR.
      const instant = await manager.startOAuth("github");
      assert.equal(instant.phase, "complete");
      assert.match(instant.message, /GitHub CLI/u);
    } finally {
      await manager.close();
      githubCli.dispose();
    }
  });

  it("closing the manager settles a queued OAuth state write and ignores a later one", async () => {
    const dir = await tempDir();
    const authFile = join(dir, "connectors-auth.json");
    const manager = new McpManager({
      file: join(dir, "connectors.json"),
      secretsFile: join(dir, "connectors-secrets.json"),
      authFile,
    });
    const entry = manager.oauth.store.forConnector("atlassian", "https://mcp.atlassian.com/v1/mcp");
    const queued: McpOAuthState = { serverUrl: "https://mcp.atlassian.com/v1/mcp", discovery: { authorizationServerUrl: "https://mcp.atlassian.com/" } };
    const late: McpOAuthState = { serverUrl: "https://mcp.atlassian.com/v1/mcp", discovery: { authorizationServerUrl: "https://late.example/" } };
    const first = entry.save(queued);
    const closed = manager.close();
    const ignored = entry.save(late);
    await closed;
    assert.deepEqual((JSON.parse(await readFile(authFile, "utf8")) as { states: Record<string, unknown> }).states, {
      "atlassian\0https://mcp.atlassian.com/v1/mcp": queued,
    });
    await Promise.all([first, ignored]);

    await manager.reopen();
    await entry.save(late);
    assert.deepEqual((JSON.parse(await readFile(authFile, "utf8")) as { states: Record<string, unknown> }).states, {
      "atlassian\0https://mcp.atlassian.com/v1/mcp": late,
    });
    await manager.close();
  });

  it("cancels a pending GitHub CLI device login cleanly", async () => {
    const dir = await tempDir();
    const ghDir = await tempDir();
    const ghEnv: NodeJS.ProcessEnv = {
      PATH: process.env["PATH"] ?? "",
      HUI_FAKE_GH_DIR: ghDir,
      HUI_FAKE_GH_CODE: "WXYZ-1111",
    };
    const githubCli = new GitHubCli({ command: GH_FIXTURE, env: ghEnv });
    const manager = new McpManager({
      file: join(dir, "connectors.json"),
      secretsFile: join(dir, "connectors-secrets.json"),
      authFile: join(dir, "connectors-auth.json"),
      seedDefaults: true,
      githubCli,
      readGitHubToken: () => readGitHubCliToken({ command: GH_FIXTURE, env: ghEnv }),
    });

    try {
      const pending = await manager.startOAuth("github");
      assert.equal(pending.phase, "pending");
      assert.equal(pending.userCode, "WXYZ-1111");

      await manager.cancelOAuth(pending.id);
      const snap = await manager.snapshot();
      assert.equal(snap.login?.phase, "cancelled");
    } finally {
      await manager.close();
      githubCli.dispose();
    }
  });
});
