/** HUI's own notifications about sessions, as Settings → Notifications chooses: a run the operator started that
 * finished or failed, and a conversation that starts waiting for the operator. Delivery, and which chat a banner opens,
 * belong to agent-tools/notifications.ts. Every wait also hands the shell's in-app popover an event, whether or not any
 * notification switch is on: the popover has a switch of its own. */
import type { DesktopNotification, NotificationChat } from "../agent-tools/notifications.ts";
import { NOTIFICATION_SUBTITLES, chatPath } from "../agent-tools/notifications.ts";
import { INTER_SESSION_TAG } from "../agent-tools/subagents.ts";
import type { SessionStatus } from "../api/sessions.ts";
import type { Settings } from "../api/settings.ts";
import { recordDiagnosticEvent } from "../observability.ts";
import { botTurnOrigin } from "../runtimes/turn-origins.ts";
import type { LiveSessions } from "./live-sessions.ts";

export type NotificationTarget = NotificationChat & { title: string; subagent: boolean };

/** What the in-app popover is told when a conversation starts waiting: the destination rail it belongs to, what it
 * says and the chat a click opens. */
export type WaitingAttentionEvent = {
  section: "agents" | "bots";
  title: string;
  subtitle: string;
  message?: string;
  path: string;
};

function startedByOperator(prompt: string | undefined): boolean {
  return botTurnOrigin(prompt).kind === "operator" && !prompt?.startsWith(INTER_SESSION_TAG);
}

export function watchSessionNotifications(deps: {
  sessions: Pick<LiveSessions, "watchStatuses" | "watchRunEnds" | "questions" | "subagents">;
  settings: () => Promise<Settings["notifications"]>;
  chat: (sessionId: string) => Promise<NotificationTarget | undefined>;
  deliver: (chat: NotificationChat, notification: DesktopNotification) => Promise<unknown>;
  /** Records the popover event for a conversation that starts waiting, before any switch is read. */
  record?: (event: WaitingAttentionEvent) => void;
}): void {
  const skipped = (id: string, error: unknown) => recordDiagnosticEvent({
    area: "session", level: "warning", action: "notification_skipped", summary: "HUI skipped a desktop notification",
    detail: error instanceof Error ? error.message : String(error), sessionId: id,
  });

  const notifyWait = async (id: string): Promise<void> => {
    try {
      const chat = await deps.chat(id);
      if (!chat) return;
      const question = deps.sessions.questions(id)[0];
      const message = question?.title.trim();
      const notification: DesktopNotification = {
        title: chat.title, subtitle: NOTIFICATION_SUBTITLES.needsInput,
        ...(message ? { message: message.slice(0, 1_000) } : {}), priority: "normal",
      };
      deps.record?.({
        section: chat.bot ? "bots" : "agents",
        title: chat.title,
        subtitle: NOTIFICATION_SUBTITLES.needsInput,
        ...(message ? { message: message.slice(0, 1_000) } : {}),
        path: chatPath({ id: chat.id, ...(chat.bot ? { bot: chat.bot } : {}) }),
      });
      if (!(await deps.settings()).needsInput) return;
      // A wait opens the chat itself, where the question card is waiting.
      await deps.deliver(chat, notification);
    } catch (error) {
      skipped(id, error);
    }
  };

  const statuses = new Map<string, SessionStatus>();
  const watched = deps.sessions.watchStatuses(({ id, status }) => {
    const before = statuses.get(id);
    statuses.set(id, status);
    if (status !== "waiting" || before === "waiting") return;
    void notifyWait(id);
  });
  for (const { id, status } of watched.statuses) statuses.set(id, status);

  deps.sessions.watchRunEnds(({ id, failed, prompt, stopped }) => {
    if (stopped) return;
    if (!startedByOperator(prompt)) return;
    void (async () => {
      try {
        if (!(await deps.settings())[failed ? "runFailed" : "runFinished"]) return;
        const chat = await deps.chat(id);
        if (!chat) return;
        const subagentsBusy = deps.sessions.subagents(id).some(({ status }) => ["queued", "starting", "running"].includes(status));
        if (chat.subagent || (!failed && subagentsBusy)) return;
        await deps.deliver(chat, { title: chat.title, subtitle: failed ? NOTIFICATION_SUBTITLES.failed : NOTIFICATION_SUBTITLES.finished, priority: "low" });
      } catch (error) {
        skipped(id, error);
      }
    })();
  });
}
