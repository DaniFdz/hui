/**
 * Durable's prompt skills: PI's own directories, the paths a host keeps outside them (a worker's mirror of the
 * gateway's `~/.agents/skills`) and HUI's bundled ones, each skill listed once.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";

// PI finds a user-agents skills directory under HOME, and HUI's configuration directory is resolved at import time:
// never the operator's own.
const root = await mkdtemp(join(tmpdir(), "hui-durable-prompt-home-"));
process.env["HOME"] = root;
process.env["XDG_CONFIG_HOME"] = join(root, "config");
afterAll(() => rm(root, { recursive: true, force: true }));
const { DurablePrompt } = await import("./durable-prompt.ts");
const { normalizeSettings } = await import("../hui-settings.ts");
const { bundledSkills } = await import("../pi/bundled-skills.ts");
type DurablePrompt = import("./durable-prompt.ts").DurablePrompt;

const settings = normalizeSettings(undefined);
/** The gateway's home skills, as PI discovers them, and one outside every directory it reads. */
const homeSkills = join(root, ".agents", "skills");
const dir = await mkdtemp(join(tmpdir(), "hui-durable-prompt-"));
const agentDir = join(dir, "agent");
const cwd = join(dir, "workspace");
const mirrorSkills = join(dir, "mirror", "home", ".agents", "skills");
await mkdir(agentDir, { recursive: true });
await mkdir(cwd, { recursive: true });
afterAll(() => rm(dir, { recursive: true, force: true }));

async function skill(directory: string, name: string): Promise<void> {
  await mkdir(join(directory, name), { recursive: true });
  await writeFile(join(directory, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name}.\n---\n\n# ${name}\n`);
}

const names = async (prompt: DurablePrompt): Promise<string[]> =>
  (await prompt.loader(cwd)).getSkills().skills.map((entry) => entry.name);

test("a prompt with no host paths lists PI's own home skills and the agent directory's", async () => {
  await skill(homeSkills, "home-user-agents-skill");
  await skill(join(agentDir, "skills"), "agent-dir-skill");
  const prompt = new DurablePrompt(agentDir, async () => settings);
  const listed = await names(prompt);
  assert.ok(listed.includes("home-user-agents-skill"), "a skill under HOME/.agents/skills, as PI finds it");
  assert.ok(listed.includes("agent-dir-skill"), "a skill in the agent directory");
});

test("a host path lists a skill outside the directories PI discovers, read when a loader is built rather than when the prompt is made", async () => {
  await skill(mirrorSkills, "mirror-user-agents-skill");
  const plain = await names(new DurablePrompt(agentDir, async () => settings));
  assert.ok(!plain.includes("mirror-user-agents-skill"));
  const hosted = await names(new DurablePrompt(agentDir, async () => settings, () => [mirrorSkills]));
  assert.ok(hosted.includes("mirror-user-agents-skill"));

  // Read when a loader is built, not when the prompt is made: a worker's daemon outlives its first sync.
  let hostPaths: string[] = [];
  const lazy = new DurablePrompt(agentDir, async () => settings, () => hostPaths);
  assert.deepEqual([...(await names(lazy))].sort(), [...plain].sort());
  hostPaths = [mirrorSkills];
  assert.deepEqual([...(await names(lazy))].sort(), [...hosted].sort());
});

test("a skill under a host path keeps its name against HUI's bundled copy of it", async () => {
  const bundled = bundledSkills[0];
  const hostSkills = join(dir, "host-skills");
  const description = "The host's own copy, not HUI's.";
  await mkdir(join(hostSkills, bundled.name), { recursive: true });
  await writeFile(join(hostSkills, bundled.name, "SKILL.md"), `---\nname: ${bundled.name}\ndescription: ${description}\n---\n\n# ${bundled.name}\n`);
  const listedWith = async (paths: string[] = []) =>
    (await new DurablePrompt(agentDir, async () => settings, () => paths).loader(cwd)).getSkills().skills;
  // HUI's packaged copy, under the same name, is what a prompt with no host path lists.
  const packaged = (await listedWith()).find((skill) => skill.name === bundled.name)?.description;
  assert.ok(packaged && packaged !== description, "the fixture differs from HUI's own copy of that skill");
  // Host paths are listed before HUI's bundled ones, and PI keeps the first skill of a shared name.
  assert.equal((await listedWith([hostSkills])).find((skill) => skill.name === bundled.name)?.description, description);
});

test("a host path PI already discovers adds nothing, and a host with none is exactly today's list", async () => {
  const plain = new Set(await names(new DurablePrompt(agentDir, async () => settings)));
  const listed = await names(new DurablePrompt(agentDir, async () => settings, () => [homeSkills]));
  assert.deepEqual([...listed].sort(), [...plain].sort(), "the same directory home discovery supplies");
  assert.equal(listed.length, new Set(listed).size, "no skill is listed twice");

  const none = await names(new DurablePrompt(agentDir, async () => settings, () => []));
  assert.deepEqual([...none].sort(), [...plain].sort(), "a gateway-local loader carries what it carried before");
});

test("an Autonomous session loads the staff pack's own skills, and a supervised one carries no widget plan", async () => {
  const prompt = new DurablePrompt(agentDir, async () => settings);
  const tools = ["read", "write", "show_widget", "sessions_spawn"];
  const conversation = 7 as Parameters<typeof prompt.render>[2];

  // Off: the pack is not this session's method, so it is not loaded into it.
  prompt.autonomousModeFor = () => undefined;
  const off = await prompt.loader(cwd);
  assert.ok(!off.getSkills().skills.some((skill) => skill.name === "captain-mode"), "a session that is not Autonomous carries no captain-mode");

  prompt.autonomousModeFor = () => "autonomous";
  const on = await prompt.render(cwd, tools, conversation);
  assert.match(on, /## Autonomous mode\nAutonomous mode is on for this session\./u);
  assert.match(on, /state the plan in your reply before you implement it/u);
  assert.match(on, /Follow the bundled `captain-mode` skill in this session/u);
  assert.match(on, /you never create a session with `create_session` for a phase/u);
  assert.doesNotMatch(on, /submit_plan/u, "the plan tool is gone");
  // The pack's skills are what the loader lists, so its playbooks are one read away.
  const loader = await prompt.loader(cwd, [join(new URL("../../staff/skills/", import.meta.url).pathname)]);
  assert.ok(loader.getSkills().skills.some((skill) => skill.name === "captain-mode"));

  assert.match(on, /Execute the plan by delegating bounded steps to subagents/u);
  assert.match(on, /Never mark it ready for review, never merge it, never deploy/u);
  assert.match(on, /For non-PR work \(starting a repo, hillclimbing a configuration, running an investigation\)/u);
  // The panel the operator reads without the transcript: an Autonomous session keeps a status artifact of its plan.
  assert.match(on, /Nobody waits to approve it, so do not stop for an answer\. Keep a `status` markdown artifact of the goal, the plan and what is running now, upserted with `artifact` as the work moves, so the operator can follow this session from the Artifacts panel\./u);
});

test("the coordination section is composed for each request, so a compacted history still reads it", async () => {
  const prompt = new DurablePrompt(agentDir, async () => settings);
  const conversation = 9 as Parameters<typeof prompt.render>[2];
  prompt.coordinationFor = async () => "## Coordination\nGroup «hui», requirement revision r3.";
  const rendered = await prompt.render(cwd, ["read"], conversation);
  assert.match(rendered, /## Coordination\nGroup «hui», requirement revision r3\./u, "a chief and an executing session carry the group's live status");
  prompt.coordinationFor = async () => undefined;
  assert.doesNotMatch(await prompt.render(cwd, ["read"], conversation), /## Coordination/u, "and a session with none carries no empty heading");
});

test("the artifacts section is composed for each request, so a compacted history still reads it", async () => {
  const prompt = new DurablePrompt(agentDir, async () => settings);
  const conversation = 11 as Parameters<typeof prompt.render>[2];
  prompt.artifactsFor = async () => "## Artifacts\n- `status` (markdown, v2, updated just now): Status";
  const rendered = await prompt.render(cwd, ["read"], conversation);
  assert.match(rendered, /## Artifacts\n- `status` \(markdown, v2, updated just now\): Status/u, "a conversation with artifacts carries what its panel shows");
  prompt.artifactsFor = async () => undefined;
  assert.doesNotMatch(await prompt.render(cwd, ["read"], conversation), /## Artifacts/u, "and a conversation that published none carries no empty heading");
});
