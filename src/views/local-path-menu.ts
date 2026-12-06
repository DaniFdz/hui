/**
 * The composer's list for `@` mentions: the bots a mention tags, then local files and folders, in one unlabelled group
 * so the listbox holds them directly. It renders the options and their ids only; the composer owns the query, the
 * active option and the lookups, and `components/ui-sdk/listbox.ts` draws the list.
 */
import { html, nothing } from "lit";
import { icons } from "../lib/icons.ts";
import type { LocalPathSuggestion } from "../lib/local-paths.ts";
import { listboxOptionId, renderListbox, type ListboxOption } from "../components/ui-sdk/listbox.ts";
import { renderBotAvatar } from "./bots.ts";

export type LocalPathMenuProps = {
  id?: string;
  open: boolean;
  paths: readonly LocalPathSuggestion[];
  activeIndex: number;
  loading: boolean;
  error: string;
  onSelect: (path: LocalPathSuggestion) => void;
  onRetry: () => void;
};

export const LOCAL_PATH_MENU_ID = "composer-local-paths";

/** One mention's drawing: a bot's face, or a folder or file glyph, then what the row says. */
function suggestionOption(suggestion: LocalPathSuggestion, id: string): ListboxOption<LocalPathSuggestion> {
  if (suggestion.kind === "bot") {
    const { bot } = suggestion;
    return {
      id,
      label: `@${suggestion.path}`,
      description: bot.title ? `${bot.name} · ${bot.title}` : bot.name,
      icon: renderBotAvatar(bot, "sm"),
      iconClass: "mention-menu__face",
      value: suggestion,
    };
  }
  return {
    id,
    label: suggestion.path,
    description: suggestion.kind,
    icon: suggestion.kind === "directory" ? icons.folder : icons.fileText,
    value: suggestion,
  };
}

export function renderLocalPathMenu(props: LocalPathMenuProps) {
  if (!props.open) return nothing;
  const menuId = props.id ?? LOCAL_PATH_MENU_ID;
  const bots = props.paths.some((suggestion) => suggestion.kind === "bot");
  return html`
    <div class="slash-menu mention-menu">
      <div class="slash-menu__scroll">
        ${props.loading ? html`<div class="slash-menu__status" role="status">Loading local paths…</div>` : nothing}
        ${props.error ? html`<div class="slash-menu__status" role="alert">${props.error}
          <button type="button" class="btn btn--sm" @click=${props.onRetry}>Retry paths</button>
        </div>` : nothing}
        ${!props.loading && !props.error && !props.paths.length
          ? html`<div class="slash-menu__status" role="status">No matching local paths.</div>`
          : nothing}
        ${renderListbox<LocalPathSuggestion>({
          id: menuId,
          label: bots ? "Bots and local paths" : "Local paths",
          busy: props.loading,
          groups: [{ options: props.paths.map((path, index) => suggestionOption(path, listboxOptionId(menuId, index))) }],
          activeId: listboxOptionId(menuId, props.activeIndex),
          onPick: (path) => props.onSelect(path),
        })}
      </div>
    </div>`;
}
