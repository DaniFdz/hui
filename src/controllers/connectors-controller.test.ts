import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import type { ReactiveControllerHost } from "lit";
import type { ConnectorLogin, ConnectorsSnapshot, ConnectorState, ConnectorView } from "../api/connectors.ts";
import { ConnectorsController } from "./connectors-controller.ts";

const fake = vi.hoisted(() => ({
  snapshots: [] as ConnectorsSnapshot[],
  reads: 0,
  failNext: false,
}));

vi.mock("../api/connectors.ts", () => ({
  fetchConnectors: async () => {
    fake.reads += 1;
    if (fake.failNext) {
      fake.failNext = false;
      throw new Error("gateway offline");
    }
    const next = fake.snapshots.length > 1 ? fake.snapshots.shift()! : fake.snapshots[0] ?? { connectors: [] };
    return structuredClone(next);
  },
  createConnector: async () => { throw new Error("not used"); },
  updateConnector: async () => { throw new Error("not used"); },
  deleteConnector: async () => { throw new Error("not used"); },
  probeConnector: async () => { throw new Error("not used"); },
  startConnectorOAuth: async () => { throw new Error("not used"); },
  submitConnectorOAuthRedirect: async () => { throw new Error("not used"); },
  cancelConnectorOAuth: async () => { throw new Error("not used"); },
  signOutConnectorOAuth: async () => { throw new Error("not used"); },
}));

function connector(state: ConnectorState, overrides: Partial<ConnectorView> = {}): ConnectorView {
  return {
    id: "docs",
    name: "Docs MCP",
    transport: "http",
    url: "https://mcp.docs.test/mcp",
    secretHeaders: [],
    secretEnv: [],
    defaultEnabled: true,
    exposure: "codemode",
    toolExposure: {},
    timeout: 60,
    state,
    authenticated: false,
    hasResources: false,
    tools: [],
    createdAt: "2026-12-14T00:00:00.000Z",
    updatedAt: "2026-12-14T00:00:00.000Z",
    ...overrides,
  };
}

function snapshot(state: ConnectorState, login?: ConnectorLogin): ConnectorsSnapshot {
  return { connectors: [connector(state)], ...(login ? { login } : {}) };
}

const pendingLogin: ConnectorLogin = {
  id: "login-1",
  connectorId: "docs",
  phase: "pending",
  url: "https://auth.example.test/authorize",
  redirectUrl: "http://127.0.0.1:43210/callback",
  message: "Open the sign-in page.",
};

const completeLogin: ConnectorLogin = {
  id: "login-1",
  connectorId: "docs",
  phase: "complete",
  message: "Signed in.",
};

function setup(): ConnectorsController {
  const host: ReactiveControllerHost = {
    addController() {},
    removeController() {},
    requestUpdate() {},
    updateComplete: Promise.resolve(true),
  };
  return new ConnectorsController(host);
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  fake.snapshots = [];
  fake.reads = 0;
  fake.failNext = false;
  vi.stubGlobal("window", {
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (id: number) => clearTimeout(id),
  });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("keeps polling after OAuth sign-in completes while the connector is still connecting", async () => {
  fake.snapshots = [
    snapshot("needs-auth", pendingLogin),
    snapshot("connecting", completeLogin),
    snapshot("connected", completeLogin),
  ];
  const controller = setup();
  controller.hostConnected();
  await flush();
  assert.equal(fake.reads, 1);
  assert.equal(controller.login?.phase, "pending");

  await vi.advanceTimersByTimeAsync(2_000);
  assert.equal(fake.reads, 2);
  assert.equal(controller.login?.phase, "complete");
  assert.equal(controller.connectors[0]?.state, "connecting", "sign-in completion keeps the connector loading");

  await vi.advanceTimersByTimeAsync(2_000);
  assert.equal(fake.reads, 3);
  assert.equal(controller.connectors[0]?.state, "connected", "the connector settles without another Probe");

  await vi.advanceTimersByTimeAsync(10_000);
  assert.equal(fake.reads, 3, "no poll after the connector settles");
});

test("keeps polling through a failed read while a connector is connecting", async () => {
  fake.snapshots = [snapshot("connecting")];
  const controller = setup();
  controller.hostConnected();
  await flush();
  assert.equal(fake.reads, 1);

  fake.failNext = true;
  await vi.advanceTimersByTimeAsync(2_000);
  assert.equal(fake.reads, 2);
  assert.equal(controller.connectors[0]?.state, "connecting", "a transient poll failure keeps the last snapshot");

  fake.snapshots = [snapshot("connected")];
  await vi.advanceTimersByTimeAsync(2_000);
  assert.equal(fake.reads, 3);
  assert.equal(controller.connectors[0]?.state, "connected");

  await vi.advanceTimersByTimeAsync(10_000);
  assert.equal(fake.reads, 3);
});

test("disconnecting stops the poll and reconnecting resumes it while a connector is connecting", async () => {
  fake.snapshots = [snapshot("connecting"), snapshot("connected")];
  const controller = setup();
  controller.hostConnected();
  await flush();
  assert.equal(fake.reads, 1);

  controller.hostDisconnected();
  await vi.advanceTimersByTimeAsync(10_000);
  assert.equal(fake.reads, 1, "a disconnected page asks for nothing");

  controller.hostConnected();
  await vi.advanceTimersByTimeAsync(2_000);
  assert.equal(fake.reads, 2);
  assert.equal(controller.connectors[0]?.state, "connected");
});
