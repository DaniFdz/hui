/**
 * The Cmd/Ctrl+K palette: its shortcut, the search and ranking over pages, settings pages, bots and chats, the dialog it
 * is drawn in, and the rows it hands the palette seam. It keeps no state; the open flag, query and active index belong to
 * the app.
 *
 * The rows themselves — the listbox, the options, their classes and ARIA, and the keys that move between them — are
 * `components/ui-sdk/command.ts`'s (`<hui-command-palette>`): HUI's own markup on a browser below the UI SDK's floor, and
 * the library's `<ui-command>` tree above it. This module keeps what the palette says and does: the categories, their
 * headings, the ranking and its cap, each row's icon and description, and the action a chosen row dispatches.
 */
import { html, type TemplateResult } from "lit";

import type { BotView } from "../lib/bots/bots.ts";
import { icons } from "../lib/icons.ts";
import type { HuiPage } from "../lib/pages.ts";
import type { SessionGroup, SessionView } from "../api/sessions.ts";
import "../components/ui-sdk/command.ts";
import type { CommandGroupView } from "../components/ui-sdk/command.ts";
import { SETTINGS_PAGES, type SettingsPage } from "./settings.ts";

export type CommandPaletteAction =
  | { kind: "page"; page: HuiPage }
  | { kind: "settings"; page: SettingsPage }
  | { kind: "bot"; bot: BotView }
  | { kind: "session"; session: SessionView };

export type CommandPaletteItem = {
  id: string;
  label: string;
  description: string;
  category: (typeof CATEGORIES)[number];
  searchText: string;
  action: CommandPaletteAction;
};

export type CommandPaletteProps = {
  open: boolean;
  query: string;
  activeIndex: number;
  pages: readonly HuiPage[];
  groups: readonly SessionGroup[];
  bots: readonly BotView[];
  onQuery: (query: string) => void;
  onActiveIndex: (index: number) => void;
  onSelect: (action: CommandPaletteAction) => void;
  onClose: () => void;
};

export function isCommandPaletteShortcut(
  event: Pick<KeyboardEvent, "altKey" | "ctrlKey" | "defaultPrevented" | "isComposing" | "key" | "metaKey">,
  isApplePlatform = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/u.test(navigator.platform),
): boolean {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.key.toLocaleLowerCase() !== "k") return false;
  return isApplePlatform
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

const DEFAULT_PAGE_IDS = ["new-session", "sessions", "cron", "plugins"] as const;
const CATEGORIES = ["navigation", "settings", "bots", "chats"] as const;
const CATEGORY_LABELS: Record<CommandPaletteItem["category"], string> = {
  navigation: "Navigation",
  settings: "Settings",
  bots: "Bots",
  chats: "Chats",
};

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase();
}

function pageItem(page: HuiPage): CommandPaletteItem {
  return {
    id: `page:${page.id}`,
    label: page.label,
    description: page.summary,
    category: "navigation",
    searchText: `${page.id} ${page.area} ${page.summary}`,
    action: { kind: "page", page },
  };
}

function settingsItem(page: (typeof SETTINGS_PAGES)[number]): CommandPaletteItem {
  return {
    id: `settings:${page.id}`,
    label: page.label,
    description: page.group || "Settings",
    category: "settings",
    searchText: `settings ${page.id} ${page.group}`,
    action: { kind: "settings", page: page.id },
  };
}

function botItem(bot: BotView): CommandPaletteItem {
  return {
    id: `bot:${bot.id}`,
    label: bot.name,
    description: bot.title ? `@${bot.handle} · ${bot.title}` : `@${bot.handle}`,
    category: "bots",
    searchText: bot.description ?? "",
    action: { kind: "bot", bot },
  };
}

function sessionItems(groups: readonly SessionGroup[]): CommandPaletteItem[] {
  return groups.flatMap((group) => group.sessions.map((session) => ({
    id: `session:${session.id}`,
    label: session.title,
    description: `${group.label} · ${session.cwd}`,
    category: "chats" as const,
    searchText: `${session.id} ${group.label} ${session.cwd} ${session.tool}`,
    action: { kind: "session" as const, session },
  })));
}

function rank(item: CommandPaletteItem, query: string): number {
  const label = normalize(item.label);
  if (label === query) return 3;
  if (label.startsWith(query)) return 2;
  return `${label} ${normalize(item.description)} ${normalize(item.searchText)}`.includes(query) ? 1 : 0;
}

export function commandPaletteItems(
  pages: readonly HuiPage[],
  groups: readonly SessionGroup[],
  query: string,
  bots: readonly BotView[] = [],
): readonly CommandPaletteItem[] {
  const defaults = DEFAULT_PAGE_IDS.flatMap((id) => {
    const page = pages.find((candidate) => candidate.id === id);
    return page ? [pageItem(page)] : [];
  });
  const settings = SETTINGS_PAGES.map(settingsItem);
  const settingsHome = { ...settings[0]!, id: "settings", label: "Settings", description: "Appearance and preferences" };
  const normalized = normalize(query);
  if (!normalized) return [...defaults, settingsHome];
  const defaultIds = new Set(defaults.map((item) => item.id));
  return [
    ...defaults,
    ...pages.map(pageItem).filter((item) => !defaultIds.has(item.id)),
    settingsHome,
    ...settings,
    ...bots.filter((bot) => !bot.archived).map(botItem),
    ...sessionItems(groups),
  ]
    .map((item) => ({ item, rank: rank(item, normalized) }))
    .filter((entry) => entry.rank > 0)
    .sort((left, right) => Number(left.item.category === "chats") - Number(right.item.category === "chats")
      || right.rank - left.rank
      || CATEGORIES.indexOf(left.item.category) - CATEGORIES.indexOf(right.item.category)
      || left.item.label.localeCompare(right.item.label))
    .slice(0, 30)
    .map((entry) => entry.item);
}

export function nextCommandPaletteIndex(
  current: number,
  length: number,
  key: "ArrowDown" | "ArrowUp",
): number {
  if (length === 0) return 0;
  return key === "ArrowDown"
    ? (current + 1) % length
    : (current - 1 + length) % length;
}

function itemIcon(item: CommandPaletteItem): TemplateResult {
  if (item.action.kind === "session") return html`${icons.fileText}`;
  if (item.action.kind === "bot") return html`${icons.messageSquare}`;
  if (item.action.kind === "settings") return html`${icons.settings}`;
  switch (item.action.page.id) {
    case "new-session": return html`${icons.plus}`;
    case "cron": return html`${icons.calendarClock}`;
    case "plugins": return html`${icons.plug}`;
    default: return html`${icons.fileText}`;
  }
}

export function renderCommandPalette(props: CommandPaletteProps): TemplateResult {
  if (!props.open) return html``;
  const items = commandPaletteItems(props.pages, props.groups, props.query, props.bots);
  const groups: CommandGroupView[] = [...new Set(items.map((item) => item.category))].map((category) => ({
    label: CATEGORY_LABELS[category],
    rows: items.filter((item) => item.category === category).map((item) => ({
      id: item.id,
      label: item.label,
      description: item.description,
      icon: itemIcon(item),
    })),
  }));
  const byId = new Map(items.map((item) => [item.id, item]));
  return html`<dialog
    class="command-palette-dialog"
    aria-labelledby="command-palette-label"
    @cancel=${(event: Event) => { event.preventDefault(); props.onClose(); }}
    @click=${(event: MouseEvent) => { if (event.target === event.currentTarget) props.onClose(); }}
  >
    <div class="cmd-palette">
      <label id="command-palette-label" class="cmd-palette__label" for="command-palette-input">Search or jump to…</label>
      <hui-command-palette
        .groups=${groups}
        .activeIndex=${props.activeIndex}
        .query=${props.query}
        .nextIndex=${nextCommandPaletteIndex}
        .onQuery=${props.onQuery}
        .onActiveIndex=${props.onActiveIndex}
        .onChoose=${(id: string) => {
          const item = byId.get(id);
          if (item) props.onSelect(item.action);
        }}
        .onClose=${props.onClose}
      ></hui-command-palette>
      <div class="cmd-palette__footer">
        <span><kbd>↑↓</kbd> Navigate</span>
        <span><kbd>↵</kbd> Select</span>
        <span><kbd>esc</kbd> Close</span>
      </div>
    </div>
  </dialog>`;
}
