/**
 * Settings → Factory in Node: the dormant page a closed preview draws, the pools with their one editor per pool, the
 * pipelines and their source, each node's route picker, and each group's Factory defaults — all through the Settings
 * layout vocabulary, so the page writes no `.settings-*` class and draws no native select or tooltip.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import type { SessionGroup } from "../api/schema/sessions.ts";
import type { Settings } from "../lib/settings/settings.ts";
import { DEFAULT_SETTINGS } from "../lib/settings/settings.ts";
import { pipelineNodes, poolDrafts, poolsFromDrafts, renderFactorySettingsPage, type FactorySettingsProps } from "./settings-factory.ts";

/** The markup a Lit template draws, without a DOM. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (typeof value === "symbol" || value === null || value === undefined || value === false) return "";
  if (typeof value !== "object") return String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  return template.values ? markup(template.values) : "";
}

const group = (label: string, overrides: Partial<SessionGroup> = {}): SessionGroup => ({
  label,
  cwd: `/work/${label}`,
  sessions: [],
  ...overrides,
});

function props(overrides: Partial<FactorySettingsProps> = {}): FactorySettingsProps {
  return {
    enabled: true,
    pools: [
      { name: "default", workers: ["local", "box"], strategy: "least-loaded", maxLanesPerWorker: 3 },
      { name: "heavy", workers: ["box"], strategy: "prefer:box", maxLanesPerWorker: 1, fallback: "default" },
    ],
    poolsError: "",
    poolsSaving: false,
    poolsNotice: "",
    pipelines: [
      { name: "default-sdlc", description: "The shipped pipeline", workerPool: "default", worktree: true, source: "builtin", stages: [
        { id: "plan", skill: "factory-plan", maxRetries: 0 },
        { id: "implement", skill: "factory-implement", maxRetries: 0 },
        { id: "verify", skill: "factory-verify", maxRetries: 3, loopTo: "implement" },
      ] },
    ],
    pipelinesError: "",
    selection: undefined,
    selectionError: "",
    settings: DEFAULT_SETTINGS as Settings,
    groups: [group("factory", { cwd: "/repo", factory: { pipeline: "default-sdlc", pool: "default", worktree: true } })],
    groupPending: false,
    groupError: "",
    groupNotice: "",
    onSavePools: () => undefined,
    onRefreshPools: () => undefined,
    onRefreshPipelines: () => undefined,
    onCheckSelection: () => undefined,
    onChangeNodeRoute: () => undefined,
    onSaveGroupFactory: () => undefined,
    ...overrides,
  };
}

const draw = (overrides: Partial<FactorySettingsProps> = {}): string =>
  markup(renderFactorySettingsPage(props(overrides))).replace(/\s+/gu, " ").replaceAll('"', "");

test("a closed preview draws the Labs switch and no pool, pipeline or group control", () => {
  const html = draw({ enabled: false });
  assert.match(html, /The Software Factory is a preview behind one Labs key\./u);
  assert.match(html, /href=\/labs>Open Labs/u);
  for (const absent of ["data-factory-pool", "data-factory-pipeline", "data-factory-pool-draft", "Pool 1 name", "factory-settings__pool-draft"]) {
    assert.doesNotMatch(html, new RegExp(absent, "u"), `${absent} is not drawn while the preview is off`);
  }
});

test("the page draws its introduction and sections through the Settings anatomy", () => {
  const html = draw();
  assert.match(html, /class=settings-page__intro>Worker pools, pipelines and the defaults a lane starts from\./u);
  assert.match(html, /data-settings-section=pools/u);
  assert.match(html, /data-settings-section=pipelines/u);
  assert.match(html, /data-settings-section=nodes/u);
  assert.match(html, /data-settings-section=groups/u);
  assert.match(html, /<h2 class=settings-section__heading>Worker pools<\/h2>/u);
});

test("each pool is a row with its workers, strategy, cap and fallback, and one Check selection action", () => {
  const html = draw();
  assert.match(html, /settings-row__title>default<\/span><span class=settings-row__desc>local, box · least-loaded · at most 3 lanes per worker/u);
  assert.match(html, /settings-row__title>heavy<\/span><span class=settings-row__desc>box · prefer:box · at most 1 lanes per worker · falls back to default/u);
  assert.equal(html.split("Check selection").length - 1, 2, "one selector check per pool");
  assert.match(html, /data-factory-pool-draft data-index=0/u);
  assert.match(html, /data-factory-pool-draft data-index=2/u, "a blank pool card is offered last");
  assert.match(html, /Save pools/u);
});

test("drafts round-trip through the gateway's shape: workers split, a blank cap dropped and a blank pool ignored", () => {
  assert.deepEqual(poolDrafts([{ name: "default", workers: ["local", "box"], strategy: "least-loaded" }]), [
    { name: "default", workers: "local, box", strategy: "least-loaded", maxLanesPerWorker: "", fallback: "" },
  ]);
  assert.deepEqual(poolsFromDrafts([
    { name: "default", workers: "local, box", strategy: "least-loaded", maxLanesPerWorker: "3", fallback: "" },
    { name: "  ", workers: "local", strategy: "", maxLanesPerWorker: "", fallback: "default" },
  ]), [
    { name: "default", workers: ["local", "box"], strategy: "least-loaded", maxLanesPerWorker: 3 },
  ]);
});

test("the pipelines name the file each came from and the stages in order", () => {
  const html = draw();
  assert.match(html, /default-sdlc/u);
  assert.match(html, /Plan → Impl → Verify/u, "the stages are named in order");
  assert.match(html, /The shipped pipeline/u, "its description comes with it");
  assert.match(html, /builtin/u, "the source is named");
});

test("each node gets a route picker that offers the pipeline route and the configured routes", () => {
  const settings: Settings = { ...DEFAULT_SETTINGS, models: { ...DEFAULT_SETTINGS.models, routes: [{ name: "fast", description: "", model: "p/m" }] }, factory: { nodeRoutes: { verify: "fast" } } };
  const html = draw({ settings });
  assert.equal(pipelineNodes(props().pipelines).join(","), "plan,implement,verify");
  assert.match(html, /Plan<\/span>/u);
  assert.match(html, /Verify<\/span>/u);
  assert.match(html, /hui-select-picker/u, "a route is HUI's picker");
  assert.doesNotMatch(html, /<select/u);
  assert.match(html, /data-settings-section=nodes/u);
});

test("a group's Factory defaults are its repository, pipeline, pool and worktree switch, each saved through one action", () => {
  const html = draw();
  assert.match(html, /settings-row__title>Repository<\/span>/u);
  assert.match(html, /settings-row__title>Pipeline<\/span>/u);
  assert.match(html, /settings-row__title>Worker pool<\/span>/u);
  assert.match(html, /settings-row__title>Own worktree<\/span>/u);
  assert.match(html, /hui-switch class=settings-toggle/u, "a boolean is the shared switch");
  assert.match(html, /Save this group/u);
  assert.match(html, /\/repo/u);
});

test("a pool failure keeps the gateway's sentence and a save reports its own outcome", () => {
  const failed = draw({ poolsError: "workers.yaml names an unknown fallback" });
  assert.match(failed, /data-settings-state=error[\s\S]{0,200}?workers\.yaml names an unknown fallback/u);
  assert.match(failed, /Try again/u);
  const saved = draw({ poolsNotice: "Worker pools saved." });
  assert.match(saved, /Worker pools saved\./u);
});

test("the page writes no settings layout class, no native select and no native tooltip", () => {
  const source = readFileSync(new URL("./settings-factory.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /class=(["'`])[^"'`]*settings-(?:section|group|row|status|page__intro|page__note|input)/u);
  assert.doesNotMatch(source, /<select|<wa-select|<wa-option/u);
  assert.doesNotMatch(source, /(?<![\w-])title=/u);
  assert.match(source, /from "\.\/settings-layout\.ts"/u);
});
