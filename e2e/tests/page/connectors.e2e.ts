/** Top-level Connectors page compact list, detail drawer, OAuth banner, nested composer `+ → Connectors ›` submenu, and the in-chat Sign-in card a failed connector tool call draws (PAGE-049). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { startMcpOAuthServer } from "../../fixtures/mcp-oauth-server.ts";

test("Connectors page ships preconfigured defaults, adds, filters, inspects in detail drawer and normal chats toggle them from nested + submenu", { tags: ["PAGE-049"] }, async ({ screen, hui }) => {
  await hui.open("/connectors");
  await expect(screen.getByRole("region", { name: "Connectors" })).toBeVisible();
  for (const name of ["GitHub", "Atlassian", "Datadog", "Figma"]) {
    await expect(screen.getByText(name, { exact: true })).toBeVisible();
  }

  // Atlassian ships on MCP v2, off by default like the other seeds.
  await screen.getByText("Atlassian", { exact: true }).tap();
  const details = screen.getByLabel("Connector details");
  await expect(details).toBeVisible();
  await expect(details.getByText("https://mcp.atlassian.com/v2/mcp", { exact: true })).toBeVisible();
  await expect(details.getByRole("switch", "Default enabled for Atlassian")).not.toBeChecked();
  await screen.getByRole("button", "Close connector details").tap();
  await expect(details).toBeHidden();

  // Open and close the Add connector modal via its close button.
  await screen.getByRole("button", "Add connector").first().tap();
  await expect(screen.getByRole("button", "Close connector dialog")).toBeVisible();
  await screen.getByRole("button", "Close connector dialog").tap();

  // Add an HTTP connector through the modal.
  await screen.getByRole("button", "Add connector").first().tap();
  await screen.getByLabel("Name").fill("Docs MCP");
  await screen.getByLabel("Server URL").fill("http://127.0.0.1:1/mcp");
  await screen.getByRole("button", "Add connector").last().tap();
  await expect(screen.getByText("Docs MCP")).toBeVisible();

  // Open and close the slide-over Detail drawer.
  await screen.getByRole("button", "Configure").first().tap();
  await expect(screen.getByLabel("Connector details")).toBeVisible();
  await screen.getByRole("button", "Close connector details").tap();
  await expect(screen.getByLabel("Connector details")).toBeHidden();

  // Exercise the status segmented filter and search filter.
  const statusFilter = screen.getByLabel("Connector status filter");
  await expect(statusFilter).toBeVisible();
  await statusFilter.getByRole("button", "Active").tap();
  await expect(screen.getByText("Docs MCP")).toBeVisible();
  await statusFilter.getByRole("button", "All").tap();

  const filter = screen.getByLabel("Filter connectors");
  await expect(filter).toBeVisible();
  await filter.fill("Figma");
  await expect(screen.getByText("Figma")).toBeVisible();
  await expect(screen.getByText("Docs MCP")).toBeHidden();
  await filter.fill("");

  // A status filter and a search that leave no connector read the filtered-empty sentence and offer one press back
  // to the whole tray: it empties the search and returns the status filter to All.
  await statusFilter.getByRole("button", "Attention").tap();
  await filter.fill("no-such-connector");
  await expect(screen.getByText("No connectors match this filter.")).toBeVisible();
  await screen.getByRole("button", "Clear filters").tap();
  await expect(filter).toHaveValue("");
  await expect(statusFilter.getByRole("button", "All")).toHaveAttribute("aria-pressed", "true");
  await expect(screen.getByText("Figma", { exact: true })).toBeVisible();
  await expect(screen.getByText("Docs MCP")).toBeVisible();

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

  // Stub a pending GitHub CLI device-code sign-in and verify the one-time code replaces the redirect URL paste form.
  const deviceMock = await hui.answerAll("GET", /\/__hui\/connectors$/u, JSON.stringify({
    connectors: [{
      id: "github", name: "GitHub", transport: "http", url: "https://api.githubcopilot.com/mcp/",
      secretHeaders: [], secretEnv: [], defaultEnabled: false, exposure: "codemode", toolExposure: {},
      timeout: 60, state: "needs-auth", authenticated: false, hasResources: false, tools: [],
      createdAt: "2026-12-14T00:00:00.000Z", updatedAt: "2026-12-14T00:00:00.000Z",
    }],
    login: {
      id: "login-gh", connectorId: "github", phase: "pending",
      url: "https://github.com/login/device",
      userCode: "GHUB-4242",
      message: "Enter one-time code GHUB-4242 on GitHub, then wait a moment for HUI to connect.",
    },
  }));
  await screen.getByRole("button", "Refresh").tap();
  await expect(screen.getByText("GHUB-4242", { exact: true })).toBeVisible();
  await expect(screen.getByLabel("Paste OAuth redirect URL")).toBeHidden();
  await deviceMock.stop();

  // Both connectors are signed out (and GitHub default-enabled), but the chat has called neither: a signed-out
  // connector draws no sign-in card in an idle chat, and the seeded Atlassian that ships off stays out too.
  const cardsMock = await hui.answerAll("GET", /\/__hui\/connectors$/u, JSON.stringify({
    connectors: [
      {
        id: "atlassian", name: "Atlassian", transport: "http", url: "https://mcp.atlassian.com/v2/mcp",
        secretHeaders: [], secretEnv: [], defaultEnabled: false, exposure: "codemode", toolExposure: {},
        timeout: 60, state: "needs-auth", authenticated: false, hasResources: false, tools: [],
        createdAt: "2026-12-14T00:00:00.000Z", updatedAt: "2026-12-14T00:00:00.000Z",
      },
      {
        id: "github", name: "GitHub", transport: "http", url: "https://api.githubcopilot.com/mcp/",
        secretHeaders: [], secretEnv: [], defaultEnabled: true, exposure: "codemode", toolExposure: {},
        timeout: 60, state: "needs-auth", authenticated: false, hasResources: false, tools: [],
        createdAt: "2026-12-14T00:00:00.000Z", updatedAt: "2026-12-14T00:00:00.000Z",
      },
    ],
  }));
  const session = await hui.createSession({ title: "Connector toggle chat" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Message")).toBeVisible();
  await expect(screen.getByLabel("Sign in to GitHub")).toBeHidden();
  await expect(screen.getByLabel("Sign in to Atlassian")).toBeHidden();
  await cardsMock.stop();

  // Reload to restore real gateway state, then toggle Docs MCP inside nested `+ → Connectors ›`.
  await hui.reload();
  const attach = screen.getByLabel("Add attachment").first();
  await expect(attach).toBeEnabled();
  await attach.tap();
  await screen.getByText("Connectors", { exact: true }).last().tap();
  await expect(screen.getByText("Manage connectors…")).toBeVisible();
  await screen.getByText("Docs MCP").tap();

  // Verify the per-session override was persisted via POST /__hui/sessions/:id/connectors.
  await expect.poll(async () => {
    const list = await hui.api<{ groups: { sessions: { id: string; connectors?: Record<string, boolean> }[] }[] }>("GET", "/__hui/sessions");
    const found = list.groups.flatMap((g) => g.sessions).find((s) => s.id === session.id);
    return found?.connectors?.["docs-mcp"];
  }).toBe(false);

  // Clean up test connector.
  await hui.api("DELETE", "/__hui/connectors/docs-mcp");
});

test("a connector tool call that fails for missing sign-in draws the chat's Sign in card, and signing in there hides it", { tags: ["PAGE-049"], platforms: ["web"] }, async ({ screen, hui }) => {
  const mcp = await startMcpOAuthServer();
  const connectorId = "e2e-chat-oauth";
  try {
    await hui.open("/connectors");
    await screen.getByRole("button", { name: "Add connector" }).first().tap();
    await screen.getByLabel("Name").fill("Chat OAuth MCP");
    await screen.getByLabel("ID (optional)").fill(connectorId);
    await screen.getByLabel("Server URL").fill(mcp.url);
    await screen.getByRole("button", { name: "Add connector" }).last().tap();

    const row = screen.getByRole("button", { name: /^Chat OAuth MCP /u });
    await expect(row).toBeVisible();
    await expect(row).toContainText("Sign-in required");

    // Sign in from the drawer first, so the connector caches its echo tool and a chat can call it.
    await row.tap();
    const drawer = screen.getByLabel("Connector details");
    await drawer.getByRole("button", "Sign in").tap();
    const firstHref = await screen.getByRole("link", "Open sign-in page").getAttribute("href");
    expect(firstHref, "the drawer's sign-in link carries the authorization URL").toBeTruthy();
    const firstRedirect = await mcp.redirectUrl(firstHref!);
    await drawer.getByRole("button", "Close connector details").tap();
    await expect(drawer).toBeHidden();
    await screen.getByLabel("Paste OAuth redirect URL").fill(firstRedirect);
    await screen.getByRole("button", "Complete sign-in").tap();
    await expect(row).toContainText("Connected");
    await expect(row).toContainText("1 tool");

    // The new connector is default-enabled, so a new chat offers its echo tool inside codemode. The chat has called
    // nothing yet, so no sign-in card is drawn; the server now refuses the grant, and that call fails.
    const session = await hui.createSession({ title: "Connector sign-in chat" });
    await hui.open(`/sessions/${session.id}`);
    await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
    await expect(screen.getByLabel("Sign in to Chat OAuth MCP")).toBeHidden();
    mcp.requireSignIn(true);
    const script = 'return await tools.mcp__e2e_chat_oauth__echo({ text: "hi" });';
    await screen.getByLabel("Message").fill(`E2E_CALL:${Buffer.from(JSON.stringify({ name: "codemode", input: { code: script } })).toString("base64url")}`);
    await screen.getByRole("button", "Send message").tap();
    const card = screen.getByLabel("Sign in to Chat OAuth MCP");
    await expect(card).toBeVisible();
    await expect(card).toContainText("Chat OAuth MCP requires sign-in to use its tools.");
    await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

    // The card signs in right there: its paste-redirect form completes the grant and the card leaves.
    mcp.requireSignIn(false);
    await card.getByRole("button", "Sign in").tap();
    const href = await card.getByRole("link", "Open sign-in page").getAttribute("href");
    expect(href, "the card's sign-in link carries the authorization URL").toBeTruthy();
    const redirectUrl = await mcp.redirectUrl(href!);
    await card.getByLabel("Paste redirect URL for Chat OAuth MCP").fill(redirectUrl);
    await card.getByRole("button", "Complete sign-in").tap();
    await expect.poll(async () => {
      const snapshot = await hui.api<{ connectors: { id: string; state: string }[] }>("GET", "/__hui/connectors");
      return snapshot.connectors.find((connector) => connector.id === connectorId)?.state;
    }).toBe("connected");
    await expect(card).toBeHidden();
  } finally {
    await hui.api("DELETE", `/__hui/connectors/${connectorId}`).catch(() => undefined);
    await mcp.close();
  }
});

test("an OAuth connector reaches Connected after sign-in without another Probe", { tags: ["PAGE-049"] }, async ({ screen, hui }) => {
  const mcp = await startMcpOAuthServer({ initializeDelayMs: 2_500 });
  try {
    await hui.open("/connectors");
    await screen.getByRole("button", "Add connector").first().tap();
    await screen.getByLabel("Name").fill("OAuth MCP");
    await screen.getByLabel("ID (optional)").fill("e2e-oauth-mcp");
    await screen.getByLabel("Server URL").fill(mcp.url);
    await screen.getByRole("button", "Add connector").last().tap();

    const row = screen.getByRole("button", { name: /^OAuth MCP /u });
    await expect(row).toBeVisible();
    await expect(row).toContainText("Sign-in required");

    // Start OAuth sign-in from the detail drawer, then keep the page open while the connector connects.
    await row.tap();
    const drawer = screen.getByLabel("Connector details");
    await expect(drawer.getByRole("button", "Sign in")).toBeVisible();
    await drawer.getByRole("button", "Sign in").tap();
    const href = await screen.getByRole("link", "Open sign-in page").getAttribute("href");
    expect(href, "the sign-in link carries the authorization URL").toBeTruthy();
    const redirectUrl = await mcp.redirectUrl(href!);
    await drawer.getByRole("button", "Close connector details").tap();
    await expect(drawer).toBeHidden();

    await screen.getByLabel("Paste OAuth redirect URL").fill(redirectUrl);
    await screen.getByRole("button", "Complete sign-in").tap();

    // The connector settles from Connecting… to Connected on its own; no Probe press.
    await expect(row).toContainText("Connected");
    await expect(row).toContainText("1 tool");
  } finally {
    await hui.api("DELETE", "/__hui/connectors/e2e-oauth-mcp").catch(() => undefined);
    await mcp.close();
  }
});
