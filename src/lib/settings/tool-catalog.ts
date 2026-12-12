/**
 * What Settings → Tools says at a glance and how the Tool catalog groups its rows. Both read only what HUI already
 * holds: the cards come from the saved settings, so they cannot drift from the sections they summarise, and the
 * groups come from the catalog the gateway returned. Pure so the wording and the grouping stay testable.
 */
import type { ToolCatalogEntry } from "../../api/schema/tools.ts";
import type { Settings, VscodeProviderPreference } from "./settings.ts";

/** The Tools page sections an overview card jumps to; every one carries this `data-settings-section`. */
export type ToolSectionId = "browser" | "screen" | "codemode" | "notifications" | "questions" | "vscode";

/** The dot a status carries: on, off, or a value that is neither. */
export type ToolTone = "ok" | "off" | "accent";

export type ToolOverviewCard = {
  section: ToolSectionId;
  title: string;
  /** What the tool is set to right now, in the operator's words ("On · headless", "15 minutes"). */
  value: string;
  /** What the tool does, so a card reads without opening its section. */
  note: string;
  tone: ToolTone;
};

const VSCODE_CHOICE_LABELS: Record<VscodeProviderPreference, string> = {
  auto: "Automatic",
  desktop: "Your VS Code",
  managed: "HUI's server",
  configured: "Custom path",
  path: "Found on PATH",
};

/** "Off" or "15 minutes", as the question timeout is named everywhere. */
export function questionTimeoutLabel(minutes: number): string {
  return minutes > 0 ? `${minutes} minutes` : "Off";
}

/** The VS Code the Work pane would pick, from the saved choice alone (status comes from its own section). */
export function vscodeChoiceLabel(settings: Settings["vscode"]): string {
  if (settings.executable) return "Custom path";
  return VSCODE_CHOICE_LABELS[settings.provider] ?? VSCODE_CHOICE_LABELS.auto;
}

/** One compact card per built-in tool: what it is set to now, and where its settings are. */
export function toolOverviewCards(settings: Settings): ToolOverviewCard[] {
  const browser = settings.browser;
  const timeout = settings.questions.timeoutMinutes;
  return [
    {
      section: "browser",
      title: "Browser",
      value: browser.enabled ? (browser.headless ? "On · headless" : "On · visible window") : "Off",
      note: "HUI's own Chromium, its own profile.",
      tone: browser.enabled ? "ok" : "off",
    },
    {
      section: "screen",
      title: "Screen",
      value: settings.screen.enabled ? "On" : "Off",
      note: "Look at this machine's own desktop.",
      tone: settings.screen.enabled ? "ok" : "off",
    },
    {
      section: "codemode",
      title: "Codemode",
      value: settings.codemode.enabled ? "On" : "Off",
      note: "One script that calls the other tools.",
      tone: settings.codemode.enabled ? "ok" : "off",
    },
    {
      section: "notifications",
      title: "Notification tool",
      value: settings.notifications.tool ? "On" : "Off",
      note: "A desktop notification from the agent.",
      tone: settings.notifications.tool ? "ok" : "off",
    },
    {
      section: "questions",
      title: "Question timeout",
      value: questionTimeoutLabel(timeout),
      note: "How long a question card waits for you.",
      tone: timeout > 0 ? "accent" : "off",
    },
    {
      section: "vscode",
      title: "VS Code",
      value: vscodeChoiceLabel(settings.vscode),
      note: "Editor and server, opened on demand.",
      tone: "accent",
    },
  ];
}

/** Tools of one source, as the catalog draws them: a header per source, its tools in the order the gateway sent. */
export type CatalogSourceGroup = {
  source: string;
  tools: ToolCatalogEntry[];
};

/** Groups a catalog by source, sources in alphabetical order; a tool's own order within its source is kept. */
export function groupCatalogBySource(tools: readonly ToolCatalogEntry[]): CatalogSourceGroup[] {
  const groups = new Map<string, ToolCatalogEntry[]>();
  for (const tool of tools) {
    const group = groups.get(tool.source);
    if (group) group.push(tool);
    else groups.set(tool.source, [tool]);
  }
  return [...groups]
    .map(([source, entries]) => ({ source, tools: entries }))
    .sort((left, right) => left.source.localeCompare(right.source));
}
