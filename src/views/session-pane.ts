/**
 * One chat pane of the split workspace: an embedded `<hui-app>` bound to its pane's session, presentation and the
 * shell callbacks it reports to (close, split, Work views, navigation, the session registry and drafts). Terminals and
 * the browser view live in the Work pane.
 */
import { html, type TemplateResult } from "lit";
import type { Attachment, SessionGroup, SessionView } from "../api/sessions.ts";
import type { ConnectorLogin, ConnectorView } from "../api/connectors.ts";
import type { BotView } from "../lib/bots/bots.ts";
import type { SessionPane, SplitDirection } from "../lib/session/multiplexer.ts";
import type { PanePresentation } from "../components/session-multiplexer.ts";

export type SessionPaneProps = {
  pane: SessionPane;
  state: PanePresentation;
  session: SessionView | undefined;
  listed: SessionView | undefined;
  groups: readonly SessionGroup[] | undefined;
  mobileNav: boolean;
  /** The destination chooser, when the phone layout puts it in this pane's header. */
  panelPicker?: TemplateResult;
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
  onClose: (() => void) | undefined;
  onSplit: ((direction: SplitDirection) => void) | undefined;
  onTerminal: () => Promise<void>;
  onBrowser: () => void;
  onNavigate: (id: string) => void;
  onRegistryChange: () => Promise<void>;
  onUpdate: (text: string, attachments: readonly Attachment[]) => boolean;
  onDraftChange: (sessionId: string, hasDraft: boolean) => void;
  onOpenBot: (id: string) => void;
};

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
      .onPaneClose=${props.onClose}
      .onPaneSplit=${props.onSplit}
      .onPaneTerminal=${props.onTerminal}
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
    ></hui-app>`;
