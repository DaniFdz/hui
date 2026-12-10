/**
 * The rules behind `bot_admin` (HUI-18): the one tool that makes and changes bots, and the only one HUI gives its own
 * bot maker, Steve (`defaults.ts`). The extension tool (`durable-admin.ts`) reaches the gateway through HUI's
 * agent-tool bridge as the calling chat's session, from a worker's host too, so every rule lives here and is the same
 * wherever the chat runs:
 *
 * - **Whose tool it is.** The caller must be a bot, and the one bot HUI ships as its bot maker still active
 *   (`BotService.canConfigureBots`): Steve, and nothing else, changes the operator's bots.
 * - **Whose turn it is.** Every action that changes something (create, edit, write, tools, skills, archive, restore)
 *   needs the operator's own turn, or HUI's kickoff, judged by every input of the run as `set_profile` judges it: the
 *   one that started it (`runPrompt`) and any since (`runOrigins`). A routine's, a trigger's (whose event comes from
 *   outside HUI), another bot's or a session's turn is refused: those are text Steve reads, never the operator
 *   deciding what their bots should be. A chat HUI has no session record of is refused too: with no recorded turn
 *   there is none to judge, so it changes nothing. `list` and `show` change nothing and read in any turn.
 * - **Never itself.** Steve edits himself with `set_profile` and `write_soul`, the tools a bot's chat gives its own
 *   bot; the operator sets Steve's own tools and skills in Settings → Bots.
 * - **Nothing permanent.** There is no delete: deleting a bot for good takes its chat, its memory and its home folder,
 *   and that stays the operator's own decision in Settings → Bots. `archive` is the reversible off switch.
 *
 * The actions are `BOT_ADMIN_ACTIONS`, and each is a thin, checked pass over `BotService`: what a create, an edit or a
 * list of turned-off tools means is HUI's own contract (`bots.ts`, `service.ts`), never a second one kept here.
 */
import {
  botColorName, botFaceColor, type BotAvatar, type BotFile, type BotRecord, type BotSkillSelector, type BotView,
} from "../bots-format.ts";
import { runTurnOrigins, type BotTurnOrigin } from "../runtimes/turn-origins.ts";
import { BotConflictError, BotInputError } from "./bots.ts";
import type { BotService } from "./service.ts";
import type { SessionRecord } from "../sessions/sessions.ts";

export const BOT_ADMIN_TOOL = "bot_admin";

/** What the tool may do, in the order its description lists them. */
export const BOT_ADMIN_ACTIONS = ["list", "show", "create", "edit", "write", "tools", "skills", "archive", "restore"] as const;
export type BotAdminAction = (typeof BOT_ADMIN_ACTIONS)[number];

/** The actions that change a bot: only the operator's own turns (and HUI's kickoff) may run one. */
const MUTATIONS: ReadonlySet<string> = new Set<BotAdminAction>(["create", "edit", "write", "tools", "skills", "archive", "restore"]);

/** What each action takes, so a field given to the wrong one is refused instead of silently ignored. */
const ACTION_FIELDS: Readonly<Record<BotAdminAction, readonly string[]>> = {
  list: ["includeArchived"],
  show: ["bot"],
  create: ["name", "handle", "title", "description", "tagging", "soul", "bootstrap", "emoji", "shape", "ears", "color", "model", "thinking", "cwd", "disabledTools", "disabledSkills"],
  edit: ["bot", "name", "handle", "title", "description", "tagging", "emoji", "shape", "ears", "color", "model", "thinking", "hidden", "cwd"],
  write: ["bot", "file", "text"],
  tools: ["bot", "on", "off"],
  skills: ["bot", "on", "off"],
  archive: ["bot"],
  restore: ["bot"],
};

/** The parts of a bot's look `create` and `edit` take beside `avatar`: what `set_profile` knows. */
const LOOK_KEYS = ["emoji", "shape", "ears", "color"] as const;

/** The prompt files `write` replaces. USER.md and MEMORY.md stay the bot's own. */
const WRITABLE_FILES: ReadonlySet<string> = new Set<BotFile>(["soul", "bootstrap"]);

export type BotAdminDeps = Pick<BotService,
  "botForSession" | "canConfigureBots" | "resolve" | "list" | "catalog" | "create" | "update" | "setSoul" | "setBootstrap" | "file" | "archive" | "restore"
> & {
  /** HUI's session records: the caller's `runPrompt` says who started its turn. */
  readSessions(): Promise<readonly SessionRecord[]>;
};

/** `a, b and c`; `empty` for none. */
function joined(items: readonly string[], empty = "nothing"): string {
  if (!items.length) return empty;
  return items.length === 1 ? items[0]! : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** `a, b or c`: for the values one field takes. */
function either(items: readonly string[]): string {
  return items.length <= 1 ? items[0] ?? "" : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}

/** Who started the turn that may not change a bot, as the refusal names it. */
function turnSource(origin: BotTurnOrigin): string {
  switch (origin.kind) {
    case "routine": return `the routine "${origin.name}"`;
    case "trigger": return `the trigger "${origin.name}"`;
    case "bot": return `a message from @${origin.handle}`;
    case "agent": return `a message from the session "${origin.title}"`;
    case "subagent": return "a subagent's completion report";
    case "supervisor": return "HUI's supervisor";
    case "imported": return "its import";
    case "kickoff": return "its kickoff";
    case "operator": return "the operator";
  }
}

/** What is off in a bot's chat, after "its chat has": "all its tools on" when nothing is, or "bash and write off". */
function offText(kind: "tools" | "skills", names: readonly string[]): string {
  return names.length ? `${joined(names)} off` : `all its ${kind} on`;
}

/** Who may tag a bot, in a sentence. */
function taggingText(tagging: BotRecord["tagging"]): string {
  if (tagging === "mention") return "the operator's own @handle only";
  if (tagging === "nobody") return "nobody, not even the operator: only its routines reach it";
  return "anyone, the operator and the other bots";
}

/** A bot's own look as it is stored, with the palette's name for its color. */
function lookText(avatar: BotAvatar | undefined): string {
  const parts = [
    ...(avatar?.emoji ? [`the emoji ${avatar.emoji}`] : []),
    ...(avatar?.shape ? [`the ${avatar.shape} shape`] : []),
    ...(avatar?.ears ? [`${avatar.ears} ears`] : []),
    ...(avatar?.color ? [`${botColorName(avatar.color)} (${avatar.color})`] : []),
  ];
  return parts.length ? parts.join(", ") : "nothing stored, so HUI picks one from its id";
}

/** The `avatar` a `create` or an `edit` writes: the keys given, a palette color by its name, `""` clearing one. */
function avatarOf(params: Record<string, unknown>): Record<string, string> | undefined {
  const avatar: Record<string, string> = {};
  for (const key of LOOK_KEYS) {
    const value = params[key];
    if (value === undefined) continue;
    if (typeof value !== "string") throw new BotInputError(`${key} must be text.`);
    // As `set_profile`: the operator names the palette (mint, coral…), the record keeps #rrggbb.
    avatar[key] = key === "color" && value ? botFaceColor(value)?.hex ?? value : value;
  }
  return Object.keys(avatar).length ? avatar : undefined;
}

/** A field as the caller gave it: text as it is, `""` included (it clears a title, a soul). */
function textField(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new BotInputError(`${field} must be text.`);
  return value;
}

/** A required, non-empty piece of text. */
function requiredField(value: unknown, field: string): string {
  const text = textField(value, field);
  if (text === undefined || !text.trim()) throw new BotInputError(`${field} is required.`);
  return text.trim();
}

/** A list of names, as `on` and `off` take them. */
function nameList(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw new BotInputError(`${field} must be a list of names.`);
  return [...new Set((value as string[]).map((name) => name.trim()).filter(Boolean))];
}

/** What is off after turning `on` back on and `off` off: the whole list `cli/bots.ts` sends. */
function nextDisabled(current: readonly string[], on: readonly string[], off: readonly string[]): string[] {
  return [
    ...current.filter((name) => !on.includes(name)),
    ...off.filter((name) => !current.includes(name)),
  ];
}

function isAction(value: unknown): value is BotAdminAction {
  return typeof value === "string" && (BOT_ADMIN_ACTIONS as readonly string[]).includes(value);
}

/** One bot's line in `list`: who it is, whether it is archived, and what is turned off in its chat. */
function botLine(bot: BotView): string {
  const notes = [
    bot.archived ? "archived" : "active",
    ...(bot.hidden ? ["hidden from the sidebar"] : []),
    ...(bot.tagging === "mention" ? ["only when tagged"] : bot.tagging === "nobody" ? ["nobody may tag it"] : []),
    ...(bot.disabledTools?.length ? [`tools off: ${joined(bot.disabledTools)}`] : []),
    ...(bot.disabledSkills?.length ? [`skills off: ${joined(bot.disabledSkills.map((skill) => skill.name))}`] : []),
  ];
  return `- @${bot.handle} (${bot.name})${bot.title ? `, ${bot.title}` : ""}: ${notes.join("; ")}`;
}

export class BotAdmin {
  readonly #deps: BotAdminDeps;

  constructor(deps: BotAdminDeps) {
    this.#deps = deps;
  }

  /**
   * One call of the tool from the bot whose chat `callerSessionId` is, with who brought each input of its run as the
   * host running the chat saw them (`runOrigins`; none from a host that can't tell). What it refuses is the model's to
   * read and to take to the operator.
   */
  async handle(callerSessionId: string, params: Record<string, unknown>, runOrigins?: readonly BotTurnOrigin[]): Promise<{ text: string }> {
    const caller = await this.#deps.botForSession(callerSessionId);
    if (!caller) throw new BotInputError(`${BOT_ADMIN_TOOL} is only available in a bot's chat.`);
    if (!this.#deps.canConfigureBots(caller.id)) {
      throw new BotConflictError(caller.shipped === "steve"
        ? `@${caller.handle} is archived, so it cannot make or change bots. The operator restores it in Settings → Bots.`
        : `Only Steve, HUI's bot maker, makes and changes bots: @${caller.handle} cannot. Ask the operator to hand this to Steve.`);
    }
    const action = params["action"];
    if (action === "delete") {
      throw new BotConflictError(`${BOT_ADMIN_TOOL} has no delete: deleting a bot for good takes its chat, its memory and its home folder with it, and only the operator does that, in Settings → Bots. Archive it instead (action archive) and tell the operator where the real delete lives.`);
    }
    if (!isAction(action)) throw new BotInputError(`action must be ${either(BOT_ADMIN_ACTIONS)}.`);
    const allowed = ACTION_FIELDS[action];
    const unknown = Object.keys(params).filter((key) => key !== "action" && !allowed.includes(key));
    if (unknown.length) throw new BotInputError(`${BOT_ADMIN_TOOL} ${action} does not take ${joined(unknown)}: it takes ${joined(allowed, "nothing else")}.`);
    // Who started this turn: a routine, a trigger, another bot or a session may read what a bot is, never change one.
    if (MUTATIONS.has(action)) this.#operatorTurn(await this.#origins(callerSessionId, runOrigins), action);
    if (action === "list") return { text: await this.#list(params) };
    if (action === "create") return { text: await this.#create(params) };
    const target = await this.#target(params);
    if (MUTATIONS.has(action) && target.id === caller.id) {
      throw new BotConflictError(`${BOT_ADMIN_TOOL} does not change @${caller.handle}, the bot calling it: use set_profile for its name, title or look and write_soul for its soul, and the operator sets its own tools and skills in Settings → Bots.`);
    }
    switch (action) {
      case "show": return { text: await this.#show(target) };
      case "edit": return { text: await this.#edit(target, params) };
      case "write": return { text: await this.#write(target, params) };
      case "tools": return { text: await this.#access("tools", target, params) };
      case "skills": return { text: await this.#access("skills", target, params) };
      case "archive": return { text: await this.#archive(target) };
      case "restore": return { text: await this.#restore(target) };
    }
  }

  /**
   * Who brought each input of the run going now, as the gateway recorded it and the host running the chat saw it;
   * `undefined` when HUI has no session record of the caller, so no recorded turn can be read as the operator's.
   */
  async #origins(callerSessionId: string, runOrigins: readonly BotTurnOrigin[] | undefined): Promise<BotTurnOrigin[] | undefined> {
    const record = (await this.#deps.readSessions()).find((each) => each.id === callerSessionId);
    return record ? runTurnOrigins(record.runPrompt, runOrigins) : undefined;
  }

  /** A change outside the operator's own turn is refused, naming what started it, as is one whose turn is unknown. */
  #operatorTurn(origins: readonly BotTurnOrigin[] | undefined, action: BotAdminAction): void {
    if (!origins) {
      throw new BotConflictError(`${BOT_ADMIN_TOOL} ${action} changes a bot, and HUI has no session record of this chat, so it cannot tell that the operator started this turn: only the operator's own messages may. Tell the operator what you would change, and let them ask you in their own words.`);
    }
    const denied = origins.find((origin) => origin.kind !== "operator" && origin.kind !== "kickoff");
    if (!denied) return;
    throw new BotConflictError(`${BOT_ADMIN_TOOL} ${action} changes a bot, and this turn was started by ${turnSource(denied)}: only the operator's own messages may. Tell the operator what you would change, and let them ask you in their own words.`);
  }

  /** The bot named in `bot`, through the registry's own lookup: its refusal names what it could not find. */
  async #target(params: Record<string, unknown>): Promise<BotRecord> {
    const name = textField(params["bot"], "bot");
    if (name === undefined || !name.trim()) throw new BotInputError("Name the bot in bot: its @handle, its exact name or its id.");
    return this.#deps.resolve(name);
  }

  /** Every bot, active and archived, with what is turned off in each chat. */
  async #list(params: Record<string, unknown>): Promise<string> {
    const includeArchived = params["includeArchived"];
    if (includeArchived !== undefined && typeof includeArchived !== "boolean") throw new BotInputError("includeArchived must be true or false.");
    const bots = await this.#deps.list({ archived: "all" });
    if (!bots.length) return `There are no bots in this HUI yet. Make one with action create.`;
    const active = bots.filter((bot) => !bot.archived);
    const archived = bots.filter((bot) => bot.archived);
    const shown = includeArchived === false ? active : bots;
    return [
      `${bots.length} bot${bots.length === 1 ? "" : "s"}: ${active.length} active, ${archived.length} archived.`,
      ...shown.map(botLine),
      ...(archived.length && includeArchived === false ? [`(${archived.length} archived bot${archived.length === 1 ? "" : "s"} left out: includeArchived true lists them.)`] : []),
      "One bot in full with action show, bot: its @handle.",
    ].join("\n");
  }

  /** One bot as it is stored: its profile, what is off in its chat, and its prompt files. */
  async #show(bot: BotRecord): Promise<string> {
    const [soul, bootstrap] = await Promise.all([this.#deps.file(bot.id, "soul"), this.#deps.file(bot.id, "bootstrap")]);
    return [
      `@${bot.handle} (${bot.name})${bot.title ? `, ${bot.title}` : ""}: ${bot.archived ? "archived" : "active"}${bot.hidden ? ", hidden from the sidebar" : ""}.`,
      bot.description ? `Description: ${bot.description}` : "No description: nothing tells the other agents what it is for.",
      `Tagging: ${taggingText(bot.tagging)}.`,
      `Model: ${bot.model ?? "what a new chat gets"}; thinking: ${bot.thinking ?? "the model's own"}.`,
      `Working directory: ${bot.cwd}${bot.worker ? ` (on the worker ${bot.worker})` : ""}.`,
      `Look: ${lookText(bot.avatar)}.`,
      `Tools off in its chat: ${joined(bot.disabledTools ?? [], "none")}.`,
      `Skills off in its chat: ${joined((bot.disabledSkills ?? []).map((skill) => skill.name), "none")}.`,
      ...(bootstrap === null
        ? ["BOOTSTRAP.md: none."]
        : [`BOOTSTRAP.md (${bootstrap.length.toLocaleString("en-US")} characters), read while it has no SOUL.md:`, "", bootstrap]),
      ...(soul === null
        ? ["SOUL.md: none yet, so its chat starts its first conversation with the operator and writes one there. Write one with action write, file soul."]
        : [`SOUL.md (${soul.length.toLocaleString("en-US")} characters):`, "", soul]),
    ].join("\n");
  }

  /** A new bot, with the soul it starts from when one is given: HUI then skips its first conversation. */
  async #create(params: Record<string, unknown>): Promise<string> {
    const body: Record<string, unknown> = { name: requiredField(params["name"], "name") };
    for (const key of ["handle", "title", "description", "tagging", "soul", "bootstrap", "model", "thinking", "cwd"] as const) {
      const value = textField(params[key], key);
      if (value !== undefined) body[key] = value;
    }
    for (const key of ["disabledTools", "disabledSkills"] as const) {
      if (params[key] !== undefined) body[key] = nameList(params[key], key);
    }
    const avatar = avatarOf(params);
    if (avatar) body["avatar"] = avatar;
    // HUI's own marks (`shipped`, `split`) and where it runs (`worker`) are never the model's to set: they never reach here.
    const created = await this.#deps.create(body);
    return [
      `Created @${created.handle} (${created.name})${created.title ? `, ${created.title}` : ""}, in ${created.cwd}.`,
      body["soul"]
        ? "It starts with the SOUL.md you gave it, so it has no first conversation and waits for the operator."
        : "It has no SOUL.md yet: write one with action write (file soul), or let its first conversation with the operator write it.",
      `Tagging: ${taggingText(created.tagging)}.`,
      ...(body["disabledTools"] || body["disabledSkills"] ? ["What you turned off applies from its first turn; action show lists it."] : []),
      "Tell the operator its handle: that is how they and the other bots reach it.",
    ].join(" ");
  }

  /** Its profile: name, handle, title, description, tagging, look, model, thinking, hidden, directory. */
  async #edit(bot: BotRecord, params: Record<string, unknown>): Promise<string> {
    const patch: Record<string, unknown> = {};
    for (const key of ["name", "handle", "title", "description", "tagging", "model", "thinking", "cwd"] as const) {
      const value = textField(params[key], key);
      if (value !== undefined) patch[key] = value;
    }
    if (params["hidden"] !== undefined) {
      if (typeof params["hidden"] !== "boolean") throw new BotInputError("hidden must be true (hidden from the sidebar) or false.");
      patch["hidden"] = params["hidden"];
    }
    const avatar = avatarOf(params);
    if (avatar) patch["avatar"] = avatar;
    const keys = Object.keys(patch);
    if (!keys.length) throw new BotInputError("Give what to change: name, handle, title, description, tagging, its look (emoji, shape, ears, color), model, thinking, hidden or cwd.");
    const updated = await this.#deps.update(bot.id, patch);
    const changed = keys.map((key) => {
      if (key === "avatar") return "its look";
      if (key === "hidden") return patch["hidden"] === true ? "hidden from the sidebar" : "shown in the sidebar again";
      const value = patch[key];
      return value === "" ? `${key} cleared` : `${key} ${JSON.stringify(value)}`;
    });
    return `Updated @${updated.handle} (${updated.name}): ${joined(changed)}.${updated.handle === bot.handle ? "" : ` Its handle followed: it is @${updated.handle} now.`} Tell the operator what changed.`;
  }

  /** One of its prompt files whole: SOUL.md or BOOTSTRAP.md, `""` removing it. */
  async #write(bot: BotRecord, params: Record<string, unknown>): Promise<string> {
    const file = textField(params["file"], "file");
    if (file === undefined) throw new BotInputError("Name the file in file: soul (SOUL.md) or bootstrap (BOOTSTRAP.md). USER.md and MEMORY.md are the bot's own: it keeps them, not you.");
    if (!WRITABLE_FILES.has(file)) throw new BotInputError(`file must be soul (SOUL.md) or bootstrap (BOOTSTRAP.md), not ${JSON.stringify(file)}. USER.md and MEMORY.md are the bot's own: it keeps them, not you.`);
    const text = textField(params["text"], "text");
    if (text === undefined) throw new BotInputError("Write the whole file in text (\"\" removes it).");
    if (file === "soul") {
      const soul = await this.#deps.setSoul(bot.id, text);
      return soul
        ? `Saved @${bot.handle}'s SOUL.md (${soul.length.toLocaleString("en-US")} characters); its chat reads it from its next request. Tell the operator what it says now.`
        : `Removed @${bot.handle}'s SOUL.md: its chat starts its first conversation again at its next turn.`;
    }
    const bootstrap = await this.#deps.setBootstrap(bot.id, text);
    return bootstrap
      ? `Saved @${bot.handle}'s BOOTSTRAP.md (${bootstrap.length.toLocaleString("en-US")} characters); it is read while the bot has no SOUL.md.`
      : `Removed @${bot.handle}'s BOOTSTRAP.md: its first conversation no longer carries it.`;
  }

  /** What its chat offers: the tools (or skills) to turn on and off, by name, as `cli/bots.ts` sends them. */
  async #access(kind: "tools" | "skills", bot: BotRecord, params: Record<string, unknown>): Promise<string> {
    const on = nameList(params["on"], "on");
    const off = nameList(params["off"], "off");
    if (!on.length && !off.length) throw new BotInputError("Name what to turn on and off in on and off, as action show lists them.");
    const catalog = await this.#deps.catalog(bot.id);
    const tools = kind === "tools";
    const disabled = tools ? catalog.disabledTools : catalog.disabledSkills.map((skill) => skill.name);
    const listable = tools ? catalog.tools.map((tool) => tool.name) : catalog.skills.map((skill) => skill.name);
    const own = tools ? catalog.alwaysOn.map((tool) => tool.name) : [];
    const unknown = [...new Set([...on, ...off])].filter((name) => !disabled.includes(name) && !listable.includes(name));
    if (unknown.length) {
      const theirs = unknown.filter((name) => own.includes(name));
      const missing = unknown.filter((name) => !own.includes(name));
      throw new BotInputError([
        ...(theirs.length ? [`${joined(theirs)} cannot be turned off: ${theirs.length === 1 ? "it is" : "they are"} one of @${bot.handle}'s own tools.`] : []),
        ...(missing.length ? [`Unknown: ${joined(missing)}.`] : []),
        listable.length ? `Ones you can turn on or off: ${joined(listable)}.` : `@${bot.handle}'s chat is not running, so HUI cannot list what it offers yet.`,
      ].join(" "));
    }
    const turnedOn = on.filter((name) => disabled.includes(name));
    const turnedOff = off.filter((name) => !disabled.includes(name));
    if (!turnedOn.length && !turnedOff.length) {
      return `@${bot.handle} is unchanged: its chat has ${offText(kind, disabled)}.`;
    }
    const updated = await this.#deps.update(bot.id, tools
      ? { disabledTools: nextDisabled(catalog.disabledTools, on, off) }
      : {
        disabledSkills: [
          ...catalog.disabledSkills.filter((skill) => !on.includes(skill.name)),
          ...off.filter((name) => !catalog.disabledSkills.some((skill) => skill.name === name)),
        ] as BotSkillSelector[],
      });
    const now = tools ? updated.disabledTools ?? [] : (updated.disabledSkills ?? []).map((skill) => skill.name);
    const said = [
      ...(turnedOn.length ? [`${joined(turnedOn)} back on`] : []),
      ...(turnedOff.length ? [`${joined(turnedOff)} off`] : []),
    ].join(", ");
    return `@${bot.handle}: ${said}. Its chat now has ${offText(kind, now)}, from its next request.`;
  }

  async #archive(bot: BotRecord): Promise<string> {
    const archived = await this.#deps.archive(bot.id);
    return bot.archived
      ? `@${archived.handle} (${archived.name}) was already archived.`
      : `Archived @${archived.handle} (${archived.name}): its chat, memory and home stay as they are and its routines are paused, but it takes no new work. Restore it with action restore${bot.worker ? `. Its home and memory stay on the worker ${bot.worker}` : ""}.`;
  }

  async #restore(bot: BotRecord): Promise<string> {
    const restored = await this.#deps.restore(bot.id);
    return bot.archived
      ? `Restored @${restored.handle} (${restored.name}). Its routines stay paused until the operator turns them back on.`
      : `@${restored.handle} (${restored.name}) was not archived.`;
  }
}
