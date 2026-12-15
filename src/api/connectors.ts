/** Stateless `/__hui/connectors` client: connector CRUD, probing, and OAuth 2.1 sign-in/out. */
import { fetchJson } from "./request.ts";
import type {
  ConnectorInput,
  ConnectorLogin,
  ConnectorOk,
  ConnectorPatch,
  ConnectorResponse,
  ConnectorsSnapshot,
  ConnectorView,
} from "./schema/connectors.ts";

export type {
  ConnectorExposure,
  ConnectorInput,
  ConnectorLogin,
  ConnectorLoginPhase,
  ConnectorOAuthInput,
  ConnectorOAuthView,
  ConnectorPatch,
  ConnectorSecretPatch,
  ConnectorsSnapshot,
  ConnectorState,
  ConnectorToolExposure,
  ConnectorToolView,
  ConnectorTransport,
  ConnectorView,
} from "./schema/connectors.ts";

export function fetchConnectors(): Promise<ConnectorsSnapshot> {
  return fetchJson<ConnectorsSnapshot>("/__hui/connectors");
}

export async function createConnector(input: ConnectorInput): Promise<ConnectorView> {
  const { connector } = await fetchJson<ConnectorResponse>("/__hui/connectors", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  return connector;
}

export async function updateConnector(id: string, patch: ConnectorPatch): Promise<ConnectorView> {
  const { connector } = await fetchJson<ConnectorResponse>(`/__hui/connectors/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  return connector;
}

export function deleteConnector(id: string): Promise<ConnectorOk> {
  return fetchJson<ConnectorOk>(`/__hui/connectors/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function probeConnector(id: string): Promise<ConnectorView> {
  const { connector } = await fetchJson<ConnectorResponse>(`/__hui/connectors/${encodeURIComponent(id)}/probe`, {
    method: "POST",
  });
  return connector;
}

export function startConnectorOAuth(id: string): Promise<ConnectorLogin> {
  return fetchJson<ConnectorLogin>(`/__hui/connectors/${encodeURIComponent(id)}/oauth/start`, {
    method: "POST",
  });
}

export function submitConnectorOAuthRedirect(loginId: string, redirectUrl: string): Promise<ConnectorLogin> {
  return fetchJson<ConnectorLogin>(`/__hui/connectors/oauth/${encodeURIComponent(loginId)}/redirect`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirectUrl }),
  });
}

export function cancelConnectorOAuth(loginId: string): Promise<ConnectorOk> {
  return fetchJson<ConnectorOk>(`/__hui/connectors/oauth/${encodeURIComponent(loginId)}/cancel`, {
    method: "POST",
  });
}

export async function signOutConnectorOAuth(id: string): Promise<ConnectorView> {
  const { connector } = await fetchJson<ConnectorResponse>(`/__hui/connectors/${encodeURIComponent(id)}/oauth`, {
    method: "DELETE",
  });
  return connector;
}
