import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { ConnectorView } from "../api/connectors.ts";
import { buildConnectorInput, connectorDraftFromView, emptyConnectorDraft, renderConnectorsPage, type ConnectorsPageProps } from "./connectors.ts";

/** Flattens a Lit TemplateResult tree into an HTML string for pure Node unit tests. */
function flatten(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean" || typeof node === "symbol") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(flatten).join("");
  if (typeof node === "object" && "strings" in node && "values" in node) {
    const { strings, values } = node as { strings: readonly string[]; values: readonly unknown[] };
    return strings.map((s, i) => s + (i < values.length ? flatten(values[i]) : "")).join("");
  }
  return "";
}

/** The click handler of the one button labelled `label`, read from the template that draws it. */
function buttonAction(value: unknown, label: string): (event: unknown) => void {
  const found: ((event: unknown) => void)[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== "object" || !("strings" in node && "values" in node)) return;
    const template = node as { strings: readonly string[]; values: readonly unknown[] };
    const textAt = template.strings.findIndex((part) => part.includes(`>${label}<`));
    if (textAt >= 0) {
      const clickAt = template.strings.slice(0, textAt + 1).findLastIndex((part) => part.endsWith("@click="));
      const bound = clickAt < 0 ? undefined : template.values[clickAt];
      assert.equal(typeof bound, "function", `the ${label} button binds a click handler`);
      found.push(bound as (event: unknown) => void);
    }
    template.values.forEach(walk);
  };
  walk(value);
  assert.equal(found.length, 1, `one ${label} button in the view`);
  return found[0]!;
}

function fakeConnector(partial: Partial<ConnectorView> = {}): ConnectorView {
  return {
    id: "docs",
    name: "Docs MCP",
    description: "Company docs",
    transport: "http",
    url: "https://mcp.docs.test/mcp",
    secretHeaders: ["Authorization"],
    secretEnv: [],
    defaultEnabled: true,
    exposure: "codemode",
    toolExposure: {},
    timeout: 60,
    state: "connected",
    authenticated: false,
    hasResources: true,
    tools: [{ name: "search", fullName: "mcp__docs__search", description: "Search docs", exposure: "codemode", readOnly: true }],
    createdAt: "2026-12-14T00:00:00.000Z",
    updatedAt: "2026-12-14T00:00:00.000Z",
    ...partial,
  };
}

function baseProps(overrides: Partial<ConnectorsPageProps> = {}): ConnectorsPageProps {
  return {
    connectors: [],
    loading: false,
    busyIds: new Set(),
    error: "",
    notice: "",
    query: "",
    filter: "all",
    selectedId: "",
    redirectDraft: "",
    confirmDeleteId: "",
    onRefresh: () => {},
    onQuery: () => {},
    onFilter: () => {},
    onSelect: () => {},
    onOpenAdd: () => {},
    onOpenEdit: () => {},
    onCloseDialog: () => {},
    onChangeDialog: () => {},
    onSubmitDialog: () => {},
    onToggleDefault: () => {},
    onChangeExposure: () => {},
    onChangeToolExposure: () => {},
    onProbe: () => {},
    onStartOAuth: () => {},
    onRedirectDraft: () => {},
    onSubmitRedirect: () => {},
    onCancelOAuth: () => {},
    onSignOutOAuth: () => {},
    onRequestDelete: () => {},
    onCancelDelete: () => {},
    onConfirmDelete: () => {},
    ...overrides,
  };
}

describe("Connectors view", () => {
  it("renders frosted empty state, compact list rows, detail drawer with tools, and pending OAuth banner", () => {
    const emptyHtml = flatten(renderConnectorsPage(baseProps()));
    assert.ok(emptyHtml.includes("No MCP connectors yet"));

    const liveHtml = flatten(renderConnectorsPage(baseProps({
      connectors: [fakeConnector({ state: "needs-auth" })],
      selectedId: "docs",
      login: {
        id: "l1",
        connectorId: "docs",
        phase: "pending",
        url: "https://auth.example.test/authorize",
        redirectUrl: "http://127.0.0.1:9999/callback",
        message: "Open the sign-in page.",
      },
    })));
    assert.ok(liveHtml.includes("Docs MCP"));
    assert.ok(liveHtml.includes("Sign-in required"));
    assert.ok(liveHtml.includes("Tools (1)"));
    assert.ok(liveHtml.includes("Connector details"));
    assert.match(liveHtml, /href=https:\/\/auth\.example\.test\/authorize/);
    assert.ok(liveHtml.includes('aria-label="Paste OAuth redirect URL"'));

    // Device-code login (GitHub CLI) displays the one-time code and omits the redirect URL paste form.
    const deviceHtml = flatten(renderConnectorsPage(baseProps({
      connectors: [fakeConnector({ id: "github", name: "GitHub", url: "https://api.githubcopilot.com/mcp/", state: "needs-auth" })],
      selectedId: "github",
      login: {
        id: "l2",
        connectorId: "github",
        phase: "pending",
        url: "https://github.com/login/device",
        userCode: "ABCD-1234",
        message: "Enter one-time code ABCD-1234 on GitHub.",
      },
    })));
    assert.ok(deviceHtml.includes("ABCD-1234"));
    assert.match(deviceHtml, /href=https:\/\/github\.com\/login\/device/);
    assert.equal(deviceHtml.includes('aria-label="Paste OAuth redirect URL"'), false);

    // Connected non-OAuth connectors (PAT or gh CLI) omit redundant Sign in while offering Reconnect.
    const connectedHtml = flatten(renderConnectorsPage(baseProps({
      connectors: [fakeConnector({ id: "github", name: "GitHub", state: "connected", authenticated: false })],
      selectedId: "github",
    })));
    assert.ok(connectedHtml.includes("Reconnect"));
    assert.equal(connectedHtml.includes(">Sign in<"), false);
  });

  it("offers Clear filters only when a filter hides every connector, and clears both the search and the status", () => {
    // The unfiltered empty page is the frosted first-run state: there is nothing to clear.
    assert.equal(flatten(renderConnectorsPage(baseProps())).includes("Clear filters"), false);

    const cleared: string[] = [];
    const props = baseProps({
      connectors: [fakeConnector()],
      query: "nothing-matches",
      onQuery: (query) => cleared.push(`query:${query}`),
      onFilter: (filter) => cleared.push(`filter:${filter}`),
    });
    const filteredHtml = flatten(renderConnectorsPage(props));
    assert.ok(filteredHtml.includes("No connectors match this filter."));
    assert.ok(filteredHtml.includes(">Clear filters<"));
    buttonAction(renderConnectorsPage(props), "Clear filters")({});
    assert.deepEqual(cleared, ["query:", "filter:all"]);

    // A status filter that hides every connector offers the same way out.
    const statusCleared: string[] = [];
    const byStatus = baseProps({
      connectors: [fakeConnector()],
      filter: "needs-auth",
      onQuery: (query) => statusCleared.push(`query:${query}`),
      onFilter: (filter) => statusCleared.push(`filter:${filter}`),
    });
    assert.ok(flatten(renderConnectorsPage(byStatus)).includes(">Clear filters<"));
    buttonAction(renderConnectorsPage(byStatus), "Clear filters")({});
    assert.deepEqual(statusCleared, ["query:", "filter:all"]);
  });

  it("preserves existing secret headers with keep: true when editing without replacing", () => {
    const draft = connectorDraftFromView(fakeConnector());
    const payload = buildConnectorInput(draft);
    assert.deepEqual(payload.secretHeaders, { Authorization: { keep: true } });

    const fresh = emptyConnectorDraft();
    fresh.name = "Local FS";
    fresh.transport = "stdio";
    fresh.command = "npx";
    fresh.argsText = "-y\n@modelcontextprotocol/server-filesystem";
    fresh.secretEnv = [{ key: "API_TOKEN", value: "abc" }];
    const stdioPayload = buildConnectorInput(fresh);
    assert.equal(stdioPayload.transport, "stdio");
    assert.deepEqual(stdioPayload.args, ["-y", "@modelcontextprotocol/server-filesystem"]);
    assert.deepEqual(stdioPayload.secretEnv, { API_TOKEN: { value: "abc" } });
  });
});
