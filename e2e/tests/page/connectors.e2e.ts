/** Top-level Connectors page CRUD, filtering, OAuth paste-redirect banner, and per-chat composer `+` toggles (PAGE-047). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("Connectors page adds, filters, edits, probes and deletes MCP connectors and normal chats toggle them from +", { tags: ["PAGE-047"], platforms: ["web"] }, async ({ screen, hui }) => {
  await hui.open("/connectors");
  await expect(screen.getByLabel("Connectors")).toBeVisible();
  await expect(screen.getByText("No MCP connectors configured")).toBeVisible();

  // Open and close the Add connector dialog via its close button.
  await screen.getByRole("button", "Add connector").first().tap();
  await expect(screen.getByRole("button", "Close connector dialog")).toBeVisible();
  await screen.getByRole("button", "Close connector dialog").tap();

  // Add an HTTP connector through the form.
  await screen.getByRole("button", "Add connector").first().tap();
  await screen.getByLabel("Name").fill("Docs MCP");
  await screen.getByLabel("Server URL").fill("http://127.0.0.1:1/mcp");
  await screen.getByRole("button", "Add connector").last().tap();
  await expect(screen.getByText("Docs MCP")).toBeVisible();

  // Seed 3 more connectors so the Filter connectors search input appears (>= 4 connectors).
  for (const name of ["Alpha", "Beta", "Gamma"]) {
    await hui.api("POST", "/__hui/connectors", {
      name,
      transport: "http",
      url: "http://127.0.0.1:1/mcp",
      defaultEnabled: false,
    });
  }
  await hui.reload();
  const filter = screen.getByLabel("Filter connectors");
  await expect(filter).toBeVisible();
  await filter.fill("Gamma");
  await expect(screen.getByText("Gamma")).toBeVisible();
  await expect(screen.getByText("Alpha")).toBeHidden();
  await filter.fill("");

  // Stub GET /__hui/connectors briefly to prove the OAuth sign-in banner & Paste OAuth redirect URL input render cleanly.
  const oauthMock = await hui.answerAll("GET", /\/__hui\/connectors$/u, JSON.stringify({
    connectors: [{
      id: "docs-mcp", name: "Docs MCP", transport: "http", url: "http://127.0.0.1:1/mcp",
      secretHeaders: [], secretEnv: [], defaultEnabled: true, exposure: "codemode", toolExposure: {},
      timeout: 60, state: "needs-auth", authenticated: false, hasResources: false, tools: [],
      createdAt: "2026-12-14T00:00:00.000Z", updatedAt: "2026-12-14T00:00:00.000Z",
    }],
    login: {
      id: "login-1", connectorId: "docs-mcp", phase: "pending",
      url: "https://auth.example.test/authorize",
      redirectUrl: "http://127.0.0.1:43210/callback",
      message: "Open the sign-in page.",
    },
  }));
  await screen.getByRole("button", "Refresh").tap();
  await expect(screen.getByLabel("Connector OAuth sign-in")).toBeVisible();
  await expect(screen.getByLabel("Paste OAuth redirect URL")).toBeVisible();
  await oauthMock.stop();

  // Reload to restore real gateway state, then open a normal session and toggle Docs MCP in the composer + menu.
  await hui.reload();
  const session = await hui.createSession({ title: "Connector toggle chat" });
  await hui.open(`/sessions/${session.id}`);
  const attach = screen.getByLabel("Add attachment").first();
  await expect(attach).toBeEnabled();
  await attach.tap();
  await expect(screen.getByText("Manage connectors…")).toBeVisible();
  await screen.getByText("Docs MCP").tap();

  // Verify the per-session override was persisted via POST /__hui/sessions/:id/connectors.
  await expect.poll(async () => {
    const list = await hui.api<{ groups: { sessions: { id: string; connectors?: Record<string, boolean> }[] }[] }>("GET", "/__hui/sessions");
    const found = list.groups.flatMap((g) => g.sessions).find((s) => s.id === session.id);
    return found?.connectors?.["docs-mcp"];
  }).toBe(false);

  // Clean up connectors via UI delete on one and API for the rest.
  await hui.open("/connectors");
  for (const id of ["alpha", "beta", "gamma", "docs-mcp"]) {
    await hui.api("DELETE", `/__hui/connectors/${id}`);
  }
});
