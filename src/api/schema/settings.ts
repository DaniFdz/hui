/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */

export type AutonomousDefault = ("off") | ("autonomous");

export type BrowserSettings = { "enabled": boolean; "headless": boolean; "executablePath": string; "mirrorState": boolean; "allowedOrigins": Array<string>; };

export type DictationSettings = { "provider": string; "model": string; "language": string; "command": string; };

export type FactorySettings = { "nodeRoutes": Record<string, string>; };

export type NtfyLink = ("web") | ("phone") | ("desktop");

export type NtfySettings = { "server": string; "topic": string; "link": NtfyLink; };

export type PushSettings = { "enabled": boolean; "subject": string; };

export type SessionDefaults = { "supervisorMode": SupervisorMode; "autonomousDefault": AutonomousDefault; };

export type Settings = { "chat": { "toolMarks": Record<string, string>; "toolIcons": Record<string, string>; }; "profileName": string; "profileHandle": string; "name": string; "branchPrefix": string; "browser": BrowserSettings; "codemode": { "enabled": boolean; }; "questions": { "timeoutMinutes": number; }; "sessions": SessionDefaults; "screen": { "enabled": boolean; }; "vscode": VscodeSettings; "power": { "keepAwake": boolean; }; "notifications": { "tool": boolean; "runFinished": boolean; "runFailed": boolean; "needsInput": boolean; "popover": boolean; "ntfy": NtfySettings; "push": PushSettings; }; "models": { "primary": string; "fallback": string; "fallbacks": Array<string>; "utility": string; "thinking": ("") | (("off") | ("minimal") | ("low") | ("medium") | ("high") | ("xhigh") | ("max")); "retryAttempts": number; "routes": Array<{ "name": string; "description": string; "model": string; "thinking"?: ("off") | ("minimal") | ("low") | ("medium") | ("high") | ("xhigh") | ("max"); }>; }; "calls": { "voice": ("cove") | ("arbor") | ("breeze") | ("ember") | ("juniper") | ("maple") | ("sol") | ("spruce") | ("vale"); }; "dictation": DictationSettings; "voice": VoiceSettings; "disabledSkills": Array<{ "name": string; "path": string; }>; "disabledPlugins": Array<{ "id": string; "name": string; "kind": ("package") | ("extension"); }>; "labs": { "denseObservability": boolean; "detailedDebug": boolean; "factory": boolean; }; "factory": FactorySettings; };

export type SettingsError = { "error": string; };

export type SettingsRequest = unknown;

export type SupervisorMode = ("auto") | ("rules-only");

export type VoiceSettings = { "voice": string; "language": string; "speed": number; "pause": number; };

export type VscodeProviderPreference = ("auto") | ("configured") | ("desktop") | ("managed") | ("path");

export type VscodeSettings = { "enabled": boolean; "executable": string; "provider": VscodeProviderPreference; "licenseAcceptedAt": string; };
