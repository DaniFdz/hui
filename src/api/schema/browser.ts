/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */

export type BrowserControl = { "action": ("start") | ("stop"); };

export type BrowserCookieImport = { "path": string; };

export type BrowserCookieImportReport = { "imported": number; "expired": number; "domains": Array<string>; "applied": ("now") | ("next-start"); "message": string; };

export type BrowserError = { "error": string; };

export type BrowserExecutableView = { "path": string; "name": string; "source": ("configured") | ("detected"); };

export type BrowserFrameAck = { "f": number; };

export type BrowserHandoff = { "tabId": string; "message": string; "since": string; "inputDeadline"?: string; "by": ("agent") | ("operator"); };

export type BrowserPreview = { "image": string; };

export type BrowserSecretInput = { "name": string; "origin": string; "value": string; };

export type BrowserSecretRemoval = { "name": string; };

export type BrowserSecretView = { "name": string; "origin": string; "createdAt": string; };

export type BrowserSecrets = { "secrets": Array<BrowserSecretView>; };

export type BrowserState = ("stopped") | ("starting") | ("running") | ("stopping");

export type BrowserStatus = { "enabled": boolean; "headless": boolean; "executablePath": string; "executable": (BrowserExecutableView) | (null); "executableError": string; "state": BrowserState; "mode"?: ("headless") | ("windowed"); "version"?: string; "startedAt"?: string; "profileDir": string; "lastError": string; "tabs": Array<BrowserTabView>; };

export type BrowserStreamControl = (BrowserViewControl) | (BrowserFrameAck);

export type BrowserTabView = { "id": string; "ownerSessionId": string; "ownerTitle": string; "title": string; "url": string; };

export type BrowserViewAction = { "tabId": string; "kind"?: string; "text": string; "point"?: { "x": number; "y": number; }; "at": string; };

export type BrowserViewClipboard = { "type": "clipboard"; "text": string; };

export type BrowserViewConnection = { "url": string; "protoMin": number; "protoMax": number; };

export type BrowserViewControl = ({ "action": "select"; "tabId": (string) | (null); }) | ({ "action": "takeover"; "tabId": string; }) | ({ "action": "copy"; "tabId": string; "since": string; "by": ("agent") | ("operator"); "seq"?: number; }) | ({ "action": "insert"; "tabId": string; "since": string; "by": ("agent") | ("operator"); "seq"?: number; "text": string; }) | ({ "action": "pointer"; "tabId": string; "since": string; "by": ("agent") | ("operator"); "seq"?: number; "kind": ("move") | ("down") | ("up"); "x": number; "y": number; "button": ("left") | ("right"); "clickCount"?: number; }) | ({ "action": "wheel"; "tabId": string; "since": string; "by": ("agent") | ("operator"); "seq"?: number; "x": number; "y": number; "deltaX": number; "deltaY": number; }) | ({ "action": "key"; "tabId": string; "since": string; "by": ("agent") | ("operator"); "seq"?: number; "key": string; }) | ({ "action": "continue"; "tabId": string; "since": string; "by": ("agent") | ("operator"); "seq"?: number; });

export type BrowserViewMessage = ({ "type": "state"; "running": boolean; "mode"?: ("headless") | ("windowed"); "tabs": Array<BrowserViewTab>; "current": (string) | (null); "watching": (string) | (null); "following": boolean; "handoff": (BrowserHandoff) | (null); }) | ({ "type": "action"; "tabId": string; "kind"?: string; "text": string; "point"?: { "x": number; "y": number; }; "at": string; }) | (BrowserViewClipboard) | ({ "type": "input"; "seq": number; "accepted": boolean; "reason"?: string; });

export type BrowserViewState = { "running": boolean; "mode"?: ("headless") | ("windowed"); "tabs": Array<BrowserViewTab>; "current": (string) | (null); "watching": (string) | (null); "following": boolean; "handoff": (BrowserHandoff) | (null); };

export type BrowserViewTab = { "id": string; "title": string; "url": string; "quarantined"?: boolean; "inputOutcome"?: { "cancelled": number; "dropped": number; "uncertain": boolean; "releaseUnconfirmed": boolean; }; };
