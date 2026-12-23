import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "vitest";
import {
  connectorAuthFailureIds,
  connectorStateLabel,
  connectorsNeedRefresh,
  connectorsNeedingSignIn,
  effectiveSessionConnectorEnabled,
  formatKeyValueLines,
  nextGroupConnectorOverrides,
  nextSessionConnectorOverrides,
  parseKeyValueLines,
  toolRowAuthFailureIds,
} from "./connectors.ts";
import type { ConnectorView } from "../api/connectors.ts";
import type { TranscriptItem } from "../api/sessions.ts";

const FIXTURE: {
  authError: string;
  connector: { id: string; name: string; tool: string; fullName: string };
  hyphenated: { id: string; name: string; tool: string; fullName: string };
} = JSON.parse(readFileSync(new URL("./connector-auth.fixture.json", import.meta.url), "utf8"));

function fakeConnector(partial: Partial<ConnectorView> & { id: string }): ConnectorView {
  return {
    name: partial.id,
    transport: "http",
    secretHeaders: [],
    secretEnv: [],
    defaultEnabled: true,
    exposure: "codemode",
    toolExposure: {},
    timeout: 60,
    state: "idle",
    authenticated: false,
    hasResources: false,
    tools: [],
    createdAt: "",
    updatedAt: "",
    ...partial,
  };
}

function tool(partial: Partial<Extract<TranscriptItem, { kind: "tool" }>> & { id: string; name: string }): TranscriptItem {
  return {
    kind: "tool",
    status: "succeeded",
    ...partial,
  };
}

const datadogWithTool = (partial: Partial<ConnectorView> = {}): ConnectorView => fakeConnector({
  id: FIXTURE.connector.id,
  name: FIXTURE.connector.name,
  state: "needs-auth",
  tools: [{ name: FIXTURE.connector.tool, fullName: FIXTURE.connector.fullName, exposure: "codemode" }],
  ...partial,
});

describe("connectors client helpers", () => {
  it("resolves Global -> Group -> Chat + precedence and prunes redundant overrides", () => {
    const a = fakeConnector({ id: "a", defaultEnabled: true });
    const b = fakeConnector({ id: "b", defaultEnabled: false });

    assert.equal(effectiveSessionConnectorEnabled(a), true);
    assert.equal(effectiveSessionConnectorEnabled(b), false);
    assert.equal(effectiveSessionConnectorEnabled(a, { a: false }), false);
    assert.equal(effectiveSessionConnectorEnabled(a, { a: false }, { a: true }), true);

    // Toggling back to inherited default removes the override entry.
    assert.deepEqual(nextSessionConnectorOverrides(a, false, undefined, {}), { a: false });
    assert.deepEqual(nextSessionConnectorOverrides(a, true, undefined, { a: false }), {});
    assert.deepEqual(nextSessionConnectorOverrides(a, false, { a: false }, { a: true }), {});
    assert.deepEqual(nextSessionConnectorOverrides(b, true, undefined, {}), { b: true });
  });

  it("a group's connector switch stores only an override that differs from the global default", () => {
    const off = fakeConnector({ id: "github", defaultEnabled: false });
    const on = fakeConnector({ id: "datadog", defaultEnabled: true });

    assert.deepEqual(nextGroupConnectorOverrides(off, true, { other: true }), { other: true, github: true });
    assert.deepEqual(nextGroupConnectorOverrides(off, false, { other: true, github: true }), { other: true });
    assert.deepEqual(nextGroupConnectorOverrides(on, false), { datadog: false });
    assert.deepEqual(nextGroupConnectorOverrides(on, true, { datadog: false }), {});
  });

  it("draws a sign-in card only after the chat's latest call of the connector's tools failed for missing sign-in", () => {
    const datadog = datadogWithTool();
    const other = fakeConnector({ id: "other", state: "needs-auth", defaultEnabled: false });
    assert.deepEqual(connectorsNeedingSignIn([datadog, other], []), [], "a signed-out connector alone draws no card");

    const failed = tool({
      id: "t1", name: FIXTURE.connector.fullName, output: FIXTURE.authError, failed: true, status: "failed",
    });
    assert.deepEqual(connectorsNeedingSignIn([datadog, other], [failed]).map((c) => c.id), [FIXTURE.connector.id]);
    assert.deepEqual(
      connectorsNeedingSignIn([datadog], [failed], { sessionOverrides: { [FIXTURE.connector.id]: false } }),
      [],
      "the chat's connector toggles still decide which failed connector draws a card",
    );
    assert.deepEqual(
      connectorsNeedingSignIn([datadogWithTool({ defaultEnabled: false })], [failed], { sessionOverrides: { [FIXTURE.connector.id]: true } }).map((c) => c.id),
      [FIXTURE.connector.id],
      "a chat's own override can enable a spent connector it called",
    );

    const succeeded = tool({ id: "t2", name: FIXTURE.connector.fullName, output: "ok", failed: false, status: "succeeded" });
    assert.deepEqual(connectorsNeedingSignIn([datadog], [failed, succeeded]), [], "a later successful call clears the card");
    const unrelated = tool({ id: "t3", name: FIXTURE.connector.fullName, output: "boom", failed: true, status: "failed" });
    assert.deepEqual(connectorsNeedingSignIn([datadog], [unrelated]), [], "only the sign-in error draws it");
    assert.deepEqual(
      connectorsNeedingSignIn([datadogWithTool({ state: "connected" })], [failed]),
      [],
      "a connector signed in since the failure hides the card",
    );
    assert.deepEqual(
      connectorsNeedingSignIn([datadogWithTool({ state: "idle", authenticated: true })], [failed]),
      [],
      "stored credentials on a connector not reporting needs-auth count as signed in",
    );
    assert.deepEqual(
      connectorsNeedingSignIn([datadog], [failed], { isBot: true }).map((c) => c.id),
      [FIXTURE.connector.id],
      "a bot chat reads its own failed tool call, whatever its default enablement",
    );
    assert.equal(connectorStateLabel("needs-auth"), "Sign-in required");
  });

  it("reads a codemode script's failed nested call and maps its tool name back to a hyphenated connector", () => {
    const oauth = fakeConnector({ id: FIXTURE.hyphenated.id, name: FIXTURE.hyphenated.name, state: "needs-auth" });
    const script = (status: "ok" | "error", error?: string): TranscriptItem => tool({
      id: "c1",
      name: "codemode",
      status: "succeeded",
      details: { calls: [{ name: FIXTURE.hyphenated.fullName, args: "{}", status, ...(error ? { error } : {}) }] },
    });
    const authError = FIXTURE.authError.replace('"Datadog"', '"OAuth MCP"');
    assert.deepEqual(connectorsNeedingSignIn([oauth], [script("error", authError)]).map((c) => c.id), [FIXTURE.hyphenated.id]);
    assert.deepEqual(connectorsNeedingSignIn([oauth], [script("error", "Tool call failed: boom")]), []);
    assert.deepEqual(connectorsNeedingSignIn([oauth], [script("error", authError), script("ok")]), [], "a later successful script call clears it");
    assert.deepEqual(toolRowAuthFailureIds([oauth], { name: "codemode", details: { calls: [{ name: FIXTURE.hyphenated.fullName, status: "error", error: authError }] } }), [FIXTURE.hyphenated.id]);
  });

  it("asks for a fresh connector list when a failed call's connector is not known signed out yet", () => {
    const datadog = datadogWithTool();
    const failure = tool({ id: "t1", name: FIXTURE.connector.fullName, output: FIXTURE.authError, failed: true, status: "failed" });
    assert.deepEqual(connectorAuthFailureIds([datadog], [failure]), [FIXTURE.connector.id]);
    assert.equal(connectorsNeedRefresh([datadog], [FIXTURE.connector.id]), false, "a needs-auth snapshot already shows the card");
    assert.equal(connectorsNeedRefresh([datadogWithTool({ state: "connected" })], [FIXTURE.connector.id]), true, "a stale connected snapshot must be re-read");
    assert.equal(connectorsNeedRefresh([], [FIXTURE.connector.id]), false, "a connector absent from the list refreshes nothing");
  });

  it("parses and formats header and env lines", () => {
    assert.deepEqual(parseKeyValueLines("X-Org: acme\n\nX-Mode: fast", ":"), { "X-Org": "acme", "X-Mode": "fast" });
    assert.equal(formatKeyValueLines({ A: "1", B: "2" }, "="), "A=1\nB=2");
  });
});
