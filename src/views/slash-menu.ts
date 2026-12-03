/**
 * The composer's slash menu: HUI commands, plugin actions, skills and prompt templates, grouped by source, with
 * local paths after them. It ranks and groups the options and names their ids; the composer owns the query, the active
 * option and loading the catalog, and `components/ui-sdk/listbox.ts` draws the list.
 */
import { html, nothing } from "lit";
import type { ComposerCommand } from "../lib/composer/slash-commands.ts";
import { commandReference } from "../lib/composer/command-references.ts";
import type { LocalPathSuggestion } from "../lib/local-paths.ts";
import { icons } from "../lib/icons.ts";
import { listboxOptionId, renderListbox, type ListboxGroup } from "../components/ui-sdk/listbox.ts";

export type SlashMenuProps = {
  id?: string;
  open: boolean;
  commands: readonly ComposerCommand[];
  catalog?: readonly ComposerCommand[];
  paths?: readonly LocalPathSuggestion[];
  pathsLoading?: boolean;
  pathsError?: string;
  onSelectPath?: (path: LocalPathSuggestion) => void;
  onRetryPaths?: () => void;
  activeIndex: number;
  loading: boolean;
  error: string;
  streaming: boolean;
  onSelect: (command: ComposerCommand) => void;
  onRetry: () => void;
  browseSession?: boolean;
};

export const SLASH_MENU_ID = "composer-slash-commands";
const labels = { hui: "HUI", extension: "Plugin actions", skill: "Skills", prompt: "Prompt templates" };

/** One section per source, in the order the ranked commands reach it, so the active option stays the first drawn. */
function orderedGroups(commands: readonly ComposerCommand[]) {
  const indexed = commands.map((command, index) => ({ command, index }));
  return [...new Set(commands.map((command) => command.source))]
    .map((source) => ({ source, entries: indexed.filter((entry) => entry.command.source === source) }));
}

/** What a picked option means: a command to insert, or a local path to complete. */
type SlashMenuPick = { kind: "command"; command: ComposerCommand } | { kind: "path"; path: LocalPathSuggestion };

export function renderSlashMenu(props: SlashMenuProps) {
  if (!props.open) return nothing;
  const menuId = props.id ?? SLASH_MENU_ID;
  const groups: ListboxGroup<SlashMenuPick>[] = orderedGroups(props.commands).map(({ source, entries }) => ({
    label: labels[source],
    options: entries.map(({ command, index }) => ({
      id: listboxOptionId(menuId, index),
      label: commandReference(command, props.catalog ?? props.commands),
      description: command.description,
      title: command.description,
      icon: source === "extension" ? icons.terminal : source === "skill" ? icons.book : icons.fileText,
      value: { kind: "command", command },
    })),
  }));
  if (props.paths) {
    groups.push({
      label: "Files and folders",
      status: html`${props.pathsLoading ? html`<div class="slash-menu__status" role="status">Loading local paths…</div>` : nothing}
        ${props.pathsError ? html`<div class="slash-menu__status" role="alert">${props.pathsError}<button type="button" class="btn btn--sm" @click=${props.onRetryPaths}>Retry paths</button></div>` : nothing}
        ${!props.pathsLoading && !props.pathsError && !props.paths.length ? html`<div class="slash-menu__status">No matching local paths.</div>` : nothing}`,
      options: props.paths.map((path, index) => ({
        id: listboxOptionId(menuId, props.commands.length + index),
        label: path.path,
        description: path.kind,
        icon: path.kind === "directory" ? icons.folder : icons.fileText,
        value: { kind: "path", path },
      })),
    });
  }
  return html`
    <div class="slash-menu">
      <div class="slash-menu__scroll">
        ${props.loading ? html`<div class="slash-menu__status" role="status">Loading commands…</div>` : nothing}
        ${props.error ? html`<div class="slash-menu__status" role="alert">${props.error}
          <button type="button" class="btn btn--sm" @click=${props.onRetry}>Retry commands</button>
        </div>` : nothing}
        ${!props.browseSession && !props.loading && !props.error && !props.commands.length && !props.paths?.length && !props.pathsLoading ? html`<div class="slash-menu__status" role="status">No matching commands or paths.</div>` : nothing}
        ${renderListbox<SlashMenuPick>({
          id: menuId,
          label: "Commands and paths",
          busy: props.loading || props.pathsLoading,
          groups,
          activeId: listboxOptionId(menuId, props.activeIndex),
          onPick: (pick) => {
            if (pick.kind === "command") props.onSelect(pick.command);
            else props.onSelectPath?.(pick.path);
          },
        })}
        ${props.browseSession ? html`<div class="slash-menu__status">Start a session to load project skills, prompts and extension commands.</div>
          <button type="submit" value="commands" class="slash-menu-item"><span class="slash-menu-icon" aria-hidden="true">${icons.terminal}</span><span class="slash-menu-name">Start session & browse commands</span></button>` : nothing}
        ${props.streaming ? html`<div class="slash-menu__status">Skills and templates can be queued. Run extension commands after this turn.</div>` : nothing}
      </div>
    </div>`;
}
