/**
 * The Settings destination: its auxiliary sidebar (search, page list and save status) and the render
 * functions for the built-in pages, drawn inside the shared app shell's sidebar and main regions. Edits leave through
 * prop callbacks to the app; the pi-backed pages only report pi's configuration, and self-contained sections
 * (providers, model routes, integrations, tools, browser, workers, calls) are their own elements. Every page draws its
 * anatomy through the one vocabulary in settings-layout.ts, so this file passes content and never a layout class.
 */
import { html, nothing, type TemplateResult } from "lit";
import { TERMINAL_FONTS, normalizeTerminalFont, terminalFontStack } from "../lib/terminal/font.ts";
import { ACCENTS, STYLES, TEXT_SCALE_STOPS, TYPEFACES, normalizeStyle, styleChange } from "../lib/theme/appearance.ts";
import { modeIsSelectable, THEME_MODES, type ThemeMode, type ThemeVariant } from "../lib/theme/theme.ts";
import { QUESTION_TIMEOUTS, type Settings } from "../lib/settings/settings.ts";
import { MESSAGE_WIDTHS, SEND_SHORTCUTS, type ChatAppearance, type DeviceAppearance } from "../lib/appearance/store.ts";
import { useModelRoles } from "../lib/provider-choices.ts";
import { PI_THINKING_LEVELS, THINKING_LABELS } from "../lib/thinking.ts";
import { closeEffortSelector, placeEffortPanel, renderEffortSelector } from "./effort-selector.ts";
import { SETTINGS_COPY, SETTINGS_GROUPS, SETTINGS_PAGES, describePushDevices, type SettingsPage } from "../lib/settings/pages.ts";
import type { PowerState, PowerStatus } from "../api/schema/power.ts";
import type { ThemePreview } from "../lib/theme/theme-store.ts";
import type { ThemeSwatches } from "../lib/theme/shadcn-theme.ts";
import { skillIsEnabled, type PiMutationState, type PiSnapshot } from "../lib/pi.ts";
import type { GatewayHealth, WorkspaceInspection } from "../api/control-surfaces.ts";
import { lastSeenLabel, type GatewayView } from "../lib/gateways/gateway-list.ts";
import type { PushDeviceState } from "../lib/notifications/web-push.ts";
import { formatGatewayUptime } from "../lib/gateway-presentation.ts";
import type { ObservabilitySnapshot } from "../api/observability.ts";
import { icons } from "../lib/icons.ts";
import { renderListFilter } from "../components/list-filter.ts";
import { cardGridStyle } from "../lib/card-grid.ts";
import { focusSettingsSectionHeading, scrollSettingsSection } from "../lib/settings-section-scroll.ts";
import { questionTimeoutLabel, toolOverviewCards, type ToolOverviewCard } from "../lib/settings/tool-catalog.ts";
// The custom accent swatch: HUI's control, the SDK's colour picker once it loads (src/components/ui-sdk/color-field.ts).
import "../components/ui-sdk/color-field.ts";
import {
  renderSettingsChoice,
  renderSettingsInput,
  renderSettingsIntro,
  renderSettingsMuted,
  renderSettingsRow,
  renderSettingsRows,
  renderSettingsSection,
  renderSettingsState,
  renderSettingsStatus,
  renderSettingsStatusDot,
  renderSettingsSwitch,
  renderSettingsValue,
  type SettingsTone,
} from "./settings-layout.ts";
import "../components/settings/tools.ts";
import "../components/settings/browser.ts";
import "../components/settings/vscode.ts";
import "../components/settings/jira.ts";
import "../components/settings/calls.ts";
import "../components/settings/dictation.ts";
import "../components/settings/voice.ts";
import "../components/settings/github.ts";
import "../components/settings/datadog.ts";
import "../components/settings/providers.ts";
import "../components/settings/local-providers.ts";
import "../components/settings/subagent-routes.ts";
import "../components/settings/workers.ts";
import "../components/settings/extensions.ts";
import { renderAutomationPage, type AutomationProps } from "./settings-automation.ts";
import { renderWorktreesPage, type WorktreesPageProps } from "./worktrees.ts";
import { renderFactorySettingsPage, type FactorySettingsProps } from "./settings-factory.ts";
import { renderSessionsPage, type SessionsPageProps } from "./sessions.ts";
import { closeContainingDrawer, toggleDesktopSidebar } from "./shell.ts";
import { loadViewAssets } from "../lib/view-assets.ts";

export { filterSettingsPages, SETTINGS_PAGES, type SettingsPage } from "../lib/settings/pages.ts";

loadViewAssets(() => import("../styles/openclaw-workspaces.css"));

export type SettingsProps = AutomationProps & {
  page: SettingsPage;
  /** Settings → Factory: its pools, pipelines, node routes and group defaults. */
  factorySettings: FactorySettingsProps;
  worktrees: WorktreesPageProps;
  /** The Sessions registry, shown inside Settings → Sessions. */
  sessionsPage: SessionsPageProps;
  /** `undefined` while loading, so an empty list is never shown as "none". */
  pi: PiSnapshot | undefined;
  piLoading: boolean;
  piError: string;
  health: GatewayHealth | undefined;
  healthError: string;
  /** Unknown while loading or unreachable; `null` when the gateway is not on macOS. */
  power: PowerStatus | null | undefined;
  workspaces: WorkspaceInspection | undefined;
  workspaceError: string;
  observability: ObservabilitySnapshot | undefined;
  observabilityError: string;
  /** A Work pane exists to show an extension panel in. */
  canOpenExtensionPanel: boolean;
  /** This device's gateways: the one serving this page first, then the saved ones. */
  gateways: readonly GatewayView[];
  /** Opens the Add gateway dialog, also reachable from the sidebar's gateway menu. */
  onAddGateway: () => void;
  /** Opens the Edit gateway dialog on one row. */
  onEditGateway: (gateway: GatewayView) => void;
  onSwitchGateway: (url: string) => void;
  onRemoveGateway: (url: string) => void;
  onRetryGateway: (url: string) => void;
  onRefreshObservability: () => void;
  onExportDiagnostics: () => void;
  onRetryPi: () => void;
  onSelectPage: (page: SettingsPage) => void;
  previews: readonly ThemePreview[];
  settings: Settings;
  /** This device's style, theme, accent, typefaces, text size and chat preferences: never the gateway's. */
  appearance: DeviceAppearance;
  /** The browser refused to store this device's appearance, so the change is gone after a reload. */
  appearanceSaveFailed: boolean;
  themeId: string;
  variant: ThemeVariant;
  saveFailed: boolean;
  importNote: string;
  importFailed: boolean;
  onSelectTheme: (id: string) => void;
  onSelectMode: (mode: ThemeMode) => void;
  onSelectAccent: (accent: string) => void;
  onChangeBranchPrefix: (prefix: string) => void;
  onChangeAppearance: (next: Partial<DeviceAppearance>) => void;
  onChangeChat: (next: ChatAppearance) => void;
  /** Resolves once the settings write lands, so the Browser section can re-read status. */
  onChangeBrowser: (next: Settings["browser"]) => Promise<unknown> | void;
  /** Resolves once the settings write lands, so the VS Code section can re-read status. */
  onChangeVscode: (next: Settings["vscode"]) => Promise<unknown> | void;
  onChangeCodemode: (next: Settings["codemode"]) => void;
  onChangeScreen: (next: Settings["screen"]) => void;
  onChangeNotifications: (next: Settings["notifications"]) => void;
  /** Resolves once the saved ntfy relay lands, so the test button never reports the previous topic. */
  onSaveNtfy: (ntfy: Settings["notifications"]["ntfy"]) => Promise<boolean>;
  /** Saves the relay the form names, publishes one test message, and reports through the shell toast. */
  onTestNtfy: (ntfy: Settings["notifications"]["ntfy"]) => Promise<void>;
  onCopyNtfyAddress: () => void;
  /** What this browser can do about Web Push; the controller reads it from the page, never from the gateway. */
  pushDevice: PushDeviceState;
  /** Whether this device already subscribed, so the button offers the other direction after a reload. */
  pushSubscribed: boolean;
  /** How many devices the gateway pushes to; `undefined` until it answers. */
  pushDevices: number | undefined;
  /** A failed read of the push state, shown instead of a count the gateway did not give. */
  pushStatusError: string;
  onEnablePush: () => void;
  onDisablePush: () => void;
  onTestPush: () => void;
  onChangeQuestions: (next: Settings["questions"]) => void;
  onChangeSessions: (next: Settings["sessions"]) => void;
  onChangeModels: (next: Settings["models"]) => void;
  /** Opens New Session the way the app's own New Session control does. */
  onStartChat: () => void;
  onSaveSubagentRoute: (route: Settings["models"]["routes"][number], originalName?: string) => Promise<boolean>;
  onChangeCalls: (next: Settings["calls"]) => void;
  onChangeDictation: (next: Settings["dictation"]) => Promise<unknown> | void;
  onChangeVoice: (next: Settings["voice"]) => void;
  onChangePower: (next: Settings["power"]) => void;
  onSetLidAwake: (on: boolean) => void;
  onImportTheme: (url: string) => void;
  onClose: () => void;
  piOperation?: PiMutationState;
  piRemoveCandidate: string;
  onInstallPackage: (url: string) => void;
  onRequestRemovePackage: (source: string) => void;
  onCancelRemovePackage: () => void;
  onConfirmRemovePackage: (source: string) => void;
  onInstallSkill: (url: string) => void;
  onSetSkillEnabled: (skill: PiSnapshot["skills"][number], enabled: boolean) => void;
  onSetPluginEnabled: (resource: PiSnapshot["settings"]["resources"][number], enabled: boolean) => void;
  onReadSkill: (skill: PiSnapshot["skills"][number]) => void;
  onReadPlugin: (resource: PiSnapshot["settings"]["resources"][number]) => void;
};

/** Swatches come from the theme file, so the inline style is data-driven. */
function renderThemeCard(
  preview: ThemePreview,
  selected: boolean,
  onSelect: (id: string) => void,
) {
  const swatches: (keyof ThemeSwatches)[] = ["accent", "text", "raised", "background"];
  return html`
    <button
      type="button"
      class="settings-theme-card ${selected ? "settings-theme-card--active" : ""}"
      aria-pressed=${String(selected)}
      @click=${() => onSelect(preview.id)}
    >
      <span class="settings-theme-card__palette" aria-hidden="true">
        ${swatches.slice(0, 3).map(
          (name) => html`<span class="settings-theme-card__chip" style="background: ${preview[name]}"></span>`,
        )}
      </span>
      <span class="settings-theme-card__label">${preview.name}</span>
    </button>
  `;
}

function renderImportRow(props: SettingsProps) {
  return renderSettingsRow({
    stacked: true,
    description: html`<span class="settings-theme-import__inline-hint" id="theme-import-hint">Choose <strong>Import</strong> to load a theme from tweakcn.</span>`,
    control: html`<form class="settings-theme-import" id="theme-import" hidden @submit=${onImportSubmit(props)}>
      <div class="settings-theme-import__copy">
        <div class="settings-theme-import__title">Import from tweakcn</div>
        <p class="settings-theme-import__hint">Paste a theme link or id. Saved to <code>~/.config/hui/themes/</code>.</p>
      </div>
      <a class="settings-theme-import__external" href="https://tweakcn.com/editor/theme" target="_blank" rel="noopener noreferrer">Browse tweakcn ${icons.externalLink}</a>
      <label class="settings-theme-import__field">
        <span class="settings-theme-import__label">Theme link</span>
        <input class="settings-theme-import__input" type="text" name="url" placeholder="https://tweakcn.com/themes/..." aria-label="tweakcn theme link"
          @input=${(event: Event) => {
            const input = event.currentTarget as HTMLInputElement;
            const button = input.form?.querySelector<HTMLButtonElement>('button[type="submit"]');
            if (button) button.disabled = !input.value.trim();
          }} />
      </label>
      <div class="settings-theme-import__actions"><button type="submit" class="btn btn--sm primary" disabled>Import theme</button></div>
      ${renderImportNote(props)}
    </form>`,
  });
}

function onImportSubmit(props: SettingsProps) {
  return (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement)) {
      return;
    }
    const input = form.elements.namedItem("url");
    if (input instanceof HTMLInputElement && input.value.trim()) {
      props.onImportTheme(input.value);
      input.value = "";
      const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (button) button.disabled = true;
    }
  };
}

function renderImportNote(props: SettingsProps) {
  if (!props.importNote) {
    return nothing;
  }
  return html`<p class="settings-theme-import__message settings-theme-import__message--${props.importFailed ? "error" : "success"}" role=${props.importFailed ? "alert" : "status"}>
    ${props.importNote}
  </p>`;
}

/** The device's style: type, corners and label voice. It never moves a colour, so the sections below keep theirs. */
function renderStyleSection(props: SettingsProps) {
  return renderSettingsSection({
    heading: "Style",
    body: renderSettingsRow({
      title: "Style",
      description: "Type, corners and label voice. Colors, theme and accent stay as you set them.",
      control: renderSettingsChoice({
        id: "settings-style",
        label: "Style",
        value: props.appearance.style,
        options: STYLES.map((style) => ({ value: style.id, label: style.label, description: style.note })),
        onChange: (style) => props.onChangeAppearance(styleChange(normalizeStyle(style), props.appearance)),
      }),
    }),
  });
}

function renderThemeSection(props: SettingsProps) {
  const selectable = modeIsSelectable(props.variant);
  // With a single-mode theme the preference is moot, so show what is actually
  // in effect rather than highlighting a button that does not match the screen.
  const shownMode = selectable ? props.appearance.themeMode : props.variant;
  const body = html`
    ${
      props.previews.length > 0
        ? renderSettingsRow({
            stacked: true,
            control: html`<div class="settings-theme-grid">
              ${props.previews.map((preview) =>
                renderThemeCard(preview, preview.id === props.themeId, props.onSelectTheme),
              )}
              <button type="button" class="settings-theme-card settings-theme-card--custom" aria-controls="theme-import" aria-expanded="false"
                @click=${(event: Event) => revealThemeImport(event.currentTarget)}>
                <span class="settings-theme-card__icon" aria-hidden="true">${icons.download}</span><span class="settings-theme-card__label">Import</span>
              </button>
            </div>`,
          })
        : nothing
    }
    ${renderSettingsRow({
      title: "Color mode",
      description: selectable
        ? "Follows your system setting unless you pick one."
        : `This theme only carries a ${props.variant} variant, so the mode follows the theme.`,
      control: html`
        <div class="settings-segmented" role="group" aria-label="Color mode">
          ${THEME_MODES.map(
            (mode) => html`
              <button
                type="button"
                class="settings-segmented__btn ${mode === shownMode ? "settings-segmented__btn--active" : ""}"
                aria-pressed=${String(mode === shownMode)}
                ?disabled=${!selectable}
                @click=${() => props.onSelectMode(mode)}
              >
                ${SETTINGS_COPY.modes[mode]}
              </button>
            `,
          )}
        </div>
      `,
    })}
    ${renderImportRow(props)}
  `;
  return renderSettingsSection({
    heading: "Theme",
    description: props.previews.length > 0
      ? "Choose a theme family for this device."
      : "No themes could be loaded; the built-in defaults are in use.",
    body,
  });
}

/** The Import card names the form it reveals, so it addresses it by id and puts the caret in its field. */
function revealThemeImport(target: EventTarget | null) {
  const button = target instanceof HTMLButtonElement ? target : undefined;
  const form = document.getElementById("theme-import");
  if (!(form instanceof HTMLFormElement)) return;
  form.hidden = false;
  const hint = document.getElementById("theme-import-hint");
  if (hint) hint.hidden = true;
  button?.setAttribute("aria-expanded", "true");
  form.querySelector<HTMLInputElement>("input")?.focus();
}

function renderAccentSection(props: SettingsProps) {
  const inherited = props.previews.find((preview) => preview.id === props.themeId)?.accent ?? "var(--accent)";
  const preset = ACCENTS.find((item) => item.value === props.appearance.accent);
  const custom = Boolean(props.appearance.accent && !preset);
  return renderSettingsSection({
    heading: "Accent",
    description: "Choose the accent color used by buttons, highlights and focus controls.",
    body: html`
      ${renderSettingsRow({
        stacked: true,
        control: html`<div class="settings-accent-swatches" role="group" aria-label="Accent color">
          ${ACCENTS.map((item) => html`<button
            type="button"
            class="settings-accent-swatch ${props.appearance.accent === item.value ? "settings-accent-swatch--active" : ""}"
            style=${`--settings-accent-swatch: ${item.value || inherited}`}
            aria-label=${item.label}
            aria-pressed=${String(props.appearance.accent === item.value)}
            data-hui-tooltip=${item.label}
            @click=${() => props.onSelectAccent(item.value)}
          >${props.appearance.accent === item.value
            ? html`<span class="settings-accent-swatch__check" aria-hidden="true">${icons.check}</span>`
            : item.id === "default"
              ? html`<span class="settings-accent-swatch__reset" aria-hidden="true">${icons.rotateCcw}</span>`
              : nothing}</button>`)}
          <span
            class="settings-accent-swatch settings-accent-swatch--custom ${custom ? "settings-accent-swatch--active" : ""}"
            style=${`--settings-accent-swatch: ${props.appearance.accent || "#ff5c5c"}`}
            data-hui-tooltip="Custom color"
          >
            <hui-color-field label="Custom accent color" .value=${props.appearance.accent || "#ff5c5c"}
              @change=${(event: Event) => props.onSelectAccent((event.currentTarget as HTMLElement & { value: string }).value)}></hui-color-field>
            <span class="settings-accent-swatch__picker" aria-hidden="true">${icons.pipette}</span>
          </span>
        </div>`,
      })}
      ${renderSettingsRow({
        title: "Current accent",
        description: "Stored on this device and applied over the active theme.",
        control: renderSettingsValue(preset?.label ?? "Custom color", { testId: "settings-current-accent" }),
      })}
    `,
  });
}

const terminalFontOptions = TERMINAL_FONTS.map((font) => ({
  value: font,
  label: font,
  labelStyle: `font-family: ${terminalFontStack(font)}`,
}));

function renderFontSection(props: SettingsProps) {
  const options = TYPEFACES.map((face) => ({
    value: face.id,
    label: face.label,
    description: face.note,
    labelStyle: `font-family: ${face.stack}`,
  }));
  return renderSettingsSection({
    heading: "Typography",
    body: html`
      ${renderSettingsRow({
        title: "Interface",
        description: "Chrome, navigation, settings, and controls.",
        control: renderSettingsChoice({
          id: "settings-font-ui",
          label: "Interface font",
          value: props.appearance.fontUi,
          options,
          searchable: true,
          onChange: (fontUi) => props.onChangeAppearance({
            fontUi: fontUi as DeviceAppearance["fontUi"],
            fontChat: props.appearance.fontChat,
            textScale: props.appearance.textScale,
          }),
        }),
      })}
      ${renderSettingsRow({
        title: "Chat prose",
        description: "Conversation messages and reading surfaces.",
        control: renderSettingsChoice({
          id: "settings-font-chat",
          label: "Chat prose font",
          value: props.appearance.fontChat,
          options,
          searchable: true,
          onChange: (fontChat) => props.onChangeAppearance({
            fontUi: props.appearance.fontUi,
            fontChat: fontChat as DeviceAppearance["fontChat"],
            textScale: props.appearance.textScale,
          }),
        }),
      })}
      ${renderSettingsRow({
        title: "Terminal",
        description: "Monospace or Nerd Font installed on this device. Type to use any family name.",
        control: renderSettingsChoice({
          id: "settings-font-terminal",
          label: "Terminal font",
          value: props.appearance.fontTerminal,
          options: terminalFontOptions,
          searchable: true,
          searchPlaceholder: "Search or type a font name",
          customOption: (query) => normalizeTerminalFont(query) === query
            ? { value: query, label: query, description: "Use this local font", labelStyle: `font-family: ${terminalFontStack(query)}` }
            : null,
          onChange: (fontTerminal) => props.onChangeAppearance({ fontTerminal }),
        }),
      })}
      ${renderSettingsRow({
        stacked: true,
        control: html`<div class="settings-typography-preview">
          <div class="settings-typography-preview__caption">HUI · A little clarity goes a long way</div>
          <p class="settings-typography-preview__prose">
            Good typography makes room for the conversation. Choose a face that feels comfortable to read.
          </p>
          <code class="settings-typography-preview__code">const greeting = "Hello, world!";</code>
          <div style=${`font-family: ${terminalFontStack(props.appearance.fontTerminal)}; margin-top: 16px; overflow-wrap: anywhere;`} aria-label="Terminal font preview">❯ ~/project ⎇ main &#xe0b0; &#xf07c; &#xf120; git status</div>
        </div>`,
      })}
    `,
  });
}

function renderTextSizeSection(props: SettingsProps) {
  return renderSettingsSection({
    heading: "Text size",
    description: "Scales every text size in the interface together. Using default: 100%.",
    body: renderSettingsRow({
      stacked: true,
      control: html`<div class="settings-text-scale">
        <div class="settings-text-scale__options" role="group" aria-label="Text size">
          ${TEXT_SCALE_STOPS.map(
            (stop) => html`
              <button
                type="button"
                class="settings-text-scale__btn ${stop === props.appearance.textScale ? "active" : ""}"
                aria-pressed=${String(stop === props.appearance.textScale)}
                @click=${() => props.onChangeAppearance({
                  fontUi: props.appearance.fontUi,
                  fontChat: props.appearance.fontChat,
                  textScale: stop,
                })}
              >
                <span class="settings-text-scale__sample">${SETTINGS_COPY.scales[stop]}</span>
                <span class="settings-text-scale__label">${stop}%</span>
              </button>
            `,
          )}
        </div>
      </div>`,
    }),
  });
}

function renderChatSection(props: SettingsProps) {
  const chat = props.appearance.chat;
  return renderSettingsSection({
    heading: "Chat",
    description: "Composer and conversation preferences, stored on this device.",
    body: html`
      ${renderSettingsRow({
        title: "Message width",
        description: "Controls the maximum width of the conversation and composer.",
        control: renderSettingsChoice({ label: "Message width", value: chat.messageWidth,
          options: MESSAGE_WIDTHS.map((width) => ({ value: width, label: SETTINGS_COPY.messageWidths[width] })),
          onChange: (value) => props.onChangeChat({ ...chat, messageWidth: value as ChatAppearance["messageWidth"] }) }),
      })}
      ${renderSettingsRow({
        title: "Send shortcut",
        description: "Choose whether Enter sends or inserts a new line.",
        control: renderSettingsChoice({ label: "Send shortcut", value: chat.sendShortcut,
          options: SEND_SHORTCUTS.map((shortcut) => ({ value: shortcut, label: SETTINGS_COPY.sendShortcuts[shortcut] })),
          onChange: (value) => props.onChangeChat({ ...chat, sendShortcut: value as ChatAppearance["sendShortcut"] }) }),
      })}
      ${renderSettingsRow({
        title: "GitHub link previews",
        description: "Show up to three cards for GitHub repositories, pull requests and issues after a message, using the GitHub login from Integrations.",
        control: renderSettingsSwitch({ label: "GitHub link previews", checked: chat.githubEmbeds,
          onChange: (checked) => props.onChangeChat({ ...chat, githubEmbeds: checked }) }),
      })}
      ${renderSettingsRow({
        title: "Datadog link previews",
        description: "Show up to three cards for Datadog share links and dashboard widgets after a message, through the orgs in Integrations. Drawing a widget makes Datadog keep a snapshot image at an unguessable link, as its own sharing does.",
        control: renderSettingsSwitch({ label: "Datadog link previews", checked: chat.datadogEmbeds,
          onChange: (checked) => props.onChangeChat({ ...chat, datadogEmbeds: checked }) }),
      })}
    `,
  });
}

/**
 * The pi-backed pages. Everything here is read from pi's own configuration, so
 * there is nothing to save: the dashboard reports, pi decides.
 */
export type PiSettingsState = "loading" | "error" | "ready" | "missing";

export function piSettingsState(props: Pick<SettingsProps, "pi" | "piLoading" | "piError">): PiSettingsState {
  if (props.pi) return "ready";
  if (props.piLoading) return "loading";
  if (props.piError) return "error";
  return "missing";
}

function renderPiMissing(props: SettingsProps) {
  const state = piSettingsState(props);
  if (state === "loading") {
    return renderSettingsState({ kind: "loading", content: "Reading pi configuration…" });
  }
  if (state === "error") {
    return renderSettingsState({
      kind: "error",
      content: html`<p>Could not read pi configuration: ${props.piError}</p>`,
      retry: { label: "Retry", onClick: props.onRetryPi },
    });
  }
  return renderSettingsState({ kind: "notice", content: "Pi configuration has not been loaded yet." });
}

function renderPiOrigin(props: SettingsProps) {
  if (!props.pi) {
    return nothing;
  }
  return html`${props.piError ? renderSettingsState({ kind: "error", content: html`Refresh failed: ${props.piError}` }) : nothing}${renderSettingsState({
    kind: "notice",
    content: html`Read from <code>${props.pi.settings.path}</code>
      ${props.pi.settings.exists ? nothing : html`(not written yet, so pi is on its defaults)`}.
      HUI never writes here.`,
  })}`;
}

function renderPiOperation(props: SettingsProps, kind: PiMutationState["kind"]) {
  const operation = props.piOperation;
  if (!operation || operation.kind !== kind) return nothing;
  return renderSettingsState({
    kind: operation.status === "error" ? "error" : "notice",
    className: `pi-operation pi-operation--${operation.status}`,
    content: html`<strong>${operation.status === "running" ? "Working…" : operation.status === "ok" ? "OK" : "Error"}</strong>
      <span>${operation.message}</span>`,
  });
}

function renderPiUrlForm(
  props: SettingsProps,
  label: string,
  placeholder: string,
  button: string,
  submit: (url: string) => void,
) {
  const running = props.piOperation?.status === "running";
  return renderSettingsRow({
    as: "form",
    className: "pi-install-form",
    onSubmit: (event: SubmitEvent) => {
      event.preventDefault();
      submit(String(new FormData(event.currentTarget as HTMLFormElement).get("url") ?? "").trim());
    },
    title: label,
    description: label === "Skill URL" ? "Use a clean HTTPS URL containing an Agent Skill." : "PI installs the matching npm source.",
    control: html`${renderSettingsInput({
      label,
      name: "url",
      type: "url",
      inputmode: "url",
      autocomplete: "url",
      placeholder,
      disabled: running,
    })}<button type="submit" class="btn" ?disabled=${running}>${button}</button>`,
  });
}

function renderSkillsPage(props: SettingsProps) {
  const pi = props.pi;
  if (!pi) {
    return renderPiMissing(props);
  }
  return html`
    ${renderSettingsIntro(html`
      PI skills and HUI defaults. Disable one to hide it from HUI runtimes while keeping its files
      and PI configuration intact. Changes apply when a session runtime next starts.
    `)}
    ${renderSettingsSection({
      heading: "Install from URL",
      description: "A short-lived low-cost PI agent installs one skill and HUI verifies that PI discovers it.",
      body: renderPiUrlForm(props, "Skill URL", "https://github.com/owner/skill", "Install skill", props.onInstallSkill),
    })}
    ${renderPiOperation(props, "skill-install")}
    ${pi.skills.length ? renderListFilter("Search skills") : nothing}
    ${renderSettingsSection({
      heading: "Installed skills",
      description: pi.skills.length === 1 ? "1 skill available" : `${pi.skills.length} skills available`,
      body: pi.skills.length === 0
        ? renderSettingsRow({
            title: "No skills found",
            description: `Searched ${pi.settings.skillRoots.join(", ")}`,
            control: renderSettingsMuted("—"),
          })
        : html`<div>
            ${pi.skills.map(
              (skill) => {
                const enabled = skillIsEnabled(skill, props.settings.disabledSkills);
                return renderSettingsRow({
                  as: "article",
                  className: "plugins-item",
                  controlClassName: "pi-package-actions",
                  data: { "data-filter": `${skill.name} ${skill.description} ${skill.tags?.join(" ") ?? ""}`, "data-hui-tooltip": skill.path },
                  title: html`${skill.name} ${skill.tags?.map((tag) => html`<span class="capability-badge">${tag}</span>`)}`,
                  description: html`${skill.description || "No description provided."}${skill.origin === "hui" ? html`<br /><span>Included with HUI · enabled by default · optional</span>` : nothing}`,
                  control: html`<button type="button" class="btn btn--icon pi-resource-read-button" aria-label=${`Read ${skill.name}`} data-hui-tooltip=${`Read ${skill.name}`} @click=${() => props.onReadSkill(skill)}>${icons.eye}</button>
                    ${skill.origin === "hui" ? nothing : html`<a class="btn btn--icon pi-resource-read-button" href=${`vscode://file${skill.path.split("/").map(encodeURIComponent).join("/")}`} aria-label=${`Edit ${skill.name} in VS Code`} data-hui-tooltip=${`Edit ${skill.name} in VS Code`}>${icons.edit}</a>`}
                    ${renderSettingsSwitch({
                      label: `Enable ${skill.name} in HUI`,
                      checked: enabled,
                      onChange: (checked) => props.onSetSkillEnabled(skill, checked),
                    })}`,
                });
              },
            )}
          </div>`,
    })}
    ${renderPiOrigin(props)}
  `;
}

/** One section per external service: Jira, GitHub, then Datadog. */
function renderIntegrationsPage() {
  return html`
    ${renderSettingsIntro(SETTINGS_COPY.intros.integrations)}
    <hui-jira-settings></hui-jira-settings>
    <hui-github-settings></hui-github-settings>
    <hui-datadog-settings></hui-datadog-settings>
  `;
}

/** A card's dot, in the tones the shared status element already knows. */
function overviewTone(card: ToolOverviewCard): SettingsTone {
  return card.tone === "ok" ? "ok" : card.tone === "accent" ? "accent" : "muted";
}

/**
 * The Tools page opens on what each of HUI's tools is set to, one card per tool, so the page reads before it is
 * scrolled. Each card is a link to the section that changes it and carries the value its switch writes; both come
 * from the same saved settings, so a card cannot say something its section does not.
 */
function renderToolsOverview(props: SettingsProps) {
  const cards = toolOverviewCards(props.settings);
  return renderSettingsSection({
    section: "overview",
    heading: "At a glance",
    description: html`What each of HUI's tools is set to right now. Open a card to jump to its settings; what sessions actually get is in the <a class="tools-inline-link" href="/settings/tool-catalog" @click=${(event: Event) => {
      event.preventDefault();
      props.onSelectPage("tool-catalog");
    }}>Tool catalog</a>.`,
    // Each card is its own surface on a wide screen and the list is the surface on a phone: a card around the cards
    // would put their text one border deeper than every row on the page.
    card: "none",
    reason: "the overview's cards are the surfaces, and its phone list is one",
    body: html`<div class="tools-overview hui-card-grid" style=${cardGridStyle(cards.length)}>${cards.map((card) => html`
      <a
        class="tools-overview__card"
        href=${"#" + card.section}
        data-tone=${card.tone}
        data-settings-section-link=${card.section}
        aria-label=${`${card.title}: ${card.value}`}
        @click=${(event: Event) => jumpToSettingsSection(event, card.section)}
      >
        <span class="tools-overview__card-head">
          <span class="tools-overview__card-title">${card.title}</span>
          <span class="tools-overview__card-jump" aria-hidden="true">${icons.chevronDown}</span>
        </span>
        ${renderSettingsStatus({ tone: overviewTone(card), label: card.value, role: "note" })}
        <span class="tools-overview__card-note">${card.note}</span>
      </a>`)}</div>`,
  });
}

/**
 * An overview card jumps to its section and leaves focus on that section's heading, so the jump reaches a screen
 * reader too. The section is kept in place while content above it loads (settings-section-scroll.ts).
 */
function jumpToSettingsSection(event: Event, section: string) {
  if (!(event.currentTarget instanceof HTMLElement)) return;
  event.preventDefault();
  focusSettingsSectionHeading(document, section);
  scrollSettingsSection(document, section);
}

function renderToolsPage(props: SettingsProps) {
  return html`
    ${renderSettingsIntro("HUI's own tools: the managed browser, the screen, codemode, desktop notifications and question cards, and the VS Code server. Each section says what it is set to.")}
    ${renderToolsOverview(props)}
    <hui-browser-settings .settings=${props.settings.browser} .onChange=${props.onChangeBrowser}></hui-browser-settings>
    ${renderSettingsSection({
      section: "screen",
      heading: "Screen",
      actions: renderSettingsStatus({ tone: props.settings.screen.enabled ? "ok" : "muted", label: props.settings.screen.enabled ? "On" : "Off" }),
      description: "Agents can look at this gateway's own desktop, read-only, the machine their commands run on. Nothing is stored and nothing can be clicked.",
      body: renderSettingsRow({
        title: "Screen tool",
        description: "Offer the screen tool to every session, from its next request, so an agent can see what this machine shows. It reads one still or waits for the screen to change; a still stays in the conversation it was taken in, like any image it presents. Off by default.",
        control: renderSettingsSwitch({ label: "Screen tool", checked: props.settings.screen.enabled, onChange: (enabled) => props.onChangeScreen({ enabled }) }),
      }),
    })}
    ${renderSettingsSection({
      section: "codemode",
      heading: "Codemode",
      actions: renderSettingsStatus({ tone: props.settings.codemode.enabled ? "ok" : "muted", label: props.settings.codemode.enabled ? "On" : "Off" }),
      description: "Agents can write one JavaScript script that calls their other tools, several at once, and get back only what the script prints. The chat shows each script as one card with the calls it made.",
      body: renderSettingsRow({
        title: "Codemode tool",
        description: "Offer codemode to every session, from its next request. A script that is already running finishes. Sessions still on the older PI worker don't get it.",
        control: renderSettingsSwitch({ label: "Codemode tool", checked: props.settings.codemode.enabled, onChange: (enabled) => props.onChangeCodemode({ enabled }) }),
      }),
    })}
    ${renderSettingsSection({
      section: "notifications",
      heading: "Notifications",
      actions: renderSettingsStatus({ tone: props.settings.notifications.tool ? "ok" : "muted", label: props.settings.notifications.tool ? "On" : "Off" }),
      description: "Agents can send you a desktop notification that opens their chat, through the HUI app on macOS.",
      body: renderSettingsRow({
        title: "Notification tool",
        description: "Offer notify_user to every session from its next request. A bot's own tool settings can still turn it off. Sessions still on the older PI worker list it but can't use it while this is off.",
        control: renderSettingsSwitch({ label: "Notification tool", checked: props.settings.notifications.tool, onChange: (tool) => props.onChangeNotifications({ ...props.settings.notifications, tool }) }),
      }),
    })}
    ${renderSettingsSection({
      section: "questions",
      heading: "Questions",
      actions: renderSettingsStatus({ tone: props.settings.questions.timeoutMinutes > 0 ? "accent" : "muted", label: questionTimeoutLabel(props.settings.questions.timeoutMinutes) }),
      description: "When an agent asks you questions in a card and you are away, it can go on without your answer.",
      body: renderSettingsRow({
        title: "Question timeout",
        description: "How long a question card waits for you. Then the agent continues without your answer, told to take its recommended option and list the decisions still open for you in your final reply. Applies to questions asked from now on.",
        control: renderSettingsChoice({ label: "Question timeout", value: String(props.settings.questions.timeoutMinutes),
          options: QUESTION_TIMEOUTS.map((minutes) => ({ value: String(minutes), label: minutes ? `${minutes} minutes` : "Off" })),
          onChange: (value) => props.onChangeQuestions({ timeoutMinutes: Number(value) }) }),
      }),
    })}
    ${renderSettingsSection({
      section: "supervisor",
      heading: "Supervisor",
      description: "An Autonomous session that stops is continued by HUI's supervisor, in the gateway: no bot's chat is written to and no bot turn is spent. It never answers a question that is yours — a credential, a merge, a deploy or a product decision stays on your dashboard.",
      body: html`${renderSettingsRow({
        title: "How it decides",
        description: "Auto asks the `supervisor` route, or the utility model when no such route is set, what to do next. Rules only resumes a run HUI lost and escalates when the session runs out of room, without spending a model call.",
        control: renderSettingsChoice({ label: "How HUI's supervisor decides", value: props.settings.sessions.supervisorMode,
          options: [{ value: "auto", label: "Auto" }, { value: "rules-only", label: "Rules only" }],
          onChange: (value) => props.onChangeSessions({ ...props.settings.sessions, supervisorMode: value === "rules-only" ? "rules-only" : "auto" }) }),
      })}${renderSettingsRow({
        title: "How new sessions start",
        description: "What New session offers a session nobody picks a mode for. Off is the default: the session waits for you, and no supervisor continues it. Autonomous drives the task to a verified outcome on its own, and reports when it is done.",
        control: renderSettingsChoice({ label: "Autonomous mode for new sessions", value: props.settings.sessions.autonomousDefault,
          options: [{ value: "off", label: "Off" }, { value: "autonomous", label: "Autonomous" }],
          onChange: (value) => props.onChangeSessions({ ...props.settings.sessions, autonomousDefault: value === "autonomous" ? "autonomous" : "off" }) }),
      })}`,
    })}
    <hui-dictation-settings .settings=${props.settings.dictation} .onChange=${props.onChangeDictation}></hui-dictation-settings>
    <hui-vscode-settings .settings=${props.settings.vscode} .onChange=${props.onChangeVscode}></hui-vscode-settings>
`;
}

/** The Tool catalog: what sessions get and what one running session has loaded, with no settings of its own. */
function renderToolCatalogPage(props: SettingsProps) {
  return html`
    ${renderSettingsIntro("The tools HUI and PI ship, the PI sources configured on this machine, and HUI's default prompt. Inspect a running session for its live tools and assembled prompt.")}
    ${renderListFilter("Search tools")}
    <hui-tools-settings .sessions=${props.sessions.filter((session) => !session.bot)}></hui-tools-settings>`;
}

/** Settings → Models → Calls: GPT-Live through the ChatGPT login above. */
function renderCallsSection(props: SettingsProps) {
  return html`<hui-call-settings .calls=${props.settings.calls} .onChange=${props.onChangeCalls}></hui-call-settings>`;
}

/** The Model providers area: the setup wizard and the folded local model servers share one section, as main's Models
 * page expects. A verified model fills the roles new sessions use where nothing is chosen yet; existing choices are
 * never overwritten. */
function renderProviderSection(props: SettingsProps) {
  // The provider element draws its own heading inside itself so a sign-in keeps its focus; the section therefore
  // declines the card and the header, as the layout module allows only with a reason.
  return renderSettingsSection({
    className: "hui-providers",
    card: "none",
    reason: "hui-provider-settings owns its own heading and focus restoration",
    body: html`<hui-provider-settings
    @providers-changed=${props.onRetryPi}
    .onUseModel=${(target: string) => {
      const next = useModelRoles(props.settings.models, target);
      props.onChangeModels({ ...props.settings.models, primary: next.primary, utility: next.utility });
      return next;
    }}
    .onStartChat=${props.onStartChat}
  ></hui-provider-settings><hui-local-provider-settings></hui-local-provider-settings>`,
  });
}

function renderModelsPage(props: SettingsProps) {
  const pi = props.pi;
  // One template shape with or without PI's configuration: the intro joins it once the catalog lands, but the
  // provider wizard keeps its element, so a sign-in opened while the page was loading is never closed underfoot.
  return html`
    ${pi ? renderSettingsIntro("Connect providers and choose models without changing PI's configuration. Three roles: the primary model does the real work, the utility model the quick work, and GPT-Live (Calls, below) talks on calls. Default reasoning is the effort new sessions start with.") : nothing}
    <div class="settings-stack">
      ${renderProviderSection(props)}
      ${pi ? renderModelRouting(props, pi) : html`${renderCallsSection(props)}${renderPiMissing(props)}`}
    </div>
  `;
}

/** The half of Models that waits for PI: model routing, subagent routes, the catalog and its diagnostics. */
function renderModelRouting(props: SettingsProps, pi: NonNullable<SettingsProps["pi"]>) {
  const model = pi.model;
  const modelOptions = [
    { value: "", label: "Use PI default" },
    ...model.catalog.map((entry) => ({ value: `${entry.provider}/${entry.id}`, label: entry.name })),
  ];
  const routePicker = (label: string, key: "primary" | "utility") =>
    renderSettingsChoice({ label, value: props.settings.models[key], options: modelOptions, onChange: (value) => {
      props.onChangeModels({ ...props.settings.models, [key]: value });
    } });
  const fallbacks = props.settings.models.fallbacks;
  const saveFallbacks = (next: string[]) => {
    props.onChangeModels({ ...props.settings.models, fallback: next[0] ?? "", fallbacks: next });
  };
  const reorderFallback = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0 || from >= fallbacks.length || to >= fallbacks.length) return;
    const next = [...fallbacks];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved!);
    saveFallbacks(next);
  };
  const labelForRef = (ref: string) => model.catalog.find((entry) => `${entry.provider}/${entry.id}` === ref)?.name ?? ref;
  const addableFallbacks = model.catalog
    .map((entry) => ({ value: `${entry.provider}/${entry.id}`, label: entry.name }))
    .filter((option) => !fallbacks.includes(option.value));
  const fallbackRow = renderSettingsRow({
    title: "Fallback models",
    description: "Ordered fallback list — drag rows to reorder. Background runs (subagents, bots, routines) fail over automatically through this list on quota, rate limits or ended subscriptions. Interactive sessions offer a 1-click switch without duplicating your prompt.",
    className: "settings-fallback-row",
    controlClassName: "settings-fallback-list__add",
    control: addableFallbacks.length > 0 ? renderSettingsChoice({
      label: fallbacks.length ? "Add fallback model" : "Fallback models",
      value: "",
      options: [{ value: "", label: "+ Add fallback model…" }, ...addableFallbacks],
      onChange: (value) => { if (value && !fallbacks.includes(value)) saveFallbacks([...fallbacks, value]); },
    }) : undefined,
    below: fallbacks.length > 0 ? html`<div class="settings-fallback-list__items" role="list" aria-label="Fallback models">
      ${fallbacks.map((ref, index) => html`<div
        class="settings-fallback-list__item"
        role="listitem"
        draggable="true"
        tabindex="0"
        aria-label=${`${index + 1}. ${labelForRef(ref)} — drag or use Alt+Up/Down to reorder`}
        @keydown=${(event: KeyboardEvent) => {
          if (!event.altKey) return;
          if (event.key === "ArrowUp") { event.preventDefault(); reorderFallback(index, index - 1); }
          if (event.key === "ArrowDown") { event.preventDefault(); reorderFallback(index, index + 1); }
        }}
        @dragstart=${(event: DragEvent) => {
          event.dataTransfer?.setData("text/plain", String(index));
          if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
          (event.currentTarget as HTMLElement).classList.add("is-dragging");
        }}
        @dragend=${(event: DragEvent) => {
          (event.currentTarget as HTMLElement).classList.remove("is-dragging");
        }}
        @dragover=${(event: DragEvent) => {
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
          (event.currentTarget as HTMLElement).classList.add("is-drop-target");
        }}
        @dragleave=${(event: DragEvent) => {
          (event.currentTarget as HTMLElement).classList.remove("is-drop-target");
        }}
        @drop=${(event: DragEvent) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).classList.remove("is-drop-target");
          const from = Number(event.dataTransfer?.getData("text/plain"));
          if (Number.isInteger(from)) reorderFallback(from, index);
        }}
      >
        <span class="settings-fallback-list__grip" aria-hidden="true"><svg viewBox="0 0 8 16" width="8" height="16" fill="currentColor"><circle cx="4" cy="3.5" r="1.25"/><circle cx="4" cy="8" r="1.25"/><circle cx="4" cy="12.5" r="1.25"/></svg></span>
        <span class="settings-fallback-list__rank">${index + 1}</span>
        <span class="settings-fallback-list__meta">
          <span class="settings-fallback-list__label">${labelForRef(ref)}</span>
          ${labelForRef(ref) !== ref ? html`<span class="settings-fallback-list__ref">${ref}</span>` : nothing}
        </span>
        <span class="settings-fallback-list__controls">
          <button type="button" class="btn btn--ghost btn--sm" aria-label=${`Remove ${labelForRef(ref)}`}
            @click=${() => saveFallbacks(fallbacks.filter((item) => item !== ref))}>${icons.close}</button>
        </span>
      </div>`)}
    </div>` : undefined,
  });
  const reasoningLevel = props.settings.models.thinking;
  const retryAttempts = props.settings.models.retryAttempts;
  const reasoningSelector = renderEffortSelector({
    label: "Default reasoning",
    level: reasoningLevel,
    levels: PI_THINKING_LEVELS,
    disabled: false,
    unset: { label: "PI default", action: "Use PI default" },
    ariaValue: reasoningLevel ? THINKING_LABELS[reasoningLevel] : "PI default",
    dismissable: true,
    className: "hui-effort--settings",
    chevron: "down",
    closeOnSelect: true,
    onSelect: (level) => props.onChangeModels({ ...props.settings.models, thinking: PI_THINKING_LEVELS.find((candidate) => candidate === level) ?? "" }),
    onToggle: (event) => {
      if (event.currentTarget instanceof HTMLDetailsElement) placeEffortPanel(event.currentTarget, "below");
    },
    onKeydown: closeEffortSelector,
    onPanelToggle: (event) => {
      const menu = event.currentTarget;
      if (menu instanceof HTMLElement && !menu.matches(":popover-open")) {
        const details = menu.closest("details");
        if (details) details.open = false;
      }
    },
  });
  return html`
    ${renderSettingsSection({
      heading: "HUI model routing",
      description: "Saved by HUI. Model choices apply to new sessions; retries apply to every Durable session.",
      body: html`
        ${renderSettingsRow({
          title: "Primary model",
          description: `The smartest model you have. Speed doesn't matter: it does the real work of new sessions and bots.`,
          control: routePicker("Primary model", "primary"),
        })}
        ${fallbackRow}
        ${renderSettingsRow({
          title: "Provider retries",
          description: "How many times a failed model request is retried on the same model before the error reaches the run. Retries keep the same model and cached context, and wait as long as the provider asks.",
          control: renderSettingsChoice({ label: "Provider retries", value: String(retryAttempts),
            options: [0, 1, 2, 3, 4, 5].map((attempts) => ({ value: String(attempts), label: attempts ? String(attempts) : "Off" })),
            onChange: (value) => props.onChangeModels({ ...props.settings.models, retryAttempts: Number(value) }) }),
        })}
        ${renderSettingsRow({
          title: "Utility model",
          description: `The fastest model you have, ideally a cheap one. It names sessions and branches, drafts Jira items and answers /btw; for bots without their own, it writes memory summaries, answers quick questions on calls and writes call summaries.`,
          control: routePicker("Utility model", "utility"),
        })}
        ${renderSettingsRow({
          title: "Default reasoning",
          description: "The effort new sessions and new bots start with. A model that supports fewer levels uses the closest one it has. PI's own default applies while this is unset.",
          control: reasoningSelector,
        })}
      `,
    })}
    <hui-subagent-routes .routes=${props.settings.models.routes} .models=${modelOptions.filter((option) => option.value)}
      .onSave=${props.onSaveSubagentRoute}
      .onRemove=${(name: string) => props.onChangeModels({ ...props.settings.models, routes: props.settings.models.routes.filter((route) => route.name !== name) })}
    ></hui-subagent-routes>
    ${renderCallsSection(props)}
    <details class="hui-provider-catalog"><summary>Available catalog · ${model.catalog.length} models</summary>
    ${renderSettingsSection({
      heading: "Available catalog",
      description: model.catalog.length === 0
        ? "No available models match your PI configuration."
        : `${model.catalog.length} available model${model.catalog.length === 1 ? "" : "s"}. Includes HUI selections and PI custom providers.`,
      body: model.catalog.length === 0
        ? renderSettingsRow({ title: "No models", description: "Check PI provider configuration and refresh.", control: renderSettingsMuted("—") })
        : renderSettingsRows(model.catalog.map((entry) => ({
            title: entry.name,
            description: `${entry.provider}/${entry.id}`,
            control: renderSettingsMuted(`${entry.contextWindow ? `${entry.contextWindow.toLocaleString()} context` : "Context not reported"}${entry.maxTokens ? ` · ${entry.maxTokens.toLocaleString()} max output` : ""}`),
          }))),
    })}
    </details>
    ${pi.diagnostics.length > 0
      ? renderSettingsSection({
          heading: "Diagnostics",
          description: "Problems reading pi's configuration.",
          body: renderSettingsRows(pi.diagnostics.map((note) => ({
            title: "Configuration diagnostic",
            description: note,
            control: renderSettingsMuted("Review"),
          }))),
        })
      : nothing}
    ${renderPiOrigin(props)}
  `;
}

const POWER_PILLS: Record<PowerState["state"], { label: string; tone: SettingsTone }> = {
  off: { label: "Off", tone: "muted" },
  pending: { label: "Pending", tone: "warn" },
  active: { label: "Active", tone: "ok" },
  error: { label: "Failed", tone: "danger" },
};

/** The switch is the operator's choice; the pill is what the gateway actually holds. */
function renderPowerRow(title: string, notes: TemplateResult, status: PowerState, checked: boolean, onChange: (checked: boolean) => void) {
  const pill = POWER_PILLS[status.state];
  return renderSettingsRow({
    className: "power-row",
    title,
    description: html`${notes}${status.detail ? html`<br /><span>${status.detail}</span>` : nothing}`,
    control: html`${renderSettingsStatus({ tone: pill.tone, label: pill.label })}${renderSettingsSwitch({ label: title, checked, onChange })}`,
  });
}

function renderPowerSection(props: SettingsProps, status: PowerStatus) {
  const power = props.settings.power;
  return renderSettingsSection({
    heading: "Power",
    description: "macOS only. Both apply only while this gateway is running.",
    body: html`
    ${renderPowerRow(
      "Keep Mac awake",
      html`<span>Prevents idle sleep, like <code>caffeinate -i</code>. The display can still turn off.</span>`,
      status.keepAwake,
      power.keepAwake,
      (keepAwake) => props.onChangePower({ ...power, keepAwake }),
    )}
    ${renderPowerRow(
      "Stay awake with the lid closed",
      html`<span>Like <code>sudo pmset -a disablesleep 1</code>. Lasts until you turn it off or the gateway stops; every gateway start begins with it off.</span>
        <br /><span><strong>Requires administrator permission.</strong> macOS asks for your password each time you turn this on.</span>`,
      status.lidAwake,
      status.lidOn,
      props.onSetLidAwake,
    )}
  `,
  });
}

/** The gateways this device keeps: the one serving this page, the ones added here, and the dialog that adds or edits
 * one. Switching opens that gateway in this page; the current one is never offered a Remove, and its Edit changes only
 * its own name. */
function renderGatewaysSection(props: SettingsProps) {
  const now = Date.now();
  return renderSettingsSection({
    heading: "Gateways",
    description: "This page's gateway, and the others this device knows. Switching opens that gateway here.",
    body: html`
      <div class="settings-gateway-list" role="list">
        ${props.gateways.map((gateway) => renderSettingsRow({
          className: "settings-gateway",
          data: { role: "listitem", "data-state": gateway.state, "data-url": gateway.url, "data-hui-tooltip": gateway.url },
          title: html`<span class="settings-gateway__name">${gateway.name}</span>`,
          description: html`<span class="settings-gateway__address">${gateway.url}</span>`,
          control: html`${renderSettingsStatus({
            tone: "muted",
            label: gateway.state === "current" ? "Current" : gateway.state === "offline" ? "Offline" : `last seen ${lastSeenLabel(gateway.lastSeen ?? now, now)}`,
            className: `settings-gateway__state settings-gateway__state--${gateway.state}`,
          })}
            <button type="button" class="btn" aria-label=${`Edit ${gateway.name}`}
              @click=${() => props.onEditGateway(gateway)}>Edit</button>
            ${gateway.state === "current" ? nothing : html`<button type="button" class="btn" aria-label=${`Switch to ${gateway.name}`}
              @click=${() => props.onSwitchGateway(gateway.url)}>Switch</button>`}
            ${gateway.state === "offline" ? html`<button type="button" class="btn" aria-label=${`Retry ${gateway.name}`}
              @click=${() => props.onRetryGateway(gateway.url)}>Retry</button>` : nothing}
            ${gateway.state === "current" ? nothing : html`<button type="button" class="btn danger" aria-label=${`Remove ${gateway.name}`}
              @click=${() => props.onRemoveGateway(gateway.url)}>Remove</button>`}`,
        }))}
      </div>
    `,
    actions: html`<button type="button" class="btn btn--sm" @click=${props.onAddGateway}>Add gateway</button>`,
  });
}

/** The gateway's own name is saved by the current gateway's Edit dialog, reported on `/__hui/health`, and shown on
 * About and in every client that keeps more than one gateway. */
export function renderConnectionPage(props: SettingsProps) {
  const health = props.health;
  const failed = Boolean(props.healthError);
  const tone: SettingsTone = failed ? "danger" : health ? "ok" : "warn";
  const label = failed ? "Disconnected" : health ? "Connected" : "Connecting…";
  return html`
    ${renderSettingsIntro(SETTINGS_COPY.intros.connection)}
    ${renderGatewaysSection(props)}
    ${renderSettingsSection({
      heading: "Access",
      description: "Connection checked every 3 seconds while this page is visible.",
      body: html`${renderSettingsRow({
          title: "Gateway",
          description: health?.transport ?? "The HUI backend serving this page.",
          control: renderSettingsStatus({ tone, label, className: `gateway-status gateway-status--${tone}` }),
        })}
        ${renderSettingsRow({
          title: "Permissions",
          description: "HUI does not add approval prompts.",
          control: renderSettingsValue(health?.access ?? "Full Access"),
        })}`,
    })}
    ${failed ? renderSettingsState({
      kind: "error",
      className: "gateway-error",
      content: html`Could not reach gateway: ${props.healthError}`,
      retry: { label: "Retry connection", onClick: props.onRetryPi },
    }) : nothing}
    ${health ? renderSettingsSection({
      heading: "Runtime",
      description: failed ? "Last known values · waiting to reconnect." : "Live process state · updates automatically.",
      body: html`${renderSettingsRow({
          title: "Uptime",
          description: "Current gateway process.",
          control: renderSettingsValue(formatGatewayUptime(health.uptimeSeconds), { className: "gateway-metric", tooltip: `${health.uptimeSeconds} seconds` }),
        })}
        ${renderSettingsRow({
          title: "Registered sessions",
          description: "HUI session registry.",
          control: renderSettingsValue(health.sessions.registered.toLocaleString(), { className: "gateway-metric" }),
        })}
        ${renderSettingsRow({
          title: "Running",
          description: "PI sessions processing a turn.",
          control: renderSettingsStatus({
            tone: failed || !health.sessions.running ? "idle" : "ok",
            label: health.sessions.running ? `${health.sessions.running.toLocaleString()} active` : "Idle",
            className: `gateway-status gateway-status--${failed || !health.sessions.running ? "idle" : "ok"}`,
          }),
        })}`,
    }) : nothing}
    ${props.power ? renderPowerSection(props, props.power) : nothing}
    ${renderPiOrigin(props)}
  `;
}

function renderPluginsPage(props: SettingsProps) {
  const pi = props.pi;
  if (!pi) return renderPiMissing(props);
  const resources = pi.settings.resources;
  return html`
    ${renderSettingsIntro(SETTINGS_COPY.intros.plugins)}
    ${renderSettingsSection({
      heading: "Add package",
      description: "Paste a package page from pi.dev/packages.",
      body: renderPiUrlForm(props, "pi.dev package URL", "https://pi.dev/packages/package-name", "Install package", props.onInstallPackage),
    })}
    ${renderPiOperation(props, "package-install")}
    ${renderPiOperation(props, "package-remove")}
    ${resources.length ? renderListFilter("Search plugins") : nothing}
    ${renderSettingsSection({
      heading: "Installed",
      description: resources.length ? `${resources.length} configured source${resources.length === 1 ? "" : "s"}` : "No packages or extensions configured.",
      body: resources.length
        ? html`<div>${resources.map((resource) => {
          const enabled = !props.settings.disabledPlugins.some((entry) => entry.id === resource.id);
          return renderSettingsRow({
            as: "article",
            className: "plugins-item",
            controlClassName: "pi-package-actions",
            data: { "data-filter": resource.label },
            title: resource.label,
            description: `${resource.kind === "package" ? "Managed by PI" : "Direct extension"} · applies on next runtime start`,
            control: html`<button type="button" class="btn btn--icon pi-resource-read-button" aria-label=${`Read ${resource.label}`} data-hui-tooltip=${`Read ${resource.label}`} @click=${() => props.onReadPlugin(resource)}>${icons.eye}</button>
            ${renderSettingsSwitch({ label: `Enable ${resource.label} in HUI`, checked: enabled, onChange: (checked) => props.onSetPluginEnabled(resource, checked) })}
            ${resource.kind === "package" ? props.piRemoveCandidate === resource.label
              ? html`<button type="button" class="btn" @click=${props.onCancelRemovePackage}>Cancel</button><button type="button" class="btn danger" ?disabled=${props.piOperation?.status === "running"} @click=${() => props.onConfirmRemovePackage(resource.label)}>Remove</button>`
              : html`<button type="button" class="btn" ?disabled=${props.piOperation?.status === "running"} @click=${() => props.onRequestRemovePackage(resource.label)} aria-label=${`Remove ${resource.label}`}>Remove</button>`
              : nothing}`,
          });
        })}</div>`
        : renderSettingsRow({ title: "No extensions", description: "Add a package from pi.dev above.", control: renderSettingsMuted("—") }),
    })}
    ${props.piError ? renderSettingsState({
      kind: "error",
      content: html`Refresh failed: ${props.piError}`,
      retry: { label: "Retry", onClick: props.onRetryPi },
    }) : nothing}
  `;
}

function renderMemoryPage(props: SettingsProps) {
  const data = props.workspaces;
  if (!data) return renderSettingsState({
    kind: props.workspaceError ? "error" : "loading",
    content: props.workspaceError || "Reading workspace inventory…",
    retry: props.workspaceError ? { label: "Retry", onClick: props.onRetryPi } : undefined,
  });
  return html`
    ${renderSettingsIntro(SETTINGS_COPY.intros.memory)}
    ${renderSettingsSection({
      heading: "Sources",
      description: data.memory.length ? `${data.memory.length} file${data.memory.length === 1 ? "" : "s"} discovered` : "No workspace memory sources found.",
      body: data.memory.length
        ? html`<div>${renderSettingsRows(data.memory.map((source) => ({
            title: source.relativePath,
            description: source.workspace,
            control: renderSettingsValue(source.kind),
          })))}</div>`
        : renderSettingsRow({ title: "Nothing found", description: "Only workspaces already registered by HUI are inspected.", control: renderSettingsMuted("—") }),
    })}
    ${props.workspaceError ? renderSettingsState({ kind: "error", content: html`Refresh failed: ${props.workspaceError}` }) : nothing}
    ${renderSettingsState({ kind: "notice", content: "Read-only: HUI has no invented long-term-memory store." })}
  `;
}

export function renderNotificationsPage(props: SettingsProps) {
  const notifications = props.settings.notifications;
  const toggle = (label: string, key: "runFinished" | "runFailed" | "needsInput" | "popover") =>
    renderSettingsSwitch({ label, checked: notifications[key], onChange: (on) => props.onChangeNotifications({ ...notifications, [key]: on }) });
  return html`
    ${renderSettingsIntro("These notifications reach the HUI app on macOS, every device that subscribed below, and, when a topic is set, the ntfy app on your phone. Clicking one opens its chat; only the HUI app stays quiet for the chat that is already in front.")}
    ${renderSettingsSection({
      heading: "Notify me when",
      body: html`
      ${renderSettingsRow({ title: "A run finishes", description: "A run you started has ended and its chat is waiting for you. Subagents, bot routines and triggers don't count. Silent.", control: toggle("Run finished", "runFinished") })}
      ${renderSettingsRow({ title: "A run fails", description: "A run you started has stopped with an error. Silent.", control: toggle("Run failed", "runFailed") })}
      ${renderSettingsRow({ title: "A chat needs your input", description: "Any chat is waiting for you to answer a question, give a secret, allow access or confirm something — plus Factory decisions, drafts, and lanes that finish or fail. Plays a sound.", control: toggle("Needs your input", "needsInput") })}
      ${renderSettingsRow({ title: "A popover in the app", description: "While HUI is open, a popover grows out of the destination that needs you — Agents, Bots or the Factory — until you click it, click elsewhere or a newer one replaces it. In-app only, independent of push delivery.", control: toggle("Show a popover", "popover") })}
    `,
    })}
    ${renderPushSection(props)}
    ${renderNtfySection(props)}
  `;
}

/** The line under "This device": one sentence per state this page is in, and what to do about it. */
function pushStateCopy(props: SettingsProps): string {
  if (props.pushDevice !== "ready") return SETTINGS_COPY.push.states[props.pushDevice];
  return SETTINGS_COPY.push.states[props.pushSubscribed ? "subscribed" : "ready"];
}

/** The one control this device gets: subscribe it, forget it, or the reason neither is possible. */
function renderPushControl(props: SettingsProps): TemplateResult {
  const labels = SETTINGS_COPY.push.labels;
  if (props.pushDevice !== "ready") return html`<button type="button" class="btn" disabled>${labels.enable}</button>`;
  return props.pushSubscribed
    ? html`<button type="button" class="btn" @click=${props.onDisablePush}>${labels.disable}</button>`
    : html`<button type="button" class="btn primary" @click=${props.onEnablePush}>${labels.enable}</button>`;
}

/** Settings → Notifications → This device: Web Push through this browser's own push service, and the count of
 * devices the gateway pushes to. Nothing here touches the browser: the controller subscribes and unsubscribes. */
function renderPushSection(props: SettingsProps) {
  const notifications = props.settings.notifications;
  const push = notifications.push;
  const labels = SETTINGS_COPY.push.labels;
  // The contact address is optional, so it saves with the section's form rather than on every keystroke.
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement)) return;
    const field = form.elements.namedItem("subject");
    const subject = field instanceof HTMLInputElement ? field.value.trim() : push.subject;
    props.onChangeNotifications({ ...notifications, push: { ...push, subject } });
  };
  return renderSettingsSection({
    heading: "This device",
    description: "Web Push reaches this browser or phone through its own push service, so HUI can notify you with HUI closed. Every device subscribes here; the switch stops all of them.",
    body: html`<form class="settings-push" @submit=${submit}>
      ${renderSettingsRow({
        title: labels.toggle,
        description: "HUI pushes to the devices that subscribed below, this one included. Off stops every push, even to a device whose subscription this gateway still holds.",
        control: renderSettingsSwitch({ label: labels.toggle, checked: push.enabled, onChange: (enabled) => props.onChangeNotifications({ ...notifications, push: { ...push, enabled } }) }),
      })}
      ${renderSettingsRow({ title: "This device", description: pushStateCopy(props), control: renderPushControl(props) })}
      ${renderSettingsRow({
        title: "Subscribed devices",
        description: props.pushStatusError || describePushDevices(props.pushDevices),
        control: html`<button type="button" class="btn" @click=${props.onTestPush}>${labels.test}</button>`,
      })}
      ${renderSettingsRow({
        stacked: true,
        title: "Contact",
        description: "The address a push service may use to reach you, saved as the VAPID sub claim: a mailto: or https: address. Optional, and empty by default.",
        control: html`${renderSettingsInput({
          label: "Push contact",
          name: "subject",
          autocomplete: "off",
          spellcheck: false,
          placeholder: "mailto:you@example.com",
          value: push.subject,
        })}<button type="submit" class="btn">Save</button>`,
      })}
      ${renderSettingsState({ kind: "notice", content: SETTINGS_COPY.push.fallback })}
    </form>`,
  });
}

/** The fields the phone's ntfy app subscribes to, read from the form so a test never runs against an unsaved topic.
 * What a tap opens is not a form field: the picker saves its own choice the moment it changes, so `link` is the
 * saved one. */
/** The link the operator picked, kept on the form itself: the picker is not a form control, and the save is async. */
export const NTFY_LINK_FIELD = "ntfyLink";

/** The pick wins over the last render, which can be older than the operator's choice; no pick means the saved one. */
export function savedNtfyLink(picked: string | undefined, rendered: Settings["notifications"]["ntfy"]["link"]) {
  return notificationLink(picked ?? rendered);
}

/** The relay the form names, with the pick the operator made on it winning over the value of the last render. */
export function ntfyFrom(
  fields: Pick<FormData, "get">,
  picked: string | undefined,
  rendered: Settings["notifications"]["ntfy"]["link"],
): Settings["notifications"]["ntfy"] {
  return {
    server: String(fields.get("server") ?? "").trim(),
    topic: String(fields.get("topic") ?? "").trim(),
    link: savedNtfyLink(picked, rendered),
  };
}

function ntfyFromForm(form: HTMLFormElement, rendered: Settings["notifications"]["ntfy"]["link"]): Settings["notifications"]["ntfy"] {
  return ntfyFrom(new FormData(form), form.dataset[NTFY_LINK_FIELD], rendered);
}

/** The ways a notification can open its chat, in the order the picker offers them. */
const NOTIFICATION_LINKS = ["web", "phone", "desktop"] as const;

function notificationLink(value: string): Settings["notifications"]["ntfy"]["link"] {
  return value === "phone" || value === "desktop" ? value : "web";
}

function renderNtfySection(props: SettingsProps) {
  const ntfy = props.settings.notifications.ntfy;
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (form instanceof HTMLFormElement) void props.onSaveNtfy(ntfyFromForm(form, ntfy.link));
  };
  const test = (event: Event) => {
    const form = (event.currentTarget as HTMLElement).closest("form");
    if (form instanceof HTMLFormElement) void props.onTestNtfy(ntfyFromForm(form, ntfy.link));
  };
  // Any long, unguessable name is ntfy's own capability: it is the password the phone subscribes with.
  const generate = (event: Event) => {
    const form = (event.currentTarget as HTMLElement).closest("form");
    const field = form?.elements.namedItem("topic");
    if (!(field instanceof HTMLInputElement)) return;
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    field.value = `hui-${[...bytes].map((byte) => byte.toString(36).padStart(2, "0")).join("")}`;
  };
  return renderSettingsSection({
    heading: "Phone (ntfy)",
    description: "The fallback: HUI publishes each notification to this topic, and the ntfy app on your phone shows it even when the HUI app is closed. Install ntfy, add the address below as a subscription, and treat that address as a password.",
    body: html`<form class="settings-ntfy" data-testid="settings-ntfy" @submit=${submit}>
      ${renderSettingsRow({
        stacked: true,
        title: "Opens in",
        description: "What tapping the notification opens, saved as soon as you pick it. An app opens the chat on the gateway it is already connected to, so it only follows links from that gateway; a device without the app ignores the tap.",
        control: renderSettingsChoice({
          label: "Notification link",
          value: ntfy.link,
          options: NOTIFICATION_LINKS.map((link) => ({ value: link, label: SETTINGS_COPY.notificationLinks[link] })),
          onChange: () => undefined,
          // The picker keeps its own display, so the choice is saved here: the page then renders the new value.
          onChangeTarget: (value, select) => {
            const form = select.closest("form");
            const link = notificationLink(value);
            // Record the pick before the save starts, so a Save or Send test the operator taps next reads it.
            if (form instanceof HTMLFormElement) form.dataset[NTFY_LINK_FIELD] = link;
            void props.onSaveNtfy(form instanceof HTMLFormElement ? ntfyFromForm(form, link) : { ...ntfy, link });
          },
        }),
      })}
      ${renderSettingsRow({
        stacked: true,
        title: "Server",
        description: "ntfy.sh, or the address of your own ntfy server. The gateway's HUI_NTFY_TOKEN authenticates a protected server.",
        control: renderSettingsInput({
          label: "ntfy server",
          name: "server",
          type: "url",
          inputmode: "url",
          autocomplete: "off",
          spellcheck: false,
          placeholder: "https://ntfy.sh",
          value: ntfy.server,
        }),
      })}
      ${renderSettingsRow({
        stacked: true,
        title: "Topic",
        description: "A long, unguessable name. Empty turns the phone notifications off.",
        controlClassName: "settings-ntfy__topic",
        control: html`${renderSettingsInput({
          label: "ntfy topic",
          name: "topic",
          autocomplete: "off",
          spellcheck: false,
          placeholder: "hui-…",
          value: ntfy.topic,
        })}
          <button type="button" class="btn" @click=${generate}>Generate</button>
          <button type="submit" class="btn">Save</button>
          <button type="button" class="btn" @click=${test}>Send test</button>
          <button type="button" class="btn" @click=${props.onCopyNtfyAddress} ?disabled=${!ntfy.topic}>Copy address</button>`,
      })}
      ${renderSettingsState({
        kind: "notice",
        content: ntfy.topic ? `The phone subscribes to ${ntfy.server}/${ntfy.topic}` : "No topic yet: HUI sends nothing to a phone.",
      })}
    </form>`,
  });
}

function renderAppearancePage(props: SettingsProps) {
  return html`
    ${renderSettingsIntro(SETTINGS_COPY.intros.appearance)}
    ${renderStyleSection(props)} ${renderThemeSection(props)} ${renderAccentSection(props)} ${renderFontSection(props)}
    ${renderTextSizeSection(props)} ${renderChatSection(props)}
    ${renderSettingsState({
      kind: props.appearanceSaveFailed ? "error" : "notice",
      content: props.appearanceSaveFailed
        ? "Could not save on this device — the change applies now and is gone after a reload."
        : "Saved on this device. Another browser, app or phone keeps its own appearance.",
    })}
  `;
}

function renderDiagnosticsPage(props: SettingsProps) {
  const snapshot = props.observability;
  if (!snapshot) return renderSettingsState({
    kind: props.observabilityError ? "error" : "loading",
    content: props.observabilityError || "Reading diagnostics…",
    retry: { label: "Retry", onClick: props.onRefreshObservability },
  });
  return html`${renderSettingsIntro(SETTINGS_COPY.intros.diagnostics)}
    ${renderSettingsSection({
      heading: "Gateway",
      description: "Current process-level diagnostic state.",
      body: html`
      ${renderSettingsRow({ title: "Runtime", description: `${snapshot.debug.platform} · ${snapshot.debug.node}`, control: renderSettingsValue("Online") })}
      ${renderSettingsRow({ title: "Activity retention", description: "Best-effort in-memory operational metadata.", control: html`<span>${snapshot.debug.eventCount} / ${snapshot.retention.maximum}</span>` })}
      ${renderSettingsRow({ title: "Usage metadata", description: "Aggregated without transcript content.", control: html`<span>${snapshot.usage.totalTokens.toLocaleString()} tokens</span>` })}
    `,
    })}
    ${renderSettingsSection({
      heading: "Export",
      description: "Prompts, tool payloads, credentials and secret values are excluded.",
      body: renderSettingsRow({
        title: "Diagnostic snapshot",
        description: "JSON generated from the same bounded snapshot shown in HUI.",
        control: html`<button type="button" class="btn" @click=${props.onExportDiagnostics}>Export JSON</button>`,
      }),
    })}
    ${props.observabilityError ? renderSettingsState({ kind: "error", content: props.observabilityError }) : nothing}`;
}

function renderWorktreesSettingsPage(props: SettingsProps) {
  return html`${renderWorktreesPage(props.worktrees)}
    ${renderSettingsSection({
      heading: "Git worktrees",
      description: "New Session can create an isolated checkout from the selected repository.",
      section: "branch-prefix",
      body: renderSettingsRow({
        title: "Default branch prefix",
        description: "Saved for future worktree branches; a trailing slash is added automatically.",
        control: html`<form class="row" @submit=${(event: SubmitEvent) => {
          event.preventDefault();
          const form = event.currentTarget;
          if (!(form instanceof HTMLFormElement)) return;
          const field = form.elements.namedItem("branchPrefix");
          if (field instanceof HTMLInputElement) props.onChangeBranchPrefix(field.value);
        }}>
          ${renderSettingsInput({ label: "Workspace branch prefix", name: "branchPrefix", spellcheck: false, autocomplete: "off", value: props.settings.branchPrefix, className: "settings-input--prefix" })}
          <button type="submit" class="btn">Save</button>
        </form>`,
      }),
    })}`;
}

function renderSecurityPage(props: SettingsProps) {
  const authenticated = props.pi?.model.authenticated ?? [];
  return html`${renderSettingsIntro(SETTINGS_COPY.intros.security)}
    ${renderSettingsSection({
      heading: "Access",
      description: "HUI keeps the agreed Full Access runtime model without an approval interception layer.",
      body: html`
      ${renderSettingsRow({ title: "Runtime permissions", description: "HUI delegates tool execution to the configured PI runtime.", control: renderSettingsValue(props.health?.access ?? "Full Access") })}
      ${renderSettingsRow({ title: "Browser API guard", description: "Every /__hui/ request requires the local-client header; cross-origin preflights are refused.", control: html`<code>x-hui: 1</code>` })}
      ${renderSettingsRow({ title: "Transport", description: "This gateway reports its active browser transport.", control: html`<span>${props.health?.transport ?? "Reading…"}</span>` })}
    `,
    })}
    ${renderSettingsSection({
      heading: "Credentials",
      description: "PI remains the source of truth. HUI never returns or stores credential values.",
      body: html`
      ${renderSettingsRow({ title: "PI credential sources", description: authenticated.length ? authenticated.join(", ") : "No provider names reported.", control: html`<strong>${authenticated.length}</strong>` })}
      ${renderSettingsRow({ title: "Secrets", description: "Only provider names and safe availability metadata reach the browser.", control: renderSettingsValue("Values redacted") })}
    `,
    })}
    ${renderSettingsSection({
      heading: "Diagnostics",
      description: "Exports are bounded operational metadata, not transcript archives.",
      body: html`
      ${renderSettingsRow({ title: "Excluded", description: "Prompts, transcript content, tool arguments/output and secret values.", control: renderSettingsValue("Enforced") })}
      ${renderSettingsRow({ title: "Retention", description: "Activity is held in memory for the current gateway process only.", control: html`<span>${props.observability?.retention.maximum ?? 300} events max</span>` })}
    `,
    })}
    ${props.piError || props.healthError ? renderSettingsState({
      kind: "error",
      content: [props.piError, props.healthError].filter(Boolean).join(" "),
      retry: { label: "Retry", onClick: props.onRetryPi },
    }) : nothing}`;
}

const SETTINGS_SUMMARIES: Record<Exclude<SettingsPage, "appearance" | "notifications" | "skills" | "tools" | "tool-catalog" | "models" | "sessions" | "automation" | "security" | "worktrees" | "workers" | "extensions" | "factory" | "voice">, string> = {
  connection: "HUI server, local PI runtime, reconnect behaviour and health.",
  integrations: "Connections to external services such as Jira and GitHub.",
  plugins: "Packages, extensions, permissions and provider adapters.",
  memory: "Workspace memory files, search, import and indexing.",
  diagnostics: "Runtime logs, activity, health and exportable reports.",
};

export function adaptedSettingsCopy(page: keyof typeof SETTINGS_SUMMARIES) {
  const label = SETTINGS_PAGES.find((item) => item.id === page)?.label ?? page;
  return {
    label,
    summary: SETTINGS_SUMMARIES[page],
    description: "This settings region is accepted for adaptation to PI/HUI, but its controls are not implemented yet.",
  };
}

function renderPendingSettingsPage(page: keyof typeof SETTINGS_SUMMARIES) {
  const copy = adaptedSettingsCopy(page);
  return html`
    ${renderSettingsIntro(copy.summary)}
    ${renderSettingsSection({
      heading: copy.label,
      description: copy.description,
      body: html`
        ${renderSettingsRow({ title: "Decision", description: "This region is part of the accepted HUI roadmap.", control: renderSettingsValue("Accepted") })}
        ${renderSettingsRow({ title: "Backend", description: "No controls or writes are available yet.", control: renderSettingsMuted("Not implemented") })}
      `,
    })}
  `;
}

/** One case per settings page, so a page is a line here instead of another level of ternary. */
function renderSettingsPageBody(props: SettingsProps) {
  switch (props.page) {
    case "appearance": return renderAppearancePage(props);
    case "notifications": return renderNotificationsPage(props);
    case "skills": return renderSkillsPage(props);
    case "tools": return renderToolsPage(props);
    case "tool-catalog": return renderToolCatalogPage(props);
    case "sessions": return renderSessionsPage(props.sessionsPage);
    case "models": return renderModelsPage(props);
    case "connection": return renderConnectionPage(props);
    case "integrations": return renderIntegrationsPage();
    case "workers": return html`<hui-workers-settings></hui-workers-settings>`;
    case "plugins": return renderPluginsPage(props);
    case "extensions": return html`${renderSettingsIntro(SETTINGS_COPY.intros.extensions)}<hui-extensions-settings .panelAvailable=${props.canOpenExtensionPanel}></hui-extensions-settings>`;
    case "memory": return renderMemoryPage(props);
    case "voice": return html`${renderSettingsIntro(SETTINGS_COPY.intros.voice)}<hui-voice-settings .voice=${props.settings.voice} .onChangeVoice=${props.onChangeVoice}></hui-voice-settings>`;
    case "automation": return renderAutomationPage(props);
    case "diagnostics": return renderDiagnosticsPage(props);
    case "security": return renderSecurityPage(props);
    case "worktrees": return renderWorktreesSettingsPage(props);
    case "factory": return renderFactorySettingsPage(props.factorySettings);
    default: return renderPendingSettingsPage(props.page);
  }
}

/** The Settings destination's auxiliary sidebar: its back control, search, page list and save status. */
export function renderSettingsSidebar(props: SettingsProps) {
  return html`
    <div class="settings-sidebar__content">
    <div class="sidebar-brand sidebar-brand--settings" data-testid="sidebar-header">
      <button
        type="button"
        class="sidebar-brand__icon sidebar-brand__header-control sidebar-brand__collapse"
        aria-label="Collapse sidebar"
        data-hui-tooltip="Collapse sidebar"
        aria-expanded="true"
        @click=${toggleDesktopSidebar}
      >${icons.panelLeftClose}</button>
      <h1 class="settings-sidebar__title settings-nav__title">Settings</h1>
    </div>
    <div class="settings-sidebar__search" role="search">
      <span class="settings-sidebar__search-icon" aria-hidden="true">${icons.search}</span>
      <input
        class="settings-sidebar__search-input"
        type="search"
        autocomplete="off"
        spellcheck="false"
        aria-label="Search settings"
        placeholder="Search settings"
        @input=${filterSettingsNavigation}
        @keydown=${(event: KeyboardEvent) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          const input = event.currentTarget as HTMLInputElement;
          if (!input.value) return;
          event.preventDefault();
          event.stopPropagation();
          input.value = "";
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }}
      />
      <button
        type="button"
        class="settings-sidebar__search-clear"
        aria-label="Clear settings search"
        hidden
        @click=${clearSettingsSearch}
      >${icons.close}</button>
    </div>
    <nav class="settings-sidebar__nav settings-nav__list" aria-label="Settings pages">
      ${SETTINGS_GROUPS.map((group) => html`
        <section class="settings-sidebar__group" data-settings-group=${group}>
          ${group ? html`<h2 class="settings-sidebar__group-label">${group}</h2>` : nothing}
          ${SETTINGS_PAGES.filter((page) => page.group === group).map(
            (page) => html`
              <a
                class="settings-sidebar__item settings-nav__item ${page.id === props.page ? "settings-sidebar__item--active" : ""}"
                href="#"
                data-testid="settings-page-link"
                data-settings-search=${`${page.label} ${page.group}`.toLocaleLowerCase()}
                aria-current=${page.id === props.page ? "page" : "false"}
                @click=${(event: Event) => {
                  event.preventDefault();
                  closeContainingDrawer(event, false, true);
                  props.onSelectPage(page.id);
                }}
                ><span class="settings-sidebar__item-icon" aria-hidden="true">${icons[page.icon]}</span>
                <span class="settings-sidebar__item-label">${page.label}</span></a
              >
            `,
          )}
        </section>
      `)}
      <p class="settings-sidebar__empty" hidden>${SETTINGS_COPY.noMatch}</p>
    </nav>
    <footer class="settings-sidebar__footer">
      <span class="settings-save-indicator ${props.saveFailed ? "settings-save-indicator--danger settings-status--danger" : ""}" role="status">
        ${renderSettingsStatusDot({ data: { "data-status": props.saveFailed ? "error" : "idle" } })}
        ${props.saveFailed ? "Settings not saved" : "Settings saved locally"}
      </span>
      <span class="sidebar-footer-build">HUI</span>
    </footer>
    </div>
  `;
}

/** The Settings destination's main page, rendered inside the app shell's shared main region. */
function renderSessionsSettingsPage(props: SettingsProps) {
  return html`
    <header class="content-header content-header--settings">
      <div>
        <div class="page-title" tabindex="-1" data-testid="settings-page-title">Sessions</div>
        <div class="page-subtitle">Every session, its runtime and lifecycle.</div>
      </div>
    </header>
    <div class="settings-workspace"><div class="settings-workspace__body">
      <div class="settings-page settings-page--wide" data-testid="settings-page">
        <div class="sessions-settings-embed">${renderSessionsPage(props.sessionsPage)}</div>
      </div>
    </div>
    </div>
  `;
}

/** The Settings destination's main page, rendered inside the app shell's shared main region. */
export function renderSettingsMainContent(props: SettingsProps) {
  if (props.page === "sessions") return renderSessionsSettingsPage(props);
  return html`
    <header class="content-header content-header--settings">
      <div>
        <div class="page-title" tabindex="-1" data-testid="settings-page-title">${SETTINGS_PAGES.find((page) => page.id === props.page)?.label}</div>
        <div class="page-subtitle">HUI and PI preferences for this workspace.</div>
      </div>
    </header>
    <div class="settings-workspace"><div class="settings-workspace__body">
      <div class="settings-page ${["plugins", "extensions", "skills", "automation", "worktrees", "workers", "factory"].includes(props.page) ? "settings-page--wide" : ""}" data-testid="settings-page">
        ${renderSettingsPageBody(props)}
      </div>
    </div>
    </div>
  `;
}

function filterSettingsNavigation(event: Event) {
  const input = event.currentTarget;
  if (!(input instanceof HTMLInputElement)) {
    return;
  }
  const nav = input.closest(".settings-sidebar")?.querySelector(".settings-sidebar__nav");
  if (!(nav instanceof HTMLElement)) {
    return;
  }
  const query = input.value.trim().toLocaleLowerCase();
  const clear = input.parentElement?.querySelector<HTMLButtonElement>(".settings-sidebar__search-clear");
  if (clear) clear.hidden = query === "";
  let visible = 0;
  for (const link of nav.querySelectorAll<HTMLElement>("[data-settings-search]")) {
    link.hidden = query !== "" && !link.dataset.settingsSearch?.includes(query);
    if (!link.hidden) visible += 1;
  }
  for (const group of nav.querySelectorAll<HTMLElement>("[data-settings-group]")) {
    group.hidden = !group.querySelector("[data-settings-search]:not([hidden])");
  }
  const empty = nav.querySelector<HTMLElement>(".settings-sidebar__empty");
  if (empty) empty.hidden = visible !== 0;
}

function clearSettingsSearch(event: Event) {
  const target = event.currentTarget;
  if (!(target instanceof HTMLElement)) return;
  const input = target.parentElement?.querySelector<HTMLInputElement>(".settings-sidebar__search-input");
  if (!input) return;
  input.value = "";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
}

