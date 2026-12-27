/**
 * HUI's system prompt for Durable conversations, built by PI's own section
 * builder from PI's resource loader: SYSTEM.md / HUI's default preamble,
 * APPEND_SYSTEM, AGENTS.md context files, skills and the working directory,
 * plus HUI's presentation and active-tool sections. This loader runs with no
 * extensions; a session's PI extensions (`durable-extensions.ts`) add their
 * tools' snippets and may change the prompt of a run, as in PI. Skills load per
 * directory, and a bot's chat adds its own (`skills/` in its home folder,
 * `bots/skills.ts`); it lists only the ones the operator left on
 * (`bots/durable-access.ts`), so two chats in one directory can differ. A
 * session on Ultra adds OpenClaw's plan, delegate and verify section, and one in
 * Autonomous mode the section that makes it the lead of its own task: its plan
 * takes the form the change needs (a before/after widget, a diagram, a table or
 * prose) for the operator, or prose for a chief, then it drives the task to a
 * draft pull request. A group chief's chat works in its own bot folder rather than
 * in the project its group names, so that project's context file joins the
 * folder's own on every request (`projectContextFor`); a conversation with no bot
 * or no group carries exactly the files it carried before. A Chief of Staff
 * bot's chat carries its delegation rule on every request (`hui_chief`), because
 * the pack states it in a skill body no mechanism opens.
 */
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { DefaultResourceLoader, type BuildSystemPromptOptions, type Skill } from "@earendil-works/pi-coding-agent";
import { defineExtension, section, type ConversationId, type PromptInput } from "@earendil-works/pi-durable";
import type { Settings } from "../hui-settings.ts";
import { STAFF_PACK_ROOT } from "../staff/pack.ts";
import type { AutonomousMode } from "../api/sessions.ts";
import { enabledBundledSkillPaths, isBundledSkillPreference } from "../pi/bundled-skills.ts";
import { createPolicySettingsManager } from "./resource-policy.ts";
import { HUI_DEFAULT_PROMPT, routeGuidelines, type RouteLine } from "./hui-prompt.ts";
import { HUI_PRESENTATION_PROMPT } from "./hui-presentation.ts";
import { huiToolDefinitions } from "./hui-tools.ts";
import type { Contribution, RunPrompt } from "./durable-extensions.ts";

/** The pack's own skills (`staff/skills`): `chief-mode`, its playbooks, `delegate`, `verify`, `review`, `plan`,
 * `decision`, `principles` and `ship`. An Autonomous session loads them from here, so the method it follows is the one
 * the pack ships rather than a copy somebody installed in a bot's folder. */
const STAFF_SKILLS_DIR = join(STAFF_PACK_ROOT, "skills");

export type PromptSettings = Pick<Settings, "disabledSkills" | "browser" | "codemode" | "disabledPlugins" | "notifications" | "models">;

/** The skills of a bot's chat: the ones it has of a directory's, and its own `skills` section when it loads them with
 * `load_skill`. */
export type BotSkills = {
  skills(skills: readonly Skill[]): Skill[];
  section(skills: readonly Skill[], selectedTools: readonly string[]): string | undefined;
};

/** A context file as PI's prompt renders it: `<project_instructions path="…">`. */
export type ContextFile = { path: string; content: string };

/** What a conversation lends its prompt: a bot's chat lists only the skills the operator left on and adds its own
 * folder's, and a group's chief also carries its project's context file. */
export type PromptConversation = {
  bot?: BotSkills;
  /** A bot's own skill folders, loaded after its directory's. */
  skillDirs?: readonly string[];
  ultra?: boolean;
  /** The Autonomous mode the session runs in; absent while it is off. */
  autonomousMode?: Exclude<AutonomousMode, "off">;
  /** Whether a Chief of Staff supervises the session: its plan is then text, since a chief cannot see a widget. */
  supervisedByChief?: boolean;
  /** The context file of the conversation's project, appended to the ones its directory carries. */
  projectFile?: ContextFile;
};

/** PI's context file names, in its own order (its resource loader's `loadProjectContextFiles`): the first one a
 * directory holds is that directory's context. */
const CONTEXT_FILE_NAMES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

/** The context file of `dir`, the first of PI's names it holds, read on every call so a group whose directory or file
 * changes reaches the very next prompt; undefined when the directory holds none. */
export async function projectContextFile(dir: string): Promise<ContextFile | undefined> {
  for (const name of CONTEXT_FILE_NAMES) {
    const path = join(dir, name);
    const content = await readFile(path, "utf8").catch(() => undefined);
    // A directory named like a context file reads as unreadable, as PI treats it: the next name gets its chance.
    if (content !== undefined) return { path, content: content.replace(/^\uFEFF/u, "") };
  }
  return undefined;
}

/** The files a directory carries, then the project's: a path is listed once, even when a symlinked directory names the
 * same file, and a conversation without one gets exactly the files it already had. A path that does not resolve is
 * compared as given. */
async function withProjectContext(own: readonly ContextFile[], project: ContextFile | undefined): Promise<ContextFile[]> {
  const files = own.map((file) => ({ ...file }));
  if (!project || files.some(({ path }) => path === project.path)) return files;
  const canonical = (path: string) => realpath(path).catch(() => path);
  const [projectPath, ...ownPaths] = await Promise.all([canonical(project.path), ...files.map(({ path }) => canonical(path))]);
  if (!ownPaths.includes(projectPath!)) files.push(project);
  return files;
}

/** What a conversation's PI extensions add: their tools' snippets, and the prompt `before_agent_start` gave the run. */
export type PromptExtras = { readonly contributions: Record<string, Contribution>; readonly run?: RunPrompt };

const internal = async <T>(path: string): Promise<T> =>
  await import(new URL(path, import.meta.resolve("@earendil-works/pi-coding-agent")).href) as T;
const { buildSystemPromptSections } = await internal<{ buildSystemPromptSections(input: BuildSystemPromptOptions): Record<string, string> }>("./core/system-prompt.js");
const PI_TOOL_CONTRIBUTIONS: Record<string, Contribution> = {
  read: (await internal<{ readToolSystemPromptContribution: Contribution }>("./core/tools/read.js")).readToolSystemPromptContribution,
  bash: (await internal<{ bashToolSystemPromptContribution: Contribution }>("./core/tools/bash.js")).bashToolSystemPromptContribution,
  edit: (await internal<{ editToolSystemPromptContribution: Contribution }>("./core/tools/edit.js")).editToolSystemPromptContribution,
  write: (await internal<{ writeToolSystemPromptContribution: Contribution }>("./core/tools/write.js")).writeToolSystemPromptContribution,
};
const HUI_TOOL_CONTRIBUTIONS: Record<string, Contribution> = {
  ...Object.fromEntries(huiToolDefinitions().map((tool) => [
    tool.name, { snippet: tool.promptSnippet ?? "", guidelines: tool.promptGuidelines ?? [] },
  ])),
};

/** PI's section order, then HUI's; the builder tags every section but the preamble. Sections an extension adds in
 * `before_agent_start` follow PI's, already tagged, in `extension_sections`. */
const SECTION_KEYS = [
  "preamble", "tools", "rules", "docs", "addendum", "project_context", "skills", "cwd", "extension_sections",
  "mcp_servers", "hui_presentation", "hui_tools", "hui_tool_guidelines", "hui_chief", "hui_factory_leader", "hui_goal", "hui_artifacts", "hui_coordination", "hui_extensions", "hui_ultra", "hui_voice",
  "hui_autonomous",
] as const;
const KNOWN_SECTIONS = new Set<string>(SECTION_KEYS);

/** Same text as the PI worker's `huiPromptExtension`. */
export function huiToolSections(
  selectedTools: readonly string[],
  contributions: Record<string, Contribution>,
  routes: readonly RouteLine[] = [],
): Record<string, string> {
  const activeTools = selectedTools.map((name) => {
    const snippet = contributions[name]?.snippet;
    return `- ${name}${snippet ? `: ${snippet}` : ""}`;
  }).join("\n");
  const guidelines = [...new Set(selectedTools.flatMap((name) => contributions[name]?.guidelines ?? []))]
    .map((line) => `- ${line}`).join("\n");
  const guidance = [guidelines, routeGuidelines(selectedTools.includes("sessions_spawn") ? routes : [])].filter(Boolean).join("\n\n");
  return {
    hui_presentation: HUI_PRESENTATION_PROMPT,
    hui_tools: activeTools
      ? `Active callable tools for this turn (PI provides their full schemas separately):\n${activeTools}`
      : "No callable tools are active for this turn.",
    ...(guidance ? { hui_tool_guidelines: guidance } : {}),
  };
}

/**
 * What a Chief of Staff's chat needs on every request, because its pack's routing rule sits in a skill body no
 * mechanism opens: a child only for fast iteration, a real task as its own session and PR lead, and no code written in
 * this chat that a worker or a session can write (`staff/skills/chief-mode/SKILL.md` §3 "Choose what runs where").
 */
export function chiefSection(): string {
  return [
    "## Delegate by default",
    "You are a Chief of Staff. This chat leads: quick work goes to a child, every real task to a session of its own, and you write no code a worker or a session can write.",
    "- Fast iteration is a child: a read-only probe, one command, one small independent check, one reply. Spawn it with `sessions_spawn`. Name the one reply it returns before you spawn; if you cannot, it is not a child. A child never owns a branch or a pull request.",
    "- Everything else is a session: anything with more than one step, any change that writes code, a long build, test or e2e run, or anything that owns a branch or a pull request. Write the brief, then create it with `create_session`: it is the lead for one PR and HUI hands it the phase protocol. Never create another session for a phase.",
    "- Read what comes back: the diff, the test output, the rendered screen. Never a summary in place of it.",
  ].join("\n");
}

/** OpenClaw's Ultra guidance (`ultra-orchestration.ts`): delegation only where the request offers `sessions_spawn`. */
export function ultraSection(delegates: boolean): string {
  return [
    delegates ? "## Proactive Sub-Agent Orchestration" : "## Ultra Execution",
    "Ultra active for this session. Plan the work, carry it through, and verify the result before replying.",
    "Decide what you can: make easy or reversible choices yourself and list them in your reply. When a choice needs facts, find them instead of asking. Ask only before actions that are hard to undo or reach other people, or when the operator's instructions say to ask.",
    ...delegates ? [
      "Use `sessions_spawn` when independent work improves speed or quality.",
      "- Parallelize independent investigation, implementation and verification.",
      "- Keep simple or tightly coupled work local.",
      "- Give each subagent a bounded objective; synthesize the results before replying.",
    ] : [],
  ].join("\n");
}

/**
 * Autonomous mode: the session plans, then drives the task to a verified outcome (a draft pull request when the task
 * changes a repository, or the requested deliverable when it does not), and stops again only on a blocker or on its
 * report. It states its plan in its reply as it starts: nothing waits for an approval.
 *
 * Its supervisor is the Chief of Staff that started it, or the operator otherwise. The plan takes the form that helps
 * its supervisor judge the change, and only uses a visual when one explains the change better than prose; a chief reads
 * text and cannot see a widget, so such a session writes the plan in its reply (`server/sessions/lead.ts`). The pack's
 * `chief-mode` skill says how to drive the work, and this session runs it in its own checkout with its own subagents:
 * it never creates another session for a phase.
 */
export function autonomousSection(
  delegates: boolean,
  supervisedByChief = false,
): string {
  const report = "your last reply is your report: the goal and whether it was met, what landed (the pull request and commit, or the artifact/result produced), each check with its result, what remains and the proof gaps";
  const planParts = "the goal, what changes, what stays, the evidence that will prove it, the risks, and where you will stop";
  const shape = supervisedByChief
    ? `Write it for the chief who supervises you, following the \`technical-writing\` skill: short declarative sentences, one thought per sentence, no filler, no formatting tells, no wall of text. A chief reads text and cannot see a widget, so the plan is text; a \`mermaid\` diagram or a table stays readable to them. Give ${planParts}.`
    : `Give the plan the form that helps its supervisor judge the change, in prose that follows the \`technical-writing\` skill: short declarative sentences, one thought per sentence, no filler, no formatting tells, no wall of text. A change to a screen, a control or a layout gets a before/after card with \`show_widget\`, following the \`visualize\` skill: the current screen and the planned one, drawn small side by side. A change to how parts fit, flow or move between states gets a \`mermaid\` diagram. A comparison or a set of numbers gets a table or a chart. When none of those explains the change better than words, a short text plan is the right plan: do not force a picture. Whatever the form, the plan gives ${planParts}, and keeps in prose only what the picture cannot show.`;
  const plan = `1. Plan, then go. Investigate enough to plan, then state the plan in your reply before you implement it: the title, the summary and the plan itself. ${shape} Nobody waits to approve it, so do not stop for an answer. Keep a \`status\` markdown artifact of the goal, the plan and what is running now, upserted with \`artifact\` as the work moves, so the operator can follow this session from the Artifacts panel.`;
  const after = "2. Execute the plan you stated, then run the checks or measurements that prove it.";
  return [
    "## Autonomous mode",
    "Autonomous mode is on for this session. You drive the user's task end to end to a verified outcome: a draft pull request when the task changes a repository, or the requested deliverable (a new repo, a benchmark/hillclimb result, an investigation, a setup) when it does not. Decide every technical matter yourself: scope, design, tests, retries, model routes and review findings.",
    "You report to whoever supervises you: the Chief of Staff that started this session, or otherwise the operator. A message from the operator always comes first. Where another part of this prompt says otherwise (Ultra, a lead's phases, an active goal), these steps win.",
    "Follow the bundled \`chief-mode\` skill in this session. Its playbooks are already loaded beside it, so read the one your task matches before you start. It leads this session's own workspace with its own subagents; you never create a session with \`create_session\` for a phase.",
    plan,
    ...delegates ? [
      "3. Execute the plan by delegating bounded steps to subagents, one task each, and do not do their work yourself: an `explorer` or `planner` for the investigation, one `worker` per unit of work, a fresh `verifier` for the deciding checks, a `reviewer` when code changed, and a fresh worker for each fix round. While subagents work, end your turn: their results wake you.",
      "4. One workspace, one owner. Every subagent works in this session's own directory, so spawn them without `worktree: true`: any branch, worktree, files or pull request belong to this session, and a fix round sees what the change before it did. If this session works directly in the operator's checkout, say so before committing to its branch.",
    ] : [
      after,
      "3. Review the whole result against the plan: the intent, the logic and the failure paths. Fix what you find and check again.",
    ],
    "5. Verify before you call it done: the deciding checks or measurements have run, and you have compared the result with the plan you stated.",
    "6. Deliver the outcome. When the task changes a repository, open the pull request as a draft and keep it moving until its checks pass and no review comment is open. Never mark it ready for review, never merge it, never deploy: the operator decides both. For non-PR work (starting a repo, hillclimbing a configuration, running an investigation), deliver and verify the requested artifact or report.",
    `7. Stop twice, and only twice. A blocker only your supervisor can clear, as one question at the end of your reply, never a question card and never the operator directly when a Chief of Staff started this session. And the report, when the task is verified and ready for review: then ${report}.`,
  ].join("\n");
}

export class DurablePrompt {
  readonly #agentDir: string;
  readonly #readSettings: () => Promise<PromptSettings>;
  /** Skill directories this host keeps outside the agent dir and the home PI discovers, read once per loader. */
  readonly #hostSkillPaths: () => readonly string[];
  /** Context files and skills load once per directory (and a bot's own skill folders), like a PI session. */
  #loaders = new Map<string, Promise<DefaultResourceLoader>>();
  #built = new WeakMap<PromptInput, Promise<Record<string, string>>>();
  /** The prompt of each conversation's latest request, as PI's `ctx.getSystemPrompt()` reports it. */
  #last = new Map<ConversationId, string>();
  /** A conversation's extension additions; the Durable host answers for live sessions. */
  extras: (conversationId: ConversationId) => PromptExtras | undefined = () => undefined;
  /** The skills of a bot's chat; undefined for every other conversation, which lists every skill of its directory. The
   * Durable host answers. */
  botSkillsFor: (conversationId: ConversationId) => Promise<BotSkills | undefined> = async () => undefined;
  /** What the bots' tools add to HUI's active-tool section; the Durable host sets it with its bots. */
  botContributions: Readonly<Record<string, Contribution>> = {};
  /** A bot's own skill folders, which only its chat loads; none for every other conversation. The Durable host answers. */
  skillDirsFor: (conversationId: ConversationId) => Promise<readonly string[]> = async () => [];
  /** The context file of the conversation's project, which a group chief's chat carries beside its own folder's. Read
   * on every request, never cached: a group whose directory changes reaches the next prompt. The Durable host answers. */
  projectContextFor: (conversationId: ConversationId) => Promise<ContextFile | undefined> = async () => undefined;
  /** Whether the conversation's session is on Ultra. The Durable host answers. */
  ultraFor: (conversationId: ConversationId) => boolean = () => false;
  /** The Autonomous mode the conversation's session runs in, or undefined while it is off. The Durable host answers. */
  autonomousModeFor: (conversationId: ConversationId) => Exclude<AutonomousMode, "off"> | undefined = () => undefined;
  /** The `## Coordination` section of a chief's chat or an Autonomous session: what its group is doing, what still
   * needs the operator, and which revisions are in flight. Read on every request, never cached, so a compacted
   * conversation still knows what its group is doing. The Durable host answers. */
  coordinationFor: (conversationId: ConversationId) => Promise<string | undefined> = async () => undefined;
  /** The active goal of the conversation's session, as its own prompt section. The Durable host answers. */
  goalFor: (conversationId: ConversationId) => Promise<string | undefined> = async () => undefined;
  /** The spoken-answer section while voice mode is on for the conversation's session. The Durable host answers. */
  voiceFor: (conversationId: ConversationId) => Promise<string | undefined> = async () => undefined;
  /** The `## Artifacts` section of a conversation that has published artifacts: what its panel shows the operator and
   * how fresh each one stands. Read on every request, never cached, so a compacted conversation still knows what it
   * published. The Durable host answers. */
  artifactsFor: (conversationId: ConversationId) => Promise<string | undefined> = async () => undefined;
  /** The enabled MCP connectors section for this conversation. The Durable host answers. */
  mcpServersFor: (conversationId: ConversationId) => Promise<string | undefined> = async () => undefined;
  /** The PR-lead section of a session a chief created, if it is one. The Durable host answers. */
  leadFor: (conversationId: ConversationId) => Promise<string | undefined> = async () => undefined;
  /** The Lane Leader section of a session that leads a Software Factory lane. The Durable host answers. */
  factoryLeaderFor: (conversationId: ConversationId) => Promise<string | undefined> = async () => undefined;
  /** Whether the conversation is a Chief of Staff bot's chat, which carries `chiefSection`. The Durable host answers. */
  chiefFor: (conversationId: ConversationId) => Promise<boolean> = async () => false;
  /** Gateway extensions' static prompt text for every Durable conversation, capped when they load. */
  gatewayPrompt: () => Promise<string | undefined> = async () => undefined;
  readonly extension;

  constructor(agentDir: string, readSettings: () => Promise<PromptSettings>, hostSkillPaths: () => readonly string[] = () => []) {
    this.#agentDir = agentDir;
    this.#readSettings = readSettings;
    this.#hostSkillPaths = hostSkillPaths;
    this.extension = defineExtension({
      name: "hui-prompt",
      sections: SECTION_KEYS.map((key) => section(key, async (input) => (await this.#build(input))[key], { tag: false })),
    });
  }

  /** PI resources for one working directory, honoring HUI's skill controls; `skillDirs` adds a bot's own skills, after
   * the host's own paths and before HUI's bundled ones (a skill of an earlier path wins a shared name, as PI's own
   * skills win over HUI's bundled ones). */
  loader(cwd: string, skillDirs: readonly string[] = []): Promise<DefaultResourceLoader> {
    const dirs = [...this.#hostSkillPaths(), ...skillDirs];
    const key = [cwd, ...dirs].join("\0");
    let loading = this.#loaders.get(key);
    if (!loading) {
      loading = this.#load(cwd, dirs);
      loading.catch(() => this.#loaders.delete(key));
      this.#loaders.set(key, loading);
    }
    return loading;
  }

  async #load(cwd: string, skillDirs: readonly string[]): Promise<DefaultResourceLoader> {
    const settings = await this.#readSettings();
    const disabled = settings.disabledSkills;
    // Bundled opt-out controls only the fallback; other skills are filtered by path.
    const disabledPaths = new Set(disabled.filter((entry) => !isBundledSkillPreference(entry)).map((entry) => entry.path));
    const loader = new DefaultResourceLoader({
      cwd, agentDir: this.#agentDir,
      // A disabled package contributes no skills or prompts either, as for the PI worker.
      settingsManager: createPolicySettingsManager({ cwd, agentDir: this.#agentDir, disabledIds: new Set(settings.disabledPlugins.map((plugin) => plugin.id)) }),
      additionalSkillPaths: [...skillDirs, ...enabledBundledSkillPaths(disabled)],
      noExtensions: true, noThemes: true,
      systemPromptOverride: (base) => base ?? HUI_DEFAULT_PROMPT,
      skillsOverride: (base) => ({ ...base, skills: base.skills.filter((skill) => !disabledPaths.has(skill.filePath)) }),
    });
    await loader.reload();
    return loader;
  }

  /** Re-read context files, skills and prompt templates for later requests. */
  reload(cwd?: string): void {
    if (!cwd) this.#loaders.clear();
    else for (const key of [...this.#loaders.keys()]) if (key === cwd || key.startsWith(`${cwd}\0`)) this.#loaders.delete(key);
  }

  #build(input: PromptInput): Promise<Record<string, string>> {
    let built = this.#built.get(input);
    if (!built) {
      built = this.#sections(input);
      this.#built.set(input, built);
    }
    return built;
  }

  /** The prompt a request with these tools would carry, for inspection. */
  async render(cwd: string, selectedTools: readonly string[], conversationId?: ConversationId): Promise<string> {
    return joined(await this.#sectionsFor(cwd, [...selectedTools], conversationId));
  }

  /** The prompt the conversation's latest request carried; empty before its first. */
  lastPrompt(conversationId: ConversationId): string {
    return this.#last.get(conversationId) ?? "";
  }

  async #sections(input: PromptInput): Promise<Record<string, string>> {
    const sections = await this.#sectionsFor(input.env?.cwd ?? input.agent.cwd ?? this.#agentDir, input.agent.tools.map((tool) => tool.name), input.conversationId);
    this.#last.set(input.conversationId, joined(sections));
    return sections;
  }

  /** PI's builder input for a request offering these tools. A bot's chat (`conversation.bot`) lists only the skills the
   * operator left on: in PI's own section while it has read or bash, otherwise in one of HUI's that loads them with
   * `load_skill`, which such a chat is offered. A conversation whose group names a project carries that project's
   * context file after the ones its directory holds. */
  async options(cwd: string, selectedTools: readonly string[], extra: Record<string, Contribution> = {}, conversation: PromptConversation = {}): Promise<BuildSystemPromptOptions> {
    const loader = await this.loader(cwd, conversation.skillDirs ?? []);
    const bot = conversation.bot;
    const skills = bot ? bot.skills(loader.getSkills().skills) : loader.getSkills().skills;
    const own = bot?.section(skills, selectedTools);
    const contributions = { ...PI_TOOL_CONTRIBUTIONS, ...extra, ...this.botContributions, ...HUI_TOOL_CONTRIBUTIONS };
    const toolSnippets: Record<string, string> = {};
    const toolGuidelines: Record<string, string[]> = {};
    for (const name of selectedTools) {
      const contribution = contributions[name];
      if (!contribution) continue;
      if (contribution.snippet) toolSnippets[name] = contribution.snippet;
      toolGuidelines[name] = [...contribution.guidelines];
    }
    const custom = loader.getSystemPrompt();
    const append = loader.getAppendSystemPrompt().join("\n\n");
    return {
      ...(custom ? { customPrompt: custom } : {}),
      selectedTools: [...selectedTools], toolSnippets, toolGuidelines,
      ...(append ? { appendSystemPrompt: append } : {}),
      sections: {
        ...huiToolSections(selectedTools, contributions, (await this.#readSettings()).models.routes), ...(own ? { skills: own } : {}),
        ...(conversation.ultra ? { hui_ultra: ultraSection(selectedTools.includes("sessions_spawn")) } : {}),
        ...(conversation.autonomousMode
          ? { hui_autonomous: autonomousSection(selectedTools.includes("sessions_spawn"), conversation.supervisedByChief === true) }
          : {}),
      },
      cwd,
      contextFiles: await withProjectContext(loader.getAgentsFiles().agentsFiles, conversation.projectFile),
      skills: own ? [] : skills,
    };
  }

  async #sectionsFor(cwd: string, selectedTools: string[], conversationId?: ConversationId): Promise<Record<string, string>> {
    const extras = conversationId === undefined ? undefined : this.extras(conversationId);
    const run = extras?.run;
    // A prompt an extension forced replaces the whole prompt for its run, as in PI.
    if (run?.forced !== undefined) return { preamble: run.forced };
    const bot = conversationId === undefined ? undefined : await this.botSkillsFor(conversationId);
    const skillDirs = conversationId === undefined ? [] : await this.skillDirsFor(conversationId);
    const ultra = conversationId !== undefined && this.ultraFor(conversationId);
    const autonomousMode = conversationId === undefined ? undefined : this.autonomousModeFor(conversationId);
    const lead = conversationId === undefined ? undefined : await this.leadFor(conversationId);
    const chief = conversationId === undefined ? false : await this.chiefFor(conversationId);
    const factoryLeader = conversationId === undefined ? undefined : await this.factoryLeaderFor(conversationId);
    const projectFile = conversationId === undefined ? undefined : await this.projectContextFor(conversationId);
    const base = await this.options(cwd, selectedTools, extras?.contributions, {
      ...(bot ? { bot } : {}),
      skillDirs: autonomousMode ? [...skillDirs, STAFF_SKILLS_DIR] : skillDirs,
      ultra,
      ...(autonomousMode ? { autonomousMode } : {}),
      supervisedByChief: lead !== undefined,
      ...(projectFile ? { projectFile } : {}),
    });
    const goal = conversationId === undefined ? undefined : await this.goalFor(conversationId);
    if (goal) base.sections = { ...base.sections, hui_goal: goal };
    const voice = conversationId === undefined ? undefined : await this.voiceFor(conversationId);
    if (voice) base.sections = { ...base.sections, hui_voice: voice };
    const artifacts = conversationId === undefined ? undefined : await this.artifactsFor(conversationId);
    if (artifacts) base.sections = { ...base.sections, hui_artifacts: artifacts };
    const mcpServers = conversationId === undefined ? undefined : await this.mcpServersFor(conversationId);
    if (mcpServers) base.sections = { ...base.sections, mcp_servers: mcpServers };
    const coordination = conversationId === undefined ? undefined : await this.coordinationFor(conversationId);
    if (coordination) base.sections = { ...base.sections, hui_coordination: coordination };
    if (lead) base.sections = { ...base.sections, hui_lead: lead };
    if (chief) base.sections = { ...base.sections, hui_chief: chiefSection() };
    if (factoryLeader) base.sections = { ...base.sections, hui_factory_leader: factoryLeader };
    const gateway = await this.gatewayPrompt();
    if (gateway) base.sections = { ...base.sections, hui_extensions: gateway };
    const sections = buildSystemPromptSections(run?.options ? {
      ...run.options,
      // The run keeps the sections its extensions edited; the tool loadout stays the request's own, and so do a bot's
      // skills.
      selectedTools: base.selectedTools!,
      toolSnippets: { ...base.toolSnippets, ...run.options.toolSnippets },
      toolGuidelines: { ...base.toolGuidelines, ...run.options.toolGuidelines },
      sections: { ...run.options.sections, ...base.sections },
      ...(bot ? { skills: base.skills ?? [] } : {}),
    } : base);
    const added = Object.entries(sections).filter(([key]) => !KNOWN_SECTIONS.has(key)).map(([, text]) => text);
    return added.length ? { ...sections, extension_sections: added.join("\n\n") } : sections;
  }
}

const joined = (sections: Record<string, string>) => SECTION_KEYS.flatMap((key) => sections[key] ? [sections[key]] : []).join("\n\n");
