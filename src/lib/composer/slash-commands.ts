/**
 * The composer's slash commands: HUI's own commands, the runtime's commands merged under them, discovery and
 * completion at the caret, and parsers that reserve HUI's command names so a malformed variant is never sent to
 * the model as a prompt.
 */
import { commandReference } from "./command-references.ts";
import type { RuntimeCommand } from "../../api/sessions.ts";
import { skillIsEnabled, type PiSkill } from "../pi.ts";

export type ComposerCommand = Omit<RuntimeCommand, "source"> & { source: RuntimeCommand["source"] | "hui" };
export const HUI_COMMANDS: readonly ComposerCommand[] = [{ name: "update", description: "Check for HUI updates and install the latest release", source: "hui" }];
/** Commands a New Session draft runs without a session: reload the PI resources it lists, or give the session it
 * starts a goal. */
export const HUI_DRAFT_COMMANDS: readonly ComposerCommand[] = [
  { name: "reload", description: "Reload extensions, skills, prompts and context files for this session", source: "hui" },
  { name: "goal", description: "Give this conversation an objective it pursues until it is achieved, or pause, resume and clear it", source: "hui" },
];
export const HUI_SESSION_COMMANDS: readonly ComposerCommand[] = [
  { name: "clear", description: "Clear this session's context and start a fresh PI transcript", source: "hui" },
  { name: "compact", description: "Summarize older context to free space; add text to say what to keep", source: "hui" },
  { name: "btw", description: "Ask a quick side question without changing session context", source: "hui" },
  { name: "side", description: "Alias for /btw", source: "hui" },
];
/** The `/skill:` commands a new local session will offer, before its runtime exists. */
export function skillCommands(skills: readonly PiSkill[], disabled: readonly { path: string }[]): RuntimeCommand[] {
  return skills.filter((skill) => skillIsEnabled(skill, disabled))
    .map((skill) => ({ name: `skill:${skill.name}`, description: skill.description, source: "skill" }));
}
/** A bot's chat is permanent: the gateway refuses to compact it (its memory condenses it), but it may be cleared. */
export const BOT_CHAT_REFUSED_COMMANDS: readonly string[] = ["compact"];
/** `botChat` leaves out the commands a bot's permanent chat refuses; their names stay reserved so a runtime command
 * cannot take their place. A draft runs the commands that need no conversation; a session adds the rest. */
export function composerCommands(commands: readonly RuntimeCommand[], surface: "draft" | "session" = "draft", botChat = false): ComposerCommand[] {
  const huiCommands = surface === "session" ? [...HUI_COMMANDS, ...HUI_DRAFT_COMMANDS, ...HUI_SESSION_COMMANDS] : [...HUI_COMMANDS, ...HUI_DRAFT_COMMANDS];
  const names = new Set(huiCommands.map((command) => command.name));
  const offered = botChat ? huiCommands.filter((command) => !BOT_CHAT_REFUSED_COMMANDS.includes(command.name)) : huiCommands;
  return [...offered, ...commands.filter((command) => !names.has(command.name))];
}
/** Why a bot's chat does not run this text as a command, or undefined when it may. `/clear` runs: it empties the bot's
 * memory. */
export function botChatCommandRefusal(text: string): string | undefined {
  return parseCompactCommand(text) ? `A bot keeps one permanent chat, so /compact is not available here. Its memory summarizes older messages by itself.` : undefined;
}
/** Reserve the entire /update namespace, including invalid arguments, so an
 * operational command can never accidentally become a model prompt. */
export function parseUpdateCommand(text: string): "update" | "check" | "invalid" | null {
  const trimmed = text.trim();
  if (!/^\/update(?:\s|$)/u.test(trimmed)) return null;
  if (trimmed === "/update") return "update";
  if (/^\/update\s+--check$/u.test(trimmed)) return "check";
  return "invalid";
}

/** Reserve bare session commands so malformed variants never become model prompts. */
function parseBareCommand<Name extends string>(text: string, name: Name): Name | "invalid" | null {
  const trimmed = text.trim();
  if (!new RegExp(`^/${name}(?:\\s|$)`, "u").test(trimmed)) return null;
  return trimmed === `/${name}` ? name : "invalid";
}
export const parseClearCommand = (text: string) => parseBareCommand(text, "clear");
export const parseReloadCommand = (text: string) => parseBareCommand(text, "reload");
/** `/compact` with optional focus text for PI's summary; undefined when not a compact. */
export function parseCompactCommand(text: string): { instructions?: string } | undefined {
  const match = /^\/compact(?:\s+([\s\S]*))?$/u.exec(text.trim());
  if (!match) return undefined;
  const instructions = match[1]?.trim();
  return instructions ? { instructions } : {};
}

export type GoalCommand = { action: "start"; objective: string } | { action: "pause" | "resume" | "clear" } | "usage";

export const GOAL_USAGE = "Use /goal <objective> to set one, or /goal pause, /goal resume or /goal clear.";

/** `/goal <objective>` starts (or re-words) a goal; the three status actions are exact words so an objective that
 * begins with one still reads as an objective to the operator's eye. */
export function parseGoalCommand(text: string): GoalCommand | null {
  const trimmed = text.trim();
  if (!/^\/goal(?:\s|$)/u.test(trimmed)) return null;
  const rest = trimmed.slice("/goal".length).trim();
  if (!rest) return "usage";
  if (rest === "pause" || rest === "resume" || rest === "clear") return { action: rest };
  if (/^(?:pause|resume|clear)\b/u.test(rest)) return "usage";
  return { action: "start", objective: rest };
}

/** What sending `text` on New Session does before any session exists: a HUI command that runs without one, a refusal
 * with the note that says why, or the first prompt of the session it starts. */
export type DraftSendAction =
  | { kind: "refuse"; note: string }
  | { kind: "reload" }
  | { kind: "goal"; objective: string }
  | { kind: "prompt" };

export function draftSendAction(text: string, context: { attachments: number; worker: boolean }): DraftSendAction {
  const trimmed = text.trim();
  const reload = parseReloadCommand(trimmed);
  if (reload) return reload === "reload" && !context.attachments ? { kind: "reload" } : { kind: "refuse", note: "Use /reload without arguments or attachments." };
  const goal = parseGoalCommand(trimmed);
  if (goal) {
    if (goal === "usage") return { kind: "refuse", note: GOAL_USAGE };
    if (goal.action !== "start") return { kind: "refuse", note: "Start the session to pause, resume or clear a goal." };
    if (context.attachments) return { kind: "refuse", note: "Use /goal without attachments." };
    if (context.worker) return { kind: "refuse", note: "Goals run on the machine their session runs on. Start one in a conversation this gateway runs." };
    return { kind: "goal", objective: goal.objective };
  }
  // A command that acts on a conversation is refused, never sent to the model as a first prompt.
  const session = HUI_SESSION_COMMANDS.find((command) => new RegExp(`^/${command.name}(?:\\s|$)`, "u").test(trimmed));
  if (session) return { kind: "refuse", note: `Start the session to use /${session.name}: it acts on a conversation.` };
  return { kind: "prompt" };
}

/** The command word at the caret. The message's first word may be any command; a later `$` or `/` word names a skill. */
export type CommandQuery = { text: string; start: number };

export function slashCommandQuery(text: string, caret: number, selectionEnd = caret): CommandQuery | null {
  if (caret !== selectionEnd || caret < 1) return null;
  const start = text.slice(0, caret).search(/\S*$/u);
  const token = /^[/$][^\s/]*(?=\s|$)/u.exec(text.slice(start))?.[0];
  if (!token) return null;
  const typed = text.slice(start, caret);
  return { text: (start === 0 && typed.startsWith("/") ? typed.slice(1) : typed).toLocaleLowerCase(), start };
}

/** How well a command's own name answers the query: exact 0, prefix 1, contained 2, only its description or
 * source 3. A skill answers by the bare name an operator types, so `bro` matches `skill:bro` exactly. */
function nameMatch(command: ComposerCommand, search: string): number {
  const bare = command.source === "skill" ? command.name.replace(/^skill:/u, "") : command.name;
  const names = search.startsWith("skill:") ? [command.name, bare] : [bare];
  return Math.min(...names.map((name) => {
    const value = name.toLocaleLowerCase();
    return value === search ? 0 : value.startsWith(search) ? 1 : value.includes(search) ? 2 : 3;
  }));
}

export function filterSlashCommands(commands: readonly ComposerCommand[], query: string): ComposerCommand[] {
  const search = query.replace(/^\$/u, "").toLocaleLowerCase();
  const order = { hui: -1, extension: 0, skill: 1, prompt: 2 };
  const matches = new Map<ComposerCommand["source"], { command: ComposerCommand; match: number }[]>();
  for (const command of commands) {
    if (query.startsWith("$") && command.source !== "skill" && command.source !== "extension") continue;
    if (!`${command.name} ${command.description} ${command.source}`.toLocaleLowerCase().includes(search)) continue;
    const entries = matches.get(command.source) ?? [];
    entries.push({ command, match: nameMatch(command, search) });
    matches.set(command.source, entries);
  }
  // The menu draws one section per source, so the groups rank by their best match and stay contiguous.
  const groups = [...matches.values()].map((entries) => entries.sort((a, b) => a.match - b.match || a.command.name.localeCompare(b.command.name)));
  return groups.sort((a, b) => a[0]!.match - b[0]!.match || order[a[0]!.command.source] - order[b[0]!.command.source])
    .flatMap((entries) => entries.map((entry) => entry.command));
}

/** The command menu for `text` with the caret at `caret`: each matching command with the reference it inserts and the
 * text it completes to, or null when the caret is not on a command word. */
export function slashMenu(catalog: readonly ComposerCommand[], text: string, caret = text.length) {
  const query = slashCommandQuery(text, caret);
  return query && filterSlashCommands(catalog, query.text).map((command) => ({
    ...command,
    reference: commandReference(command, catalog),
    completion: completeCommandReference(text, command, catalog, query.start).text,
  }));
}

export type ComposerSendAction =
  | { kind: "refuse"; note: string }
  | { kind: "clear" | "reload" }
  | { kind: "compact"; instructions?: string }
  | { kind: "side"; question: string }
  | { kind: "prompt" };

/** What sending `text` does: a HUI command, a refusal with the note that says why, or a prompt. `steering` is a steer or
 * follow-up, `busy` a running turn or a session that isn't idle. */
export function composerSendAction(text: string, context: { bot: boolean; attachments: number; steering: boolean; busy: boolean }): ComposerSendAction {
  const trimmed = text.trim();
  const botRefusal = context.bot ? botChatCommandRefusal(trimmed) : undefined;
  if (botRefusal) return { kind: "refuse", note: botRefusal };
  const clear = parseClearCommand(trimmed);
  const reload = parseReloadCommand(trimmed);
  const command = clear ? "clear" : reload ? "reload" : undefined;
  if (command) {
    if ((clear ?? reload) === "invalid" || context.attachments) return { kind: "refuse", note: `Use /${command} without arguments or attachments.` };
    if (context.steering || context.busy) return { kind: "refuse", note: `Finish or stop active work before ${command}ing the session.` };
    return { kind: command };
  }
  const compact = parseCompactCommand(trimmed);
  if (compact) {
    if (context.attachments) return { kind: "refuse", note: "Use /compact without attachments." };
    if (context.steering) return { kind: "refuse", note: "Finish or stop active work before compacting the session." };
    return { kind: "compact", ...compact };
  }
  if (/^\/(?:btw|side)(?:\s|$)/iu.test(trimmed)) {
    const question = /^\/(?:btw|side)(?:\s+([\s\S]+))?$/iu.exec(trimmed)?.[1]?.trim();
    if (!question) return { kind: "refuse", note: "Add a question after /btw. Example: /btw which file are we editing?" };
    if (context.attachments) return { kind: "refuse", note: "/btw does not support attachments in this build." };
    return { kind: "side", question };
  }
  return { kind: "prompt" };
}

/** Both discovery menus insert the same stable alias in place of the word at `start`; templates keep their slash syntax. */
export function completeCommandReference(text: string, command: ComposerCommand, catalog: readonly ComposerCommand[], start = 0): { text: string; caret: number } {
  const rest = text.slice(start).replace(/^[/$][^\s]*/u, "") || " ";
  const reference = commandReference(command, catalog);
  return { text: text.slice(0, start) + reference + rest, caret: start + reference.length + (rest.startsWith(" ") ? 1 : 0) };
}
