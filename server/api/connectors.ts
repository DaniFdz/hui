/**
 * Public API schemas for HUI's MCP connectors: server configurations (with secrets masked to key names),
 * live connection states and cached tools, OAuth sign-in progress, and the `/__hui/connectors` routes.
 */
import { Type, type Static } from "typebox";

export const ConnectorTransport = Type.Union([
  Type.Literal("http"),
  Type.Literal("stdio"),
], { $id: "ConnectorTransport" });
export type ConnectorTransport = Static<typeof ConnectorTransport>;

export const ConnectorExposure = Type.Union([
  Type.Literal("codemode"),
  Type.Literal("deferred"),
  Type.Literal("direct"),
], { $id: "ConnectorExposure" });
export type ConnectorExposure = Static<typeof ConnectorExposure>;

export const ConnectorToolExposure = Type.Union([
  Type.Literal("codemode"),
  Type.Literal("deferred"),
  Type.Literal("direct"),
  Type.Literal("hidden"),
], { $id: "ConnectorToolExposure" });
export type ConnectorToolExposure = Static<typeof ConnectorToolExposure>;

export const ConnectorState = Type.Union([
  Type.Literal("idle"),
  Type.Literal("connecting"),
  Type.Literal("connected"),
  Type.Literal("needs-auth"),
  Type.Literal("failed"),
  Type.Literal("disconnected"),
], { $id: "ConnectorState" });
export type ConnectorState = Static<typeof ConnectorState>;

export const ConnectorOAuthView = Type.Object({
  clientId: Type.Optional(Type.String()),
  hasClientSecret: Type.Boolean(),
  callbackPort: Type.Optional(Type.Number()),
  callbackUrl: Type.Optional(Type.String()),
  scope: Type.Optional(Type.String()),
  clientName: Type.Optional(Type.String()),
  clientRegistration: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("dcr"), Type.Literal("cimd")])),
  authServerMetadataUrl: Type.Optional(Type.String()),
}, { $id: "ConnectorOAuthView" });
export type ConnectorOAuthView = Static<typeof ConnectorOAuthView>;

export const ConnectorToolView = Type.Object({
  name: Type.String(),
  fullName: Type.String(),
  title: Type.Optional(Type.String()),
  description: Type.Optional(Type.String()),
  exposure: ConnectorToolExposure,
  readOnly: Type.Optional(Type.Boolean()),
  destructive: Type.Optional(Type.Boolean()),
}, { $id: "ConnectorToolView" });
export type ConnectorToolView = Static<typeof ConnectorToolView>;

export const ConnectorView = Type.Object({
  id: Type.String(),
  name: Type.String(),
  description: Type.Optional(Type.String()),
  icon: Type.Optional(Type.String()),
  transport: ConnectorTransport,
  url: Type.Optional(Type.String()),
  headers: Type.Optional(Type.Record(Type.String(), Type.String())),
  secretHeaders: Type.Array(Type.String()),
  oauth: Type.Optional(ConnectorOAuthView),
  command: Type.Optional(Type.String()),
  args: Type.Optional(Type.Array(Type.String())),
  cwd: Type.Optional(Type.String()),
  env: Type.Optional(Type.Record(Type.String(), Type.String())),
  secretEnv: Type.Array(Type.String()),
  defaultEnabled: Type.Boolean(),
  exposure: ConnectorExposure,
  toolExposure: Type.Record(Type.String(), ConnectorToolExposure),
  timeout: Type.Number(),
  state: ConnectorState,
  authenticated: Type.Boolean(),
  error: Type.Optional(Type.String()),
  instructions: Type.Optional(Type.String()),
  hasResources: Type.Boolean(),
  tools: Type.Array(ConnectorToolView),
  lastConnectedAt: Type.Optional(Type.String()),
  createdAt: Type.String(),
  updatedAt: Type.String(),
}, { $id: "ConnectorView" });
export type ConnectorView = Static<typeof ConnectorView>;

export const ConnectorLoginPhase = Type.Union([
  Type.Literal("pending"),
  Type.Literal("complete"),
  Type.Literal("failed"),
  Type.Literal("cancelled"),
], { $id: "ConnectorLoginPhase" });
export type ConnectorLoginPhase = Static<typeof ConnectorLoginPhase>;

export const ConnectorLogin = Type.Object({
  id: Type.String(),
  connectorId: Type.String(),
  phase: ConnectorLoginPhase,
  message: Type.String(),
  url: Type.Optional(Type.String()),
  redirectUrl: Type.Optional(Type.String()),
  userCode: Type.Optional(Type.String()),
}, { $id: "ConnectorLogin" });
export type ConnectorLogin = Static<typeof ConnectorLogin>;

export const ConnectorsSnapshot = Type.Object({
  connectors: Type.Array(ConnectorView),
  login: Type.Optional(ConnectorLogin),
}, { $id: "ConnectorsSnapshot" });
export type ConnectorsSnapshot = Static<typeof ConnectorsSnapshot>;

export const ConnectorSecretPatch = Type.Union([
  Type.Object({ value: Type.String() }),
  Type.Object({ keep: Type.Literal(true) }),
], { $id: "ConnectorSecretPatch" });
export type ConnectorSecretPatch = Static<typeof ConnectorSecretPatch>;

export const ConnectorOAuthInput = Type.Object({
  clientId: Type.Optional(Type.String()),
  clientSecret: Type.Optional(ConnectorSecretPatch),
  callbackPort: Type.Optional(Type.Number()),
  callbackUrl: Type.Optional(Type.String()),
  scope: Type.Optional(Type.String()),
  clientName: Type.Optional(Type.String()),
  clientRegistration: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("dcr"), Type.Literal("cimd")])),
  authServerMetadataUrl: Type.Optional(Type.String()),
}, { $id: "ConnectorOAuthInput" });
export type ConnectorOAuthInput = Static<typeof ConnectorOAuthInput>;

export const ConnectorInput = Type.Object({
  id: Type.Optional(Type.String()),
  name: Type.String(),
  description: Type.Optional(Type.String()),
  icon: Type.Optional(Type.String()),
  transport: ConnectorTransport,
  url: Type.Optional(Type.String()),
  headers: Type.Optional(Type.Record(Type.String(), Type.String())),
  secretHeaders: Type.Optional(Type.Record(Type.String(), ConnectorSecretPatch)),
  oauth: Type.Optional(Type.Union([ConnectorOAuthInput, Type.Null()])),
  command: Type.Optional(Type.String()),
  args: Type.Optional(Type.Array(Type.String())),
  cwd: Type.Optional(Type.String()),
  env: Type.Optional(Type.Record(Type.String(), Type.String())),
  secretEnv: Type.Optional(Type.Record(Type.String(), ConnectorSecretPatch)),
  defaultEnabled: Type.Optional(Type.Boolean()),
  exposure: Type.Optional(ConnectorExposure),
  toolExposure: Type.Optional(Type.Record(Type.String(), ConnectorToolExposure)),
  timeout: Type.Optional(Type.Number()),
}, { $id: "ConnectorInput" });
export type ConnectorInput = Static<typeof ConnectorInput>;

export const ConnectorPatch = Type.Partial(ConnectorInput, { $id: "ConnectorPatch" });
export type ConnectorPatch = Static<typeof ConnectorPatch>;

export const ConnectorResponse = Type.Object({
  connector: ConnectorView,
}, { $id: "ConnectorResponse" });
export type ConnectorResponse = Static<typeof ConnectorResponse>;

export const ConnectorOAuthRedirectRequest = Type.Object({
  redirectUrl: Type.String(),
}, { $id: "ConnectorOAuthRedirectRequest" });
export type ConnectorOAuthRedirectRequest = Static<typeof ConnectorOAuthRedirectRequest>;

export const ConnectorOk = Type.Object({
  ok: Type.Literal(true),
}, { $id: "ConnectorOk" });
export type ConnectorOk = Static<typeof ConnectorOk>;

export const ConnectorError = Type.Object({
  error: Type.String(),
}, { $id: "ConnectorError" });
export type ConnectorError = Static<typeof ConnectorError>;

export const routeSchemas = [
  { method: "GET", path: "/__hui/connectors", response: ConnectorsSnapshot },
  { method: "POST", path: "/__hui/connectors", request: ConnectorInput, response: ConnectorResponse },
  { method: "PATCH", path: "/__hui/connectors/:id", request: ConnectorPatch, response: ConnectorResponse },
  { method: "DELETE", path: "/__hui/connectors/:id", response: ConnectorOk },
  { method: "POST", path: "/__hui/connectors/:id/probe", response: ConnectorResponse },
  { method: "POST", path: "/__hui/connectors/:id/oauth/start", response: ConnectorLogin },
  { method: "POST", path: "/__hui/connectors/oauth/:loginId/redirect", request: ConnectorOAuthRedirectRequest, response: ConnectorLogin },
  { method: "POST", path: "/__hui/connectors/oauth/:loginId/cancel", response: ConnectorOk },
  { method: "DELETE", path: "/__hui/connectors/:id/oauth", response: ConnectorResponse },
];
