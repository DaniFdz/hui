/** A real headless browser against a page that answers with an antibot challenge: what the call reports, and what a
 * later ordinary page in the same tab must no longer claim. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import type { BrowserSettings } from "../hui-settings.ts";
import { ANTIBOT_HEAD_BYTES } from "./antibot.ts";
import { resolveBrowserExecutable } from "./executable.ts";
import { ManagedBrowser } from "./manager.ts";

const detected = await resolveBrowserExecutable("");

const CHALLENGE_PAGE = `<!doctype html><html><head><title>Just a moment...</title></head>
<body><h1>Just a moment...</h1><p>Checking your browser before accessing the site.</p>
<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>`;

const ORDINARY_PAGE = `<!doctype html><html><head><title>Real page</title></head><body><h1>Real content</h1></body></html>`;

/** The head of this page is bigger than the probe's whole read budget; its only marker sits in the body. */
const NOISE = "body{color:#111}";
const HEAD_HEAVY_CHALLENGE_PAGE =
  `<!doctype html><html><head><title>example.com</title><style>${NOISE.repeat(6_000)}</style></head>` +
  `<body><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>`;

/** The boundary line a tool result wraps the page in, so a claim can be placed on the right side of it. */
const BOUNDARY = "--- HUI_PAGE_CONTENT nonce=";

let browser: ManagedBrowser | undefined;
let server: Server | undefined;
let directory: string | undefined;

afterAll(async () => {
  await browser?.stop();
  server?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("an antibot challenge is reported for the page that answered with it, and not for the page after it", {
  skip: !detected.executable,
  timeout: 90_000,
}, async () => {
  directory = await mkdtemp(join(tmpdir(), "hui-browser-antibot-"));
  server = createServer((request, response) => {
    if (request.url === "/challenge") {
      response.writeHead(403, { "content-type": "text/html", "cf-mitigated": "challenge" });
      response.end(CHALLENGE_PAGE);
      return;
    }
    if (request.url === "/head-heavy") {
      response.writeHead(403, { "content-type": "text/html", "cf-mitigated": "challenge" });
      response.end(HEAD_HEAVY_CHALLENGE_PAGE);
      return;
    }
    response.writeHead(request.url === "/page" ? 200 : 404, { "content-type": "text/html" });
    response.end(request.url === "/page" ? ORDINARY_PAGE : "missing");
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const settings: BrowserSettings = { enabled: true, headless: true, executablePath: "", mirrorState: false, allowedOrigins: [] };
  browser = new ManagedBrowser({ profileDir: join(directory, "profile"), readSettings: async () => settings });
  const call = (params: Record<string, unknown>) => browser!.tool("alpha", params, { cwd: directory! });

  const challenged = await call({ action: "open", url: `${origin}/challenge` });
  assert.match(challenged.text, /Blocked by antibot challenge \(cloudflare\)/u);
  assert.match(challenged.text, /hand off once/u);
  const boundaryAt = challenged.text.indexOf(BOUNDARY);
  assert.ok(boundaryAt > 0, `the result wraps its page in a boundary:\n${challenged.text}`);
  assert.ok(challenged.text.indexOf("Blocked by antibot") < boundaryAt, "the claim about the block is the tool's, not the page's");
  const challenge = challenged.details["antibot"] as { kind?: string; signal?: string } | undefined;
  assert.equal(challenge?.kind, "cloudflare");
  assert.equal(typeof challenge?.signal, "string");
  assert.ok((challenge?.signal ?? "").length > 0, "a challenge names the signal it was recognised by");
  const tabId = (challenged.details["tab"] as { id: string }).id;

  const ordinary = await call({ action: "open", url: `${origin}/page` });
  assert.doesNotMatch(ordinary.text, /Blocked by antibot/u);
  assert.equal(ordinary.details["antibot"], undefined);
  for (const key of ["action", "tab", "loaded", "truncated", "boundary"]) {
    assert.ok(key in ordinary.details, `an ordinary page's details still carry ${key}`);
  }

  // The stale-claim test: the same tab, no longer challenged, reports no challenge at all.
  const moved = await call({ action: "navigate", tabId, url: `${origin}/page` });
  assert.doesNotMatch(moved.text, /Blocked by antibot/u);
  assert.equal(moved.details["antibot"], undefined);
  assert.match(moved.text, /Real content/u);

  // A head bigger than the whole budget must not starve the body: the marker here is the body's only one.
  assert.ok(
    HEAD_HEAVY_CHALLENGE_PAGE.indexOf("</head>") > ANTIBOT_HEAD_BYTES,
    "the fixture's head really is bigger than the probe's read budget",
  );
  const heavy = await call({ action: "open", url: `${origin}/head-heavy` });
  assert.match(heavy.text, /Blocked by antibot challenge \(cloudflare\)/u);
  assert.equal((heavy.details["antibot"] as { kind?: string } | undefined)?.kind, "cloudflare");
});
