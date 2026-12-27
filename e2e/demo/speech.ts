/**
 * The demo recorder's speech server: one `pi-speech` process for a recording run, serving the recorder's narration,
 * its fake microphone utterance and the spoken answers' audio. The demo HUI runs its own local `pi-speech` from the
 * same cache (HUI_CACHE_DIR), so the recording exercises the real local-process path. It uses the model files in
 * HUI's cache (`~/.cache/hui/pi-speech/models`; `PI_SPEECH_MODELS` overrides) and the executable in its bin folder
 * (`PI_SPEECH_BIN` overrides). `pi-speech` is badlogic/pi-roam-voice's server (MIT).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

export type DemoSpeech = {
  readonly url: string;
  readonly token: string;
  /** HUI's cache directory holding `pi-speech/` (its accepted licence, executable and models), for a local demo HUI. */
  readonly huiCache: string;
  /** Synthesizes `text` to a WAV file. */
  speak(text: string, options?: { voice?: string; speed?: number; language?: string }): Promise<Buffer>;
  stop(): Promise<void>;
};

const cacheDir = process.env["XDG_CACHE_HOME"] || join(homedir(), ".cache");

async function speechBinary(): Promise<string> {
  const explicit = process.env["PI_SPEECH_BIN"];
  if (explicit) {
    await access(explicit);
    return explicit;
  }
  const folder = join(cacheDir, "hui", "pi-speech", "bin");
  const names = await readdir(folder).catch(() => []);
  const candidate = names.find((name) => name.startsWith("pi-speech-"));
  if (!candidate) {
    throw new Error(`No pi-speech executable found in ${folder}. Set PI_SPEECH_BIN, or accept the download once in HUI's Settings → Voice.`);
  }
  return join(folder, candidate);
}

export async function startDemoSpeech(): Promise<DemoSpeech> {
  const binary = await speechBinary();
  const models = process.env["PI_SPEECH_MODELS"] || join(cacheDir, "hui", "pi-speech", "models");
  await access(models).catch(() => {
    throw new Error(`No speech models in ${models}. Set PI_SPEECH_MODELS, or accept the download once in HUI's Settings → Voice.`);
  });
  const token = randomBytes(24).toString("hex");
  const child: ChildProcess = spawn(binary, ["serve", "--data", models], {
    env: { ...process.env, VOICE_TOKEN: token, HOST: "127.0.0.1", PORT: "0" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stdin = child.stdin!;
  const stderrStream = child.stderr!;
  const stdout = child.stdout!;
  stdin.on("error", () => {});
  let stderr = "";
  stderrStream.setEncoding("utf8");
  stderrStream.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-2_000); });
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`pi-speech did not start: ${stderr}`)), 30_000);
    const lines = createInterface({ input: stdout });
    lines.once("line", (line) => {
      try {
        const parsed = JSON.parse(line) as { listening?: unknown };
        if (typeof parsed.listening !== "number") throw new Error();
        clearTimeout(timer);
        resolve(parsed.listening);
      } catch {
        clearTimeout(timer);
        reject(new Error(`pi-speech said ${JSON.stringify(line.slice(0, 120))}`));
      }
    });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`pi-speech exited (${code ?? "signal"}): ${stderr}`)); });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
  });
  const url = `http://127.0.0.1:${port}`;
  const health = await fetch(`${url}/health`).then((response) => response.json(), () => undefined) as { ok?: boolean; server?: string } | undefined;
  if (!health?.ok || health.server !== "pi-speech") {
    child.kill("SIGKILL");
    throw new Error(`The speech server at ${url} did not answer /health.`);
  }
  return {
    url,
    token,
    huiCache: dirname(dirname(models)),
    async speak(text, options = {}) {
      const response = await fetch(`${url}/speak`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          text,
          ...(options.voice ? { voice: options.voice } : {}),
          ...(options.speed !== undefined ? { speed: options.speed } : {}),
          ...(options.language ? { language: options.language } : {}),
        }),
      });
      if (!response.ok) throw new Error(`pi-speech could not say "${text}": ${response.status} ${await response.text()}`);
      return Buffer.from(await response.arrayBuffer());
    },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      stdin.end();
      const timer = setTimeout(() => child.kill("SIGKILL"), 3_000);
      await ended;
      clearTimeout(timer);
    },
  };
}
