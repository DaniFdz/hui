/**
 * Validation and labels for media a tool presented in chat, and the artifact URLs that reference it in Markdown. Only
 * well-formed items pointing at HUI's own `/__hui/media/` URLs are shown; anything else in a tool's details is ignored.
 * An item inside the conversation's working directory also names its root-relative `path`, which the Files view can open.
 */
export type PresentedMediaItem = {
  id: string;
  name: string;
  kind: PresentedMediaKind;
  mimeType: string;
  size: number;
  url: string;
  path?: string;
};

export type PresentedMediaKind = "image" | "video" | "audio" | "file";

const MEDIA_URL = /^\/__hui\/media\/[0-9a-f]{8}-[0-9a-f-]{27,}\/[A-Za-z0-9%._~!$&'()*+,;=:@-]+$/u;
const MEDIA_EXTENSIONS = new Map<string, PresentedMediaKind>([
  [".png", "image"], [".jpg", "image"], [".jpeg", "image"], [".gif", "image"], [".webp", "image"], [".avif", "image"],
  [".mp4", "video"], [".webm", "video"], [".ogv", "video"], [".mov", "video"],
  [".mp3", "audio"], [".wav", "audio"], [".ogg", "audio"], [".oga", "audio"], [".m4a", "audio"], [".aac", "audio"], [".flac", "audio"],
]);

/** The artifact a `/__hui/media/<id>/<name>` URL names: its display name and kind by the file extension, mirroring the
 * gateway's media classification. Undefined for anything not shaped like HUI's own media route. */
export function presentedMediaUrl(url: string): { kind: PresentedMediaKind; name: string } | undefined {
  if (!MEDIA_URL.test(url)) return undefined;
  let name: string;
  try {
    name = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
  } catch {
    return undefined;
  }
  if (!name || name === "." || name === ".." || /[/\\\u0000-\u001f\u007f]/u.test(name)) return undefined;
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot).toLowerCase() : "";
  return { kind: MEDIA_EXTENSIONS.get(extension) ?? "file", name };
}

/** A clean root-relative path: no leading `/`, no `..`, no empty segment. */
function insideRoot(path: string): boolean {
  return !!path && !path.startsWith("/") && path.split("/").every((part) => part && part !== "." && part !== "..");
}

function mediaItem(value: unknown): PresentedMediaItem | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  if (
    typeof item["id"] !== "string" ||
    typeof item["name"] !== "string" || !item["name"] ||
    !(item["kind"] === "image" || item["kind"] === "video" || item["kind"] === "audio" || item["kind"] === "file") ||
    typeof item["mimeType"] !== "string" ||
    typeof item["size"] !== "number" || !Number.isSafeInteger(item["size"]) || item["size"] < 0 ||
    typeof item["url"] !== "string" || !MEDIA_URL.test(item["url"])
  ) return undefined;
  const path = item["path"];
  if (path !== undefined && (typeof path !== "string" || !insideRoot(path))) return undefined;
  return item as PresentedMediaItem;
}

export function presentedMediaFromDetails(details: unknown): PresentedMediaItem[] {
  if (!details || typeof details !== "object" || Array.isArray(details)) return [];
  const raw = (details as Record<string, unknown>)["media"];
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 8) return [];
  const parsed = raw.map(mediaItem);
  return parsed.every((item): item is PresentedMediaItem => item !== undefined) ? parsed : [];
}

export function mediaSizeLabel(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(size < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
