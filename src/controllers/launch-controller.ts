/**
 * `LaunchController` owns the New Session page's launch state outside `hui-app.ts`: the group defaults it opened with,
 * the workers and the sticky worker, the launch model, thinking, fast and Autonomous choices, the folder suggestions and the
 * machine they came from, the inspected Git checkout with its branch, worktree and base ref defaults, and the commands
 * a session started in that folder would offer. The shell sends the launch itself and decides when to load these.
 */
import type { ReactiveControllerHost } from "lit";
import { loadPiCommands } from "../api/pi.ts";
import { loadGitCheckout, type GitCheckoutInfo, type RuntimeCommand, type SessionGroup } from "../api/sessions.ts";
import { loadWorkingDirectorySuggestions } from "../api/working-directories.ts";
import { loadWorkers, workerAction, type WorkerView } from "../api/workers.ts";
import type { AutonomousMode } from "../api/schema/sessions.ts";
import { groupAutonomyDefault, groupCheckoutDefaults } from "../lib/group-session-defaults.ts";
import type { PiSnapshot } from "../lib/pi.ts";
import type { HomeProps } from "../views/home.ts";

type LaunchDefaults = {
  group: string; cwd: string; workspaceMode?: "branch" | "worktree"; baseRef?: string;
  /** The mode the group itself starts sessions in; absent inherits Settings' Autonomous default. */
  autonomousMode?: AutonomousMode;
};

export class LaunchController {
  defaults: LaunchDefaults | undefined;
  workers: readonly WorkerView[] = [];
  /** Sticky across launches: the worker new sessions run on, if any. */
  worker: string | undefined;
  model = "";
  thinking = "";
  /** PI's own default level: what New Session shows while Settings' default reasoning is unset. */
  #piThinking = "medium";
  fast = false;
  /** The mode New session starts in: matches Settings' default (`plan-first`) so boot triggers no redundant redraw. */
  autonomousMode: AutonomousMode = "plan-first";
  /** Settings' own default for a session nobody picks a mode for; the form starts here on every open. */
  defaultAutonomousMode: AutonomousMode = "plan-first";
  directorySuggestions: readonly string[] = [];
  /** The machine `directorySuggestions` came from: "" for this one, else a worker's id. A bot's Settings page shows only
   * its own machine's, so a bot on a worker is never offered this machine's folders. */
  directorySuggestionsFrom = "";
  branch = "";
  worktree = false;
  baseRef = "";
  branchSuggestionsOpen = false;
  checkout: GitCheckoutInfo | undefined;
  checkoutLoading = false;
  /** The folder whose checkout is loaded or loading: a launch kept back until the answer belongs to it. */
  get inspectedDirectory(): string {
    return this.#inspectedDirectory;
  }
  /** The extension commands and prompt templates a session started in the inspected folder would offer. */
  commands: readonly RuntimeCommand[] = [];
  readonly #host: ReactiveControllerHost;
  #directoryRequest = 0;
  #checkoutRequest = 0;
  #inspectedDirectory = "";
  /** The machine and directory whose checkout is loaded or loading, so a worker change re-inspects. */
  #inspected = "";
  /** The folder whose commands are loaded or loading; a worker's are its own, so none load from here. */
  #commandsFor = "";
  #commandsTimer?: ReturnType<typeof setTimeout>;
  /** Reads the worker list again while one of them connects; connect first, then the gateway's phases. */
  #workerPoll?: ReturnType<typeof setTimeout>;

  constructor(host: ReactiveControllerHost) {
    this.#host = host;
  }

  open(group?: SessionGroup): void {
    this.defaults = group
      ? {
          group: group.label === "ungrouped" ? "" : group.label,
          cwd: group.cwd ?? group.sessions[0]?.cwd ?? "",
          ...(group.workspaceMode ? { workspaceMode: group.workspaceMode } : {}),
          ...(group.baseRef ? { baseRef: group.baseRef } : {}),
          ...(group.autonomousMode ? { autonomousMode: group.autonomousMode } : {}),
        }
      : undefined;
    // A group that names a machine runs there; the others keep the sticky choice.
    if (group?.worker) this.worker = group.worker;
    this.resetWorkspace();
    this.branchSuggestionsOpen = false;
    this.checkout = undefined;
    this.#inspectedDirectory = "";
    this.#inspected = "";
  }

  resetWorkspace(): void {
    this.branch = "";
    this.worktree = false;
    this.baseRef = "";
    this.autonomousMode = this.defaultAutonomousMode;
    this.#host.requestUpdate();
  }

  loadDirectorySuggestions(input: string, worker?: string): void {
    const marker = ++this.#directoryRequest;
    void loadWorkingDirectorySuggestions(input, worker).then((directories) => {
      if (marker !== this.#directoryRequest) return;
      this.directorySuggestionsFrom = worker ?? "";
      this.directorySuggestions = directories;
      this.#host.requestUpdate();
    }).catch(() => {
      if (marker !== this.#directoryRequest) return;
      this.directorySuggestions = [];
      this.#host.requestUpdate();
    });
  }

  requestCheckout(input: string): void {
    const directory = input.trim() || "~/";
    this.#loadCommands(directory);
    const inspected = `${this.worker ?? ""}|${directory}`;
    if (inspected === this.#inspected) return;
    this.#inspected = inspected;
    this.#inspectedDirectory = directory;
    const marker = ++this.#checkoutRequest;
    this.worktree = false;
    this.baseRef = "";
    this.checkoutLoading = true;
    this.#host.requestUpdate();
    void loadGitCheckout(directory, this.worker).then((checkout) => {
      if (marker !== this.#checkoutRequest) return;
      this.checkout = checkout;
      const defaults = groupCheckoutDefaults(directory, checkout, this.defaults?.group ? this.defaults : undefined);
      this.baseRef = defaults.baseRef;
      this.worktree = defaults.worktree;
    }).catch(() => {
      if (marker !== this.#checkoutRequest) return;
      this.checkout = undefined;
    }).finally(() => {
      if (marker === this.#checkoutRequest) this.checkoutLoading = false;
      this.#host.requestUpdate();
    });
  }

  /** The commands of the folder a session would start in, so New Session offers them before the session exists. A
   * worker's own PI setup is not this gateway's to read, so it offers none until its session lists them. Typing a folder
   * asks per keystroke; the probe waits for the typing to stop, because loading a folder's extensions runs their code. */
  #loadCommands(directory: string, refresh = false): void {
    if (this.worker) {
      this.#commandsFor = "";
      clearTimeout(this.#commandsTimer);
      if (this.commands.length) {
        this.commands = [];
        this.#host.requestUpdate();
      }
      return;
    }
    if (!refresh && directory === this.#commandsFor) return;
    this.#commandsFor = directory;
    clearTimeout(this.#commandsTimer);
    this.#commandsTimer = setTimeout(() => {
      void loadPiCommands(directory, refresh).then((commands) => {
        if (directory !== this.#commandsFor) return;
        this.commands = commands;
        this.#host.requestUpdate();
      }).catch(() => undefined);
    }, 250);
  }

  /** `/reload` on New Session: the folder's PI setup is read again, so a skill, template or extension installed since
   * is listed without waiting for the cache. */
  reloadCommands(directory: string): void {
    this.#loadCommands(directory, true);
  }

  seedPreferences(snapshot: PiSnapshot, primary: string, defaultThinking = ""): void {
    this.#piThinking = snapshot.model.thinking ?? "medium";
    const model = this.model || primary || (
      snapshot.model.defaultProvider && snapshot.model.defaultModel
        ? `${snapshot.model.defaultProvider}/${snapshot.model.defaultModel}`
        : ""
    );
    const thinking = this.thinking || defaultThinking || this.#piThinking;
    if (model !== this.model || thinking !== this.thinking) this.#set({ model, thinking });
  }

  /** Settings' Default reasoning changed: New Session adopts it at once, as it does a new primary model. */
  selectDefaultThinking(level: string): void {
    this.#set({ thinking: level || this.#piThinking });
  }

  selectModel(model: string): void {
    this.#set({ model });
  }

  /** Settings' Autonomous default: New Session opens on it, so a visit to the form never starts where the last one left
   * off, and a change to the setting reaches the form without a reload. A group opened here may state its own default,
   * which wins over Settings for the sessions it starts. */
  selectDefaultAutonomousMode(mode: AutonomousMode): void {
    this.defaultAutonomousMode = mode;
    const effective = groupAutonomyDefault(this.defaults, mode);
    if (this.autonomousMode !== effective) this.#set({ autonomousMode: effective });
  }

  loadWorkers(): void {
    void loadWorkers().then((list) => {
      this.workers = list;
      if (this.worker && !list.some((worker) => worker.id === this.worker)) this.worker = undefined;
      this.#host.requestUpdate();
    }).catch(() => undefined);
  }

  /** Connects a worker from the New Session picker and follows it until the gateway reports an outcome. */
  connectWorker(id: string): void {
    this.workers = this.workers.map((worker) => worker.id === id ? { ...worker, state: "connecting" as const } : worker);
    this.#host.requestUpdate();
    void workerAction(id, "connect").catch(() => undefined);
    this.#followWorkers();
  }

  /** Polls the list while any worker connects, so its install phases and failures show where it was asked for. */
  #followWorkers(attempt = 0): void {
    if (this.#workerPoll) clearTimeout(this.#workerPoll);
    this.#workerPoll = setTimeout(() => {
      void loadWorkers().then((list) => {
        this.workers = list;
        this.#host.requestUpdate();
        if (attempt < 200 && list.some((worker) => worker.state === "connecting")) this.#followWorkers(attempt + 1);
      }).catch(() => undefined);
    }, attempt ? 1_500 : 400);
  }

  #set(patch: Partial<Pick<LaunchController, "model" | "thinking" | "fast" | "autonomousMode" | "worker" | "worktree" | "baseRef" | "branch" | "branchSuggestionsOpen">>): void {
    Object.assign(this, patch);
    this.#host.requestUpdate();
  }

  props(): Pick<HomeProps,
    "launchDefaults" | "launchThinking" | "onSelectLaunchModel" | "onSelectLaunchThinking" | "launchFast" | "onSelectLaunchFast" | "launchAutonomous" | "onSelectLaunchAutonomous"
    | "launchWorkers" | "launchWorker" | "onSelectLaunchWorker" | "onConnectLaunchWorker" | "onRefreshLaunchWorkers"
    | "directorySuggestions" | "gitCheckout" | "gitCheckoutLoading"
    | "workspaceWorktree" | "workspaceBaseRef" | "workspaceBranchSuggestionsOpen" | "workspaceBranch"
    | "onWorkspaceMode" | "onWorkspaceBaseRef" | "onWorkspaceBranchSuggestionsOpen" | "onWorkspaceBranch"> {
    return {
      launchDefaults: this.defaults,
      launchThinking: this.thinking || "medium",
      onSelectLaunchModel: (provider, modelId) => this.#set({ model: `${provider}/${modelId}` }),
      onSelectLaunchThinking: (thinking) => this.#set({ thinking }),
      launchFast: this.fast,
      onSelectLaunchFast: (fast) => this.#set({ fast }),
      launchAutonomous: this.autonomousMode,
      onSelectLaunchAutonomous: (autonomousMode) => this.#set({ autonomousMode }),
      launchWorkers: this.workers,
      ...(this.worker ? { launchWorker: this.worker } : {}),
      onSelectLaunchWorker: (worker) => {
        ++this.#directoryRequest;
        this.directorySuggestions = [];
        this.#set({ worker });
        // The checkout belongs to a machine: inspecting it again there keeps the picker honest.
        if (this.#inspectedDirectory) this.requestCheckout(this.#inspectedDirectory);
      },
      onConnectLaunchWorker: (id) => this.connectWorker(id),
      onRefreshLaunchWorkers: () => {
        this.loadWorkers();
        if (this.workers.some((worker) => worker.state === "connecting")) this.#followWorkers();
      },
      directorySuggestions: this.directorySuggestions,
      gitCheckout: this.checkout,
      gitCheckoutLoading: this.checkoutLoading,
      workspaceWorktree: this.worktree,
      workspaceBaseRef: this.baseRef,
      workspaceBranchSuggestionsOpen: this.branchSuggestionsOpen,
      workspaceBranch: this.branch,
      onWorkspaceMode: (worktree) => this.#set({ worktree, branchSuggestionsOpen: false }),
      onWorkspaceBaseRef: (baseRef) => this.#set({ baseRef }),
      onWorkspaceBranchSuggestionsOpen: (branchSuggestionsOpen) => this.#set({ branchSuggestionsOpen }),
      onWorkspaceBranch: (branch) => this.#set({ branch }),
    };
  }
}
