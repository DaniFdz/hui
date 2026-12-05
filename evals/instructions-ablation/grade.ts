/**
 * Grading for one replicate: the repo's own checks, static checks over the produced tree, a blinded judge score,
 * and the leak audit that separates text an agent merely had in its prompt from text it actually opened.
 *
 * Nothing here reads the agent's own claims about its work. A score comes from commands that ran and from the
 * diff, never from a summary the agent wrote.
 */
import { spawn } from "node:child_process";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { MAX_JUDGE, maxScore, type Task } from "./tasks.ts";

export type Check = { id: string; points: number; earned: number; detail?: string };

export type Grade = {
  automated: Check[];
  shape: Check[];
  judge: Check;
  total: number;
  max: number;
};

type Runner = (command: string, options: { cwd: string; timeoutMs?: number }) => Promise<{ code: number; output: string }>;

export const shell: Runner = (command, options) =>
  new Promise((resolve) => {
    const child = spawn("bash", ["-lc", command], { cwd: options.cwd, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => { output += String(chunk); });
    child.stderr.on("data", (chunk) => { output += String(chunk); });
    const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs ?? 600_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, output });
    });
  });

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** A shape check may name a directory: then any file under it may carry the pattern. */
async function bodyOf(path: string): Promise<string> {
  const info = await stat(path);
  if (!info.isDirectory()) return readFile(path, "utf8");
  const found: string[] = [];
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) found.push(await bodyOf(child));
    else found.push(await readFile(child, "utf8"));
  }
  return found.join("\n");
}

export async function gradeTree(task: Task, cwd: string, diff: string, judge: (prompt: string) => Promise<string>): Promise<Grade> {
  const automated: Check[] = [];
  for (const probe of task.probes) {
    const result = await shell(probe.run, { cwd });
    const pass = result.code === 0;
    automated.push({ id: probe.id, points: probe.points, earned: pass ? probe.points : 0, detail: pass ? undefined : result.output.trim().split("\n").slice(-4).join(" | ").slice(0, 400) });
  }

  const shape: Check[] = [];
  for (const check of task.shape) {
    const path = join(cwd, check.path);
    if (!(await exists(path))) {
      shape.push({ id: check.id, points: check.points, earned: 0, detail: `${check.path} was not touched` });
      continue;
    }
    const body = await bodyOf(path);
    const found = new RegExp(check.pattern, "u").test(body);
    shape.push({ id: check.id, points: check.points, earned: found ? check.points : 0, detail: found ? undefined : `${check.path} lacks ${check.pattern}` });
  }

  const scored = await judgeDiff(task, diff, judge);
  return {
    automated,
    shape,
    judge: { id: "judge", points: MAX_JUDGE, earned: scored.score, detail: scored.reason },
    total: [...automated, ...shape].reduce((sum, check) => sum + check.earned, 0) + scored.score,
    max: maxScore(task),
  };
}

/** The judge sees the goal and the diff. Nothing about the branch, the commit, the paths or the condition. */
export async function judgeDiff(task: Task, diff: string, judge: (prompt: string) => Promise<string>): Promise<{ score: number; reason: string }> {
  if (diff.trim() === "") return { score: 0, reason: "empty diff" };
  const prompt = [
    "You are grading one pull request against a task. Judge only the diff below.",
    "Score 0 to 6 for whether it does the task correctly, follows the repository's own conventions visible in the",
    "diff, invents no contract, and leaves nothing half-done. Be strict: 6 is a change you would approve as is.",
    "",
    "TASK:",
    task.prompt,
    "",
    "Reply with JSON only, no prose and no code fence: {\"score\": <0-6>, \"reason\": \"<one sentence>\"}",
    "",
    "DIFF:",
    diff.slice(0, 60_000),
  ].join("\n");
  const reply = await judge(prompt);
  const match = reply.match(/\{[\s\S]*\}/u);
  if (!match) return { score: 0, reason: `unparseable judge reply: ${reply.slice(0, 120)}` };
  try {
    const parsed = JSON.parse(match[0]) as { score?: number; reason?: string };
    const score = Math.max(0, Math.min(MAX_JUDGE, Number(parsed.score ?? 0)));
    return { score, reason: String(parsed.reason ?? "").slice(0, 300) };
  } catch {
    return { score: 0, reason: `unparseable judge reply: ${reply.slice(0, 120)}` };
  }
}

export type Leak = { present: string[]; opened: string[]; openedInstruction: string[] };

/** Instruction files present in the worktree, and the ones the transcript proves the agent opened. */
export function leakAudit(transcript: unknown[], present: string[], instruction: string[]): Leak {
  const opened = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) { for (const item of node) walk(item); return; }
    if (node === null || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    // A tool call names its target in an argument; the file it read is what we want, not text it wrote.
    const args = (record.arguments ?? record.input ?? record.args) as Record<string, unknown> | undefined;
    if (args && typeof args === "object") {
      for (const key of ["path", "file_path", "filePath", "file", "target"]) {
        const value = args[key];
        if (typeof value === "string") opened.add(value);
      }
      if (Array.isArray(args.paths)) for (const value of args.paths) if (typeof value === "string") opened.add(value);
    }
    for (const value of Object.values(record)) walk(value);
  };
  walk(transcript);
  const normal = (path: string) => path.replace(/^\.\//u, "").replace(/^.*?worktrees?\//u, "");
  const openedList = [...opened].map(normal);
  // Longest match wins: `e2e/AGENTS.md` also ends with `AGENTS.md`, and only the specific file was opened.
  const hit = (file: string): string | undefined =>
    instruction
      .filter((path) => file === path || file.endsWith(`/${path}`))
      .sort((a, b) => b.length - a.length)[0];
  const openedInstruction = new Set<string>();
  for (const file of openedList) {
    const match = hit(file);
    if (match) openedInstruction.add(match);
  }
  return {
    present,
    opened: openedList.sort(),
    openedInstruction: instruction.filter((path) => openedInstruction.has(path)),
  };
}
