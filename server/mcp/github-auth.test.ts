import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "vitest";
import {
  GitHubCliAuthRequiredError,
  createGitHubCliAuthProvider,
  isGitHubMcpUrl,
  readGitHubCliToken,
  usesGitHubCliAuth,
} from "./github-auth.ts";

const FIXTURE = fileURLToPath(new URL("../../e2e/fixtures/github-cli-fixture.mjs", import.meta.url));
const temps: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "hui-github-mcp-auth-"));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("GitHub CLI MCP auth", () => {
  it("matches only api.githubcopilot.com HTTP connectors without explicit Authorization header or OAuth clientId", () => {
    assert.equal(isGitHubMcpUrl("https://api.githubcopilot.com/mcp/"), true);
    assert.equal(isGitHubMcpUrl("https://API.GITHUBCOPILOT.COM/mcp"), true);
    assert.equal(isGitHubMcpUrl("https://api.github.com/mcp"), false);
    assert.equal(isGitHubMcpUrl("not-a-url"), false);

    assert.equal(usesGitHubCliAuth({ transport: "http", url: "https://api.githubcopilot.com/mcp/" }), true);
    assert.equal(usesGitHubCliAuth({ transport: "stdio", url: "https://api.githubcopilot.com/mcp/" }), false);
    assert.equal(usesGitHubCliAuth({ transport: "http", url: "https://mcp.figma.com/mcp" }), false);
    assert.equal(
      usesGitHubCliAuth({ transport: "http", url: "https://api.githubcopilot.com/mcp/", headers: { authorization: "Bearer pat" } }),
      false,
    );
    assert.equal(
      usesGitHubCliAuth({ transport: "http", url: "https://api.githubcopilot.com/mcp/" }, { headers: { Authorization: "Bearer pat" } }),
      false,
    );
    assert.equal(
      usesGitHubCliAuth({ transport: "http", url: "https://api.githubcopilot.com/mcp/", oauth: { clientId: "Iv1.abc" } }),
      false,
    );
  });

  it("prefers GITHUB_TOKEN then GH_TOKEN, else invokes gh auth token and reports missing CLI or signed-out state", async () => {
    assert.deepEqual(
      await readGitHubCliToken({ env: { GITHUB_TOKEN: "tok-1", GH_TOKEN: "tok-2" }, command: "/no/such/gh" }),
      { ok: true, token: "tok-1", source: "env" },
    );
    assert.deepEqual(
      await readGitHubCliToken({ env: { GH_TOKEN: "tok-2" }, command: "/no/such/gh" }),
      { ok: true, token: "tok-2", source: "env" },
    );

    const missing = await readGitHubCliToken({ env: {}, command: join(tmpdir(), "hui-missing-gh", "gh") });
    assert.equal(missing.ok, false);
    assert.equal(missing.reason, "missing-cli");
    assert.match(missing.message, /GitHub CLI \(gh\) is required/u);

    const dir = await tempDir();
    const env = { PATH: process.env["PATH"] ?? "", HUI_FAKE_GH_DIR: dir };
    const signedOut = await readGitHubCliToken({ command: FIXTURE, env });
    assert.equal(signedOut.ok, false);
    assert.equal(signedOut.reason, "not-signed-in");
    assert.match(signedOut.message, /gh auth login/u);

    await writeFile(join(dir, "account"), "octocat\n");
    const signedIn = await readGitHubCliToken({ command: FIXTURE, env });
    assert.deepEqual(signedIn, { ok: true, token: "fake-token-octocat", source: "gh" });
  });

  it("caches tokens per transport, refreshes on 401 when gh token changed, and fails with GitHubCliAuthRequiredError when unchanged", async () => {
    let calls = 0;
    let current = "tok-v1";
    const provider = createGitHubCliAuthProvider(async () => {
      calls += 1;
      return current ? { ok: true, token: current, source: "gh" } : { ok: false, reason: "not-signed-in", message: "Sign in via gh." };
    });

    assert.equal(await provider.token(), "tok-v1");
    assert.equal(await provider.token(), "tok-v1");
    assert.equal(calls, 1, "cached token should avoid spawning gh on every request");

    // 401 after `gh auth switch` -> refreshes and retries seamlessly.
    current = "tok-v2";
    const context = { response: new Response(null, { status: 401 }), serverUrl: new URL("https://api.githubcopilot.com/mcp/"), fetch, token: "tok-v1" };
    await provider.onUnauthorized!(context);
    assert.equal(await provider.token(), "tok-v2");
    assert.equal(calls, 2);

    // 401 when token is still the same -> surfaces rejected-token auth error.
    await assert.rejects(
      provider.onUnauthorized!({ ...context, token: "tok-v2" }),
      (error: unknown) => error instanceof GitHubCliAuthRequiredError && /rejected/iu.test(error.message),
    );

    // Missing token on initial call throws immediately without needing a 401 roundtrip.
    current = "";
    await assert.rejects(
      provider.token(),
      (error: unknown) => error instanceof GitHubCliAuthRequiredError && error.message === "Sign in via gh.",
    );
  });
});
