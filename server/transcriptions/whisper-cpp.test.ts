import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, test, vi } from "vitest";
import { TranscriptionError, TranscriptionResult, TranscriptionStatus } from "../api/transcriptions.ts";
import type { DictationSettings } from "../api/settings.ts";
import type { RouteRequest } from "../http/route.ts";
import { createTranscriptionRoutes } from "../routes/transcriptions.ts";
import { expectSchema } from "../test-support/api-schema.ts";
import { MAX_TRANSCRIPT_CHARS, TranscriptionService, TranscriptionUnavailableError, type TranscriptionRuntime } from "./service.ts";
import {
  checkWhisperCppCommand, MAX_STDOUT_BYTES, parseCommand, runWhisperCpp, TranscriptionLocalError, UNSET_COMMAND,
} from "./whisper-cpp.ts";

let directory = "";
let script = "";
let command = "";

/** A stand-in for whisper-cli: its first argument says what it does, so one file covers every case. */
const FAKE = `
import { appendFileSync, writeFileSync } from "node:fs";
const [mode, file] = process.argv.slice(2);
const chunks = [];
process.stdin.on("data", (chunk) => chunks.push(chunk));
process.stdin.on("end", () => {
  const input = Buffer.concat(chunks);
  if (file) appendFileSync(file, "");
  if (mode === "echo") process.stdout.write("  heard " + input.toString("latin1") + " as " + process.env.HUI_AUDIO_MIME + "\\n");
  else if (mode === "bytes") { writeFileSync(file, input); process.stdout.write("ok"); }
  else if (mode === "long") process.stdout.write("a".repeat(20000));
  else if (mode === "fail") { process.stderr.write("SECRET-stderr /home/someone/model.bin"); process.exit(3); }
  else if (mode === "slow") setTimeout(() => process.stdout.write("slow answer"), 300);
  else if (mode === "flood" || mode === "hang") {
    writeFileSync(file, String(process.pid));
    if (mode === "flood") { const chunk = "x".repeat(65536); for (let i = 0; i < 16; i++) process.stdout.write(chunk); }
    setInterval(() => undefined, 1000);
  }
});
`;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "hui-whisper-cpp-"));
  script = join(directory, "fake-whisper.mjs");
  await writeFile(script, FAKE);
  command = `"${process.execPath}" "${script}"`;
});
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

function dictation(overrides: Partial<DictationSettings> = {}): DictationSettings {
  return { provider: "whisper-cpp", model: "", language: "", command, ...overrides };
}
const wav = { mimeType: "audio/wav", data: Buffer.from("RIFF0000WAVEfake") };
const noRuntime: TranscriptionRuntime = {
  getProviders: () => { throw new Error("whisper.cpp reads no provider"); },
  hasConfiguredAuth: () => false,
  getAuth: async () => undefined,
};
function service(settings: DictationSettings): TranscriptionService {
  return new TranscriptionService({ settings: async () => settings, runtime: async () => noRuntime, localProviderIds: async () => new Set() });
}
async function ready(command: string) {
  const checked = await checkWhisperCppCommand(command);
  assert.ok("command" in checked, "reason" in checked ? checked.reason : "");
  return checked.command;
}

test("a command is split into an argv the way a shell would read quotes, and never expanded", () => {
  assert.deepEqual(parseCommand(`whisper-cli -m "/models/my model.bin" -f - -nt`), ["whisper-cli", "-m", "/models/my model.bin", "-f", "-", "-nt"]);
  assert.deepEqual(parseCommand(`a 'b  c' d\\ e "f\\"g" ''`), ["a", "b  c", "d e", 'f"g', ""]);
  assert.deepEqual(parseCommand("  a \t b\n"), ["a", "b"]);
  assert.deepEqual(parseCommand("echo $HOME `id` ; rm"), ["echo", "$HOME", "`id`", ";", "rm"]);
  assert.deepEqual(parseCommand(`a "b`), { error: "The whisper.cpp command has a quote that is never closed." });
});

test("the recording is the program's stdin, byte for byte, and its stdout is the transcript", async () => {
  const bytes = Buffer.from([0, 255, 1, 254, 10, 13, 128]);
  const sink = join(directory, "stdin.bin");
  const answer = await runWhisperCpp({
    command: await ready(`${command} bytes "${sink}"`), audio: { mimeType: "audio/webm", data: bytes }, signal: new AbortController().signal,
  });
  assert.equal(answer.text, "ok");
  assert.ok((await readFile(sink)).equals(bytes));

  const echoed = await runWhisperCpp({ command: await ready(`${command} echo`), audio: wav, signal: new AbortController().signal });
  assert.equal(echoed.text, "heard RIFF0000WAVEfake as audio/wav", "stdout is trimmed, and the type reaches the program in HUI_AUDIO_MIME");
});

test("the service runs the command only for whisper-cpp, trims and cuts the text", async () => {
  const signal = new AbortController().signal;
  const echoed = await service(dictation({ command: `${command} echo` })).transcribe({ mimeType: "audio/wav", bytes: wav.data, signal });
  assert.equal(echoed.text, "heard RIFF0000WAVEfake as audio/wav");
  const long = await service(dictation({ command: `${command} long` })).transcribe({ mimeType: "audio/wav", bytes: wav.data, signal });
  assert.equal(long.text.length, MAX_TRANSCRIPT_CHARS);

  const status = await service(dictation({ command: `${command} echo` })).status();
  assert.equal(status.available, true);
  assert.equal(status.provider, "whisper-cpp");
  assert.equal(status.model, process.execPath.split("/").pop());
  assert.equal(status.reason, null);
});

test("a nonzero exit is a typed failure with the exit code and none of the program's stderr", async () => {
  const failure = await runWhisperCpp({ command: await ready(`${command} fail`), audio: wav, signal: new AbortController().signal }).catch((error: unknown) => error);
  assert.ok(failure instanceof TranscriptionLocalError);
  assert.match(failure.message, /exit code 3/u);
  assert.doesNotMatch(failure.message, /SECRET|someone|model\.bin/u);
  assert.doesNotMatch(failure.message, new RegExp(directory.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
});

test("a child that prints more than 256 KB is killed", async () => {
  const pidFile = join(directory, "flood.pid");
  const failure = await runWhisperCpp({ command: await ready(`${command} flood "${pidFile}"`), audio: wav, signal: new AbortController().signal }).catch((error: unknown) => error);
  assert.ok(failure instanceof TranscriptionLocalError);
  assert.match(failure.message, new RegExp(`more than ${MAX_STDOUT_BYTES / 1024} KB`, "u"));
  await killed(Number(await readFile(pidFile, "utf8")));
});

/** The process is gone once signalling it fails: polled, because the kill is the command's to deliver. */
async function killed(pid: number): Promise<void> {
  await vi.waitFor(() => {
    assert.throws(() => process.kill(pid, 0), /ESRCH/u);
  });
}

test("a hung child is killed when the request is aborted", async () => {
  const pidFile = join(directory, "hang.pid");
  const controller = new AbortController();
  const running = runWhisperCpp({ command: await ready(`${command} hang "${pidFile}"`), audio: wav, signal: controller.signal });
  const settled = running.catch((error: unknown) => error);
  const pid = await vi.waitFor(async () => {
    const held = Number(await readFile(pidFile, "utf8"));
    assert.ok(held > 0);
    return held;
  });
  controller.abort();
  const failure = await settled;
  assert.ok(failure instanceof TranscriptionLocalError);
  assert.match(failure.message, /cancelled/u);
  await killed(pid);
});

test("a child that outlives the deadline is killed with a message that says so", async () => {
  const pidFile = join(directory, "late.pid");
  const failure = await runWhisperCpp({
    command: await ready(`${command} hang "${pidFile}"`), audio: wav, signal: new AbortController().signal, timeoutMs: 200,
  }).catch((error: unknown) => error);
  assert.ok(failure instanceof TranscriptionLocalError);
  assert.match(failure.message, /did not answer in time/u);
  await killed(Number(await readFile(pidFile, "utf8")));
});

test("the event loop keeps ticking while a slow child runs", async () => {
  let done = false;
  let ticks = 0;
  const running = runWhisperCpp({ command: await ready(`${command} slow`), audio: wav, signal: new AbortController().signal }).finally(() => { done = true; });
  while (!done) {
    ticks++;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.equal((await running).text, "slow answer");
  assert.ok(ticks > 20, `the loop turned ${ticks} times while the child ran`);
});

test("a missing, unset or unusable command makes the status unavailable with a reason, starting nothing", async () => {
  const missing = await service(dictation({ command: `${join(directory, "no-such-whisper")} -f -` })).status();
  assert.equal(missing.available, false);
  assert.equal(missing.provider, "whisper-cpp");
  assert.match(missing.reason ?? "", /^The whisper\.cpp command could not be started: no-such-whisper/u);
  assert.doesNotMatch(missing.reason ?? "", new RegExp(directory.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"), "the reason names the program, not its path");

  const bare = await service(dictation({ command: "hui-no-such-whisper-binary" })).status();
  assert.equal(bare.available, false);
  assert.match(bare.reason ?? "", /hui-no-such-whisper-binary/u);

  const plain = join(directory, "not-executable");
  await writeFile(plain, "x");
  await chmod(plain, 0o644);
  assert.equal((await service(dictation({ command: plain })).status()).available, false);

  const unset = await service(dictation({ command: "  " })).status();
  assert.deepEqual([unset.available, unset.reason], [false, UNSET_COMMAND]);
  await assert.rejects(service(dictation({ command: "" })).transcribe({ mimeType: "audio/wav", bytes: wav.data, signal: new AbortController().signal }), TranscriptionUnavailableError);
});

test("auto never picks the local command, even when one is saved", async () => {
  const status = await service(dictation({ provider: "auto" })).status();
  assert.notEqual(status.provider, "whisper-cpp");
});

function post(): RouteRequest {
  return {
    method: "POST",
    path: "/__hui/transcriptions",
    query: new URLSearchParams(),
    headers: {},
    json: async () => ({ audio: { mimeType: "audio/wav", data: wav.data.toString("base64") } }),
    bytes: async () => Buffer.alloc(0),
    stream: async function* () {},
    signal: new AbortController().signal,
  };
}

test("the route answers 200, 502 with a fixed sentence, and 409 with the reason", async () => {
  const get = { ...post(), method: "GET" };
  const ok = createTranscriptionRoutes({ transcriptions: service(dictation({ command: `${command} echo` })) });
  const status = await ok.handle(get);
  expectSchema(TranscriptionStatus, status?.body);
  assert.equal((status?.body as TranscriptionStatus).provider, "whisper-cpp");
  const text = await ok.handle(post());
  assert.equal(text?.status, 200);
  expectSchema(TranscriptionResult, text?.body);

  const failing = createTranscriptionRoutes({ transcriptions: service(dictation({ command: `${command} fail` })) });
  const bad = await failing.handle(post());
  assert.equal(bad?.status, 502);
  expectSchema(TranscriptionError, bad?.body);
  assert.match((bad?.body as TranscriptionError).error, /exit code 3/u);
  assert.doesNotMatch(JSON.stringify(bad?.body), /SECRET|someone/u);

  const absent = createTranscriptionRoutes({ transcriptions: service(dictation({ command: join(directory, "nope") })) });
  const refused = await absent.handle(post());
  assert.equal(refused?.status, 409);
  expectSchema(TranscriptionError, refused?.body);
  assert.match((refused?.body as TranscriptionError).error, /could not be started: nope/u);
});
