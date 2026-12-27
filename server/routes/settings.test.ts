import assert from "node:assert/strict";
import { expectTypeOf, test } from "vitest";
import { BrowserSettings, Settings, SettingsError, VscodeSettings, type VscodeProviderPreference } from "../api/settings.ts";
import { DEFAULT_SETTINGS, normalizeSettings } from "../hui-settings.ts";
import { expectSchema } from "../test-support/api-schema.ts";
import { createSettingsRoutes } from "./settings.ts";
import type { RouteRequest } from "../http/route.ts";

type OriginalVscodeProviderPreference = "auto" | "configured" | "desktop" | "managed" | "path";
type GptLiveVoice = "cove" | "arbor" | "breeze" | "ember" | "juniper" | "maple" | "sol" | "spruce" | "vale";

type OriginalSettings = {
  // Appearance (theme, colour mode, accent, typefaces, text size and chat preferences) is not in this payload: it
  // belongs to the device that shows it. A tool's marks stay, because their files live on the gateway.
  chat: {
    toolMarks: Record<string, string>;

    toolIcons: Record<string, string>;
  };
  profileName: string;
  profileHandle: string;

  name: string;

  branchPrefix: string;

  browser: OriginalBrowserSettings;

  codemode: { enabled: boolean };
  screen: { enabled: boolean };
  questions: { timeoutMinutes: number };

  sessions: { supervisorMode: "auto" | "rules-only"; autonomousDefault: "off" | "autonomous" };

  vscode: OriginalVscodeSettings;

  power: {

    keepAwake: boolean;
  };

  notifications: { tool: boolean; runFinished: boolean; runFailed: boolean; needsInput: boolean; popover: boolean; ntfy: OriginalNtfySettings; push: OriginalPushSettings };

  models: {
    primary: string;
    fallback: string;
    fallbacks: readonly string[];
    utility: string;
    thinking: "" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
    retryAttempts: number;
    routes: readonly {
      name: string;
      description: string;
      model: string;
      thinking?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | undefined;
    }[];
  };

  calls: { voice: GptLiveVoice };
  voice: { voice: string; language: string; speed: number; pause: number };

  dictation: { provider: string; model: string; language: string; command: string };

  disabledSkills: readonly { name: string; path: string }[];

  disabledPlugins: readonly { id: string; name: string; kind: "package" | "extension" }[];
  labs: {
    denseObservability: boolean;
    detailedDebug: boolean;
    factory: boolean;
  };
  factory: { nodeRoutes: Record<string, string> };
};

type OriginalBrowserSettings = {
  allowedOrigins: string[];

  enabled: boolean;

  headless: boolean;

  executablePath: string;
  mirrorState: boolean;
};

type OriginalVscodeSettings = {

  enabled: boolean;

  executable: string;
  provider: OriginalVscodeProviderPreference;

  licenseAcceptedAt: string;
};

type OriginalNtfySettings = { server: string; topic: string; link: "web" | "phone" | "desktop" };

type OriginalPushSettings = { enabled: boolean; subject: string };


expectTypeOf<VscodeProviderPreference>().toEqualTypeOf<OriginalVscodeProviderPreference>();
expectTypeOf<Settings>().toEqualTypeOf<OriginalSettings>();
expectTypeOf<BrowserSettings>().toEqualTypeOf<OriginalBrowserSettings>();
expectTypeOf<VscodeSettings>().toEqualTypeOf<OriginalVscodeSettings>();

test("settings routes describe normalized saved settings without validating the raw input", async () => {
  const writes: unknown[] = [];
  const routes = createSettingsRoutes({ writeSettings: async (raw) => {
    writes.push(raw);
    return normalizeSettings(raw);
  } });
  const request: RouteRequest = {
    method: "PUT", path: "/__hui/settings", query: new URLSearchParams(), headers: {}, signal: new AbortController().signal,
    json: async () => ({ browser: { headless: false }, disabledPlugins: [{ id: "a".repeat(24), name: "plugin", kind: "extension" }] }),
    bytes: async () => Buffer.alloc(0),
    stream: () => (async function* () {})(),
  };
  const saved = await routes.handle(request);
  assert.equal(saved?.status, 200);
  expectSchema(Settings, saved?.body);
  assert.deepEqual(saved?.body, normalizeSettings(writes[0]));
  assert.equal(writes.length, 1);
  expectSchema(Settings, DEFAULT_SETTINGS);
  const malformed = await routes.handle({ ...request, json: async () => null });
  assert.deepEqual(malformed?.body, DEFAULT_SETTINGS);
  const refused = await routes.handle({ ...request, method: "DELETE" });
  assert.equal(refused?.status, 405);
  expectSchema(SettingsError, refused?.body);
  assert.equal(await routes.handle({ ...request, path: "/elsewhere" }), undefined);
});
