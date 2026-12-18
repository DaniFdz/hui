/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */

export type ConnectorError = { "error": string; };

export type ConnectorExposure = ("codemode") | ("deferred") | ("direct");

export type ConnectorInput = { "id"?: string; "name": string; "description"?: string; "icon"?: string; "transport": ConnectorTransport; "url"?: string; "headers"?: Record<string, string>; "secretHeaders"?: Record<string, ConnectorSecretPatch>; "oauth"?: (ConnectorOAuthInput) | (null); "command"?: string; "args"?: Array<string>; "cwd"?: string; "env"?: Record<string, string>; "secretEnv"?: Record<string, ConnectorSecretPatch>; "defaultEnabled"?: boolean; "exposure"?: ConnectorExposure; "toolExposure"?: Record<string, ConnectorToolExposure>; "timeout"?: number; };

export type ConnectorLogin = { "id": string; "connectorId": string; "phase": ConnectorLoginPhase; "message": string; "url"?: string; "redirectUrl"?: string; "userCode"?: string; };

export type ConnectorLoginPhase = ("pending") | ("complete") | ("failed") | ("cancelled");

export type ConnectorOAuthInput = { "clientId"?: string; "clientSecret"?: ConnectorSecretPatch; "callbackPort"?: number; "callbackUrl"?: string; "scope"?: string; "clientName"?: string; "clientRegistration"?: ("auto") | ("dcr") | ("cimd"); "authServerMetadataUrl"?: string; };

export type ConnectorOAuthRedirectRequest = { "redirectUrl": string; };

export type ConnectorOAuthView = { "clientId"?: string; "hasClientSecret": boolean; "callbackPort"?: number; "callbackUrl"?: string; "scope"?: string; "clientName"?: string; "clientRegistration"?: ("auto") | ("dcr") | ("cimd"); "authServerMetadataUrl"?: string; };

export type ConnectorOk = { "ok": true; };

export type ConnectorPatch = { "id"?: string; "name"?: string; "description"?: string; "icon"?: string; "transport"?: ConnectorTransport; "url"?: string; "headers"?: Record<string, string>; "secretHeaders"?: Record<string, ConnectorSecretPatch>; "oauth"?: (ConnectorOAuthInput) | (null); "command"?: string; "args"?: Array<string>; "cwd"?: string; "env"?: Record<string, string>; "secretEnv"?: Record<string, ConnectorSecretPatch>; "defaultEnabled"?: boolean; "exposure"?: ConnectorExposure; "toolExposure"?: Record<string, ConnectorToolExposure>; "timeout"?: number; };

export type ConnectorResponse = { "connector": ConnectorView; };

export type ConnectorSecretPatch = ({ "value": string; }) | ({ "keep": true; });

export type ConnectorState = ("idle") | ("connecting") | ("connected") | ("needs-auth") | ("failed") | ("disconnected");

export type ConnectorToolExposure = ("codemode") | ("deferred") | ("direct") | ("hidden");

export type ConnectorToolView = { "name": string; "fullName": string; "title"?: string; "description"?: string; "exposure": ConnectorToolExposure; "readOnly"?: boolean; "destructive"?: boolean; };

export type ConnectorTransport = ("http") | ("stdio");

export type ConnectorView = { "id": string; "name": string; "description"?: string; "icon"?: string; "transport": ConnectorTransport; "url"?: string; "headers"?: Record<string, string>; "secretHeaders": Array<string>; "oauth"?: ConnectorOAuthView; "command"?: string; "args"?: Array<string>; "cwd"?: string; "env"?: Record<string, string>; "secretEnv": Array<string>; "defaultEnabled": boolean; "exposure": ConnectorExposure; "toolExposure": Record<string, ConnectorToolExposure>; "timeout": number; "state": ConnectorState; "authenticated": boolean; "error"?: string; "instructions"?: string; "hasResources": boolean; "tools": Array<ConnectorToolView>; "lastConnectedAt"?: string; "createdAt": string; "updatedAt": string; };

export type ConnectorsSnapshot = { "connectors": Array<ConnectorView>; "login"?: ConnectorLogin; };
