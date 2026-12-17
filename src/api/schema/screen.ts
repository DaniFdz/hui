/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */

export type ScreenBackend = ("screencapture") | ("grim") | ("x11grab") | ("gdigrab");

export type ScreenControl = { "action": ("start") | ("stop"); };

export type ScreenDisplay = { "width": number; "height": number; };

export type ScreenError = { "error": string; };

export type ScreenPermission = ("granted") | ("denied") | ("unknown");

export type ScreenStatus = { "available": boolean; "backend"?: ScreenBackend; "permission": ScreenPermission; "reason"?: string; "display"?: ScreenDisplay; "maxWidth": number; "intervalMs": number; };

export type ScreenViewConnection = { "url": string; };

export type ScreenViewState = { "type": "state"; "capturing": boolean; "backend"?: ScreenBackend; "permission": ScreenPermission; "reason"?: string; "display"?: ScreenDisplay; "maxWidth": number; "intervalMs": number; "viewers": number; };
