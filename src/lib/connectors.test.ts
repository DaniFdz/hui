import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  connectorStateLabel,
  effectiveSessionConnectorEnabled,
  formatKeyValueLines,
  nextSessionConnectorOverrides,
  parseKeyValueLines,
  sessionConnectorsNeedingAuth,
} from "./connectors.ts";
import type { ConnectorView } from "../api/connectors.ts";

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

  it("identifies enabled connectors needing OAuth sign-in", () => {
    const slack = fakeConnector({ id: "slack", state: "needs-auth", defaultEnabled: true });
    const linear = fakeConnector({ id: "linear", state: "needs-auth", defaultEnabled: false });
    const docs = fakeConnector({ id: "docs", state: "connected", defaultEnabled: true });

    assert.deepEqual(
      sessionConnectorsNeedingAuth([slack, linear, docs]).map((c) => c.id),
      ["slack"],
    );
    assert.deepEqual(
      sessionConnectorsNeedingAuth([slack, linear, docs], { sessionOverrides: { slack: false, linear: true } }).map((c) => c.id),
      ["linear"],
    );
    assert.equal(connectorStateLabel("needs-auth"), "Sign-in required");
  });

  it("parses and formats header and env lines", () => {
    assert.deepEqual(parseKeyValueLines("X-Org: acme\n\nX-Mode: fast", ":"), { "X-Org": "acme", "X-Mode": "fast" });
    assert.equal(formatKeyValueLines({ A: "1", B: "2" }, "="), "A=1\nB=2");
  });
});
