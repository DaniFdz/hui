import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "vitest";
import { createConnectorsCheck } from "./doctor-connectors.ts";
import { formatDoctorReport, runDoctor } from "./doctor.ts";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const SEEDED = "2026-12-14T00:00:00.000Z";
const V1 = "https://mcp.atlassian.com/v1/mcp";
const V2 = "https://mcp.atlassian.com/v2/mcp";

async function fixture(connectors: Record<string, unknown>[], authStates: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "hui-doctor-connectors-"));
  dirs.push(root);
  const files = {
    file: join(root, "connectors.json"),
    secretsFile: join(root, "connectors-secrets.json"),
    authFile: join(root, "connectors-auth.json"),
  };
  await writeFile(files.file, JSON.stringify({ version: 1, connectors }));
  await writeFile(files.authFile, JSON.stringify({ version: 1, states: authStates }));
  const check = createConnectorsCheck(files);
  const doctor = (fix = false) => runDoctor({
    installation: { installationRoot: root, packageRoot: root },
    checks: [check],
    ...(fix ? { fix: true, gatewayStatus: async () => ({ status: "stopped" as const }), lock: <T>(operation: () => Promise<T>) => operation() } : {}),
  });
  return { root, files, check, doctor };
}

function connector(overrides: Record<string, unknown> = {}) {
  return {
    id: "atlassian",
    name: "Atlassian",
    description: "Jira work items and Confluence pages",
    icon: "atlassian",
    transport: "http",
    url: V1,
    defaultEnabled: false,
    exposure: "codemode",
    toolExposure: {},
    timeout: 60,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...overrides,
  };
}

const state = (serverUrl: string) => ({
  serverUrl,
  discovery: { authorizationServerUrl: serverUrl },
  clientInformation: { client_id: "client-1" },
  tokens: { access_token: "token", token_type: "Bearer" },
});

test("a fresh config has nothing to migrate", async () => {
  const root = await mkdtemp(join(tmpdir(), "hui-doctor-connectors-"));
  dirs.push(root);
  const check = createConnectorsCheck({
    file: join(root, "connectors.json"),
    secretsFile: join(root, "connectors-secrets.json"),
    authFile: join(root, "connectors-auth.json"),
  });
  assert.deepEqual(await check.inspect(), {
    id: "connectors",
    title: "MCP connectors",
    status: "ok",
    summary: "no connector needs the Atlassian update",
    items: [],
    notes: [],
  });
});

test("reports an untouched v1 seed and its stale OAuth state, then --fix moves it to v2 and clears the v1 state", async () => {
  const v1Key = `atlassian\0${V1}`;
  const v2Key = `atlassian\0${V2}`;
  const githubKey = "github\0https://api.githubcopilot.com/mcp/";
  const { files, check, doctor } = await fixture([connector(), connector({ id: "figma", name: "Figma", url: "https://mcp.figma.com/mcp" })], {
    [v1Key]: state(V1),
    [v2Key]: state(V2),
    [githubKey]: state("https://api.githubcopilot.com/mcp/"),
  });
  const beforeFile = await readFile(files.file, "utf8");
  const beforeAuth = await readFile(files.authFile, "utf8");

  const report = await doctor();
  assert.equal(report.ok, false);
  const result = report.checks[0]!;
  assert.equal(result.status, "issue");
  assert.equal(result.summary, "1 connector still uses Atlassian MCP v1; 1 cached v1 OAuth state left behind");
  assert.deepEqual(result.items, [
    {
      id: "connector:atlassian",
      label: "Atlassian",
      status: "issue",
      detail: `uses Atlassian MCP v1 (${V1}); v2 is ${V2}`,
    },
    {
      id: `oauth:atlassian:${V1}`,
      label: "atlassian OAuth state",
      status: "issue",
      detail: `cached v1 credentials for ${V1}; v2 requires a fresh sign-in`,
    },
  ]);
  assert.match(result.notes[0]!, /separate OAuth resource/u);
  assert.match(formatDoctorReport(report), /✗ MCP connectors: 1 connector still uses Atlassian MCP v1; 1 cached v1 OAuth state left behind/u);
  assert.equal(await readFile(files.file, "utf8"), beforeFile, "inspect changes nothing");
  assert.equal(await readFile(files.authFile, "utf8"), beforeAuth, "inspect changes nothing");

  const fixed = await doctor(true);
  assert.equal(fixed.ok, true);
  const fixedResult = fixed.checks[0]!;
  assert.equal(fixedResult.status, "fixed");
  assert.equal(fixedResult.summary, "moved 1 connector to Atlassian MCP v2; removed 1 cached v1 OAuth state; sign in again on the Connectors page");
  assert.deepEqual(fixedResult.items.map((item) => [item.id, item.status]), [
    ["connector:atlassian", "fixed"],
    [`oauth:atlassian:${V1}`, "fixed"],
  ]);
  assert.match(fixedResult.notes[0]!, /sign in to Atlassian again/u);

  const saved = JSON.parse(await readFile(files.file, "utf8")) as { connectors: Record<string, unknown>[] };
  const atlassian = saved.connectors.find((item) => item.id === "atlassian")!;
  assert.equal(atlassian["url"], V2);
  assert.equal(atlassian["defaultEnabled"], false);
  assert.equal(atlassian["createdAt"], SEEDED);
  assert.notEqual(atlassian["updatedAt"], SEEDED);
  assert.equal(saved.connectors.find((item) => item.id === "figma")!["url"], "https://mcp.figma.com/mcp", "other connectors stay as they were");

  const auth = JSON.parse(await readFile(files.authFile, "utf8")) as { states: Record<string, unknown> };
  assert.deepEqual(Object.keys(auth.states).sort(), [v2Key, githubKey].sort(), "v1 state is removed and newer entries stay");

  const again = await doctor(true);
  assert.equal(again.ok, true);
  assert.deepEqual(again.checks[0], {
    id: "connectors",
    title: "MCP connectors",
    status: "ok",
    summary: "no connector needs the Atlassian update",
    items: [],
    notes: [],
  });
  assert.equal(check.fix !== undefined, true);
});

test("turns an untouched seeded Atlassian connector back off by default, and keeps an enabled one the operator chose", async () => {
  const { files, check, doctor } = await fixture([
    connector({ url: V2, defaultEnabled: true }),
    connector({ id: "work-atlassian", name: "Work Atlassian", url: V2, defaultEnabled: true, updatedAt: "2026-12-15T08:00:00.000Z" }),
  ]);
  const report = await doctor();
  assert.equal(report.checks[0]!.summary, "1 untouched seeded connector still has Atlassian on by default");
  assert.deepEqual(report.checks[0]!.items, [{
    id: "connector:atlassian",
    label: "Atlassian",
    status: "issue",
    detail: "is still HUI's untouched seeded connector on by default, which prompts for sign-in above every chat; Atlassian ships off by default",
  }]);
  assert.equal(JSON.parse(await readFile(files.file, "utf8")).connectors[0].defaultEnabled, true, "inspect changes nothing");

  const fixed = await doctor(true);
  assert.equal(fixed.ok, true);
  assert.equal(fixed.checks[0]!.summary, "turned 1 untouched seeded connector off by default");
  assert.deepEqual(fixed.checks[0]!.items, [{
    id: "connector:atlassian",
    label: "Atlassian",
    status: "fixed",
    detail: "turned off by default so new chats stop prompting for sign-in",
  }]);
  const saved = JSON.parse(await readFile(files.file, "utf8")) as { connectors: Record<string, unknown>[] };
  assert.deepEqual(saved.connectors.map((item) => [item.id, item.url, item.defaultEnabled]), [
    ["atlassian", V2, false],
    ["work-atlassian", V2, true],
  ]);
  assert.deepEqual(await check.inspect(), {
    id: "connectors",
    title: "MCP connectors",
    status: "ok",
    summary: "no connector needs the Atlassian update",
    items: [],
    notes: [],
  });
});

test("migrates a customized v1 connector without overruling its default toggle, and keeps ?tools=all", async () => {
  const { files, doctor } = await fixture([
    connector({ updatedAt: "2026-12-15T08:00:00.000Z", url: `${V1}?tools=all`, defaultEnabled: false }),
    connector({ id: "work-atlassian", name: "Work Atlassian", url: "https://mcp.atlassian.com/v1/mcp/authv2/", defaultEnabled: false }),
  ]);
  const report = await doctor();
  assert.equal(report.checks[0]!.summary, "2 connectors still use Atlassian MCP v1");
  assert.equal(report.checks[0]!.items[0]!.detail, `uses Atlassian MCP v1 (${V1}?tools=all); v2 is ${V2}`);

  const fixed = await doctor(true);
  assert.equal(fixed.ok, true);
  const saved = JSON.parse(await readFile(files.file, "utf8")) as { connectors: Record<string, unknown>[] };
  assert.deepEqual(saved.connectors.map((item) => [item.id, item.url, item.defaultEnabled]), [
    ["atlassian", `${V2}?tools=all`, false],
    ["work-atlassian", V2, false],
  ]);
  assert.equal(fixed.checks[0]!.summary, "moved 2 connectors to Atlassian MCP v2; sign in again on the Connectors page");
});

test("an unreadable connectors.json is reported as blocked and left untouched", async () => {
  const root = await mkdtemp(join(tmpdir(), "hui-doctor-connectors-"));
  dirs.push(root);
  const file = join(root, "connectors.json");
  await writeFile(file, "{");
  const check = createConnectorsCheck({ file, secretsFile: join(root, "connectors-secrets.json"), authFile: join(root, "connectors-auth.json") });
  const report = await runDoctor({
    installation: { installationRoot: root, packageRoot: root },
    checks: [check],
    fix: true,
    gatewayStatus: async () => { throw new Error("a blocked check must not ask for the gateway to stop"); },
  });
  const result = report.checks[0]!;
  assert.equal(result.status, "issue");
  assert.equal(result.summary, "connectors.json could not be read");
  assert.equal(result.items.length, 1);
  assert.deepEqual([result.items[0]!.id, result.items[0]!.status], ["connectors.json", "blocked"]);
  assert.equal(await readFile(file, "utf8"), "{");
});
