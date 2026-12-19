/**
 * The `triggers` tool of bots' chats, in the `hui-bots-tools` extension: a bot lists, adds, changes, rotates and
 * removes its own triggers — what wakes it when a listener the operator runs reports something — in any turn. HUI's
 * agent-tool handler does the work (`BotTriggerService.tool`), as the calling chat's session; a trigger's URL carries
 * its only secret, so a local bot's URL is written to `trigger-hooks.json` in its own folder (`trigger-hooks.ts`)
 * instead of through the model. A sample event is the operator's alone (`POST /__hui/bots/:id/triggers/:trigger/test`):
 * it skips the cooldown and the hourly cap, so in a trigger's own turn it would wake the bot without end.
 *
 * It is an ordinary tool of the Tools & skills page, under Bots: on by default, not powerful, and the operator can turn it off.
 * It imports nothing from `durable.ts`, which builds the extension with it.
 */
import { defineTool, type ConversationId, type DocumentReader, type ToolRegistration } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import { Type } from "typebox";
import { BOT_TRIGGER_LIMITS } from "./triggers-format.ts";

export const TRIGGERS_TOOL = "triggers";

/** What the tool adds to HUI's active-tool section. */
export const TRIGGERS_TOOL_CONTRIBUTION = {
  snippet: "List, add, change, rotate and remove your own triggers: what wakes you when a listener the operator runs reports something",
  guidelines: [] as readonly string[],
};

/** How the Tools & skills page names it. */
export const TRIGGERS_TOOL_INFO = { label: "Triggers", description: "List, add, change, rotate and remove its own triggers: what its listeners report wakes it" };

/** What the tool may do with one of its triggers. */
export const TRIGGER_TOOL_ACTIONS = ["list", "add", "update", "remove", "rotate"] as const;

export function triggersTool(options: {
  invoke(conversationId: ConversationId, action: string, params: Record<string, unknown>): Promise<unknown>;
  /** Whether the conversation is a bot's chat. */
  isBot(reader: DocumentReader, conversationId: ConversationId, context: Context): Promise<boolean>;
}): ToolRegistration {
  return defineTool({
    name: TRIGGERS_TOOL,
    description: [
      "Your triggers wake you when a listener the operator runs reports something: each event arrives in this chat as \"[trigger: <name> · <summary>] <prompt>\" with its details.",
      "action list shows them with their ids and how they stand; add needs a name, and takes a prompt (what to tell you when it fires), delivery (followUp or steer), cooldownSeconds, enabled and filter ({ match: { field, op (equals or contains), value }, prLinks, bots, external }).",
      "update, remove and rotate name one trigger in trigger (its name or id): update changes only what you give, and a filter key given null or false is cleared; rotate gives it a new URL and its old one stops working.",
      "A new or rotated trigger's URL holds its only secret: for a bot on this machine HUI writes it to trigger-hooks.json in your own folder (mode 0600) instead of showing it, and your script routines read it with tools.bash; a bot on a worker is given it once in the answer.",
      `You only ever see and touch this bot's own triggers, at most ${BOT_TRIGGER_LIMITS.perBot}; any turn may add or change them.`,
    ].join(" "),
    parameters: Type.Object({
      action: Type.Union(TRIGGER_TOOL_ACTIONS.map((action) => Type.Literal(action))),
      trigger: Type.Optional(Type.String({ minLength: 1, maxLength: 100, description: "update, remove and rotate: the trigger's name or id. Not for list or add." })),
      name: Type.Optional(Type.String({ minLength: 1, maxLength: BOT_TRIGGER_LIMITS.name, description: "add: what the trigger is called. update: its new name." })),
      prompt: Type.Optional(Type.String({ maxLength: BOT_TRIGGER_LIMITS.prompt, description: "What it tells you when it fires. On update, \"\" clears it." })),
      delivery: Type.Optional(Type.Union([Type.Literal("followUp"), Type.Literal("steer")], { description: "How its events reach you while you work: a follow-up, or compact steering." })),
      enabled: Type.Optional(Type.Boolean({ description: "false pauses the trigger (its reports are refused), true runs it again." })),
      cooldownSeconds: Type.Optional(Type.Integer({ minimum: 0, maximum: BOT_TRIGGER_LIMITS.cooldownMax, description: "How long it waits between deliveries." })),
      filter: Type.Optional(Type.Object({
        match: Type.Optional(Type.Union([
          Type.Object({
            field: Type.Optional(Type.String({ maxLength: BOT_TRIGGER_LIMITS.field, description: "Dot path into the event, such as fields.channel or summary." })),
            op: Type.Optional(Type.Union([Type.Literal("equals"), Type.Literal("contains")])),
            value: Type.Optional(Type.String({ maxLength: BOT_TRIGGER_LIMITS.match })),
          }),
          Type.Null(),
        ], { description: "Only events whose field matches. Null clears it on update." })),
        prLinks: Type.Optional(Type.Union([Type.Boolean(), Type.Null()], { description: "Only events that link to pull requests. Null or false clears it on update." })),
        bots: Type.Optional(Type.Union([Type.Boolean(), Type.Null()], { description: "Only events a bot reported. Null or false clears it on update." })),
        external: Type.Optional(Type.Union([Type.Boolean(), Type.Null()], { description: "Only events from outside HUI. Null or false clears it on update." })),
      }, { description: "What its listener's events must match to wake you." })),
    }),
    // Adding again would make a second trigger: an interrupted call is reported, never repeated.
    replay: "unsafe",
    execute: async (args, api, context) => {
      try {
        if (!await options.isBot(api, api.conversationId, context)) throw new Error(`${TRIGGERS_TOOL} is only available in a bot's chat.`);
        const params = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));
        const result = await options.invoke(api.conversationId, TRIGGERS_TOOL, params);
        const text = typeof result === "object" && result !== null && typeof (result as { text?: unknown }).text === "string" ? (result as { text: string }).text : "Done.";
        return { output: [{ type: "text", text }] };
      } catch (error) {
        if (context.abortSignal?.aborted) throw error;
        // A refusal (an unknown trigger, the cap, a bad field) is the model's to read and act on.
        return { output: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
      }
    },
  });
}
