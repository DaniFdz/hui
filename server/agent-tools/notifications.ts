/** One notification for one chat: its `notify_user` payloads, its chat address, HUI's own subtitle words, and delivery
 * through the installed HUI app rather than Script Editor (the native app acknowledges delivery, or that the chat is
 * already in front). `services.ts` composes this channel with the ntfy relay in `server/notifications/delivery.ts`, so
 * a phone hears the same notification while HUI is closed. */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Type, type Static } from "typebox";
import Value from "typebox/value";
import { readState } from "../../cli/state.ts";
import type { NtfyLink } from "../api/settings.ts";

const parameters = Type.Object({
  title: Type.String({ minLength: 1, maxLength: 120 }),
  subtitle: Type.Optional(Type.String({ maxLength: 120 })),
  message: Type.Optional(Type.String({ maxLength: 1_000 })),
  priority: Type.Optional(Type.Union([Type.Literal("low"), Type.Literal("normal"), Type.Literal("high")])),
}, { additionalProperties: false });

export type DesktopNotification = Static<typeof parameters>;
/** The chat a notification opens, and optionally the in-app path it should open instead of the chat itself (the status
 * board, for a session that is waiting on an answer). */
export type NotificationChat = { id: string; bot?: string; path?: string };

/** The subtitles HUI's own session notifications use: the desktop app and the ntfy relay show the same words, and the
 * relay's tags are chosen by them. */
export const NOTIFICATION_SUBTITLES = {
  finished: "Finished",
  failed: "Run failed",
  needsInput: "Needs your input",
} as const;

/** The chat's own address on this gateway, or nothing when this process is not the managed gateway whose address
 * `cli/state.ts` records. Callers that can fall back (the ntfy relay) use it for their link; the desktop app requires
 * the managed gateway and fails without it. */
export async function notificationChatUrl(chat: NotificationChat): Promise<string | undefined> {
  const state = await readState();
  if (!state || state.pid !== process.pid) return undefined;
  return chatUrl(state.url, chat);
}

/** The link that opens one chat in an HUI app instead of the browser. It carries no address by design, so the app
 * opens the chat on the gateway it is already connected to: `hui://open?path=/sessions/<id>` is the phone shell's deep
 * link (`DeepLink` on Android, `SceneDelegate` on iOS), and `hui://sessions/<id>` is the desktop app's.
 *
 * The path stays percent-encoded the way an address carries it (`/sessions/a%20b`), never encoded as a query value:
 * both shells decode a copy to validate it and refuse one that hides a scheme behind an escape.
 * `chatPath` is exported for the Web Push channel, which opens the same path a tap does.
 */
export function appChatLink(target: "phone" | "desktop", chat: NotificationChat): string {
  const path = chatPath(chat);
  return target === "phone" ? `hui://open?path=${path}` : `hui://${path.replace(/^\//u, "")}`;
}

/** The click a phone notification follows: the gateway's own address for `web`, which every device can open including
 * one without the HUI app, and the app's own link otherwise. A path carrying a query (a Factory card, a dashboard ask)
 * cannot ride `hui://open?path=` on a phone — both shells split that query at `&` — so a phone link opens the
 * gateway's address instead, where the whole path survives. */
export async function notificationChatLink(chat: NotificationChat, link: NtfyLink): Promise<string | undefined> {
  if (link === "web") return notificationChatUrl(chat);
  if (link === "phone" && chat.path?.includes("?")) return (await notificationChatUrl(chat)) ?? appChatLink(link, chat);
  return appChatLink(link, chat);
}

/** The in-app path that opens one chat: the same path the web app addresses, and what a push message carries. A chat
 * that names its own path (the status board, when a session is waiting on an answer) opens there instead. */
export function chatPath(chat: NotificationChat): string {
  if (chat.path) return chat.path;
  return chat.bot ? `/bots/${encodeURIComponent(chat.bot)}` : `/sessions/${encodeURIComponent(chat.id)}`;
}

function chatUrl(base: string, chat: NotificationChat): string {
  return new URL(chatPath(chat), base).href;
}

export async function deliverDesktopNotification(
  chat: NotificationChat,
  notification: DesktopNotification,
  signal?: AbortSignal,
): Promise<{ status: "queued" | "in-view"; url: string }> {
  if (platform() !== "darwin") throw new Error("HUI desktop notifications currently require a macOS gateway.");
  const state = await readState();
  if (!state || state.pid !== process.pid) throw new Error("Desktop notifications require the managed HUI gateway.");
  const bundle = join(homedir(), "Applications", "HUI.app");
  const resources = join(bundle, "Contents", "Resources");
  const owner = await readFile(join(resources, "hui-owner"), "utf8").catch(() => "");
  const capability = await readFile(join(resources, "hui-notifications"), "utf8").catch(() => "");
  if (owner !== "org.harnessui.desktop" || capability !== "3") {
    throw new Error("Install the current HUI desktop app with `hui install-app` to enable clickable chat notifications.");
  }
  const url = chatUrl(state.url, chat);
  signal?.throwIfAborted();
  const token = randomBytes(32).toString("hex");
  const deadline = signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000);
  let resolveReceipt!: (status: "queued" | "in-view") => void;
  let rejectReceipt!: (error: Error) => void;
  const receipt = new Promise<"queued" | "in-view">((resolve, reject) => { resolveReceipt = resolve; rejectReceipt = reject; });
  const server = createServer((request, response) => {
    const status = request.url?.slice(`/${token}/`.length);
    if (request.method !== "POST" || !request.url?.startsWith(`/${token}/`)
      || !["queued", "in-view", "failed", "unsupported", "wrong-gateway"].includes(status ?? "")) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(204).end();
    if (status === "queued" || status === "in-view") resolveReceipt(status);
    else if (status === "failed") rejectReceipt(new Error("macOS did not accept the HUI notification. Allow notifications for HUI in System Settings → Notifications, then retry."));
    else rejectReceipt(new Error(`HUI desktop notification was refused (${status}).`));
  });
  const onAbort = () => rejectReceipt(new Error("HUI did not acknowledge the notification. Restart the HUI desktop app and retry."));
  deadline.addEventListener("abort", onAbort, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Notification receipt has no loopback address.");
    const payload = { ...notification, url, replyTo: `http://127.0.0.1:${address.port}/${token}/` };
    const [status] = await Promise.all([
      receipt,
      promisify(execFile)("/usr/bin/open", ["-g", "-a", bundle, `hui-notification:${encodeURIComponent(JSON.stringify(payload))}`], { timeout: 10_000, signal: deadline }),
    ]);
    return { status, url };
  } finally {
    deadline.removeEventListener("abort", onAbort);
    server.close();
    server.closeAllConnections();
  }
}

export type NotificationDispatch = (
  chat: NotificationChat,
  notification: DesktopNotification,
  signal?: AbortSignal,
) => Promise<{ status: "queued" | "in-view"; url?: string; channels?: readonly string[] }>;

/** `notify_user`'s delivery: the desktop app by default, or the composed desktop-and-ntfy delivery `services.ts`
 * passes in. The result names the channels that accepted it so the tool can say where the notification went. */
export async function notifyUser(
  caller: NotificationChat,
  params: Record<string, unknown>,
  signal?: AbortSignal,
  deliver: NotificationDispatch = (chat, notification, deadline) => deliverDesktopNotification(chat, notification, deadline),
): Promise<{ status: "queued" | "in-view"; url?: string; message: string }> {
  if (!Value.Check(parameters, params) || !params.title.trim()) {
    throw new Error("notify_user requires a title (1–120 characters). Subtitle (up to 120), message (up to 1000) and priority (low, normal or high) are optional, and it takes no destination.");
  }
  const { status, url, channels = ["desktop"] } = await deliver(caller, {
    title: params.title.trim(),
    ...(params.subtitle?.trim() ? { subtitle: params.subtitle.trim() } : {}),
    ...(params.message?.trim() ? { message: params.message.trim() } : {}),
    priority: params.priority ?? "normal",
  }, signal);
  if (channels.includes("ntfy")) {
    return { status, ...(url ? { url } : {}), message: "HUI sent the notification to your phone or another device through ntfy." };
  }
  // Web Push is a channel of its own: the devices subscribed in Settings heard it, and no banner promises otherwise.
  if (channels.includes("push")) {
    return { status, ...(url ? { url } : {}), message: "HUI pushed the notification to the devices subscribed in Settings → Notifications → This device." };
  }
  return status === "in-view"
    ? { status, ...(url ? { url } : {}), message: "The operator has this chat in front in the HUI app, so HUI showed no banner." }
    : { status, ...(url ? { url } : {}), message: "HUI queued a notification for this chat. Your device's notification settings may suppress the banner." };
}
