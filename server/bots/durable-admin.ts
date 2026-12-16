/**
 * The `bot_admin` tool (HUI-18) of bots' chats, in the `hui-bots-tools` extension: HUI's bot maker, Steve, lists,
 * inspects, creates and changes the operator's other bots through it. Only the bot whose host says it may configure
 * bots is offered it (`planBotTools` in `durable-access.ts`), and HUI's agent-tool handler does the work
 * (`BotAdmin`, `admin.ts`) as the calling chat's session, so the gateway owns every rule, on a worker's host too.
 *
 * It is never a tool the operator turns on or off: it belongs to a bot's own essentials (`BOT_OWN_TOOLS`), so it is
 * not in the Tools & skills page's lists, and the bot's catalog shows it as always on. It imports nothing from
 * `durable.ts`, which builds the extension with it, and takes whether a conversation is a bot's chat from there.
 */
import { defineTool, type ConversationId, type DocumentReader, type ToolRegistration } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import { Type } from "typebox";
import { BOT_ADMIN_ACTIONS, BOT_ADMIN_TOOL } from "./admin.ts";
import { BOT_LIMITS } from "../bots-format.ts";

/** What the tool adds to HUI's active-tool section. */
export const BOT_ADMIN_CONTRIBUTION = {
  snippet: "Make and change the operator's other bots: create them, their profile, soul, tools and skills, archive and restore them",
  guidelines: [] as readonly string[],
};

const DESCRIPTION = [
  "Make and change the operator's other bots, as their bot maker.",
  "action list shows every bot with its handle and what is off in its chat; show reads one bot, its SOUL.md included.",
  "create makes a bot: name, and as much of title, description, tagging, soul, bootstrap, its look (emoji, shape, ears, color), model, thinking, cwd, disabledTools and disabledSkills as you have.",
  "edit changes its profile (name, handle, title, description, tagging, look, model, thinking, hidden, cwd); write replaces one of its prompt files whole (file soul or bootstrap, with text); tools and skills turn what its chat offers on (on) and off (off) by name, as show lists it; archive stops it and keeps everything, restore brings it back.",
  `Name the bot in bot: its @handle, its exact name or its id. Only the operator's own messages change a bot: a turn a routine, a trigger, another bot or a session started is refused, and so is changing yourself (use set_profile or write_soul). There is no delete: deleting a bot for good is the operator's, in Settings → Bots.`,
].join(" ");

/** The `bot_admin` tool of bots' chats. */
export function botAdminTool(options: {
  /** HUI's agent-tool handler, called as the conversation's bound HUI session. */
  invoke(conversationId: ConversationId, action: string, params: Record<string, unknown>): Promise<unknown>;
  /** Whether the conversation is a bot's chat. */
  isBot(reader: DocumentReader, conversationId: ConversationId, context: Context): Promise<boolean>;
}): ToolRegistration {
  return defineTool({
    name: BOT_ADMIN_TOOL,
    description: DESCRIPTION,
    parameters: Type.Object({
      action: Type.Union(BOT_ADMIN_ACTIONS.map((action) => Type.Literal(action))),
      bot: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: "The bot to act on: its @handle, its exact name or its id." })),
      includeArchived: Type.Optional(Type.Boolean({ description: "list: false leaves the archived bots out; they are listed by default." })),
      name: Type.Optional(Type.String({ minLength: 1, maxLength: BOT_LIMITS.name, description: "create: its name, as the operator will say it." })),
      handle: Type.Optional(Type.String({ minLength: 1, maxLength: BOT_LIMITS.handle, description: "Its @handle: lowercase letters, digits and dashes." })),
      title: Type.Optional(Type.String({ maxLength: BOT_LIMITS.title, description: "Its role, one line; \"\" clears it." })),
      description: Type.Optional(Type.String({ maxLength: BOT_LIMITS.description, description: "What it does and when to tag it: the other agents read it to decide. \"\" clears it." })),
      tagging: Type.Optional(Type.Union(["anyone", "mention", "nobody"].map((who) => Type.Literal(who)), { description: "Who may tag it: anyone (the default), mention (only the operator's @handle), nobody (only its routines reach it)." })),
      soul: Type.Optional(Type.String({ maxLength: BOT_LIMITS.soul, description: "create: its SOUL.md, who it is and how it works. With one it has no first conversation." })),
      bootstrap: Type.Optional(Type.String({ maxLength: BOT_LIMITS.bootstrap, description: "create: the operator's onboarding body, read while the bot has no SOUL.md." })),
      emoji: Type.Optional(Type.String({ maxLength: 32, description: "Its look: one emoji instead of its face; \"\" shows the face again." })),
      shape: Type.Optional(Type.String({ maxLength: 16, description: "Its face's shape, such as hexagon, blob or star; \"\" for the one HUI picked." })),
      ears: Type.Optional(Type.String({ maxLength: 16, description: "What sits on its face: cat, bear, bunny, antenna, sprout, horns; \"\" for none." })),
      color: Type.Optional(Type.String({ maxLength: 16, description: "Its color: blue, yellow, magenta, mint, coral, lilac or any #rrggbb; \"\" for the one HUI picked." })),
      model: Type.Optional(Type.String({ maxLength: 200, description: "provider/id of its chat; \"\" for what a new chat gets." })),
      thinking: Type.Optional(Type.String({ maxLength: 16, description: "Its reasoning level: off, minimal, low, medium, high, xhigh or max; \"\" for the model's own." })),
      hidden: Type.Optional(Type.Boolean({ description: "edit: true hides it from the sidebar; false shows it again." })),
      cwd: Type.Optional(Type.String({ maxLength: 4_096, description: "The directory its chat works in, on the machine it runs on." })),
      disabledTools: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 100 }), { maxItems: 200, description: "create: the tools turned off from its first turn." })),
      disabledSkills: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 200, description: "create: the skills turned off from its first turn, by name." })),
      file: Type.Optional(Type.Union(["soul", "bootstrap"].map((file) => Type.Literal(file)), { description: "write: soul (SOUL.md) or bootstrap (BOOTSTRAP.md)." })),
      text: Type.Optional(Type.String({ maxLength: BOT_LIMITS.soul, description: "write: the whole file, in Markdown; \"\" removes it." })),
      on: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 200, description: "tools and skills: the names to turn back on." })),
      off: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 200, description: "tools and skills: the names to turn off." })),
    }),
    // A bot created or changed is never made twice after a restart: an interrupted call is reported to the model.
    replay: "unsafe",
    execute: async (args, api, context) => {
      try {
        if (!await options.isBot(api, api.conversationId, context)) throw new Error(`${BOT_ADMIN_TOOL} is only available in a bot's chat.`);
        const params = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));
        const result = await options.invoke(api.conversationId, BOT_ADMIN_TOOL, params);
        const text = typeof result === "object" && result !== null && typeof (result as { text?: unknown }).text === "string"
          ? (result as { text: string }).text
          : "Done.";
        return { output: [{ type: "text", text }] };
      } catch (error) {
        if (context.abortSignal?.aborted) throw error;
        // A refusal (another bot's turn, a name it does not know, no delete) is the model's to read and take to the operator.
        return { output: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
      }
    },
  });
}
