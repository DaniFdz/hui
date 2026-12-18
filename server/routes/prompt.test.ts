import assert from "node:assert/strict";
import { homedir } from "node:os";
import { test } from "vitest";
import type { Settings } from "../hui-settings.ts";
import { DEFAULT_SETTINGS } from "../hui-settings.ts";
import type { RouteRequest } from "../http/route.ts";
import type { TranscriptEntry } from "../runtimes/types.ts";
import { PromptImproveRequest, PromptImproveResponse } from "../api/prompt.ts";
import { expectSchema } from "../test-support/api-schema.ts";
import { createPromptRoutes, routeSchemas } from "./prompt.ts";

const CALL = "/__hui/prompt/improve";

function request(path: string, method: string, body: unknown, signal?: AbortSignal): RouteRequest {
  return {
    method,
    path,
    query: new URLSearchParams(),
    headers: {},
    json: async () => body,
    bytes: async () => Buffer.alloc(0),
    stream: async function* () {},
    signal: signal ?? new AbortController().signal,
  };
}

function settingsWith(models: Partial<Settings["models"]>): Settings {
  return { ...DEFAULT_SETTINGS, models: { ...DEFAULT_SETTINGS.models, ...models } };
}

/** A gateway whose completion is the test's own: it records what it was asked and answers with `answer`. */
function gateway(options: { models?: Partial<Settings["models"]>; sessions?: Record<string, { cwd: string; transcript: readonly TranscriptEntry[] }>; answer?: string | (() => Promise<string>) } = {}) {
  const asked: { prompt: string; model: string; cwd: string; timeoutMs?: number; signal?: AbortSignal }[] = [];
  const run = async (input: { prompt: string; model: string; cwd: string; timeoutMs?: number; signal?: AbortSignal }) => {
    asked.push(input);
    const answer = options.answer ?? "A rewritten draft";
    return typeof answer === "string" ? answer : await answer();
  };
  const { handle } = createPromptRoutes({
    settings: async () => settingsWith(options.models ?? { utility: "fast/tiny" }),
    session: async (id) => options.sessions?.[id],
    run,
  });
  return { handle, asked };
}

test("the rewrite answers with the utility model's text", async () => {
  const pending = gateway({ answer: "Rewrite the composer button.\nKeep the draft's phrasing." });
  const result = await pending.handle(request(CALL, "POST", { prompt: "make the button better" }));
  assert.equal(result?.status, 200);
  expectSchema(PromptImproveResponse, result?.body);
  assert.deepEqual(result?.body, {
    prompt: "Rewrite the composer button.\nKeep the draft's phrasing.",
    model: "fast/tiny",
  });
  assert.equal(pending.asked.length, 1);
  assert.equal(pending.asked[0]?.model, "fast/tiny");
  assert.equal(pending.asked[0]?.timeoutMs, 30_000);
});

test("the utility model is asked to rewrite the draft, with the session's directory and context", async () => {
  const transcript: TranscriptEntry[] = [
    { kind: "message", role: "user", text: "Wire the rewrite button into the composer" },
    { kind: "message", role: "assistant", text: "The composer holds the draft in composer-controller.ts" },
  ];
  const pending = gateway({ sessions: { s1: { cwd: "/work/hui", transcript } } });
  const result = await pending.handle(request(CALL, "POST", { prompt: "add the /improve button", sessionId: "s1" }));
  assert.equal(result?.status, 200);
  const asked = pending.asked[0];
  assert.ok(asked);
  assert.match(asked.prompt, /Rewrite one prompt the operator is drafting/u);
  assert.match(asked.prompt, /not answering it/u);
  assert.match(asked.prompt, /Keep their intent, language, file paths, code, commands, identifiers and numbers exactly as written/u);
  assert.match(asked.prompt, /Add no requirement they did not ask for/u);
  assert.match(asked.prompt, /what evidence would prove it done/u);
  assert.match(asked.prompt, /Output only the prompt text, with no preamble, no explanation and no surrounding quotes or fence/u);
  assert.match(asked.prompt, /Working directory: \/work\/hui/u);
  assert.match(asked.prompt, /user: Wire the rewrite button into the composer/u);
  assert.match(asked.prompt, /assistant: The composer holds the draft in composer-controller\.ts/u);
  assert.match(asked.prompt, /DRAFT PROMPT\nadd the \/improve button$/u);
  assert.equal(asked.cwd, "/work/hui");
});

test("a long conversation sends only the bounded tail of its transcript", async () => {
  const early = "EARLY-DRAFT-CONTEXT ".repeat(1_000);
  const transcript: TranscriptEntry[] = [
    { kind: "message", role: "user", text: early },
    ...[...Array(40).keys()].map((index): TranscriptEntry => ({
      kind: "message", role: index % 2 === 0 ? "user" : "assistant", text: `turn ${index}: ${"y".repeat(400)}`,
    })),
  ];
  const pending = gateway({ sessions: { s1: { cwd: "/work/hui", transcript } } });
  const result = await pending.handle(request(CALL, "POST", { prompt: "keep going", sessionId: "s1" }));
  assert.equal(result?.status, 200);
  const { prompt } = pending.asked[0]!;
  assert.ok(!prompt.includes("EARLY-DRAFT-CONTEXT"), "the earliest context is dropped");
  assert.ok(prompt.includes("turn 39:"), "the tail is kept");
  assert.ok(prompt.length < 14_000, `the prompt stays bounded, got ${prompt.length}`);
});

test("an empty or whitespace-only draft is refused before any model call", async () => {
  const pending = gateway();
  for (const prompt of ["", "   ", "\n\t "]) {
    const result = await pending.handle(request(CALL, "POST", { prompt }));
    assert.equal(result?.status, 400, JSON.stringify(prompt));
  }
  for (const body of [{}, { prompt: 42 }, [], "draft"]) {
    assert.equal((await pending.handle(request(CALL, "POST", body)))?.status, 400, JSON.stringify(body));
  }
  assert.equal(pending.asked.length, 0, "no completion was asked for");
});

test("a rewrite without a utility model is refused in one sentence", async () => {
  const pending = gateway({ models: { utility: "", primary: "" } });
  const result = await pending.handle(request(CALL, "POST", { prompt: "do the thing" }));
  assert.equal(result?.status, 412);
  assert.equal((result?.body as { error: string }).error, "Choose a utility model in Settings → Models before rewriting a prompt.");
  assert.equal(pending.asked.length, 0);
});

test("an unset utility model falls back to the primary, as /btw does", async () => {
  const pending = gateway({ models: { utility: "", primary: "openai/strong" } });
  const result = await pending.handle(request(CALL, "POST", { prompt: "do the thing" }));
  assert.equal(result?.status, 200);
  assert.equal((result?.body as { model: string }).model, "openai/strong");
  assert.equal(pending.asked[0]?.model, "openai/strong");
});

test("a failing completion is a 502 with its message", async () => {
  const pending = gateway({ answer: async () => { throw new Error("The utility model timed out."); } });
  const result = await pending.handle(request(CALL, "POST", { prompt: "do the thing" }));
  assert.equal(result?.status, 502);
  assert.equal((result?.body as { error: string }).error, "The utility model timed out.");
});

test("a client that goes away ends the call without an answer", { timeout: 10_000 }, async () => {
  const gone = new AbortController();
  let began: () => void = () => {};
  const asking = new Promise<void>((resolve) => { began = resolve; });
  const pending = gateway({
    answer: () => new Promise<string>((_resolve, reject) => {
      began();
      gone.signal.addEventListener("abort", () => reject(new DOMException("The utility model call was cancelled.", "AbortError")), { once: true });
    }),
  });
  const rewriting = pending.handle(request(CALL, "POST", { prompt: "do the thing" }, gone.signal));
  await asking;
  gone.abort();
  const result = await rewriting;
  assert.equal(result?.status, 499);
  assert.notEqual(result?.status, 200);
});

test("a draft over 32,000 bytes is refused before any model call", async () => {
  const pending = gateway();
  const result = await pending.handle(request(CALL, "POST", { prompt: "x".repeat(32_001) }));
  assert.equal(result?.status, 400);
  assert.equal((result?.body as { error: string }).error, "A prompt over 32,000 bytes is too long to rewrite.");
  assert.equal(pending.asked.length, 0, "the limit lands before the utility model is asked anything");
  // The limit is bytes, not characters: 16,001 two-byte characters are over it, 16,000 are not.
  assert.equal((await pending.handle(request(CALL, "POST", { prompt: "é".repeat(16_001) })))?.status, 400);
  assert.equal((await pending.handle(request(CALL, "POST", { prompt: "é".repeat(16_000) })))?.status, 200);
  assert.equal(pending.asked.length, 1);
});

test("an unknown session is no context at all, never a refusal", async () => {
  const transcript: TranscriptEntry[] = [{ kind: "message", role: "user", text: "EARLIER-SESSION-MATERIAL" }];
  const pending = gateway({ sessions: { s1: { cwd: "/work/hui", transcript } } });
  const result = await pending.handle(request(CALL, "POST", { prompt: "add the /improve button", sessionId: "just-started" }));
  assert.equal(result?.status, 200, "a session that lags the registry still gets its draft rewritten");
  const asked = pending.asked[0];
  assert.ok(asked);
  const home = homedir();
  assert.equal(asked.cwd, home, "the call runs in the gateway's home directory, as a rewrite with no session does");
  assert.ok(asked.prompt.includes(`Working directory: ${home}`), "the draft's own directory is the gateway's home");
  assert.ok(!asked.prompt.includes("What this session has covered so far"), "no transcript goes with it");
  assert.ok(!asked.prompt.includes("EARLIER-SESSION-MATERIAL"), "and nothing of the session it may belong to");
  assert.match(asked.prompt, /DRAFT PROMPT\nadd the \/improve button$/u);
});

test("the route owns one path, one method and its session id's shape", async () => {
  const pending = gateway({ sessions: { s1: { cwd: "/work/hui", transcript: [] } } });
  assert.equal(await pending.handle(request("/__hui/prompt", "POST", { prompt: "hi" })), undefined);
  assert.equal((await pending.handle(request(CALL, "GET", { prompt: "hi" })))?.status, 405);
  assert.equal((await pending.handle(request(CALL, "POST", { prompt: "hi", sessionId: 7 })))?.status, 400);
  assert.equal(pending.asked.length, 0, "neither a stray path nor a bad id reaches the model");
});

test("the published contract is one POST on the rewrite path", () => {
  assert.deepEqual(routeSchemas.map(({ method, path }) => `${method} ${path}`), ["POST /__hui/prompt/improve"]);
  expectSchema(PromptImproveRequest, { prompt: "a draft" });
  expectSchema(PromptImproveRequest, { prompt: "a draft", sessionId: "s1" });
});
