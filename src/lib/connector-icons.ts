/**
 * Inline brand and transport icons for HUI MCP connectors: auto-matches well-known MCP services
 * from URL host, id or name (zero external network fetches), falls back to clean monochrome
 * `terminal` (stdio) or `plug` (HTTP) glyphs, and supports optional custom emoji/preset overrides.
 */
import { html, svg, type TemplateResult } from "lit";
import type { ConnectorView } from "../api/connectors.ts";
import { brandIcons } from "./brand-icons.ts";
import { icons } from "./icons.ts";

export type ResolvedConnectorIcon =
  | { kind: "svg"; template: TemplateResult; accent?: string; brand?: string }
  | { kind: "emoji"; text: string; accent?: string };

const mark = (d: string) => html`<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${svg`<path d=${d} />`}</svg>`;

const brandBoundary = (pattern: string) => new RegExp(`(?:^|[\\s.\\-_/])(?:${pattern})(?:$|[\\s.\\-_/])`, "u");

/** Curated inline brand SVGs (CC0 Simple Icons / standard geometric marks; rendered via currentColor). */
const BRANDS: Readonly<Record<string, { svg: TemplateResult; accent: string; match: RegExp }>> = {
  github: {
    accent: "#24292f",
    match: brandBoundary("github"),
    svg: mark("M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"),
  },
  linear: {
    accent: "#5e6ad2",
    match: brandBoundary("linear"),
    svg: mark("M2.886 15.176a10.22 10.22 0 0 0 5.938 5.938l-5.938-5.938Zm-1.01-3.368 10.316 10.316c.55-.02 1.092-.073 1.62-.16L2.036 10.188a10.4 10.4 0 0 0-.16 1.62Zm.766-3.776L15.968 21.358c.465-.185.915-.403 1.346-.652L3.294 6.686a10.3 10.3 0 0 0-.652 1.346Zm1.737-2.755 14.344 14.344a10.32 10.32 0 0 0 .995-1.08L5.46 4.282a10.32 10.32 0 0 0-1.08.995ZM12 1.68A10.32 10.32 0 0 0 6.86 3.05L20.95 17.14A10.32 10.32 0 0 0 12 1.68Z"),
  },
  sentry: {
    accent: "#6c5fc7",
    match: brandBoundary("sentry"),
    svg: mark("M13.91 2.58a2.2 2.2 0 0 0-3.82 0L7.63 6.84a.75.75 0 0 0 .28 1.02 10.9 10.9 0 0 1 5.45 9.44v.95h-1.84v-.95a9.06 9.06 0 0 0-4.53-7.84.75.75 0 0 0-1.02.28L4.8 11.77a.75.75 0 0 0 .28 1.02 6.08 6.08 0 0 1 3.04 5.26v.95H4.97a.64.64 0 0 1-.55-.96l1.02-1.77a.75.75 0 0 0-1.3-.75L3.12 17.3a2.14 2.14 0 0 0 1.85 3.2h4.65a.75.75 0 0 0 .75-.75v-1.7a7.58 7.58 0 0 0-3.75-6.54l.42-.73a7.56 7.56 0 0 1 3.73 6.52v2.45a.75.75 0 0 0 .75.75h3.34a.75.75 0 0 0 .75-.75v-2.45a12.4 12.4 0 0 0-6.15-10.7l1.92-3.32a.7.7 0 0 1 1.22 0l6.97 12.08a.64.64 0 0 1-.55.96h-1.6a.75.75 0 0 0 0 1.5h1.6a2.14 2.14 0 0 0 1.85-3.2L13.91 2.58Z"),
  },
  slack: {
    accent: "#4a154b",
    match: brandBoundary("slack"),
    svg: mark("M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zm1.271 0a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313zM8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zm0 1.271a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312zm10.122 2.521a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zm-1.268 0a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312zm-2.523 10.122a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zm0-1.268a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z"),
  },
  notion: {
    accent: "#191919",
    match: brandBoundary("notion"),
    svg: mark("M4.46 4.21c.61.5.84.46 1.98.38l10.8-.65c.23 0 .04-.23-.04-.27L15.4 2.38c-.46-.35-1.07-.77-2.25-.69L2.69 2.46c-.38.04-.46.23-.31.38l2.08 1.37zm.65 2.68v11.7c0 .62.31.85 1 .81l11.9-.69c.69-.04.77-.46.77-.96V6.16c0-.5-.19-.77-.61-.73l-12.4.73c-.46.04-.66.27-.66.73zm11.76.62c.08.35 0 .69-.35.73l-.57.12v8.62c-.5.27-.96.42-1.35.42-.62 0-.77-.19-1.23-.77l-3.77-5.92v5.73l1.19.27s0 .69-.96.69l-2.65.15c-.08-.15 0-.54.27-.62l.69-.19V9.04l-.96-.08c-.08-.35.12-.85.65-.89l2.85-.19 3.92 6V8.58l-1-.12c-.08-.42.23-.73.62-.77l2.65-.18z"),
  },
  figma: {
    accent: "#a259ff",
    match: brandBoundary("figma"),
    svg: mark("M8.5 2a3.5 3.5 0 0 0 0 7H12V2H8.5ZM12 2v7h3.5a3.5 3.5 0 1 0 0-7H12Zm0 7H8.5a3.5 3.5 0 1 0 0 7H12V9Zm0 7H8.5a3.5 3.5 0 1 0 3.5 3.5V16Zm3.5-7a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z"),
  },
  jira: {
    accent: "#0052cc",
    match: brandBoundary("jira|atlassian|confluence"),
    svg: brandIcons.jira,
  },
  datadog: {
    accent: "#632ca6",
    match: brandBoundary("datadog(?:hq)?"),
    svg: brandIcons.datadog,
  },
  stripe: {
    accent: "#635bff",
    match: brandBoundary("stripe"),
    svg: mark("M13.98 10.62c0-.96.79-1.33 2.09-1.33 1.87 0 4.24.57 6.11 1.58V5.06C20.14 4.25 18.12 3.9 16.07 3.9c-4.98 0-8.29 2.6-8.29 6.95 0 6.78 9.33 5.7 9.33 8.62 0 1.13-.98 1.5-2.36 1.5-2.04 0-4.65-.84-6.72-1.97v5.88c2.29.99 4.61 1.4 6.72 1.4 5.1 0 8.61-2.52 8.61-6.93-.02-7.32-9.38-6.02-9.38-8.73Z"),
  },
  supabase: {
    accent: "#3ecf8e",
    match: brandBoundary("supabase"),
    svg: mark("M13.35 21.8c-.58.73-1.76.33-1.78-.6l-.2-12.54h9.23c1.67 0 2.6 1.93 1.56 3.24l-8.81 9.9Zm-2.7-19.6c.58-.73 1.76-.33 1.78.6l.2 12.54H3.4c-1.67 0-2.6-1.93-1.56-3.24l8.81-9.9Z"),
  },
  cloudflare: {
    accent: "#f38020",
    match: brandBoundary("cloudflare"),
    svg: mark("M16.5 15.8c.15-.52.09-1-.16-1.35-.23-.32-.61-.5-1.08-.53l-8.83-.11a.18.18 0 0 1-.15-.08.2.2 0 0 1-.02-.17c.04-.1.14-.17.25-.18l8.91-.11c1.05-.05 2.2-.9 2.6-1.95l.51-1.33a.36.36 0 0 0 .02-.19A5.9 5.9 0 0 0 7.12 7.5a3.7 3.7 0 0 0-5.4 3.43A3.54 3.54 0 0 0 0 14.03c0 .25.02.49.07.72.03.13.14.22.27.22h15.9c.12 0 .23-.08.26-.17Zm2.63-5.25c-.09 0-.18 0-.26.01l-.18.63c-.15.52-.09 1 .16 1.35.23.32.61.5 1.08.53l1.88.11c.11.01.2.08.23.18a.2.2 0 0 1-.02.17.18.18 0 0 1-.15.08l-1.96.11c-1.05.05-2.2.9-2.6 1.95l-.14.37c-.04.1.04.2.15.2h6.4a.27.27 0 0 0 .26-.2 4.1 4.1 0 0 0-4.85-5.5Z"),
  },
  vercel: {
    accent: "#171717",
    match: brandBoundary("vercel"),
    svg: mark("M12 2 23 21H1L12 2Z"),
  },
  postgres: {
    accent: "#336791",
    match: brandBoundary("postgres|postgresql|sqlite|mysql|database|db|sql"),
    svg: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svg`<ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5" /><path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" />`}</svg>`,
  },
  google: {
    accent: "#4285f4",
    match: brandBoundary("google|gmail|gdrive|gcal"),
    svg: mark("M21.35 11.1H12v2.92h5.35c-.23 1.48-1.71 4.35-5.35 4.35a5.54 5.54 0 1 1 0-11.08c1.58 0 2.64.67 3.25 1.25l2.22-2.14A8.72 8.72 0 0 0 12 3.5a8.5 8.5 0 1 0 0 17c4.9 0 8.15-3.44 8.15-8.29 0-.56-.06-.99-.15-1.41Z"),
  },
  files: {
    accent: "#0284c7",
    match: brandBoundary("filesystem|files|fs|notes|docs|obsidian"),
    svg: icons.fileText,
  },
  browser: {
    accent: "#0d9488",
    match: brandBoundary("playwright|puppeteer|browser|chrome"),
    svg: icons.globe,
  },
};

const GENERIC_KEYS: Readonly<Record<string, TemplateResult>> = {
  terminal: icons.terminal,
  plug: icons.plug,
  globe: icons.globe,
  folder: icons.folder,
  book: icons.book,
  wrench: icons.wrench,
  zap: icons.zap,
};

/** Quick preset choices shown in the Add/Edit connector modal. */
export const CONNECTOR_ICON_PRESETS: readonly { key: string; label: string }[] = [
  { key: "", label: "Auto" },
  { key: "plug", label: "Plug" },
  { key: "terminal", label: "Terminal" },
  { key: "globe", label: "Web" },
  { key: "postgres", label: "Database" },
  { key: "files", label: "Notes / Docs" },
  { key: "github", label: "GitHub" },
  { key: "linear", label: "Linear" },
  { key: "sentry", label: "Sentry" },
  { key: "slack", label: "Slack" },
  { key: "notion", label: "Notion" },
];

/** Resolves the icon for a connector: explicit custom icon/emoji > brand auto-match > transport glyph. */
export function resolveConnectorIcon(
  connector: Pick<ConnectorView, "id" | "name" | "transport" | "url" | "icon">,
): ResolvedConnectorIcon {
  const custom = connector.icon?.trim();
  if (custom) {
    const key = custom.toLowerCase();
    if (Object.hasOwn(BRANDS, key)) {
      const brand = BRANDS[key]!;
      return { kind: "svg", template: brand.svg, accent: brand.accent, brand: key };
    }
    if (Object.hasOwn(GENERIC_KEYS, key)) {
      return { kind: "svg", template: GENERIC_KEYS[key]! };
    }
    return { kind: "emoji", text: custom };
  }

  const haystack = `${connector.url ?? ""} ${connector.id} ${connector.name}`.toLowerCase();
  for (const [key, brand] of Object.entries(BRANDS)) {
    if (brand.match.test(haystack)) {
      return { kind: "svg", template: brand.svg, accent: brand.accent, brand: key };
    }
  }

  return connector.transport === "stdio"
    ? { kind: "svg", template: icons.terminal }
    : { kind: "svg", template: icons.plug };
}

export function renderConnectorIconGlyph(icon: ResolvedConnectorIcon): TemplateResult {
  return icon.kind === "emoji"
    ? html`<span class="connector-icon-emoji" aria-hidden="true">${icon.text}</span>`
    : html`<span class="connector-icon-svg" aria-hidden="true">${icon.template}</span>`;
}
