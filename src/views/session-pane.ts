/**
 * One chat pane of the split workspace: an embedded `<hui-app>` bound to its pane's session, presentation and the
 * shell callbacks it reports to (close, Work views, navigation, the session registry, drafts and the shell's one notice
 * slot). Terminals and the browser view live in the Work pane.
 */
import { html, type TemplateResult } from "lit";
import type { Attachment, SessionGroup, SessionView } from "../api/sessions.ts";
import type { ConnectorLogin, ConnectorView } from "../api/connectors.ts";
import type { BotView } from "../lib/bots/bots.ts";
import type { SessionPane } from "../lib/session/multiplexer.ts";
import type { PanePresentation } from "../components/session-multiplexer.ts";
import type { ToastPort } from "../components/ui-sdk/toast.ts";
import type { PowerNoticeProps } from "./power-notice.ts";

export type SessionPaneProps = {
  pane: SessionPane;
  state: PanePresentation;
  session: SessionView | undefined;
  listed: SessionView | undefined;
  groups: readonly SessionGroup[] | undefined;
  mobileNav: boolean;
  /** The destination chooser, when the phone layout puts it in this pane's header. */
  panelPicker?: TemplateResult;
  /** The sleep-prevention notice, handed to the one split pane the shell lets draw it. */
  powerNotice?: PowerNoticeProps;
  /** The speech setup notice with the shell callback that opens its Settings page. */
  speechNotice?: { message: string; page: "voice" | "models"; onOpenSettings: () => void };
  /** The shell's notice port: the pane posts its notes to the one visible slot the shell draws, never its own. */
  toast: ToastPort;
  bots: readonly BotView[];
  connectors?: readonly ConnectorView[];
  connectorLogin?: ConnectorLogin;
  connectorRedirectDraft?: string;
  onToggleSessionConnector?: (session: SessionView, connectorId: string, enabled: boolean) => void;
  onResetSessionConnectors?: (session: SessionView) => void;
  onOpenConnectorsPage?: () => void;
  onStartConnectorOAuth?: (connectorId: string) => void;
  onConnectorRedirectDraft?: (value: string) => void;
  onSubmitConnectorRedirect?: (loginId: string, url: string) => void;
  onCancelConnectorOAuth?: (loginId: string) => void;
  /** A pane's chat saw a connector tool fail for missing sign-in: the shell re-reads the connector list. */
  onConnectorRefresh?: () => void;
  onClose: (() => void) | undefined;
  onBrowser: () => void;
  onNavigate: (id: string) => void;
  onRegistryChange: () => Promise<void>;
  onUpdate: (text: string, attachments: readonly Attachment[]) => boolean;
  onDraftChange: (sessionId: string, hasDraft: boolean) => void;
  onOpenBot: (id: string) => void;
};

/** The notice this pane hands its chat: the active pane's current session only. A pane renders one copy per session it
 * retains, so every cached session of the active pane would otherwise draw the same notice again. */
const panePowerNotice = (props: SessionPaneProps) => props.state.active ? props.powerNotice : undefined;

export const renderSessionPane = (props: SessionPaneProps) => html`
    <hui-app
      class="chat-split-view__pane hui-session-pane-app"
      embedded-pane
      pane-session-id=${props.pane.sessionId}
      .paneSession=${props.session}
      .paneId=${props.pane.id}
      .paneActive=${props.state.active}
      .paneVisible=${props.state.visible}
      .paneNarrow=${props.state.narrow}
      .paneMobileNav=${props.mobileNav}
      .panePanelPicker=${props.panelPicker}
      .panePowerNotice=${panePowerNotice(props)}
      .paneSpeechNotice=${props.speechNotice}
      .paneToast=${props.toast}
      .onPaneClose=${props.onClose}
      .onPaneBrowser=${props.onBrowser}
      .onPaneNavigate=${props.onNavigate}
      .onPaneRegistryChange=${props.onRegistryChange}
      .paneCreating=${props.listed?.creating}
      .paneCreationError=${props.listed?.creationError}
      .paneUnsentPrompt=${props.listed?.initialPrompt}
      .paneGroups=${props.groups}
      .onPaneUpdate=${props.onUpdate}
      .onPaneDraftChange=${props.onDraftChange}
      .paneBots=${props.bots}
      .onPaneOpenBot=${props.onOpenBot}
      .paneConnectors=${props.connectors}
      .paneConnectorLogin=${props.connectorLogin}
      .paneConnectorRedirectDraft=${props.connectorRedirectDraft}
      .onPaneToggleSessionConnector=${props.onToggleSessionConnector}
      .onPaneResetSessionConnectors=${props.onResetSessionConnectors}
      .onPaneOpenConnectorsPage=${props.onOpenConnectorsPage}
      .onPaneStartConnectorOAuth=${props.onStartConnectorOAuth}
      .onPaneConnectorRedirectDraft=${props.onConnectorRedirectDraft}
      .onPaneSubmitConnectorRedirect=${props.onSubmitConnectorRedirect}
      .onPaneCancelConnectorOAuth=${props.onCancelConnectorOAuth}
      .onPaneConnectorRefresh=${props.onConnectorRefresh}
    ></hui-app>`;
