/**
 * Top-level Connectors (MCP) page: lists HUI-managed HTTP and stdio MCP servers, live connection states,
 * OAuth 2.1 sign-in with remote paste-redirect fallback, default-enabled switches, exposure pickers,
 * per-tool exposure/toggles, and the Add/Edit connector modal. Rendering only; state lives in
 * `ConnectorsController` (`controllers/connectors-controller.ts`).
 */
import { html, nothing } from "lit";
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
import { closeModal } from "../lib/modal-dialog.ts";
import { icons } from "../lib/icons.ts";
import { renderPicker, renderSettingsPicker } from "./settings-picker.ts";
import { renderSettingsToggle } from "./settings-toggle.ts";
import { loadViewAssets } from "../lib/view-assets.ts";

loadViewAssets(() => import("../styles/connectors.css"));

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
  redirectDraft: string;
  confirmDeleteId: string;
  dialog?: ConnectorFormDraft;
  onRefresh: () => void;
  onQuery: (query: string) => void;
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

const EXPOSURE_OPTIONS = [
  { value: "codemode", label: "Codemode (zero schema bloat)" },
  { value: "deferred", label: "Deferred (tool_search)" },
  { value: "direct", label: "Direct (always in context)" },
] as const;

const TOOL_EXPOSURE_OPTIONS = [
  { value: "default", label: "Inherit server" },
  { value: "codemode", label: "Codemode" },
  { value: "deferred", label: "Deferred" },
  { value: "direct", label: "Direct" },
  { value: "hidden", label: "Hidden (off)" },
] as const;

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
      <form class="connectors-oauth-card__paste" @submit=${(event: Event) => {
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
      </form>
    </section>
  `;
}

function renderConnectorCard(props: ConnectorsPageProps, connector: ConnectorView) {
  const busy = props.busyIds.has(connector.id);
  const tone = connectorStateTone(connector.state);
  const confirmingDelete = props.confirmDeleteId === connector.id;
  const endpoint = connector.transport === "http"
    ? connector.url ?? ""
    : [connector.command, ...(connector.args ?? [])].filter(Boolean).join(" ");

  return html`
    <article class="connector-card" data-connector-id=${connector.id}>
      <div class="connector-card__head">
        <div class="connector-card__identity">
          <div class="connector-card__title-row">
            <span class="connector-card__name">${connector.name}</span>
            <span class="connector-card__id">${connector.id}</span>
            <span class="connector-badge">${connector.transport === "http" ? "HTTP" : "Stdio"}</span>
            <span class="connector-badge connector-badge--${tone}">${connectorStateLabel(connector.state)}</span>
            ${connector.authenticated ? html`<span class="connector-badge connector-badge--ok">OAuth signed in</span>` : nothing}
          </div>
          ${endpoint ? html`<div class="connector-card__endpoint">${endpoint}</div>` : nothing}
          ${connector.description ? html`<p class="connector-card__desc">${connector.description}</p>` : nothing}
        </div>
        <div class="connector-card__controls">
          <span class="connector-card__default-toggle">
            <span>Default on</span>
            ${renderSettingsToggle(`Default enabled for ${connector.name}`, connector.defaultEnabled, (checked) => props.onToggleDefault(connector, checked), busy)}
          </span>
        </div>
      </div>

      ${connector.error ? html`<p class="connector-card__error" role="alert">${connector.error}</p>` : nothing}

      <div class="connector-card__meta">
        <div class="connector-card__meta-left">
          <span>Exposure:</span>
          ${renderPicker({
            label: `Exposure for ${connector.name}`,
            value: connector.exposure,
            options: [...EXPOSURE_OPTIONS],
            onChange: (value) => props.onChangeExposure(connector, value as ConnectorExposure),
            disabled: busy,
          })}
          <span>${connector.tools.length} tool${connector.tools.length === 1 ? "" : "s"}${connector.hasResources ? " · Resources" : ""}</span>
        </div>
        <div class="connectors-page__actions">
          ${connector.transport === "http"
            ? connector.authenticated
              ? html`<button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => props.onSignOutOAuth(connector.id)}>Sign out</button>`
              : html`<button type="button" class="btn ${connector.state === "needs-auth" ? "primary" : ""} btn--sm" ?disabled=${busy} @click=${() => props.onStartOAuth(connector.id)}>Sign in</button>`
            : nothing}
          <button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => props.onProbe(connector.id)}>${connector.state === "connected" ? "Reconnect" : "Probe"}</button>
          <button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => props.onOpenEdit(connector)}>Edit</button>
          ${confirmingDelete
            ? html`
              <button type="button" class="btn danger btn--sm" ?disabled=${busy} @click=${() => props.onConfirmDelete(connector.id)}>Confirm delete</button>
              <button type="button" class="btn btn--sm" @click=${props.onCancelDelete}>Cancel</button>
            `
            : html`<button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => props.onRequestDelete(connector.id)}>Delete</button>`}
        </div>
      </div>

      ${connector.tools.length ? html`
        <details class="connector-tools">
          <summary>Tools (${connector.tools.length})</summary>
          <div class="connector-tools__list">
            ${connector.tools.map((tool) => {
              const explicit = Object.hasOwn(connector.toolExposure, tool.name) ? connector.toolExposure[tool.name]! : "default";
              return html`
                <div class="connector-tools__row ${tool.exposure === "hidden" ? "connector-tools__row--hidden" : ""}">
                  <div class="connector-tools__info">
                    <span class="connector-tools__name">${tool.name}${tool.readOnly ? " · read-only" : ""}${tool.destructive ? " · destructive" : ""}</span>
                    ${tool.description ? html`<span class="connector-tools__desc">${tool.description}</span>` : nothing}
                  </div>
                  ${renderPicker({
                    label: `Exposure for tool ${tool.name} on ${connector.name}`,
                    value: explicit,
                    options: [...TOOL_EXPOSURE_OPTIONS],
                    onChange: (value) => props.onChangeToolExposure(connector, tool.name, value as ConnectorToolExposure | "default"),
                    disabled: busy,
                  })}
                </div>
              `;
            })}
          </div>
        </details>
      ` : nothing}
    </article>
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
      <div class="connector-card__head">
        <span class="connector-form__label">${label}</span>
        <button type="button" class="btn btn--sm" @click=${() => onChange([...rows, { key: "", value: "" }])}>Add secret</button>
      </div>
      <span class="connector-form__hint">Stored in private 0600 secrets file; never sent back to the browser after saving.</span>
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
      <div class="connector-dialog__card">
        <div class="connector-dialog__header">
          <h2 id="connector-dialog-title" class="connector-dialog__title">${editing ? `Edit connector “${draft.name}”` : "Add connector"}</h2>
          <button type="button" class="btn btn--sm" aria-label="Close connector dialog" @click=${dismiss}>${icons.close}</button>
        </div>
        <form class="connector-form" @submit=${(event: Event) => {
          event.preventDefault();
          props.onSubmitDialog(buildConnectorInput(draft), draft.editingId);
        }}>
        ${draft.error ? html`<p class="connector-card__error" role="alert">${draft.error}</p>` : nothing}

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

        <div class="connector-form__field">
          <label for="connector-desc">Description (optional)</label>
          <input id="connector-desc" type="text" class="settings-input" placeholder="Short summary shown to the model"
            .value=${live(draft.description)}
            @input=${(event: Event) => props.onChangeDialog({ description: (event.currentTarget as HTMLInputElement).value })} />
        </div>

        <div class="connector-form__row">
          <div class="connector-form__field">
            <span class="connector-form__label">Transport</span>
            ${renderSettingsPicker(
              "Connector transport",
              draft.transport,
              [{ value: "http", label: "Streamable HTTP" }, { value: "stdio", label: "Stdio (local process)" }],
              (value) => props.onChangeDialog({ transport: value as ConnectorTransport }),
            )}
          </div>
          <div class="connector-form__field">
            <span class="connector-form__label">Tool exposure</span>
            ${renderSettingsPicker(
              "Default tool exposure",
              draft.exposure,
              [...EXPOSURE_OPTIONS],
              (value) => props.onChangeDialog({ exposure: value as ConnectorExposure }),
            )}
          </div>
        </div>

        ${draft.transport === "http" ? html`
          <div class="connector-form__field">
            <label for="connector-url">Server URL</label>
            <input id="connector-url" type="url" class="settings-input" required placeholder="https://mcp.example.com/mcp"
              .value=${live(draft.url)}
              @input=${(event: Event) => props.onChangeDialog({ url: (event.currentTarget as HTMLInputElement).value })} />
            <span class="connector-form__hint">Uses HTTPS (or http:// on localhost). Servers without an Authorization header automatically use OAuth 2.1 when they return 401.</span>
          </div>
          <div class="connector-form__field">
            <label for="connector-headers">Headers (optional, one per line: Key: value)</label>
            <textarea id="connector-headers" class="settings-input" rows="2" placeholder="X-Workspace: acme&#10;Authorization: Bearer \${MY_TOKEN}"
              .value=${live(draft.headersText)}
              @input=${(event: Event) => props.onChangeDialog({ headersText: (event.currentTarget as HTMLTextAreaElement).value })}></textarea>
            <span class="connector-form__hint">Supports \${ENV_VAR} and !command references. Put literal tokens in Secret headers below.</span>
          </div>
          ${renderSecretEditor("Secret headers", "Authorization", draft.secretHeaders, (secretHeaders) => props.onChangeDialog({ secretHeaders }))}
          <details class="connector-tools">
            <summary>Advanced OAuth settings</summary>
            <div class="connector-form" style="margin-top: 10px">
              <div class="connector-form__row">
                <div class="connector-form__field">
                  <label for="connector-oauth-client">Client ID</label>
                  <input id="connector-oauth-client" type="text" class="settings-input" placeholder="Optional pre-registered id"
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
            <label for="connector-env">Environment (optional, one per line: KEY=value)</label>
            <textarea id="connector-env" class="settings-input" rows="2" placeholder="LOG_LEVEL=info&#10;API_KEY=\${MY_API_KEY}"
              .value=${live(draft.envText)}
              @input=${(event: Event) => props.onChangeDialog({ envText: (event.currentTarget as HTMLTextAreaElement).value })}></textarea>
          </div>
          ${renderSecretEditor("Secret environment", "API_TOKEN", draft.secretEnv, (secretEnv) => props.onChangeDialog({ secretEnv }))}
        `}

        <div class="connector-form__row">
          <div class="connector-form__field">
            <label for="connector-timeout">Request timeout (seconds)</label>
            <input id="connector-timeout" type="number" class="settings-input" min="5" max="600"
              .value=${live(draft.timeout)}
              @input=${(event: Event) => props.onChangeDialog({ timeout: (event.currentTarget as HTMLInputElement).value })} />
          </div>
          <div class="connector-form__field">
            <span class="connector-form__label">Enabled by default</span>
            ${renderSettingsToggle("Enabled by default for new sessions", draft.defaultEnabled, (checked) => props.onChangeDialog({ defaultEnabled: checked }))}
          </div>
        </div>

        <div class="connector-form__actions">
          <button type="button" class="btn" @click=${dismiss}>Cancel</button>
          <button type="submit" class="btn primary" ?disabled=${draft.saving}>${draft.saving ? "Saving…" : editing ? "Save changes" : "Add connector"}</button>
        </div>
      </form>
      </div>
    </dialog>
  `;
}

export function renderConnectorsPage(props: ConnectorsPageProps) {
  const words = props.query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const visible = words.length
    ? props.connectors.filter((c) => {
      const hay = `${c.name} ${c.id} ${c.description ?? ""} ${c.url ?? ""} ${c.command ?? ""}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    : props.connectors;

  return html`
    <section class="connectors-page" aria-label="Connectors">
      <header class="connectors-page__header">
        <div>
          <h1 class="connectors-page__title">Connectors</h1>
          <p class="connectors-page__subtitle">
            Manage HUI-owned Model Context Protocol (MCP) servers. Default-enabled connectors start active in new sessions; toggle any configured connector per chat from the composer + button, per group in New session defaults, or per bot in Bot → Tools.
          </p>
        </div>
        <div class="connectors-page__actions">
          <button type="button" class="btn btn--sm" ?disabled=${props.loading} @click=${props.onRefresh}>Refresh</button>
          <button type="button" class="btn primary btn--sm" @click=${props.onOpenAdd}>Add connector</button>
        </div>
      </header>

      ${props.error ? html`<div class="connectors-page__banner connectors-page__banner--error" role="alert">${props.error}</div>` : nothing}
      ${props.notice ? html`<div class="connectors-page__banner connectors-page__banner--notice" role="status">${props.notice}</div>` : nothing}
      ${renderOAuthBanner(props)}

      ${props.connectors.length >= 4 ? html`
        <input
          type="search"
          class="settings-input"
          aria-label="Filter connectors"
          placeholder="Filter connectors by name, id, URL or command"
          .value=${live(props.query)}
          @input=${(event: Event) => props.onQuery((event.currentTarget as HTMLInputElement).value)}
        />
      ` : nothing}

      ${props.loading && !props.connectors.length
        ? html`<p class="connectors-page__subtitle" role="status">Loading connectors…</p>`
        : !props.connectors.length
          ? html`
            <div class="connectors-empty">
              <p class="connectors-empty__title">No MCP connectors configured</p>
              <p>Connect a remote Streamable HTTP MCP server (with OAuth 2.1 or header auth) or a local stdio MCP process.</p>
              <button type="button" class="btn primary" @click=${props.onOpenAdd}>Add connector</button>
            </div>
          `
          : !visible.length
            ? html`<p class="connectors-page__subtitle">No connectors match “${props.query.trim()}”.</p>`
            : html`<div class="connectors-list">${visible.map((c) => renderConnectorCard(props, c))}</div>`}

      ${renderConnectorDialog(props)}
    </section>
  `;
}
