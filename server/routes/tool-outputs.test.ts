import assert from "node:assert/strict";
import { test } from "vitest";
import { createToolOutputRoutes, TOOL_OUTPUT_ROUTE } from "./tool-outputs.ts";

const HANDLE = "out_0123456789abcdef";
const text = "line one\nline two\n";

function get(path: string, headers: Record<string, string> = { "x-hui": "1" }, method = "GET") {
  const routes = createToolOutputRoutes({
    session: async (id) => id === "alpha" ? { piSessionFile: "durable:7" }
      : id === "remote" ? { piSessionFile: "durable:7", worker: "laptop" }
        : id === "legacy" ? { piSessionFile: "/tmp/session.jsonl" } : undefined,
    read: async (conversationId, handle) => conversationId === 7 && handle === HANDLE ? text : undefined,
  });
  return routes.handle({
    method, path, query: new URLSearchParams(), headers,
    json: async () => ({}), bytes: async () => Buffer.alloc(0), stream: () => (async function* () {})(), signal: new AbortController().signal,
  });
}

test("the tool-output route matches only one session's own handle path", () => {
  assert.ok(TOOL_OUTPUT_ROUTE.test(`/__hui/sessions/alpha/tool-outputs/${HANDLE}`));
  assert.equal(TOOL_OUTPUT_ROUTE.test("/__hui/sessions/alpha/tool-outputs/not-a-handle"), false);
  assert.equal(TOOL_OUTPUT_ROUTE.test(`/__hui/sessions/alpha/tool-outputs/${HANDLE}/extra`), false);
});

test("the tool-output route follows the same-origin rule of attachments and refuses everything else", async () => {
  const path = `/__hui/sessions/alpha/tool-outputs/${HANDLE}`;
  assert.equal((await get(path, {}))?.status, 403);
  assert.equal((await get(path, { "sec-fetch-site": "cross-site" }))?.status, 403);
  assert.equal((await get(path, {}))?.status, 403);
  assert.equal((await get(path, { "sec-fetch-site": "same-origin" }))?.status, 200);
  assert.equal((await get(path, { "x-hui": "1" }))?.status, 200);
  assert.equal((await get(path, { "x-hui": "1" }, "POST"))?.status, 405);
});

test("the tool-output route serves the stored text inline and resolves only its own session", async () => {
  const found = await get(`/__hui/sessions/alpha/tool-outputs/${HANDLE}`, { "sec-fetch-site": "same-origin" });
  assert.ok(found && "file" in found);
  assert.equal(found.status, 200);
  assert.equal(found.file.mimeType, "text/plain; charset=utf-8");
  assert.equal(found.file.data.toString("utf8"), text);
  assert.equal(found.file.headers["content-disposition"], `inline; filename*=UTF-8''tool-output-${HANDLE}.txt`);
  assert.equal(found.file.headers["cross-origin-resource-policy"], "same-origin");
  assert.match(found.file.headers["content-security-policy"] ?? "", /default-src 'none'; sandbox/u);
  assert.equal((await get(`/__hui/sessions/missing/tool-outputs/${HANDLE}`))?.status, 404);
  assert.equal((await get(`/__hui/sessions/remote/tool-outputs/${HANDLE}`))?.status, 409);
  assert.equal((await get(`/__hui/sessions/legacy/tool-outputs/${HANDLE}`))?.status, 404);
  assert.equal((await get(`/__hui/sessions/alpha/tool-outputs/out_ffffffffffffffff`))?.status, 404);
});
