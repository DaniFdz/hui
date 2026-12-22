/**
 * HUI's own notifications for Software Factory events: one banner when an item newly needs the operator — a decision
 * raised, a pending draft, a lane completed or a lane failed. Every item is pushed once, as the store commits it; the
 * shell's rails carry the count of anything still waiting. Delivery and where a click lands belong to
 * `server/notifications/delivery.ts`; the switch is Settings → Notifications' "Needs your input" (as it is for a chat
 * waiting on an answer), and nothing is pushed while `labs.factory` is off.
 */
import type { DesktopNotification, NotificationChat } from "../agent-tools/notifications.ts";
import { NOTIFICATION_SUBTITLES } from "../agent-tools/notifications.ts";
import type { Settings } from "../api/settings.ts";
import type { FactoryStore, FactoryStoreUpdate } from "../factory/store.ts";
import { recordDiagnosticEvent } from "../observability.ts";

/** One banner: where it opens, what it says, and the id the push service uses to replace its own earlier banner. */
export type FactoryNotification = {
  id: string;
  path: string;
  notification: DesktopNotification;
};

const title = (value: string | undefined, fallback: string): string => (value?.trim() || fallback).slice(0, 120);
const message = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, 1_000) : undefined;
};

/** The banners one committed update deserves, in the order its transitions happened. `lane.escalated` raises its
 * `decision.raised` in the same update, so the decision is the one banner its escalation sends. */
export function factoryNotificationsFor(update: Pick<FactoryStoreUpdate, "state" | "events">): FactoryNotification[] {
  const notifications: FactoryNotification[] = [];
  for (const event of update.events) {
    const lane = (laneId: string) => update.state.lanes.find((candidate) => candidate.id === laneId);
    switch (event.type) {
      case "decision.raised": {
        const laneTitle = title(lane(event.laneId)?.title ?? event.decision.header.lane, "Factory decision");
        notifications.push({
          id: `factory:decision:${event.decisionId}`,
          path: `/factory?lane=${encodeURIComponent(event.laneId)}&decision=${encodeURIComponent(event.decisionId)}`,
          notification: {
            title: laneTitle,
            subtitle: NOTIFICATION_SUBTITLES.needsInput,
            ...(message(event.decision.impact.headline) ? { message: message(event.decision.impact.headline)! } : {}),
            priority: "normal",
          },
        });
        break;
      }
      case "draft.created":
        notifications.push({
          id: `factory:draft:${event.draftId}`,
          path: `/factory?draft=${encodeURIComponent(event.draftId)}`,
          notification: {
            title: title(event.title, "Factory draft"),
            subtitle: NOTIFICATION_SUBTITLES.needsInput,
            message: "A draft waits for your review and launch.",
            priority: "normal",
          },
        });
        break;
      case "lane.completed":
        notifications.push({
          id: `factory:lane:${event.laneId}`,
          path: `/factory?lane=${encodeURIComponent(event.laneId)}`,
          notification: {
            title: title(lane(event.laneId)?.title, "Factory lane"),
            subtitle: NOTIFICATION_SUBTITLES.finished,
            priority: "low",
          },
        });
        break;
      case "lane.failed":
        notifications.push({
          id: `factory:lane:${event.laneId}`,
          path: `/factory?lane=${encodeURIComponent(event.laneId)}`,
          notification: {
            title: title(lane(event.laneId)?.title, "Factory lane"),
            subtitle: NOTIFICATION_SUBTITLES.failed,
            ...(message(event.failure) ? { message: message(event.failure)! } : {}),
            priority: "low",
          },
        });
        break;
      default:
        break;
    }
  }
  return notifications;
}

export type FactoryNotificationDeps = {
  store: Pick<FactoryStore, "subscribe">;
  /** Settings at delivery time: `labs.factory` gates Factory pushes, `notifications.needsInput` is the switch. */
  settings: () => Promise<Pick<Settings, "labs"> & { notifications: Pick<Settings["notifications"], "needsInput"> }>;
  deliver: (chat: NotificationChat, notification: DesktopNotification) => Promise<unknown>;
  /** Records the popover event for every banner raised, before any switch is read. */
  record?: (item: FactoryNotification) => void;
};

/** Subscribe to the Factory store's committed updates and push one banner for each item that newly needs the operator.
 * Updates are delivered in commit order; a failed channel is recorded and never holds up the next item. */
export function watchFactoryNotifications(deps: FactoryNotificationDeps): () => void {
  let chain: Promise<void> = Promise.resolve();
  const unsubscribe = deps.store.subscribe((update) => {
    chain = chain.then(async () => {
      const notifications = factoryNotificationsFor(update);
      if (notifications.length === 0) return;
      for (const item of notifications) deps.record?.(item);
      const settings = await deps.settings();
      if (settings.labs.factory !== true || !settings.notifications.needsInput) return;
      for (const { id, path: route, notification } of notifications) {
        try {
          await deps.deliver({ id, path: route }, notification);
        } catch (error) {
          recordDiagnosticEvent({
            area: "gateway", level: "warning", action: "factory_notification_skipped",
            summary: "HUI skipped a Factory notification",
            detail: error instanceof Error ? error.message : String(error),
            sessionId: id,
          });
        }
      }
    }).catch((error: unknown) => {
      recordDiagnosticEvent({
        area: "gateway", level: "warning", action: "factory_notification_skipped",
        summary: "HUI skipped Factory notifications",
        detail: error instanceof Error ? error.message : String(error),
      });
    });
  });
  return unsubscribe;
}

