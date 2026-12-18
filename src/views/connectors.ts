/**
 * Top-level Connectors (MCP) page: compact hairline-divided directory list inside an affectUI-inspired
 * tray surface, frosted icon-grid empty state, slide-over Detail drawer (segmented exposure control,
 * OAuth sign-in/out, compact per-tool switches), and tray-footer Add/Edit modal.
 */
import { html, nothing, svg } from "lit";
import { live } from "lit/directives/live.js";
import type {
  ConnectorExposure,
  ConnectorInput,
  ConnectorLogin,
  ConnectorSecretPatch,
  ConnectorToolExposure,
  ConnectorTransport,
  ConnectorView,
} from "../api/connectors.ts";
import { connectorStateLabel, connectorStateTone, formatKeyValueLines, parseKeyValueLines } from "../lib/connectors.ts";
import { CONNECTOR_ICON_PRESETS, renderConnectorIconGlyph, resolveConnectorIcon } from "../lib/connector-icons.ts";
import { closeModal } from "../lib/modal-dialog.ts";
import { icons } from "../lib/icons.ts";
import { renderPicker } from "./settings-picker.ts";
import { renderSettingsToggle } from "./settings-toggle.ts";
import { loadViewAssets } from "../lib/view-assets.ts";

loadViewAssets(() => import("../styles/connectors.css"));

export type ConnectorFilter = "all" | "active" | "needs-auth";

export type ConnectorSecretDraft = {
  key: string;
  value: string;
  existing?: boolean;
};

export type ConnectorFormDraft = {
  editingId?: string;
  name: string;
  id: string;
  description: string;
  icon: string;
  transport: ConnectorTransport;
  url: string;
  headersText: string;
  secretHeaders: ConnectorSecretDraft[];
  oauthClientId: string;
  oauthClientSecret: string;
  oauthKeepClientSecret: boolean;
  oauthScope: string;
  oauthCallbackPort: string;
  oauthCallbackUrl: string;
  oauthRegistration: "auto" | "dcr" | "cimd";
  oauthMetadataUrl: string;
  command: string;
  argsText: string;
  cwd: string;
  envText: string;
  secretEnv: ConnectorSecretDraft[];
  defaultEnabled: boolean;
  exposure: ConnectorExposure;
  timeout: string;
  error: string;
  saving: boolean;
};

export type ConnectorsPageProps = {
  connectors: readonly ConnectorView[];
  login?: ConnectorLogin;
  loading: boolean;
  busyIds: ReadonlySet<string>;
  error: string;
  notice: string;
  query: string;
  filter: ConnectorFilter;
  selectedId: string;
  redirectDraft: string;
  confirmDeleteId: string;
  dialog?: ConnectorFormDraft;
  onRefresh: () => void;
  onQuery: (query: string) => void;
  onFilter: (filter: ConnectorFilter) => void;
  onSelect: (id: string) => void;
  onOpenAdd: () => void;
  onOpenEdit: (connector: ConnectorView) => void;
  onCloseDialog: () => void;
  onChangeDialog: (patch: Partial<ConnectorFormDraft>) => void;
  onSubmitDialog: (input: ConnectorInput, editingId?: string) => void;
  onToggleDefault: (connector: ConnectorView, enabled: boolean) => void;
  onChangeExposure: (connector: ConnectorView, exposure: ConnectorExposure) => void;
  onChangeToolExposure: (connector: ConnectorView, toolName: string, mode: ConnectorToolExposure | "default") => void;
  onProbe: (id: string) => void;
  onStartOAuth: (id: string) => void;
  onRedirectDraft: (value: string) => void;
  onSubmitRedirect: (loginId: string, url: string) => void;
  onCancelOAuth: (loginId: string) => void;
  onSignOutOAuth: (id: string) => void;
  onRequestDelete: (id: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (id: string) => void;
};

export function emptyConnectorDraft(): ConnectorFormDraft {
  return {
    name: "",
    id: "",
    description: "",
    icon: "",
    transport: "http",
    url: "",
    headersText: "",
    secretHeaders: [],
    oauthClientId: "",
    oauthClientSecret: "",
    oauthKeepClientSecret: false,
    oauthScope: "",
    oauthCallbackPort: "",
    oauthCallbackUrl: "",
    oauthRegistration: "auto",
    oauthMetadataUrl: "",
    command: "",
    argsText: "",
    cwd: "",
    envText: "",
    secretEnv: [],
    defaultEnabled: true,
    exposure: "codemode",
    timeout: "60",
    error: "",
    saving: false,
  };
}

export function connectorDraftFromView(connector: ConnectorView): ConnectorFormDraft {
  return {
    editingId: connector.id,
    name: connector.name,
    id: connector.id,
    description: connector.description ?? "",
    icon: connector.icon ?? "",
    transport: connector.transport,
    url: connector.url ?? "",
    headersText: formatKeyValueLines(connector.headers, ":"),
    secretHeaders: connector.secretHeaders.map((key) => ({ key, value: "", existing: true })),
    oauthClientId: connector.oauth?.clientId ?? "",
    oauthClientSecret: "",
    oauthKeepClientSecret: connector.oauth?.hasClientSecret === true,
    oauthScope: connector.oauth?.scope ?? "",
    oauthCallbackPort: connector.oauth?.callbackPort !== undefined ? String(connector.oauth.callbackPort) : "",
    oauthCallbackUrl: connector.oauth?.callbackUrl ?? "",
    oauthRegistration: connector.oauth?.clientRegistration ?? "auto",
    oauthMetadataUrl: connector.oauth?.authServerMetadataUrl ?? "",
    command: connector.command ?? "",
    argsText: (connector.args ?? []).join("\n"),
    cwd: connector.cwd ?? "",
    envText: formatKeyValueLines(connector.env, "="),
    secretEnv: connector.secretEnv.map((key) => ({ key, value: "", existing: true })),
    defaultEnabled: connector.defaultEnabled,
    exposure: connector.exposure,
    timeout: String(connector.timeout),
    error: "",
    saving: false,
  };
}

function buildSecretPatches(rows: readonly ConnectorSecretDraft[]): Record<string, ConnectorSecretPatch> {
  const out: Record<string, ConnectorSecretPatch> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) continue;
    if (row.value.trim()) out[key] = { value: row.value.trim() };
    else if (row.existing) out[key] = { keep: true };
  }
  return out;
}

export function buildConnectorInput(draft: ConnectorFormDraft): ConnectorInput {
  const timeout = Number(draft.timeout.trim() || "60");
  const base: ConnectorInput = {
    ...(draft.editingId ? {} : draft.id.trim() ? { id: draft.id.trim() } : {}),
    name: draft.name.trim(),
    description: draft.description.trim(),
    icon: draft.icon.trim(),
    transport: draft.transport,
    defaultEnabled: draft.defaultEnabled,
    exposure: draft.exposure,
    timeout: Number.isFinite(timeout) ? timeout : 60,
  };
  if (draft.transport === "http") {
    const headers = parseKeyValueLines(draft.headersText, ":");
    const secretHeaders = buildSecretPatches(draft.secretHeaders);
    const hasOAuthFields = Boolean(
      draft.oauthClientId.trim() || draft.oauthClientSecret.trim() || draft.oauthKeepClientSecret
      || draft.oauthScope.trim() || draft.oauthCallbackPort.trim() || draft.oauthCallbackUrl.trim()
      || draft.oauthRegistration !== "auto" || draft.oauthMetadataUrl.trim(),
    );
    return {
      ...base,
      url: draft.url.trim(),
      headers: headers ?? {},
      secretHeaders,
      oauth: hasOAuthFields
        ? {
          ...(draft.oauthClientId.trim() ? { clientId: draft.oauthClientId.trim() } : {}),
          ...(draft.oauthClientSecret.trim()
            ? { clientSecret: { value: draft.oauthClientSecret.trim() } }
            : draft.oauthKeepClientSecret
              ? { clientSecret: { keep: true as const } }
              : {}),
          ...(draft.oauthScope.trim() ? { scope: draft.oauthScope.trim() } : {}),
          ...(draft.oauthCallbackPort.trim() ? { callbackPort: Number(draft.oauthCallbackPort.trim()) } : {}),
          ...(draft.oauthCallbackUrl.trim() ? { callbackUrl: draft.oauthCallbackUrl.trim() } : {}),
          clientRegistration: draft.oauthRegistration,
          ...(draft.oauthMetadataUrl.trim() ? { authServerMetadataUrl: draft.oauthMetadataUrl.trim() } : {}),
        }
        : null,
    };
  }
  const args = draft.argsText.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  const env = parseKeyValueLines(draft.envText, "=");
  const secretEnv = buildSecretPatches(draft.secretEnv);
  return {
    ...base,
    command: draft.command.trim(),
    args,
    cwd: draft.cwd.trim(),
    env: env ?? {},
    secretEnv,
  };
}

/** The connector's logo tile, shared by the Connectors page and a group's default-connector rows. */
export function renderConnectorTile(connector: Pick<ConnectorView, "id" | "name" | "transport" | "url" | "icon">, large = false) {
  const icon = resolveConnectorIcon(connector);
  const wide = icon.kind === "svg" && (icon.logo === "cloudflare" || icon.logo === "slack");
  const style = icon.kind === "svg" && icon.logo ? `--logo-key:${icon.logo}` : "";
  return html`<span class="connector-tile ${large ? "connector-tile--lg" : ""} ${icon.kind === "svg" && icon.logo ? "connector-tile--logo" : ""} ${wide ? "connector-tile--wide-logo" : ""}" style=${style} aria-hidden="true">${renderConnectorIconGlyph(icon)}</span>`;
}

const EXPOSURE_ITEMS: readonly { value: ConnectorExposure; label: string; hint: string }[] = [
  { value: "codemode", label: "Codemode", hint: "Zero schema tokens — scripts discover tools via searchTools() / describeNamespace()." },
  { value: "deferred", label: "Deferred", hint: "Loaded on demand through tool_search before the model calls them directly." },
  { value: "direct", label: "Direct", hint: "Declared to the model on every turn like built-in tools." },
];

const TOOL_MODE_OPTIONS = [
  { value: "default", label: "Inherit" },
  { value: "codemode", label: "Codemode" },
  { value: "deferred", label: "Deferred" },
  { value: "direct", label: "Direct" },
] as const;

function renderSegmented<T extends string>(
  label: string,
  value: T,
  items: readonly { value: T; label: string }[],
  onChange: (value: T) => void,
  disabled = false,
  compact = false,
) {
  return html`<div class="connectors-seg ${compact ? "connectors-seg--compact" : ""}" role="group" aria-label=${label}>
    ${items.map((item) => html`<button
      type="button"
      class="connectors-seg__btn"
      aria-pressed=${String(item.value === value)}
      ?disabled=${disabled}
      @click=${() => { if (item.value !== value) onChange(item.value); }}
    >${item.label}</button>`)}
  </div>`;
}

/** Frosted 3-row icon-tile cluster adapted from affectUI's MIT `integration-grid` artwork. */
function renderEmptyArtwork() {
  const tiles = [
    { x: 56, y: 12, o: 0.35 }, { x: 112, y: 12, o: 0.65 }, { x: 168, y: 12, o: 0.65 }, { x: 224, y: 12, o: 0.35 },
    { x: 28, y: 66, o: 0.25 }, { x: 84, y: 66, o: 0.65 }, { x: 196, y: 66, o: 0.65 }, { x: 252, y: 66, o: 0.25 },
    { x: 56, y: 120, o: 0.35 }, { x: 112, y: 120, o: 0.6 }, { x: 168, y: 120, o: 0.6 }, { x: 224, y: 120, o: 0.35 },
  ];
  return html`<svg class="connectors-empty__art" viewBox="0 0 320 176" fill="none" aria-hidden="true">
    ${tiles.map((t) => svg`<rect x=${t.x} y=${t.y} width="44" height="44" rx="11" fill="currentColor" fill-opacity=${t.o * 0.08} stroke="currentColor" stroke-opacity=${t.o * 0.22} />`)}
    ${svg`<rect x="134" y="60" width="52" height="52" rx="14" fill="var(--card)" stroke="var(--border)" stroke-width="1.2" />`}
    ${svg`<path d="M154 78v6m12-6v6m-15 0h18v4a9 9 0 0 1-18 0v-4Zm9 13v5" stroke="var(--accent)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />`}
  </svg>`;
}

function renderOAuthBanner(props: ConnectorsPageProps) {
  const login = props.login;
  if (!login || login.phase !== "pending") return nothing;
  const connector = props.connectors.find((c) => c.id === login.connectorId);
  return html`
    <section class="connectors-oauth-card" role="region" aria-label="Connector OAuth sign-in">
      <div class="connectors-oauth-card__top">
        <span class="connectors-oauth-card__title">Sign in to ${connector?.name ?? login.connectorId}</span>
        <div class="connectors-page__actions">
          ${login.url ? html`<a class="btn primary btn--sm" href=${login.url} target="_blank" rel="noopener noreferrer">Open sign-in page</a>` : nothing}
          <button type="button" class="btn btn--sm" @click=${() => props.onCancelOAuth(login.id)}>Cancel sign-in</button>
        </div>
      </div>
      <p class="connectors-oauth-card__desc">${login.message}</p>
      ${login.userCode
        ? html`<div class="connectors-oauth-card__code">
            <span>One-time code</span>
            <code>${login.userCode}</code>
          </div>`
        : html`<form class="connectors-oauth-card__paste" @submit=${(event: Event) => {
            event.preventDefault();
            if (props.redirectDraft.trim()) props.onSubmitRedirect(login.id, props.redirectDraft.trim());
          }}>
            <input
              type="url"
              class="settings-input"
              aria-label="Paste OAuth redirect URL"
              placeholder=${login.redirectUrl ? `Paste redirect URL (starts with ${login.redirectUrl})` : "Paste redirect URL from browser address bar"}
              .value=${live(props.redirectDraft)}
              @input=${(event: Event) => props.onRedirectDraft((event.currentTarget as HTMLInputElement).value)}
            />
            <button type="submit" class="btn btn--sm" ?disabled=${!props.redirectDraft.trim()}>Complete sign-in</button>
          </form>`}
    </section>
  `;
}

function renderConnectorRow(props: ConnectorsPageProps, connector: ConnectorView) {
  const busy = props.busyIds.has(connector.id);
  const tone = connectorStateTone(connector.state);
  const selected = props.selectedId === connector.id;
  const endpoint = connector.transport === "http"
    ? connector.url ?? ""
    : `stdio · ${[connector.command, ...(connector.args ?? [])].filter(Boolean).join(" ")}`;
  const exposureLabel = EXPOSURE_ITEMS.find((e) => e.value === connector.exposure)?.label ?? connector.exposure;

  return html`
    <div class="connector-row ${selected ? "connector-row--selected" : ""}" data-connector-id=${connector.id}>
      <button type="button" class="connector-row__main" @click=${() => props.onSelect(connector.id)}>
        ${renderConnectorTile(connector)}
        <span class="connector-row__copy">
          <span class="connector-row__title-line">
            <span class="connector-row__name">${connector.name}</span>
            <span class="connector-row__meta">
              <span class="connector-dot connector-dot--${tone}" aria-hidden="true"></span>
              <span class="connector-status-text--${tone}">${connectorStateLabel(connector.state)}</span>
              ${connector.tools.length ? html`<span>· ${connector.tools.length} tool${connector.tools.length === 1 ? "" : "s"}</span>` : nothing}
              <span>· ${exposureLabel}</span>
            </span>
          </span>
          ${connector.description
            ? html`<span class="connector-row__desc">${connector.description}</span>`
            : html`<span class="connector-row__endpoint">${endpoint}</span>`}
        </span>
      </button>
      <div class="connector-row__right">
        ${connector.transport === "http" && connector.state === "needs-auth"
          ? html`<button type="button" class="btn primary btn--sm" ?disabled=${busy} @click=${() => props.onStartOAuth(connector.id)}>Sign in</button>`
          : nothing}
        ${renderSettingsToggle(`Default enabled for ${connector.name}`, connector.defaultEnabled, (checked) => props.onToggleDefault(connector, checked), busy)}
        <button type="button" class="btn btn--sm" @click=${() => props.onSelect(connector.id)}>Configure <span class="connector-row__chevron" aria-hidden="true">›</span></button>
      </div>
    </div>
  `;
}

function renderDetailDrawer(props: ConnectorsPageProps) {
  const connector = props.connectors.find((c) => c.id === props.selectedId);
  if (!connector) return nothing;
  const busy = props.busyIds.has(connector.id);
  const tone = connectorStateTone(connector.state);
  const confirmingDelete = props.confirmDeleteId === connector.id;
  const endpoint = connector.transport === "http"
    ? connector.url ?? ""
    : [connector.command, ...(connector.args ?? [])].filter(Boolean).join(" ");
  const exposureHint = EXPOSURE_ITEMS.find((e) => e.value === connector.exposure)?.hint ?? "";

  return html`
    <div
      class="connector-drawer-backdrop"
      @click=${(event: MouseEvent) => { if (event.target === event.currentTarget) props.onSelect(""); }}
      @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape") props.onSelect(""); }}
    >
      <aside class="connector-drawer" role="dialog" aria-label="Connector details">
        <header class="connector-drawer__header">
          <div class="connector-drawer__identity">
            ${renderConnectorTile(connector, true)}
            <div>
              <h2 class="connector-drawer__title">${connector.name}</h2>
              <p class="connector-drawer__sub">
                <span class="connector-dot connector-dot--${tone}" aria-hidden="true"></span>
                <span class="connector-status-text--${tone}">${connectorStateLabel(connector.state)}</span>
                <span>·</span>
                <code>${connector.id}</code>
                <span>· ${connector.transport === "http" ? "Streamable HTTP" : "Stdio"}</span>
              </p>
            </div>
          </div>
          <button type="button" class="btn btn--sm" aria-label="Close connector details" @click=${() => props.onSelect("")}>${icons.close}</button>
        </header>

        <div class="connector-drawer__body">
          ${connector.error ? html`<p class="connector-drawer__error" role="alert">${connector.error}</p>` : nothing}
          ${props.login?.connectorId === connector.id && props.login.phase === "pending" ? renderOAuthBanner(props) : nothing}

          <section class="connector-drawer__section">
            <h3 class="connector-drawer__section-title">Connection</h3>
            <div class="connectors-tray">
              <div class="connectors-tray__surface">
                <div class="connector-drawer__kv">
                  <span class="connector-drawer__kv-label">${connector.transport === "http" ? "URL" : "Command"}</span>
                  <span class="connector-drawer__kv-value">${endpoint}</span>
                </div>
                <div class="connector-drawer__kv">
                  <span class="connector-drawer__kv-label">Default in new sessions</span>
                  ${renderSettingsToggle(`Default enabled for ${connector.name}`, connector.defaultEnabled, (checked) => props.onToggleDefault(connector, checked), busy)}
                </div>
                <div class="connector-drawer__kv">
                  <span class="connector-drawer__kv-label">Actions</span>
                  <div class="connectors-page__actions">
                    ${connector.transport === "http"
                      ? connector.authenticated
                        ? html`<button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => props.onSignOutOAuth(connector.id)}>Sign out</button>`
                        : connector.state !== "connected"
                          ? html`<button type="button" class="btn ${connector.state === "needs-auth" ? "primary" : ""} btn--sm" ?disabled=${busy} @click=${() => props.onStartOAuth(connector.id)}>Sign in</button>`
                          : nothing
                      : nothing}
                    <button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => props.onProbe(connector.id)}>${connector.state === "connected" ? "Reconnect" : "Probe"}</button>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section class="connector-drawer__section">
            <h3 class="connector-drawer__section-title">Tool exposure</h3>
            ${renderSegmented(
              `Exposure for ${connector.name}`,
              connector.exposure,
              EXPOSURE_ITEMS,
              (mode) => props.onChangeExposure(connector, mode),
              busy,
            )}
            <p class="connector-drawer__hint">${exposureHint}</p>
          </section>

          <section class="connector-drawer__section">
            <h3 class="connector-drawer__section-title">Tools (${connector.tools.length})${connector.hasResources ? " · Resources" : ""}</h3>
            ${!connector.tools.length
              ? html`<p class="connector-drawer__hint">No tools discovered yet. Click Probe to connect and inspect this server's catalog.</p>`
              : html`
                <div class="connectors-tray">
                  <div class="connectors-tray__surface">
                    ${connector.tools.map((tool) => {
                      const isOff = tool.exposure === "hidden";
                      const explicit = Object.hasOwn(connector.toolExposure, tool.name) ? connector.toolExposure[tool.name]! : "default";
                      return html`
                        <div class="connector-drawer__tool ${isOff ? "connector-drawer__tool--off" : ""}">
                          <div class="connector-drawer__tool-info">
                            <span class="connector-drawer__tool-name">
                              <span>${tool.name}</span>
                              ${tool.readOnly ? html`<span class="connector-drawer__tool-tag">read-only</span>` : nothing}
                              ${tool.destructive ? html`<span class="connector-drawer__tool-tag connector-drawer__tool-tag--danger">destructive</span>` : nothing}
                            </span>
                            ${tool.description ? html`<span class="connector-drawer__tool-desc">${tool.description}</span>` : nothing}
                          </div>
                          <div class="connector-drawer__tool-controls">
                            ${isOff ? nothing : renderPicker({
                              label: `Exposure for tool ${tool.name} on ${connector.name}`,
                              value: explicit === "hidden" ? "default" : explicit,
                              options: [...TOOL_MODE_OPTIONS],
                              onChange: (value) => props.onChangeToolExposure(connector, tool.name, value as ConnectorToolExposure | "default"),
                              disabled: busy,
                            })}
                            ${renderSettingsToggle(
                              `Enable tool ${tool.name} on ${connector.name}`,
                              !isOff,
                              (checked) => props.onChangeToolExposure(connector, tool.name, checked ? "default" : "hidden"),
                              busy,
                            )}
                          </div>
                        </div>
                      `;
                    })}
                  </div>
                </div>
              `}
          </section>
        </div>

        <footer class="connector-drawer__footer">
          <button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => props.onOpenEdit(connector)}>Edit config</button>
          <div class="connectors-page__actions">
            ${confirmingDelete
              ? html`
                <button type="button" class="btn danger btn--sm" ?disabled=${busy} @click=${() => props.onConfirmDelete(connector.id)}>Confirm delete</button>
                <button type="button" class="btn btn--sm" @click=${props.onCancelDelete}>Cancel</button>
              `
              : html`<button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => props.onRequestDelete(connector.id)}>Delete</button>`}
          </div>
        </footer>
      </aside>
    </div>
  `;
}

function renderSecretEditor(
  label: string,
  placeholderKey: string,
  rows: readonly ConnectorSecretDraft[],
  onChange: (next: ConnectorSecretDraft[]) => void,
) {
  return html`
    <div class="connector-form__secrets">
      <div class="connector-dialog__header">
        <span class="connector-form__label">${label}</span>
        <button type="button" class="btn btn--sm" @click=${() => onChange([...rows, { key: "", value: "" }])}>Add secret</button>
      </div>
      <span class="connector-form__hint">Saved in private 0600 secrets file; never sent back to the browser after saving.</span>
      ${rows.map((row, index) => html`
        <div class="connector-form__secret-row">
          <input
            type="text"
            class="settings-input"
            aria-label=${`${label} key ${index + 1}`}
            placeholder=${placeholderKey}
            ?readonly=${row.existing === true}
            .value=${live(row.key)}
            @input=${(event: Event) => {
              const next = rows.map((item, i) => (i === index ? { ...item, key: (event.currentTarget as HTMLInputElement).value } : item));
              onChange(next);
            }}
          />
          <input
            type="password"
            class="settings-input"
            aria-label=${`${label} value ${index + 1}`}
            placeholder=${row.existing ? "Configured (leave blank to keep)" : "Secret value"}
            autocomplete="off"
            .value=${live(row.value)}
            @input=${(event: Event) => {
              const next = rows.map((item, i) => (i === index ? { ...item, value: (event.currentTarget as HTMLInputElement).value } : item));
              onChange(next);
            }}
          />
          <button
            type="button"
            class="btn btn--sm"
            aria-label=${`Remove ${label} ${index + 1}`}
            @click=${() => onChange(rows.filter((_item, i) => i !== index))}
          >Clear</button>
        </div>
      `)}
    </div>
  `;
}

function renderConnectorDialog(props: ConnectorsPageProps) {
  const draft = props.dialog;
  if (!draft) return nothing;
  const editing = Boolean(draft.editingId);
  const dismiss = (event: Event) => {
    const dialog = (event.currentTarget as HTMLElement).closest("dialog");
    if (dialog instanceof HTMLDialogElement) closeModal(dialog);
    props.onCloseDialog();
  };
  return html`
    <dialog
      class="hui-modal-dialog connector-dialog"
      aria-labelledby="connector-dialog-title"
      @cancel=${(event: Event) => { event.preventDefault(); dismiss(event); }}
      @click=${(event: MouseEvent) => { if (event.target === event.currentTarget) dismiss(event); }}
    >
      <form class="connector-dialog__tray" @submit=${(event: Event) => {
        event.preventDefault();
        props.onSubmitDialog(buildConnectorInput(draft), draft.editingId);
      }}>
        <div class="connector-dialog__card">
          <div class="connector-dialog__header">
            <h2 id="connector-dialog-title" class="connector-dialog__title">${editing ? `Edit “${draft.name}”` : "Add connector"}</h2>
            <button type="button" class="btn btn--sm" aria-label="Close connector dialog" @click=${dismiss}>${icons.close}</button>
          </div>

          <div class="connector-form">
            ${draft.error ? html`<p class="connector-drawer__error" role="alert">${draft.error}</p>` : nothing}

            <div class="connector-form__row">
              <div class="connector-form__field">
                <label for="connector-name">Name</label>
                <input id="connector-name" type="text" class="settings-input" required placeholder="e.g. Linear"
                  .value=${live(draft.name)}
                  @input=${(event: Event) => props.onChangeDialog({ name: (event.currentTarget as HTMLInputElement).value })} />
              </div>
              ${editing ? nothing : html`
                <div class="connector-form__field">
                  <label for="connector-id">ID (optional)</label>
                  <input id="connector-id" type="text" class="settings-input" placeholder="Auto-generated slug"
                    .value=${live(draft.id)}
                    @input=${(event: Event) => props.onChangeDialog({ id: (event.currentTarget as HTMLInputElement).value })} />
                </div>
              `}
            </div>

            <div class="connector-form__row">
              <div class="connector-form__field">
                <label for="connector-desc">Description (optional)</label>
                <input id="connector-desc" type="text" class="settings-input" placeholder="Short summary shown to the model"
                  .value=${live(draft.description)}
                  @input=${(event: Event) => props.onChangeDialog({ description: (event.currentTarget as HTMLInputElement).value })} />
              </div>
              <div class="connector-form__field">
                <label for="connector-icon">Icon (optional)</label>
                <div class="connector-form__icon-row">
                  ${renderConnectorTile({ id: draft.id || draft.name || "mcp", name: draft.name || "MCP", transport: draft.transport, url: draft.url, icon: draft.icon })}
                  <input id="connector-icon" type="text" class="settings-input" placeholder="Auto (or emoji / github / linear…)"
                    list="connector-icon-presets"
                    .value=${live(draft.icon)}
                    @input=${(event: Event) => props.onChangeDialog({ icon: (event.currentTarget as HTMLInputElement).value })} />
                  <datalist id="connector-icon-presets">
                    ${CONNECTOR_ICON_PRESETS.filter((p) => p.key).map((p) => html`<option value=${p.key}>${p.label}</option>`)}
                  </datalist>
                </div>
              </div>
            </div>

            <div class="connector-form__row">
              <div class="connector-form__field">
                <span class="connector-form__label">Transport</span>
                ${renderSegmented(
                  "Connector transport",
                  draft.transport,
                  [{ value: "http" as const, label: "Streamable HTTP" }, { value: "stdio" as const, label: "Stdio" }],
                  (transport) => props.onChangeDialog({ transport }),
                )}
              </div>
              <div class="connector-form__field">
                <span class="connector-form__label">Tool exposure</span>
                ${renderSegmented(
                  "Default tool exposure",
                  draft.exposure,
                  EXPOSURE_ITEMS,
                  (exposure) => props.onChangeDialog({ exposure }),
                )}
              </div>
            </div>

            ${draft.transport === "http" ? html`
              <div class="connector-form__field">
                <label for="connector-url">Server URL</label>
                <input id="connector-url" type="url" class="settings-input" required placeholder="https://mcp.example.com/mcp"
                  .value=${live(draft.url)}
                  @input=${(event: Event) => props.onChangeDialog({ url: (event.currentTarget as HTMLInputElement).value })} />
                <span class="connector-form__hint">HTTPS (or localhost http://). Servers without an Authorization header use OAuth 2.1 automatically (GitHub reuses gh CLI auth).</span>
              </div>
              <div class="connector-form__field">
                <label for="connector-headers">Headers (optional, Key: value per line)</label>
                <textarea id="connector-headers" class="settings-input" rows="2" placeholder="X-Workspace: acme&#10;Authorization: Bearer \${MY_TOKEN}"
                  .value=${live(draft.headersText)}
                  @input=${(event: Event) => props.onChangeDialog({ headersText: (event.currentTarget as HTMLTextAreaElement).value })}></textarea>
              </div>
              ${renderSecretEditor("Secret headers", "Authorization", draft.secretHeaders, (secretHeaders) => props.onChangeDialog({ secretHeaders }))}
              <details>
                <summary class="connector-form__hint" style="cursor:pointer">Advanced OAuth settings</summary>
                <div class="connector-form" style="margin-top: 10px">
                  <div class="connector-form__row">
                    <div class="connector-form__field">
                      <label for="connector-oauth-client">Client ID</label>
                      <input id="connector-oauth-client" type="text" class="settings-input" placeholder="Optional"
                        .value=${live(draft.oauthClientId)}
                        @input=${(event: Event) => props.onChangeDialog({ oauthClientId: (event.currentTarget as HTMLInputElement).value })} />
                    </div>
                    <div class="connector-form__field">
                      <label for="connector-oauth-secret">Client secret</label>
                      <input id="connector-oauth-secret" type="password" class="settings-input" autocomplete="off"
                        placeholder=${draft.oauthKeepClientSecret ? "Configured (leave blank to keep)" : "Optional"}
                        .value=${live(draft.oauthClientSecret)}
                        @input=${(event: Event) => props.onChangeDialog({ oauthClientSecret: (event.currentTarget as HTMLInputElement).value })} />
                    </div>
                  </div>
                  <div class="connector-form__row">
                    <div class="connector-form__field">
                      <label for="connector-oauth-scope">Scopes</label>
                      <input id="connector-oauth-scope" type="text" class="settings-input" placeholder="Space-separated scopes"
                        .value=${live(draft.oauthScope)}
                        @input=${(event: Event) => props.onChangeDialog({ oauthScope: (event.currentTarget as HTMLInputElement).value })} />
                    </div>
                    <div class="connector-form__field">
                      <label for="connector-oauth-port">Callback port</label>
                      <input id="connector-oauth-port" type="number" class="settings-input" min="1" max="65535" placeholder="Auto"
                        .value=${live(draft.oauthCallbackPort)}
                        @input=${(event: Event) => props.onChangeDialog({ oauthCallbackPort: (event.currentTarget as HTMLInputElement).value })} />
                    </div>
                  </div>
                  <div class="connector-form__field">
                    <label for="connector-oauth-callback">Callback URL (loopback http://)</label>
                    <input id="connector-oauth-callback" type="url" class="settings-input" placeholder="http://127.0.0.1:8080/callback"
                      .value=${live(draft.oauthCallbackUrl)}
                      @input=${(event: Event) => props.onChangeDialog({ oauthCallbackUrl: (event.currentTarget as HTMLInputElement).value })} />
                  </div>
                </div>
              </details>
            ` : html`
              <div class="connector-form__field">
                <label for="connector-command">Command</label>
                <input id="connector-command" type="text" class="settings-input" required placeholder="npx"
                  .value=${live(draft.command)}
                  @input=${(event: Event) => props.onChangeDialog({ command: (event.currentTarget as HTMLInputElement).value })} />
              </div>
              <div class="connector-form__field">
                <label for="connector-args">Arguments (one per line)</label>
                <textarea id="connector-args" class="settings-input" rows="3" placeholder="-y&#10;@modelcontextprotocol/server-filesystem&#10;/path/to/dir"
                  .value=${live(draft.argsText)}
                  @input=${(event: Event) => props.onChangeDialog({ argsText: (event.currentTarget as HTMLTextAreaElement).value })}></textarea>
              </div>
              <div class="connector-form__field">
                <label for="connector-cwd">Working directory (optional)</label>
                <input id="connector-cwd" type="text" class="settings-input" placeholder="/path/to/working-dir"
                  .value=${live(draft.cwd)}
                  @input=${(event: Event) => props.onChangeDialog({ cwd: (event.currentTarget as HTMLInputElement).value })} />
              </div>
              <div class="connector-form__field">
                <label for="connector-env">Environment (optional, KEY=value per line)</label>
                <textarea id="connector-env" class="settings-input" rows="2" placeholder="LOG_LEVEL=info&#10;API_KEY=\${MY_API_KEY}"
                  .value=${live(draft.envText)}
                  @input=${(event: Event) => props.onChangeDialog({ envText: (event.currentTarget as HTMLTextAreaElement).value })}></textarea>
              </div>
              ${renderSecretEditor("Secret environment", "API_TOKEN", draft.secretEnv, (secretEnv) => props.onChangeDialog({ secretEnv }))}
            `}

            <div class="connector-form__row">
              <div class="connector-form__field">
                <label for="connector-timeout">Timeout (seconds)</label>
                <input id="connector-timeout" type="number" class="settings-input" min="5" max="600"
                  .value=${live(draft.timeout)}
                  @input=${(event: Event) => props.onChangeDialog({ timeout: (event.currentTarget as HTMLInputElement).value })} />
              </div>
              <div class="connector-form__field">
                <span class="connector-form__label">Enabled by default</span>
                ${renderSettingsToggle("Enabled by default for new sessions", draft.defaultEnabled, (checked) => props.onChangeDialog({ defaultEnabled: checked }))}
              </div>
            </div>
          </div>
        </div>

        <div class="connector-dialog__footer">
          <button type="button" class="btn btn--sm" @click=${dismiss}>Cancel</button>
          <button type="submit" class="btn primary btn--sm" ?disabled=${draft.saving}>${draft.saving ? "Saving…" : editing ? "Save changes" : "Add connector"}</button>
        </div>
      </form>
    </dialog>
  `;
}

export function renderConnectorsPage(props: ConnectorsPageProps) {
  const words = props.query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const byFilter = props.connectors.filter((c) => {
    if (props.filter === "active") return c.defaultEnabled || c.state === "connected";
    if (props.filter === "needs-auth") return c.state === "needs-auth" || c.state === "failed";
    return true;
  });
  const visible = words.length
    ? byFilter.filter((c) => {
      const hay = `${c.name} ${c.id} ${c.description ?? ""} ${c.url ?? ""} ${c.command ?? ""}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    : byFilter;
  const connectedCount = props.connectors.filter((c) => c.state === "connected").length;
  const defaultCount = props.connectors.filter((c) => c.defaultEnabled).length;

  return html`
    <section class="connectors-page" aria-label="Connectors">
      <header class="connectors-page__header">
        <div class="connectors-page__title-group">
          <h1 class="connectors-page__title">Connectors</h1>
          <p class="connectors-page__subtitle">
            ${props.connectors.length
              ? `${props.connectors.length} configured · ${defaultCount} default on · ${connectedCount} connected`
              : "Connect MCP servers once, then toggle them per chat from the composer + menu."}
          </p>
        </div>
        <div class="connectors-page__actions">
          <button type="button" class="btn btn--sm" ?disabled=${props.loading} @click=${props.onRefresh}>Refresh</button>
          <button type="button" class="btn primary btn--sm" @click=${props.onOpenAdd}>Add connector</button>
        </div>
      </header>

      ${props.error ? html`<div class="connectors-page__banner connectors-page__banner--error" role="alert">${props.error}</div>` : nothing}
      ${props.notice ? html`<div class="connectors-page__banner connectors-page__banner--notice" role="status">${props.notice}</div>` : nothing}
      ${props.selectedId && props.login?.connectorId === props.selectedId ? nothing : renderOAuthBanner(props)}

      ${props.connectors.length ? html`
        <div class="connectors-toolbar">
          ${renderSegmented<ConnectorFilter>(
            "Connector status filter",
            props.filter,
            [
              { value: "all", label: "All" },
              { value: "active", label: "Active" },
              { value: "needs-auth", label: "Attention" },
            ],
            props.onFilter,
            false,
            true,
          )}
          <input
            type="search"
            class="settings-input connectors-toolbar__search"
            aria-label="Filter connectors"
            placeholder="Search connectors…"
            .value=${live(props.query)}
            @input=${(event: Event) => props.onQuery((event.currentTarget as HTMLInputElement).value)}
          />
        </div>
      ` : nothing}

      ${props.loading && !props.connectors.length
        ? html`<p class="connectors-page__subtitle" role="status">Loading connectors…</p>`
        : !props.connectors.length
          ? html`
            <div class="connectors-empty">
              <div class="connectors-empty__inner">
                ${renderEmptyArtwork()}
                <p class="connectors-empty__title">No MCP connectors yet</p>
                <p class="connectors-empty__desc">Add a remote Streamable HTTP server (OAuth 2.1 or headers) or a local stdio MCP process to give sessions tools without context bloat.</p>
                <div class="connectors-empty__actions">
                  <button type="button" class="btn primary" @click=${props.onOpenAdd}>Add connector</button>
                </div>
              </div>
            </div>
          `
          : !visible.length
            ? html`<div class="connectors-filtered-empty" data-testid="connectors-filtered-empty">
                <p class="connectors-page__subtitle">No connectors match this filter.</p>
                <button type="button" class="btn btn--sm" @click=${() => { props.onQuery(""); props.onFilter("all"); }}>Clear filters</button>
              </div>`
            : html`
              <div class="connectors-tray">
                <div class="connectors-tray__surface" role="list">
                  ${visible.map((c) => renderConnectorRow(props, c))}
                </div>
              </div>
            `}

      ${renderDetailDrawer(props)}
      ${renderConnectorDialog(props)}
    </section>
  `;
}
