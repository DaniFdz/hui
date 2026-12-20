/**
 * Settings → Factory: the worker pools `workers.yaml` holds, read and written through the Factory's own routes; the
 * pipelines the factory resolves, with the file each came from and the sentence any refused repository read answered
 * beside them; each pipeline node's route override; and each session group's Factory defaults (its repository, default
 * pipeline, worker pool and worktree choice).
 *
 * The page is drawn through `views/settings-layout.ts` only — a choice is `hui-select-picker`, a boolean the shared
 * switch, a detail HUI's tooltip, and no `.settings-*` layout class is written here — which
 * `scripts/settings-patterns.test.mjs` enforces. Every read and write crosses a prop callback the app answers with the
 * Factory controller; nothing here fetches. While `labs.factory` is off the page is dormant: it offers the Labs switch
 * and draws no pool, pipeline or group control, so a closed preview makes no Factory request.
 */
import { html, nothing, type TemplateResult } from "lit";
import type { FactoryPipelineInfo, FactoryWorkerPool, FactoryWorkerSelection } from "../api/schema/factory.ts";
import type { SessionGroup, SessionGroupFactoryDefaults } from "../api/schema/sessions.ts";
import type { Settings } from "../lib/settings/settings.ts";
import { laneStageLabel } from "../lib/factory/control-room.ts";
import { repositoryOfGroup } from "../lib/factory/pipeline-query.ts";
import {
  renderSettingsAction,
  renderSettingsChoice,
  renderSettingsForm,
  renderSettingsInput,
  renderSettingsIntro,
  renderSettingsMuted,
  renderSettingsRow,
  renderSettingsSection,
  renderSettingsState,
  renderSettingsStatus,
  renderSettingsSwitch,
  renderSettingsValue,
} from "./settings-layout.ts";

/** One editable pool row: its fields as text, validated by the gateway on save. */
export type FactoryPoolDraft = {
  name: string;
  workers: string;
  strategy: string;
  maxLanesPerWorker: string;
  fallback: string;
};

/** What the page draws and the actions it reports. */
export type FactorySettingsProps = {
  /** Settings → Labs holds `labs.factory` on. Off draws the dormant page only. */
  enabled: boolean;
  /** The gateway's pools, read through `GET /__hui/factory/worker-pools`; empty until one answered. */
  pools: readonly FactoryWorkerPool[];
  poolsError: string;
  poolsSaving: boolean;
  poolsNotice: string;
  /** The pipelines the factory resolves, lowest precedence first. */
  pipelines: readonly FactoryPipelineInfo[];
  /** The global read's refusal: with no global layers there is no list to keep, so it stands in for the list. */
  pipelinesError: string;
  /** The sentence each refused repository read answered, keyed by the repository it named (`""` is the global
   * layers, whose refusal `pipelinesError` carries instead): drawn beside the pipelines that did resolve. */
  pipelineErrors: Readonly<Record<string, string>>;
  /** The worker the selector picked, and why. */
  selection: FactoryWorkerSelection | undefined;
  selectionError: string;
  /** Settings, for each node's route override. */
  settings: Settings;
  /** The session groups whose Factory defaults this page edits. */
  groups: readonly SessionGroup[];
  groupPending: boolean;
  groupError: string;
  groupNotice: string;
  onSavePools: (pools: readonly FactoryWorkerPool[]) => void;
  onRefreshPools: () => void;
  onRefreshPipelines: () => void;
  onCheckSelection: (request: { pool?: string; pipeline?: string; group?: string }) => void;
  onChangeNodeRoute: (node: string, route: string) => void;
  onSaveGroupFactory: (group: string, defaults: SessionGroupFactoryDefaults) => void;
  /** The pipeline names each group resolves: the global layers plus that group's own repository's document. A group
   * whose entry is absent — nothing read for it yet — may bind any pipeline the page lists. */
  groupPipelines: Readonly<Record<string, readonly string[]>>;
};

/** A pool's draft rows, from the gateway's pools: the text its form edits. */
/** A blank pool card the page always shows, so a first pool can be typed without another control. */
export const EMPTY_POOL_DRAFT: FactoryPoolDraft = { name: "", workers: "local", strategy: "least-loaded", maxLanesPerWorker: "3", fallback: "" };

/** A pool\'s draft rows, from the gateway\'s pools: the text its form edits. */
export function poolDrafts(pools: readonly FactoryWorkerPool[]): readonly FactoryPoolDraft[] {
  return pools.map((pool) => ({
    name: pool.name,
    workers: pool.workers.join(", "),
    strategy: pool.strategy,
    maxLanesPerWorker: pool.maxLanesPerWorker === undefined ? "" : String(pool.maxLanesPerWorker),
    fallback: pool.fallback ?? "",
  }));
}

/** The pools a submitted form asks the gateway to write: the text split where the gateway splits it. */
export function poolsFromDrafts(drafts: readonly FactoryPoolDraft[]): readonly FactoryWorkerPool[] {
  return drafts
    .map((draft) => {
      const name = draft.name.trim();
      const workers = draft.workers.split(/[,\s]+/u).map((worker) => worker.trim()).filter(Boolean);
      const strategy = draft.strategy.trim() || "least-loaded";
      const cap = Number.parseInt(draft.maxLanesPerWorker.trim(), 10);
      const fallback = draft.fallback.trim();
      return {
        name,
        workers,
        strategy,
        ...(Number.isInteger(cap) ? { maxLanesPerWorker: cap } : {}),
        ...(fallback ? { fallback } : {}),
      };
    })
    .filter((pool) => pool.name !== "");
}

/** Every node any pipeline declares, in the order the pipelines list them, each once. */
export function pipelineNodes(pipelines: readonly FactoryPipelineInfo[]): readonly string[] {
  const seen = new Set<string>();
  const nodes: string[] = [];
  for (const pipeline of pipelines) {
    for (const stage of pipeline.stages) {
      if (seen.has(stage.id)) continue;
      seen.add(stage.id);
      nodes.push(stage.id);
    }
  }
  return nodes;
}

/** The route choices one node may be given: every configured route, plus inheriting the pipeline's own. */
function routeOptions(settings: Settings): { value: string; label: string }[] {
  return [
    { value: "", label: "Pipeline route" },
    ...settings.models.routes.map((route) => ({ value: route.name, label: route.name })),
  ];
}

/** The label one refused repository read draws: the groups that name it, then the gateway's sentence verbatim. */
export function pipelineReadErrorLabel(groups: readonly string[], error: string): string {
  return groups.length === 0 ? error : `${groups.join(", ")} · ${error}`;
}

/** One pool's edit row and the control that runs the selector against it. */
function renderPool(pool: FactoryWorkerPool, props: FactorySettingsProps): TemplateResult {
  const busy = props.poolsSaving || props.groupPending;
  return html`${renderSettingsRow({
    title: pool.name,
    description: html`${pool.workers.join(", ")} · ${pool.strategy}${pool.maxLanesPerWorker === undefined ? "" : ` · at most ${pool.maxLanesPerWorker} lanes per worker`}${pool.fallback ? ` · falls back to ${pool.fallback}` : ""}`,
    control: renderSettingsAction({
      label: "Check selection",
      size: "sm",
      disabled: busy,
      onClick: () => props.onCheckSelection({ pool: pool.name }),
    }),
    data: { "data-factory-pool": pool.name },
  })}`;
}

/** The page. */
export function renderFactorySettingsPage(props: FactorySettingsProps): TemplateResult {
  if (!props.enabled) {
    return html`${renderSettingsIntro("The Software Factory is a preview behind one Labs key. Turn it on to edit its worker pools and pipelines here.")}
      ${renderSettingsSection({
        heading: "Software Factory (Preview)",
        description: "Labs holds the preview opt-in. Nothing a lane stored is deleted while the key is off.",
        body: html`${renderSettingsRow({
          title: "Software Factory",
          description: "Show the Software Factory workspace, its Decision Inbox and its Settings.",
          control: html`<a class="btn" href="/labs">Open Labs</a>`,
        })}`,
      })}`;
  }
  const drafts = poolDrafts(props.pools);
  const poolsLoaded = props.pools.length > 0 || Boolean(props.poolsError);
  const nodes = pipelineNodes(props.pipelines);
  // One refusal per repository whose `.hui/factory.yaml` the gateway would not read; `""` is the global layers,
  // whose refusal `pipelinesError` draws in place of the list instead.
  const repositoryErrors = Object.entries(props.pipelineErrors).filter(([repository]) => repository !== "");
  const groupsNaming = (repository: string): readonly string[] =>
    props.groups.filter((group) => repositoryOfGroup(group) === repository).map((group) => group.label);
  return html`${renderSettingsIntro("Worker pools, pipelines and the defaults a lane starts from. The pools are written to workers.yaml on this gateway.")}
    ${renderSettingsSection({
      section: "pools",
      heading: "Worker pools",
      description: "Where a lane may run, how many lanes one worker holds, and what answers when none of them can take it.",
      actions: renderSettingsAction({ label: "Refresh", size: "sm", disabled: props.poolsSaving, onClick: () => props.onRefreshPools() }),
      body: !poolsLoaded
        ? renderSettingsState({ kind: "loading", content: "Reading the worker pools…" })
        : html`
          ${props.poolsError
            ? renderSettingsState({ kind: "error", content: props.poolsError, retry: { label: "Try again", onClick: () => props.onRefreshPools() } })
            : props.pools.map((pool) => renderPool(pool, props))}
          ${renderSettingsForm({
            onSubmit: (event: SubmitEvent) => {
              event.preventDefault();
              const rows = [...(event.currentTarget as HTMLFormElement).querySelectorAll<HTMLElement>("[data-factory-pool-draft]")];
              const edited = rows.map((row) => ({
                name: row.querySelector<HTMLInputElement>("input[name=poolName]")?.value ?? "",
                workers: row.querySelector<HTMLInputElement>("input[name=poolWorkers]")?.value ?? "",
                strategy: row.querySelector<HTMLInputElement>("input[name=poolStrategy]")?.value ?? "",
                maxLanesPerWorker: row.querySelector<HTMLInputElement>("input[name=poolCap]")?.value ?? "",
                fallback: row.querySelector<HTMLInputElement>("input[name=poolFallback]")?.value ?? "",
              }));
              props.onSavePools(poolsFromDrafts(edited));
            },
            className: "factory-settings__pools-form",
            body: html`
              ${renderSettingsRow({ description: "One card per pool. Workers are ids (this machine is local); the strategy is a built-in spelling or a sentence the utility model evaluates." })}
              ${[...drafts, EMPTY_POOL_DRAFT].map((draft, index) => html`<div class="factory-settings__pool-draft" data-factory-pool-draft data-index=${String(index)}>
                ${renderSettingsRow({ title: draft.name ? draft.name : "New pool", control: renderSettingsInput({ label: `Pool ${String(index + 1)} name`, name: "poolName", value: draft.name, spellcheck: false }) })}
                ${renderSettingsRow({ title: "Workers", control: renderSettingsInput({ label: `Pool ${String(index + 1)} workers`, name: "poolWorkers", value: draft.workers, spellcheck: false }) })}
                ${renderSettingsRow({ title: "Strategy", control: renderSettingsInput({ label: `Pool ${String(index + 1)} strategy`, name: "poolStrategy", value: draft.strategy, spellcheck: false }) })}
                ${renderSettingsRow({ title: "Max lanes per worker", control: renderSettingsInput({ label: `Pool ${String(index + 1)} max lanes per worker`, name: "poolCap", type: "number", min: 1, max: 50, value: draft.maxLanesPerWorker }) })}
                ${renderSettingsRow({ title: "Fallback pool", control: renderSettingsInput({ label: `Pool ${String(index + 1)} fallback pool`, name: "poolFallback", value: draft.fallback, spellcheck: false }) })}
              </div>`)}
              <div class="factory-settings__actions">
                ${renderSettingsAction({ label: props.poolsSaving ? "Saving…" : "Save pools", variant: "primary", size: "sm", submit: true, disabled: props.poolsSaving })}
              </div>`,
          })}
          ${props.poolsNotice ? renderSettingsStatus({ tone: "ok", label: props.poolsNotice }) : nothing}
          ${props.poolsError ? renderSettingsStatus({ tone: "danger", label: props.poolsError }) : nothing}
          ${props.selection
            ? renderSettingsRow({
                title: "Selection",
                description: html`${props.selection.pool} picks ${props.selection.worker.name ?? props.selection.worker.id}: ${props.selection.reason}${props.selection.fallbackUsed ? " · fell back from the pool chain" : ""}`,
                control: renderSettingsValue(props.selection.strategy),
              })
            : nothing}
          ${props.selectionError ? renderSettingsStatus({ tone: "danger", label: props.selectionError }) : nothing}`,
    })}
    ${renderSettingsSection({
      section: "pipelines",
      heading: "Pipelines",
      description: "The pipelines the factory resolves, lowest precedence first: a built-in, a file under the factory's pipelines directory, then each group's own repository at .hui/factory.yaml.",
      actions: renderSettingsAction({ label: "Refresh", size: "sm", testId: "settings-pipelines-refresh", onClick: () => props.onRefreshPipelines() }),
      // A refused global read draws its own sentence in place of the list; repository refusals are only named in group cards.
      body: props.pipelinesError
        ? renderSettingsState({ kind: "error", content: props.pipelinesError, retry: { label: "Try again", onClick: () => props.onRefreshPipelines() } })
        : html`${props.pipelines.length === 0 && repositoryErrors.length === 0
            ? renderSettingsState({ kind: "empty", content: "No pipeline resolves yet. The built-in default-sdlc is always there." })
            : props.pipelines.map((pipeline) => renderSettingsRow({
                title: pipeline.name,
                description: html`${pipeline.stages.map((stage) => laneStageLabel(stage.id)).join(" → ")}${pipeline.description ? ` · ${pipeline.description}` : ""}`,
                control: renderSettingsValue(pipeline.source),
                data: { "data-factory-pipeline": pipeline.name },
              }))}
          ${repositoryErrors.map(([repository, sentence]) => renderSettingsState({
            kind: "error",
            content: pipelineReadErrorLabel(groupsNaming(repository), sentence),
            retry: { label: "Try again", onClick: () => props.onRefreshPipelines() },
            data: { "data-factory-pipeline-error": repository },
          }))}`,
    })}
    ${renderSettingsSection({
      section: "nodes",
      heading: "Node routes",
      description: "Which model route each node's attempts run on. Pipeline route leaves the node on the route its pipeline names, or on the leader's own model.",
      body: nodes.length === 0
        ? renderSettingsState({ kind: "empty", content: "Read the pipelines above to list their nodes." })
        : html`${nodes.map((node) => renderSettingsRow({
            title: laneStageLabel(node),
            description: node,
            control: renderSettingsChoice({
              label: `${laneStageLabel(node)} route`,
              value: props.settings.factory.nodeRoutes[node] ?? "",
              options: routeOptions(props.settings),
              onChange: (value) => props.onChangeNodeRoute(node, value),
            }),
          }))}`,
    })}
    ${renderSettingsSection({
      section: "groups",
      heading: "Group defaults",
      description: "What a group lends a lane launched from it: the repository, the pipeline and pool to start with, and whether a lane gets its own checkout.",
      body: props.groups.length === 0
        ? renderSettingsState({ kind: "empty", content: "No session group has a project directory yet." })
        : html`${props.groups.map((group) => {
            const factory = group.factory ?? {};
            // A group's own binding is what it can resolve, so a pipeline only another repository carries is never offered;
            // the pipeline already saved stays drawn even when this read has not answered for that repository.
            const own = props.groupPipelines[group.label];
            // A repository the gateway refused falls the group back on the global layer names; the refusal is said here
            // as well, so the operator sees why its picker holds no pipeline of its own repository. It rides the row's
            // description, which wraps, rather than a status whose sentence would run past a phone's card.
            const repository = repositoryOfGroup(group);
            const refused = repository ? props.pipelineErrors[repository] : "";
            const bindable = own === undefined
              ? props.pipelines
              : props.pipelines.filter((pipeline) => own.includes(pipeline.name) || pipeline.name === factory.pipeline);
            return renderSettingsForm({
              data: { "data-factory-group": group.label },
              onSubmit: (event: SubmitEvent) => {
                event.preventDefault();
                const form = event.currentTarget as HTMLFormElement;
                const cwd = form.querySelector<HTMLInputElement>("input[name=factoryCwd]")?.value.trim() ?? factory.cwd ?? "";
                props.onSaveGroupFactory(group.label, { ...factory, cwd });
              },
              body: html`
                ${renderSettingsRow({ title: group.label, description: group.cwd ?? renderSettingsMuted("No directory stated"), control: renderSettingsValue(factory.pipeline ?? "Default pipeline") })}
                ${renderSettingsRow({ title: "Repository", description: "A lane from this group works here unless the launch names its own.", control: renderSettingsInput({ label: `${group.label} repository`, name: "factoryCwd", value: factory.cwd ?? "", spellcheck: false, placeholder: group.cwd ?? "/abs/path", disabled: props.groupPending }) })}
                ${renderSettingsRow({ title: "Pipeline", description: refused ? `Pipeline read refused: ${refused}` : undefined, data: refused ? { "data-factory-group-pipeline-error": group.label } : undefined, control: renderSettingsChoice({ label: `${group.label} pipeline`, value: factory.pipeline ?? "", disabled: props.groupPending, options: [{ value: "", label: "Default pipeline" }, ...bindable.map((pipeline) => ({ value: pipeline.name, label: pipeline.name }))], onChange: (value) => props.onSaveGroupFactory(group.label, { ...factory, pipeline: value }) }) })}
                ${renderSettingsRow({ title: "Worker pool", control: renderSettingsChoice({ label: `${group.label} worker pool`, value: factory.pool ?? "", disabled: props.groupPending, options: [{ value: "", label: "Default pool" }, ...props.pools.map((pool) => ({ value: pool.name, label: pool.name }))], onChange: (value) => props.onSaveGroupFactory(group.label, { ...factory, pool: value }) }) })}
                ${renderSettingsRow({ title: "Own worktree", description: "One checkout and one branch per lane.", control: renderSettingsSwitch({ label: `${group.label} own worktree`, checked: factory.worktree !== false, disabled: props.groupPending, onChange: (checked) => props.onSaveGroupFactory(group.label, { ...factory, worktree: checked }) }) })}
                <div class="factory-settings__actions">${renderSettingsAction({ label: "Save this group", size: "sm", submit: true, disabled: props.groupPending })}</div>`,
            });
          })}`,
    })}
    ${props.groupError ? renderSettingsStatus({ tone: "danger", label: props.groupError }) : nothing}
    ${props.groupNotice ? renderSettingsStatus({ tone: "ok", label: props.groupNotice }) : nothing}`;
}

/** A pool's `maxLanesPerWorker` as the page writes it: the gateway's own default when the file states none. */
export function poolCapacityLabel(pool: FactoryWorkerPool): string {
  if (pool.maxLanesPerWorker !== undefined) return `${pool.maxLanesPerWorker}`;
  return "3 (gateway default)";
}

/** One worker's `workers.yaml` line as a sentence, for a badge or a test. */
export function poolSummary(pool: FactoryWorkerPool): string {
  return `${pool.name}: ${pool.workers.join(", ")} · ${pool.strategy} · ${poolCapacityLabel(pool)}${pool.fallback ? ` · falls back to ${pool.fallback}` : ""}`;
}

