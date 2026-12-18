/**
 * Runs the blinded A/B/C ablation: for each condition and replicate it builds a fresh worktree of one base
 * commit, applies only that condition's instruction text, gives a real PI coding agent one task, and grades the
 * resulting diff and artefact with the repo's own checks, static checks and a blinded judge from another model
 * family.
 *
 * It never grades what the agent says it did. What the agent opened is recorded only for the leak audit.
 *
 *   node evals/instructions-ablation/run.ts --pilot
 *   node evals/instructions-ablation/run.ts --replicates 3 --concurrency 3
 */
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { parseArgs } from "node:util";
import { runPiUtilityPrompt } from "../../server/runtimes/pi.ts";
import { conditions, instructionFiles, readFrom, type Condition } from "./conditions.ts";
import { gradeTree, leakAudit, type Grade, type Leak } from "./grade.ts";
import { report } from "./report.ts";
import { TASKS, type Task } from "./tasks.ts";

const root = resolve(import.meta.dirname, "../..");
const exec = promisify(execFile);

const { values } = parseArgs({
  options: {
    base: { type: "string" },
    replicates: { type: "string", default: "3" },
    concurrency: { type: "string", default: "3" },
    conditions: { type: "string", default: "A,B,C" },
    tasks: { type: "string", default: "contract" },
    out: { type: "string" },
    pilot: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    model: { type: "string", default: "openai-codex/gpt-6-luna" },
    judge: { type: "string", default: "anthropic/claude-opus-5-5" },
    timeout: { type: "string", default: "900" },
    "agent-dir": { type: "string", default: process.env.PI_CODING_AGENT_DIR ?? "" },
    pi: { type: "string" },
  },
});

/** `pi` is installed by the login shell's profile, which a plain child process does not inherit. */
const piBinary =
  values.pi ??
  (await exec("bash", ["-lc", "command -v pi"], { cwd: root }).then((result) => result.stdout.trim()).catch(() => "pi"));

const base = values.base ?? (await exec("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim();
const replicates = values.pilot ? 1 : Number(values.replicates);
const concurrency = Number(values.concurrency);
const wanted = values.conditions.split(",").map((id) => id.trim()).filter(Boolean);
const taskIds = values.tasks.split(",").map((id) => id.trim()).filter(Boolean);
const outDir = values.out ?? join(tmpdir(), `hui-instructions-${base.slice(0, 7)}`);

const git = async (args: string[]) => (await exec("git", args, { cwd: root, maxBuffer: 64 * 1024 * 1024 })).stdout;

const source = readFrom(root, base, git);
const sets = (await conditions(source)).filter((condition) => wanted.includes(condition.id));
const tasks = TASKS.filter((task) => taskIds.includes(task.id));
const instructions = await instructionFiles(git, base);

/** The instruction files a condition keeps, which is what the leak audit compares against. */
const presentOf = (condition: Condition) => instructions.filter((path) => !condition.remove.includes(path));

type Replicate = {
  condition: string;
  task: string;
  index: number;
  grade?: Grade;
  leak?: Leak;
  diff?: string;
  error?: string;
  ms: number;
};

/** The agent runs as a child process with one argv entry per argument, so no shell can touch the prompt. */
function runAgent(args: string[], cwd: string, timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(piBinary, args, {
      cwd,
      // pi waits for a terminal on an inherited stdin pipe, so give it none.
      stdio: ["ignore", "pipe", "pipe"],
      env: values["agent-dir"] ? { ...process.env, PI_CODING_AGENT_DIR: values["agent-dir"] } : process.env,
    });
    let stdout = "";
    let stderr = "";
    // A transcript can echo whole files the agent read; keep only a bounded window so the run cannot exhaust memory.
    const LIMIT = 96 * 1024 * 1024;
    child.stdout.on("data", (chunk) => { if (stdout.length < LIMIT) stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { if (stderr.length < 64_000) stderr += String(chunk); });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code: code ?? 1, stdout, stderr });
    });
  });
}

async function apply(condition: Condition, dir: string): Promise<void> {
  // Every guide goes first, so a condition keeps only the ones it writes. A scoped guide left behind would mean the
  // conditions differ in more than the text under test.
  for (const path of instructions.filter((entry) => entry.endsWith("AGENTS.md"))) {
    await rm(join(dir, path), { force: true }).catch(() => {});
  }
  // Skills are text too: a condition without them must not leave them on disk for discovery to find.
  if (condition.flags.includes("--no-skills")) {
    for (const directory of [".agents/skills", "skills"]) await rm(join(dir, directory), { force: true, recursive: true }).catch(() => {});
  }
  for (const [path, body] of condition.write) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), body);
  }
}

/**
 * Commits whatever is in the tree. Applying a condition deletes guides and skills, and that setup is not the
 * agent's work: it becomes the baseline so the graded diff holds only what the agent did.
 */
async function commit(dir: string, message: string): Promise<void> {
  await exec("git", ["add", "-A"], { cwd: dir });
  await exec("git", ["-c", "user.email=eval@local", "-c", "user.name=eval", "commit", "--allow-empty", "-q", "-m", message], { cwd: dir });
}

async function one(condition: Condition, task: Task, index: number): Promise<Replicate> {
  const started = Date.now();
  const dir = await mkdtemp(join(tmpdir(), `hui-rep-${condition.id}-${index}-`));
  const worktree = join(dir, "tree");
  try {
    await exec("git", ["worktree", "add", "--detach", worktree, base], { cwd: root, maxBuffer: 16 * 1024 * 1024 });
    await symlink(join(root, "node_modules"), join(worktree, "node_modules"), "dir").catch(() => {});
    await apply(condition, worktree);
    await commit(worktree, "condition baseline");

    const [provider, model] = [values.model.split("/")[0]!, values.model.split("/").slice(1).join("/")];
    const args = ["-p", "--mode", "json", "--no-session", "--provider", provider, "--model", model, "--thinking", "off", ...condition.flags, task.prompt];

    if (values["dry-run"]) {
      const kept = new Set(condition.write.keys());
      const removed = instructions.filter((path) => !kept.has(path) && path.endsWith("AGENTS.md"));
      console.log(`[dry-run] ${condition.id}/${task.id}#${index}`);
      console.log(`  worktree ${worktree}`);
      console.log(`  wrote    ${[...condition.write.keys()].join(", ")}`);
      console.log(`  removed  ${removed.join(", ") || "(none)"}`);
      console.log(`  skills   ${condition.flags.includes("--no-skills") ? "deleted" : "kept"}`);
      console.log(`  argv     ${piBinary} ${args.slice(0, 8).join(" ")} <prompt:${task.prompt.length} bytes>`);
      return { condition: condition.id, task: task.id, index, ms: 0 };
    }

    // No shell: the prompt is one argv entry, so quoting cannot reach the model.
    const run = await runAgent(args, worktree, Number(values.timeout) * 1000);

    const transcript = run.stdout
      .split("\n").filter((line) => line.trim() !== "").map((line) => { try { return JSON.parse(line) as unknown; } catch { return undefined; } }).filter((item): item is unknown => item !== undefined);
    await writeFile(join(outDir, `transcript-${condition.id}-${task.id}-${index}.jsonl`), run.stdout);

    const failedRun = transcript.find((event) => {
      const message = (event as { message?: { role?: string; stopReason?: string; errorMessage?: string } }).message;
      return message?.role === "assistant" && message.stopReason === "error";
    }) as { message?: { errorMessage?: string } } | undefined;
    if (failedRun) throw new Error(`model call failed: ${failedRun.message?.errorMessage ?? "unknown"}`);
    if (transcript.length === 0) throw new Error(`pi produced no transcript (exit ${run.code}): ${run.stderr.slice(-300)}`);

    await commit(worktree, "agent work");
    const diff = (await exec("git", ["diff", "--no-color", "HEAD~1..HEAD"], { cwd: worktree, maxBuffer: 64 * 1024 * 1024 })).stdout;

    // Blind before anything else sees it: no path, no commit, no branch, no condition.
    const blinded = diff
      .replaceAll(worktree, "<tree>")
      .replace(new RegExp(base, "gu"), "<base>")
      .replace(/\/[^\s"]*hui-rep-[A-Za-z0-9-]*/gu, "<tree>")
      .replace(/^(?:index |diff --git a\/)\S+.*$/gmu, (line) => line.replace(/(?:[0-9a-f]{7,40})/gu, "<hash>"));

    const grade = await gradeTree(task, worktree, blinded, (prompt) =>
      runPiUtilityPrompt({ cwd: worktree, model: values.judge, prompt, timeoutMs: 180_000 }));

    return { condition: condition.id, task: task.id, index, grade, diff: blinded, leak: leakAudit(transcript, presentOf(condition), instructions), ms: Date.now() - started };
  } catch (error) {
    return { condition: condition.id, task: task.id, index, error: String((error as Error).message).slice(0, 500), ms: Date.now() - started };
  } finally {
    await exec("git", ["worktree", "remove", "--force", worktree], { cwd: root }).catch(() => {});
    await rm(dir, { force: true, recursive: true }).catch(() => {});
  }
}

const queue: { condition: Condition; task: Task; index: number }[] = [];
for (const condition of sets) for (const task of tasks) for (let index = 1; index <= replicates; index += 1) queue.push({ condition, task, index });

console.log(`${sets.length} conditions x ${tasks.length} tasks x ${replicates} replicates at ${base}`);
await mkdir(outDir, { recursive: true });

const results: Replicate[] = [];
const workers = Array.from({ length: Math.max(1, concurrency) }, async () => {
  for (;;) {
    const next = queue.shift();
    if (!next) return;
    const result = await one(next.condition, next.task, next.index);
    results.push(result);
    const label = `${result.condition}/${result.task}#${result.index}`;
    console.log(result.error ? `${label} FAILED ${result.error}` : `${label} ${result.grade?.total ?? "-"}/${result.grade?.max ?? "-"} (${Math.round(result.ms / 1000)}s)`);
  }
});
await Promise.all(workers);

if (!values["dry-run"]) {
  await writeFile(join(outDir, "results.json"), JSON.stringify({ base, model: values.model, judge: values.judge, results }, null, 2));
  const markdown = report({ base, model: values.model, judge: values.judge, results });
  await writeFile(join(outDir, "report.md"), markdown);
  console.log(`\n${markdown}\n\nwritten to ${outDir}`);
}

export type { Replicate };
