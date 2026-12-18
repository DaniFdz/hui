/**
 * Triggers in the gateway: the service and the route its listeners report to, wired to the gateway's bots,
 * the GitHub CLI that reads the pull requests a delivery links to, and the two things a local bot's hook URL needs —
 * its `trigger-hooks.json` (`trigger-hooks.ts`) and the gateway's own base URL (`hookBase`, from `cli/state.ts`'s
 * state, answered on loopback; a backend inside a development server has none recorded and takes that server's
 * origin). `services.ts` makes one of these, `backend.ts` starts and stops it, and `hui.ts`
 * routes `/__hui/bots/:id/triggers…` and `POST /__hui/hooks/<token>` to it.
 */
import type { IncomingMessage } from "node:http";

import type { BotRecord } from "../bots-format.ts";
import { createBotTriggerRoutes } from "../routes/bot-triggers.ts";
import { BotTriggerService } from "./triggers.ts";
import { HOOK_ROUTE, isTailnetOrLoopback, parseHookBody, readHookBody } from "./triggers-listener.ts";
import { ghRaw, pullRequestReader, type GhRaw } from "./triggers-prs.ts";
import { triggerStore } from "./triggers-store.ts";
import type { TriggerHookFiles } from "./trigger-hooks.ts";

export type GatewayTriggerDeps = {
  /** The bot message path (`BotService.send`). */
  send(botId: string, message: { text: string; whenBusy?: "followUp" | "steer" }): Promise<unknown>;
  listBots(): Promise<readonly BotRecord[]>;
  /** The GitHub CLI the gateway runs (`HUI_GITHUB_CLI` points tests at a fake). */
  ghCommand: string;
  report(event: { level: "info" | "warning" | "error"; action: string; summary: string; detail?: string }): void;
  /** Where a bot on a worker takes its listeners' reports: that machine's own loopback endpoint, or why it has none
   * (`BotTriggerServiceDeps.hookWorker`). */
  hookWorker?(bot: BotRecord): { id: string; name: string; base?: string; error?: string } | undefined;
  /** The bots' `trigger-hooks.json` files here, and the gateway's base URL as a bot on this machine reaches it
   * (`BotTriggerServiceDeps.hookFiles`, `hookBase`). */
  hookFiles?: TriggerHookFiles;
  hookBase?: () => Promise<string | undefined>;
  /** Overrides for tests: the store file and gh. */
  triggersFile?: string;
  ghRaw?: GhRaw;
};

export function createGatewayTriggers(deps: GatewayTriggerDeps) {
  const report = (level: "info" | "warning" | "error", action: string, summary: string, detail?: string) =>
    deps.report({ level, action, summary, ...(detail ? { detail } : {}) });
  const store = triggerStore(deps.triggersFile, (count) => report("warning", "triggers_invalid_records",
    `bot-triggers.json holds ${count} trigger record${count === 1 ? "" : "s"} HUI can't run (one of a source HUI no longer has among them); HUI keeps them in the file. hui doctor reports them.`));
  const readPullRequests = pullRequestReader(deps.ghRaw ?? ghRaw(deps.ghCommand));
  const service = new BotTriggerService({
    store,
    bots: { list: deps.listBots, deliver: (botId, text, delivery) => deps.send(botId, { text, whenBusy: delivery }) },
    pullRequests: (urls, diffBudget) => readPullRequests(urls, diffBudget),
    report,
    ...(deps.hookWorker ? { hookWorker: deps.hookWorker } : {}),
    ...(deps.hookFiles ? { hookFiles: deps.hookFiles } : {}),
    ...(deps.hookBase ? { hookBase: deps.hookBase } : {}),
  });
  return {
    service,
    routes: createBotTriggerRoutes({ service }),
    start: () => service.start(),
    stop: () => service.stop(),
    /** `POST /__hui/hooks/<token>`: only from this machine or the tailnet (403 otherwise), POST only (405). */
    async hook(request: IncomingMessage, path: string): Promise<{ status: number; body: Record<string, unknown> }> {
      if (!isTailnetOrLoopback(request.socket.remoteAddress)) return { status: 403, body: { error: "Trigger URLs answer only callers on this machine or its tailnet." } };
      if (request.method !== "POST") return { status: 405, body: { error: "method not allowed" } };
      const token = HOOK_ROUTE.exec(path)?.[1];
      if (!token) return { status: 404, body: { error: "No trigger has this URL." } };
      return service.hook(token, () => readHookBody(request));
    },
    /**
     * A report a worker's host relayed over its gateway connection (`hooks.report`): the same decision path as the route,
     * answered the same way, its body parsed as JSON here. The route's caller rule is the worker's own: its endpoint binds
     * loopback on that machine, so a report it relays is a listener's there. Only a connected worker peer makes this
     * request (`services.ts`), and nothing about the token or the body is logged.
     */
    async relay(params: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
      const token = params["token"];
      const body = params["body"];
      if (typeof token !== "string" || !token.trim() || typeof body !== "string") {
        return { status: 400, body: { error: "A relayed report carries its trigger's token and the listener's body as text." } };
      }
      return service.hook(token, async () => parseHookBody(body));
    },
  };
}

export type GatewayTriggers = ReturnType<typeof createGatewayTriggers>;
