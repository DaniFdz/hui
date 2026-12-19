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
import { pipelineNodes, pipelineReadErrorLabel, poolDrafts, poolsFromDrafts, renderFactorySettingsPage, type FactorySettingsProps } from "./settings-factory.ts";
import type { PickerParams } from "./settings-picker.ts";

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
    pipelineErrors: {},
    selection: undefined,
    selectionError: "",
    settings: DEFAULT_SETTINGS as Settings,
    groups: [group("factory", { cwd: "/repo", factory: { pipeline: "default-sdlc", pool: "default", worktree: true } })],
    groupPending: false,
    groupError: "",
    groupNotice: "",
    groupPipelines: {},
    onSavePools: () => undefined,
    onRefreshPools: () => undefined,
    onRefreshPipelines: () => undefined,
    onCheckSelection: () => undefined,
    onChangeNodeRoute: () => undefined,
    onSaveGroupFactory: () => undefined,
    ...overrides,
  };
}

const plain = (value: unknown): string => markup(value).replace(/\s+/gu, " ").replaceAll('"', "");
const draw = (overrides: Partial<FactorySettingsProps> = {}): string => plain(renderFactorySettingsPage(props(overrides)));

/** Every value the page spread onto an element under one attribute name, in render order. */
function spreadValues(value: unknown, name: string, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) spreadValues(item, name, found);
    return found;
  }
  if (!value || typeof value !== "object") return found;
  if ("_$litDirective$" in value && "values" in value) {
    const args = (value as { values: readonly unknown[] }).values;
    const attributes = args[0];
    if (attributes && typeof attributes === "object" && name in attributes) {
      found.push(String((attributes as Record<string, unknown>)[name]));
    }
    for (const arg of args) spreadValues(arg, name, found);
    return found;
  }
  const template = value as { values?: readonly unknown[] };
  if (template.values) for (const item of template.values) spreadValues(item, name, found);
  return found;
}

/** Every choice a render drew, so a test reads the options one offers. */
function pickers(value: unknown, found: PickerParams[] = []): PickerParams[] {
  if (Array.isArray(value)) {
    for (const item of value) pickers(item, found);
    return found;
  }
  if (!value || typeof value !== "object") return found;
  const candidate = value as Partial<PickerParams>;
  if (typeof candidate.label === "string" && Array.isArray(candidate.options) && "value" in candidate) {
    found.push(candidate as PickerParams);
  }
  const template = value as { values?: readonly unknown[] };
  if (template.values) for (const item of template.values) pickers(item, found);
  return found;
}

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

test("a refused repository read draws its error naming the repository and its groups beside every pipeline that resolved", () => {
  const sentence = '/tmp/x/bad-repo/.hui/factory.yaml: unknown key "typo_key" in stages[0]';
  const page = renderFactorySettingsPage(props({
    pipelines: [
      { name: "default-sdlc", description: "The shipped pipeline", workerPool: "default", worktree: true, source: "builtin", stages: [] },
      { name: "other-flow", worktree: true, source: "repo", stages: [] },
    ],
    groups: [
      group("BadRepo", { cwd: "/tmp/x/bad-repo" }),
      group("Other", { cwd: "/tmp/x/other-repo" }),
    ],
    pipelineErrors: { "/tmp/x/bad-repo": sentence },
  }));
  const html = plain(page);
  const said = pipelineReadErrorLabel(["BadRepo"], sentence).replaceAll('"', "");
  assert.deepEqual(spreadValues(page, "data-factory-pipeline-error"), ["/tmp/x/bad-repo"],
    "one error state per refused repository, keyed by the repository it read");
  assert.ok(html.includes(said),
    "the refusal names the groups that name that repository and the gateway's sentence verbatim");
  assert.deepEqual(spreadValues(page, "data-factory-pipeline"), ["default-sdlc", "other-flow"],
    "the built-in pipeline and another repository's pipeline are both still listed beside the refusal");
  assert.doesNotMatch(html, /No pipeline resolves yet/u, "a refusal never passes for an empty success");
  assert.deepEqual(spreadValues(page, "data-factory-group-pipeline-error"), ["BadRepo"],
    "the group whose repository refused says so under its own Pipeline row, and no other group does");
  assert.ok(html.includes(`Pipeline read refused: ${sentence.replaceAll('"', "")}`), "with the gateway's own sentence");
  assert.equal(pipelineReadErrorLabel(["Alpha", "Beta"], sentence), `Alpha, Beta · ${sentence}`,
    "several groups naming one repository are named together");
  assert.equal(pipelineReadErrorLabel([], sentence), sentence, "a repository no group names is its sentence alone");
});

test("an empty pipeline list a refused repository explains is never drawn as an empty success", () => {
  const sentence = '/tmp/x/bad-repo/.hui/factory.yaml: unknown key "typo_key" in stages[0]';
  const page = renderFactorySettingsPage(props({
    pipelines: [],
    groups: [group("BadRepo", { cwd: "/tmp/x/bad-repo" })],
    pipelineErrors: { "/tmp/x/bad-repo": sentence },
  }));
  const html = plain(page);
  assert.deepEqual(spreadValues(page, "data-factory-pipeline-error"), ["/tmp/x/bad-repo"],
    "the single refusal draws its error state even with no pipeline behind it");
  assert.ok(html.includes(pipelineReadErrorLabel(["BadRepo"], sentence).replaceAll('"', "")),
    "naming the repository's group and the gateway's sentence verbatim");
  assert.doesNotMatch(html, /No pipeline resolves yet/u,
    "a list the refusal explains is never drawn as an empty success");
});

test("a refused global read replaces the pipeline list, never an empty success", () => {
  const html = draw({ pipelinesError: '/repo/.hui/factory.yaml: unknown key "typo_key" in stages[1]' });
  assert.match(html,
    /data-settings-state=error[\s\S]{0,200}?\/repo\/\.hui\/factory\.yaml: unknown key typo_key in stages\[1\]/u,
    "the gateway's sentence and the file it names reach the page");
  assert.doesNotMatch(html, /data-factory-pipeline/u, "a refused global read draws no pipeline list at all");
  assert.doesNotMatch(html, /No pipeline resolves yet/u, "and never passes for an empty success");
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

test("a group's pipeline picker offers only the pipelines that group's layers resolve", () => {
  const pipelines = [
    { name: "default-sdlc", worktree: true, stages: [], source: "builtin" as const },
    { name: "sandbox-audit", worktree: true, stages: [], source: "repo" as const },
  ];
  const page = renderFactorySettingsPage(props({
    pipelines,
    groups: [
      group("alpha", { cwd: "/repo-a", factory: { pipeline: "sandbox-audit" } }),
      group("beta", { cwd: "/repo-b", factory: { pipeline: "default-sdlc" } }),
      group("gamma", { cwd: "/repo-c", factory: { pipeline: "sandbox-audit" } }),
    ],
    groupPipelines: { alpha: ["default-sdlc", "sandbox-audit"], beta: ["default-sdlc"], gamma: ["default-sdlc"] },
  }));
  const choices = pickers(page);
  assert.deepEqual(choices.find((picker) => picker.label === "alpha pipeline")?.options.map((option) => option.value),
    ["", "default-sdlc", "sandbox-audit"], "a group is offered its own repository's pipeline");
  assert.deepEqual(choices.find((picker) => picker.label === "beta pipeline")?.options.map((option) => option.value),
    ["", "default-sdlc"], "another repository's pipeline is never offered to a group that cannot resolve it");
  assert.deepEqual(choices.find((picker) => picker.label === "gamma pipeline")?.options.map((option) => option.value),
    ["", "default-sdlc", "sandbox-audit"], "a binding already saved stays drawn even while its repository does not resolve it");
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
