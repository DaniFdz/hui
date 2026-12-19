/**
 * HUI's managed browser: one Chromium-family process with its own profile,
 * launched lazily by the agent `browser` tool and driven over a CDP pipe.
 *
 * Headless by default, so it never opens a window, takes focus or touches the
 * operator's own browser, cookies or tabs. Tabs belong to the conversation
 * that opened them, like shared terminals: a conversation can neither list
 * nor drive another conversation's tabs. With a mirror (`state.ts`), it seeds a
 * launching profile from another machine's cookies and per-origin storage and
 * hands back what it captured, so a login made once works on both. Cookies
 * imported while it was stopped (`cookie-import.ts`) wait in their own file, in
 * one transaction at a time, and go into the running browser, or into the next
 * launch after the mirror's.
 *
 * A `handoff` gives one tab to the operator: the agent waits, the live view
 * forwards their pointer, keys and pasted text to that tab over the same CDP
 * session, and the call returns a fresh snapshot once they continue. A
 * `takeover` is theirs without waiting for the agent: it stops the run once,
 * keeps the tab open, and their input lands until they continue.
 *
 * Page-sourced output (snapshots, text, console entries) travels between
 * markers carrying a nonce minted for that result, so a caller can tell HUI's
 * own words from a page's; `get` and `is` read one property or state without a
 * whole snapshot, and a ref whose node was replaced is re-bound to the one
 * element with the same role and name when that match is unique.
 *
 * Every probe HUI runs on a page — element state, geometry, text, the storage it
 * keeps, the annotation overlay — runs in an isolated world of HUI's own, one per
 * frame, so a page can neither see what a probe does nor break it by replacing a
 * prototype of its own. For the same reason `Runtime` is enabled only when a caller
 * reads the console: what the page logged before that arrives as its replay.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, resolve } from "node:path";
import type { Readable, Writable } from "node:stream";

import type { BrowserStatus, BrowserViewAction, BrowserViewControl, BrowserViewState } from "../api/browser.ts";
import type { BrowserSettings } from "../hui-settings.ts";
import { antibotLine } from "./antibot.ts";
import { readAntibotChallenge } from "./antibot-probe.ts";
import { CdpConnection, CdpError, CdpInputTimeoutError, type CdpEvent, type CdpLateSettlement } from "./cdp.ts";
import { defaultExecutableProbe, resolveBrowserExecutable, type BrowserExecutable, type ExecutableProbe } from "./executable.ts";
import { deviceMetrics, userAgentOverride, type WindowPlacement } from "./identity.ts";
import { KeyParseError, characterStroke, parseKey, type KeyStroke } from "./keys.ts";
import { buildHar, describeEntry, NetworkLog } from "./network.ts";
import { describeMetrics, describeTimings, formatBytes, navigationFromEntry, type MetricMap, type PaintTiming } from "./performance.ts";
import { cursorPath, landingPoint, pressDwell, scrollChunks } from "./pointer.ts";
import { describeCookies, describeStorage, matching, type CookieInfo, type StorageEntry } from "./storage.ts";
import { allowsUrl, blockedOriginMessage } from "./origins.ts";
import type { SiteSecret, SiteSecretView } from "./secrets.ts";
import { clampSnapshotChars, renderSnapshot, SnapshotRefs, type AxNode, type SnapshotOptions, type SnapshotResult, type SnapshotTarget } from "./snapshot.ts";
import { describeDiff, diffSnapshots } from "./diff.ts";
import { EMPTY_BROWSER_STATE, isHttpOrigin, MAX_STATE_BYTES, MAX_STATE_COOKIES, mergeBrowserState, sizeOf, STATE_CAPTURE, STATE_SEED, trimBrowserState, type BrowserState, type StoredCookie, type StoredDatabase, type StoredOrigin } from "./state.ts";

export class BrowserToolError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type BrowserToolResult = {
  /** Model-facing text: snapshots and page text stay readable, not JSON-escaped. */
  text: string;
  /** Small, browser-safe structured result persisted with the tool call. */
  details: Record<string, unknown>;
  image?: { data: string; mimeType: string };
};

/** One screencast frame of a tab, shared by everyone watching it. */
export type BrowserViewFrame = { tabId: string; width: number; height: number; seq: number; image: Buffer };

export type BrowserViewListener = {
  state(state: BrowserViewState): void;
  frame(frame: BrowserViewFrame): void;
  action(action: BrowserViewAction): void;
};

export type BrowserViewHandle = {
  /** Watch one of the conversation's tabs; null (or the agent's current tab) follows the agent. */
  select(tabId: string | null): void;
  /** Input originating from this viewer, so its held pointer can be released on disconnect. */
  operator(control: BrowserViewControl, reply?: (text: string) => void, admission?: (reason?: "congested" | "stale" | "closed") => void): void;
  close(): void;
};

export const BROWSER_ACTIONS = [
  "status", "tabs", "open", "navigate", "back", "forward", "reload", "focus", "close",
  "snapshot", "act", "text", "screenshot", "console", "resize", "handoff", "secret", "steps", "get", "is", "network", "performance", "storage",
] as const;
export type BrowserAction = (typeof BROWSER_ACTIONS)[number];
export const BROWSER_ACT_KINDS = ["click", "type", "press", "hover", "select", "upload", "scroll", "wait"] as const;
export type BrowserActKind = (typeof BROWSER_ACT_KINDS)[number];

export const MAX_TABS_PER_CONVERSATION = 8;
/** One call's sequence: long enough for a real flow, short enough to stay readable to a model. */
const MAX_STEPS = 20;
export const MAX_TABS_TOTAL = 32;
/** A capture reads the whole cookie jar and a tab's storage: at most this often per origin. */
const CAPTURE_INTERVAL_MS = 5_000;
/** A mirror captures what its tabs hold this often while it runs: a page signs in after a fetch, not on load. */
const MIRROR_CAPTURE_MS = 20_000;
const DEFAULT_WINDOW = { width: 1280, height: 800 } as const;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 60_000;
/** A conversation's tabs close after this long without a browser call from it. */
const IDLE_TAB_MS = 10 * 60_000;
/** How long an agent waits for the operator: ten minutes, up to half an hour. */
const DEFAULT_HANDOFF_MS = 10 * 60_000;
const MAX_HANDOFF_MS = 30 * 60_000;
const MIN_HANDOFF_MS = 5_000;
/** Reserve time to drain delivered input without moving the handoff's hard deadline. */
const HANDOFF_SETTLEMENT_MARGIN_MS = 500;
/** What the operator sees when they take a tab: the agent's run stops and the tab stays for them. */
const TAKEOVER_MESSAGE = "You took control. The agent is stopped.";
/** A click that navigates starts doing so within a few frames. */
const NAVIGATION_START_MS = 300;
const CONSOLE_LIMIT = 200;
const TEXT_DEFAULT_CHARS = 12_000;
const TEXT_MAX_CHARS = 40_000;
const PAGE_SNAPSHOT_CHARS = 8_000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_FULL_PAGE = { width: 4_096, height: 8_192 } as const;
/** Numbers drawn over an annotated screenshot; enough to label a viewport, small enough to read. */
const MAX_ANNOTATIONS = 40;
const OBJECT_GROUP = "hui-browser-tool";
/** HUI's own world in every frame it probes. One fixed name, because the protocol answers a
 * second request for it in the same document with the same world. */
const WORLD_NAME = "hui";
/** What the protocol answers when the handle a probe used outlived its document: the frame
 * committed a new one, so HUI's world in it has to be created again. */
const STALE_WORLD = /Cannot find context with specified id|Node with given id does not belong to the document/u;
/** Chromium needs acknowledgements to deliver further screencast frames. */
const FRAME_INTERVAL_MS = 100;
const HANDOFF_FRAME_INTERVAL_MS = 33;
/** How long the browser process gets to close itself, and its own children with it, before its whole tree is killed. */
const BROWSER_CLOSE_GRACE_MS = 5_000;
/** How long a stop waits for a signalled process tree to be observed gone. Past it the stop fails instead of resolving. */
const TREE_EXIT_TIMEOUT_MS = 5_000;
/** How often that wait re-reads the tree: a poll on an observable state, never a fixed sleep. */
const TREE_EXIT_POLL_MS = 25;

/** Pace CDP acknowledgements without sending two inside the current interval. */
export class ScreencastAcks {
  #last = -Infinity;
  #pending: Array<() => void> = [];
  #timer: ReturnType<typeof setTimeout> | undefined;
  private readonly interval: () => number;
  private readonly clock: {
    now(): number;
    set(callback: () => void, ms: number): ReturnType<typeof setTimeout>;
    clear(timer: ReturnType<typeof setTimeout>): void;
  };
  constructor(interval: () => number, clock: {
    now(): number;
    set(callback: () => void, ms: number): ReturnType<typeof setTimeout>;
    clear(timer: ReturnType<typeof setTimeout>): void;
  } = { now: () => performance.now(), set: (callback, ms) => setTimeout(callback, ms), clear: (timer) => clearTimeout(timer) }) {
    this.interval = interval;
    this.clock = clock;
  }

  add(ack: () => void): void { this.#pending.push(ack); this.refresh(); }
  /** Re-evaluate the deadline after a lease transition or applied input. */
  refresh(): void {
    if (this.#timer !== undefined) this.clock.clear(this.#timer);
    this.#timer = undefined;
    if (!this.#pending.length) return;
    const wait = Math.max(0, this.#last + this.interval() - this.clock.now());
    if (wait === 0) {
      const ack = this.#pending.shift()!;
      this.#last = this.clock.now();
      ack();
      this.refresh();
    } else {
      this.#timer = this.clock.set(() => { this.#timer = undefined; this.refresh(); }, wait);
    }
  }
  dispose(): void {
    if (this.#timer !== undefined) this.clock.clear(this.#timer);
    this.#timer = undefined;
    this.#pending = [];
  }
}
const SCREENCAST = { format: "jpeg", quality: 70, maxWidth: 1600, maxHeight: 1600, everyNthFrame: 1 } as const;
/** A tab that is not its window's active page yet refuses a screencast with
 * "Not attached to an active page", and accepts the same request moments later. */
const SCREENCAST_START_MS = 5_000;
const SCREENCAST_RETRY_MS = 100;
const TRUNCATED_NOTE = "[Snapshot truncated. Use snapshot with query, interactive: true or a larger maxChars to see more.]";
const DEPTH_NOTE = "[Deeper content was left out by depth. Use snapshot with a larger depth, or scope it with selector.]";
/** A ref whose node was replaced but whose role and name still match one element. */
const RELINKED_NOTE = " (The element was replaced; the ref was re-bound to the one element with the same role and name.)";

type ConsoleEntry = { level: string; text: string };

/** A DOM node the protocol was asked to resolve, by either of its handles. */
type NodeAddress = { nodeId: number } | { backendNodeId: number };

/** Where a probe runs: one frame of one session, and the world HUI owns inside it. A `Tab`
 * is one; the hidden tab a profile is seeded through brings its own. */
type ProbeFrame = { session: string; frameId: string; worlds: Map<string, number> };

type Tab = {
  id: string;
  targetId: string;
  session: string;
  frameId: string;
  owner: string;
  title: string;
  url: string;
  refs: SnapshotRefs;
  loaderId: string;
  /** Recent documents that reached their load event. */
  loaded: string[];
  console: ConsoleEntry[];
  dialogs: string[];
  dialogPolicy: "accept" | "dismiss" | undefined;
  crashed: boolean;
  openedAt: number;
  /** Latest screencast frame, so a new viewer sees the page immediately. */
  frame?: BrowserViewFrame;
  /** A page that tried to leave the allowed origins, reported once. */
  blocked?: string;
  /** Requests captured for this tab, once a conversation asks for them. */
  network?: NetworkLog;
  /** The whole snapshot last read in this document, the baseline for a diff. */
  lastSnapshot?: { loaderId: string; lines: string[] };
  /** `Performance.enable` was sent on this tab, so its counters accumulate. */
  metricsEnabled?: boolean;
  /** `Network.enable` was sent for cookie reads (capture has its own log). */
  cookiesEnabled?: boolean;
  /** Where this tab's virtual pointer is, so a move starts where the last one
   * ended instead of teleporting to its target. */
  cursor?: { x: number; y: number };
  /** HUI's own world in each frame of this document, by frame id. It lives and dies
   * with the tab, so a dropped tab keeps no world of a document that is gone. */
  worlds: Map<string, number>;
  /** `Runtime.enable` was sent for this tab, so what its page logs is being recorded. */
  consoleEnabled?: boolean;
};

/** Uncertain operator mutations retain exclusive ownership until Chrome answers or the tab is disposed. */
export class BrowserQuarantine {
  private readonly changed: (tabId: string) => void;
  constructor(changed: (tabId: string) => void = () => {}) {
    this.changed = changed;
  }
  readonly #tabs = new Map<string, { pending: Set<Promise<CdpLateSettlement>>; releases: Set<Promise<CdpLateSettlement>>; overflow: boolean }>();

  hold(tabId: string, snapshot: { completions: readonly Promise<CdpLateSettlement>[]; releases?: readonly Promise<CdpLateSettlement>[]; overflow: boolean }): void {
    if (!snapshot.completions.length && !snapshot.releases?.length && !snapshot.overflow) return;
    let state = this.#tabs.get(tabId);
    if (!state) {
      state = { pending: new Set(), releases: new Set(), overflow: false };
      this.#tabs.set(tabId, state);
    }
    state.overflow ||= snapshot.overflow;
    const current = state;
    for (const release of snapshot.releases ?? []) current.releases.add(release);
    for (const completion of new Set([...snapshot.completions, ...(snapshot.releases ?? [])])) {
      if (current.pending.has(completion)) continue;
      current.pending.add(completion);
      void completion.then((result) => {
        if (this.#tabs.get(tabId) !== current) return;
        if (current.releases.delete(completion) && result === "error") current.overflow = true;
        current.pending.delete(completion);
        if (!current.pending.size && !current.overflow) {
          this.#tabs.delete(tabId);
          this.changed(tabId);
        }
      });
    }
  }

  has(tabId: string): boolean { return this.#tabs.has(tabId); }
  dispose(tabId: string): void { this.#tabs.delete(tabId); }
}

type Viewer = { owner: string; listener: BrowserViewListener; pinned: string | null; watching: string | null; closed: boolean; queued: number; reserved: number };
type Screencast = { viewers: number; acks: ScreencastAcks };

/** One tab held for its operator. `resolve` settles the agent's call; a takeover's lease settles nothing. */
type Handoff = {
  tabId: string;
  message: string;
  since: string;
  resolve: (outcome: HandoffOutcome) => void;
  /** Who holds the tab: an agent waiting on it, or the operator who took it from a stopped run. */
  by: "agent" | "operator";
  /** Only an agent's wait expires; an operator's lease lasts until they continue. */
  timer?: ReturnType<typeof setTimeout>;
  settlementTimer?: ReturnType<typeof setTimeout>;
  /** Stop admitting input before queued cleanup so no later press can escape it. */
  inputClosed?: boolean;
  queue?: Promise<void>;
  queuedInput?: number;
  pendingInput?: Set<{ viewer?: Viewer; cancelled: boolean }>;
  cancelled?: number;
  inputDeadline?: string;
  reservation?: { viewer?: Viewer; button: "left" | "right" };
  inputRejected?: boolean;
  inputFailed?: boolean;
  outcome?: HandoffOutcome;
  settling?: boolean;
  continuePending?: boolean;
  continueOwner?: { viewer?: Viewer };
  drainTimer?: ReturnType<typeof setTimeout>;
  retired?: boolean;
  activeInput?: boolean;
  activePress?: boolean;
  dropped?: number;
  uncertain?: boolean;
  releaseUnconfirmed?: boolean;
  /** Held input without a tracked release remains uncertain until disposal. */
  untrackedRelease?: boolean;
  releaseCompletions?: Set<Promise<CdpLateSettlement>>;
  activeRelease?: "pointer" | "key";
  activeReleaseTracked?: boolean;
  keyHeld?: boolean;
  /** The mouse button the operator is holding down, for the moves between press and release. */
  button?: "left" | "right";
  pointerViewer?: Viewer;
  pointerPoint?: { x: number; y: number };
  /** The last press in page CSS pixels, so a paste can focus the field the operator clicked. */
  lastPoint?: { x: number; y: number };
};
/** `continued`: the operator finished. `timeout`: nobody came. `closed`: the tab went away under them.
 * `stopped`: the browser did. */
export type HandoffOutcome = "continued" | "timeout" | "closed" | "stopped";

type Instance = {
  child: ChildProcess;
  connection: CdpConnection;
  headless: boolean;
  /** Raw configured path, compared with settings to detect a needed restart. */
  configuredPath: string;
  executable: BrowserExecutable;
  version: string;
  /** The user agent `Browser.getVersion` reported, kept so a headless tab can be given the one a real Chrome
   * sends: the headless window's own agent names the automation it runs in. */
  userAgent: string;
  startedAt: string;
  /** The blank page Chromium opens at launch; closed once an agent tab exists. */
  startup: Set<string>;
  startupCleaned: boolean;
  /** This profile's state, as it was seeded and as it has been captured since. */
  state: BrowserState;
  /** Origins whose stored state has been written into this profile. */
  seeded: Set<string>;
  /** When each origin's storage, and the cookie jar, were last captured. */
  capturedAt: Map<string, number>;
};

type NavigationOutcome = { navigated: boolean; loaded: boolean; sameDocument: boolean };

/** Where a browser's state goes and comes from when Settings → Tools → Browser mirrors it; absent, that browser
 * keeps its own state to itself. */
export type BrowserStateMirror = {
  /** What this browser seeds a new profile with, read before its first page. */
  read: () => Promise<BrowserState>;
  /** What this browser holds now, merged by the store. */
  write: (state: BrowserState) => void;
};

/** The operator's stored site secrets, as the manager may use them: a value for one call, and names for an error. */
export type BrowserSecretStore = {
  find(name: string): Promise<SiteSecret | undefined>;
  list(): Promise<SiteSecretView[]>;
};

/** Where an import waits for the browser to start, and what it is read from at launch: cookies the operator
 * brought in while the managed browser was stopped. The manager runs every transaction on it one at a time, so an
 * implementation only has to read and write a document. A `BrowserStateFile` satisfies it. */
export type BrowserPendingImport = {
  read(): Promise<BrowserState>;
  /** Replaces the whole document: the caller already read it and merged what it parks. */
  write(state: BrowserState): Promise<void>;
  remove(): Promise<void>;
};

export type ManagedBrowserOptions = {
  profileDir: string;
  readSettings: () => Promise<BrowserSettings>;
  secrets?: BrowserSecretStore;
  mirror?: BrowserStateMirror;
  pending?: BrowserPendingImport;
  probe?: ExecutableProbe;
  env?: NodeJS.ProcessEnv;
  window?: { width: number; height: number };
  idleTabMs?: number;
  drainClock?: { set(callback: () => void, ms: number): ReturnType<typeof setTimeout>; clear(timer: ReturnType<typeof setTimeout>): void };
  drainTimeoutMs?: number;
  /** How long a launch waits for the browser's first DevTools answer before the launch counts as stalled. Tests shorten
   * it; left out, it is the shipped 30 s. */
  launchTimeoutMs?: number;
  /** Stops a conversation's running turn when its operator takes a tab. The gateway passes one that keeps the
   * browser tabs open, so the tab the operator just took is not the first thing the stop closes. */
  stopRun?: (owner: string) => Promise<void>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function clip(value: string, maximum: number): string {
  return value.length > maximum ? `${value.slice(0, maximum - 1)}…` : value;
}

/** Whether a rejection says the handle a probe used belongs to a document that is gone. */
function staleWorld(error: unknown): boolean {
  return error instanceof CdpError && STALE_WORLD.test(error.message);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

/** Whether anything of a process group is left. Only ESRCH says none of it is: EPERM says a member is there. */
function groupAlive(pgid: number): boolean {
  try { process.kill(-pgid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

/** The pids still inside a process group, for a failure that has to name them: Linux lists them from /proc, and a
 * platform without it (macOS) can only name the group's leader. */
async function survivingGroupPids(pgid: number): Promise<number[]> {
  const entries = await readdir("/proc").catch((): string[] => []);
  const pids: number[] = [];
  for (const entry of entries) {
    if (!/^\d+$/u.test(entry)) continue;
    const stat = await readFile(`/proc/${entry}/stat`, "utf8").catch(() => "");
    // `pid (comm) state ppid pgrp …`, and a command name may hold spaces and parentheses: count from its last `)`.
    const fields = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/u);
    if (Number(fields[2]) === pgid) pids.push(Number(entry));
  }
  return pids.length ? pids : [pgid];
}

/** What a failed reap adds to the failure it accompanies: the pids still running, so a caller knows the profile is not
 * free to remove yet. Empty when the tree is gone, which is the normal case of a failed launch. */
function reapReport(reap: Promise<void>): Promise<string> {
  return reap.then(() => "", (error: unknown) => ` ${error instanceof Error ? error.message : String(error)}`);
}

/** Cookies as the protocol takes them: what only describes this store (`at`) stays behind. */
function cdpCookies(cookies: StoredCookie[]): Record<string, unknown>[] {
  return cookies.map(({ at: _captured, ...cookie }) => cookie);
}

/** An import that waited past its expiry is not sent: the browser would drop it anyway. */
function expired(cookie: StoredCookie, now: number): boolean {
  return cookie.expires !== undefined && cookie.expires * 1_000 <= now;
}

export function browserLaunchArguments(options: {
  profileDir: string;
  headless: boolean;
  width: number;
  height: number;
  noSandbox?: boolean;
}): string[] {
  return [
    // CDP over fds 3/4: no TCP port, and the browser exits when HUI's end closes.
    "--remote-debugging-pipe",
    `--user-data-dir=${options.profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-sync",
    "--disable-features=Translate,MediaRouter,OptimizationHints,DialMediaRouteProvider,AutofillServerCommunication",
    // Never block on the macOS Keychain or a Linux keyring unlock prompt.
    "--password-store=basic",
    "--use-mock-keychain",
    `--window-size=${options.width},${options.height}`,
    // Stop the automation flag reaching the page: `navigator.webdriver` is the
    // first thing a site checks, and it says nothing about how this window is
    // driven. Both modes keep it, so a visible window is no more detectable
    // than a headless one.
    "--disable-blink-features=AutomationControlled",
    ...(options.headless ? ["--headless=new", "--mute-audio"] : []),
    ...(options.noSandbox ? ["--no-sandbox"] : []),
    "about:blank",
  ];
}

const HOST_AND_PORT = /^(?:localhost|\[[0-9a-f:]+\]|\d{1,3}(?:\.\d{1,3}){3}|[\w.-]+):\d{1,5}(?:[/?#]|$)/iu;
const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?(?:[/?#]|$)/iu;

/** Bare hosts get https, except loopback and host:port forms, which are
 * almost always local development servers. */
export function normalizeBrowserUrl(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw new BrowserToolError("url must be a non-empty string.");
  const text = raw.trim();
  if (text.length > 8_192) throw new BrowserToolError("url must be at most 8192 characters.");
  if (text === "about:blank") return text;
  const hasScheme = /^[a-z][a-z0-9+.-]*:/iu.test(text) && !HOST_AND_PORT.test(text);
  let url: URL;
  try {
    url = new URL(hasScheme ? text : `${LOOPBACK.test(text) || HOST_AND_PORT.test(text) ? "http" : "https"}://${text}`);
  } catch {
    throw new BrowserToolError(`${clip(text, 200)} is not a valid URL.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "file:") {
    throw new BrowserToolError(`Only http, https, file and about:blank URLs can be opened, not ${url.protocol}`);
  }
  return url.href;
}

/** The configuration a failure belongs to; a later change makes it stale. */
type LaunchSettings = Pick<BrowserSettings, "enabled" | "headless" | "executablePath">;

function settingsKey(settings: LaunchSettings): string {
  return JSON.stringify([settings.enabled, settings.headless, settings.executablePath]);
}

function depthFrom(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 40) {
    throw new BrowserToolError("depth must be an integer from 1 to 40.");
  }
  return value;
}

function timeoutFrom(value: unknown): number {
  if (value === undefined) return DEFAULT_TIMEOUT_MS;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1_000 || value > MAX_TIMEOUT_MS) {
    throw new BrowserToolError(`timeoutMs must be an integer from 1000 to ${MAX_TIMEOUT_MS}.`);
  }
  return value;
}

function optionalText(params: Record<string, unknown>, key: string, maximum: number): string | undefined {
  const value = params[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value || value.length > maximum) {
    throw new BrowserToolError(`${key} must be a non-empty string of at most ${maximum} characters.`);
  }
  return value;
}

function requiredText(params: Record<string, unknown>, key: string, maximum: number): string {
  const value = params[key];
  if (typeof value !== "string" || !value.trim() || value.length > maximum) {
    throw new BrowserToolError(`${key} must be non-empty text of at most ${maximum} characters.`);
  }
  return value.trim();
}

/** `handoff` waits for a person, so it takes a longer, separately bounded timeout. */
function handoffTimeoutFrom(value: unknown): number {
  if (value === undefined) return DEFAULT_HANDOFF_MS;
  if (typeof value !== "number" || !Number.isInteger(value) || value < MIN_HANDOFF_MS || value > MAX_HANDOFF_MS) {
    throw new BrowserToolError(`timeoutMs must be an integer from ${MIN_HANDOFF_MS} to ${MAX_HANDOFF_MS}.`);
  }
  return value;
}

/** An exact http(s) origin, or "" for a page without one (about:blank, a data URL). */
function originOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : "";
  } catch {
    return "";
  }
}

/** The URL of one frame in a Page.getFrameTree result, by frame id. */
function frameUrlIn(tree: unknown, frameId: string): string {
  if (!isRecord(tree)) return "";
  const node = isRecord(tree["frameTree"]) ? tree["frameTree"] : tree;
  const frame = isRecord(node["frame"]) ? node["frame"] : {};
  if (str(frame["id"]) === frameId) return str(frame["url"]);
  for (const child of Array.isArray(node["childFrames"]) ? node["childFrames"] : []) {
    const found = frameUrlIn(child, frameId);
    if (found) return found;
  }
  return "";
}

function browserEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key, value]) => value !== undefined && !key.startsWith("HUI_AGENT_")));
}

/** Page-sourced text travels between markers with a nonce minted for this result, so a caller can tell
 * HUI's words from a page's even when the page mimics our format. */
function pageBoundary(nonce: string, origin: string, text: string): string {
  return `--- HUI_PAGE_CONTENT nonce=${nonce} origin=${origin || "unknown"} ---\n${text}\n--- END_HUI_PAGE_CONTENT nonce=${nonce} ---`;
}

function pageNonce(): string {
  return randomBytes(8).toString("hex");
}

/** Whether the element can be clicked at all, before coordinates or overlays matter. */
const ELEMENT_STATE = String.raw`function () {
  const element = this;
  const style = getComputedStyle(element);
  return {
    connected: element.isConnected,
    hidden: style.display === "none" || style.visibility === "hidden" || element.getClientRects().length === 0,
    disabled: element.disabled === true || element.getAttribute("aria-disabled") === "true",
  };
}`;

/** One property of an element, for `get`; a password field's value is refused rather than read. */
const ELEMENT_GET = String.raw`function (what, attribute, maximum) {
  const element = this;
  const clip = (value) => String(value ?? "").slice(0, maximum);
  if (what === "text") return { value: clip(element.innerText || element.textContent || "") };
  if (what === "html") return { value: clip(element.innerHTML || "") };
  if (what === "value") {
    const type = element instanceof HTMLInputElement ? element.type : "";
    if (type === "password") return { error: "password" };
    return { value: clip("value" in element ? element.value : "") };
  }
  if (what === "attr") return { value: clip(element.getAttribute(attribute)) };
  if (what === "box") {
    const rect = element.getBoundingClientRect();
    return { box: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) } };
  }
  return { error: "unknown" };
}`;

/** One yes/no state of an element, for `is`. */
const ELEMENT_IS = String.raw`function (state) {
  const element = this;
  const style = getComputedStyle(element);
  const hidden = style.display === "none" || style.visibility === "hidden" || element.getClientRects().length === 0;
  const disabled = element.disabled === true || element.getAttribute("aria-disabled") === "true";
  if (state === "visible") return { value: !hidden };
  if (state === "hidden") return { value: hidden };
  if (state === "enabled") return { value: !disabled };
  if (state === "disabled") return { value: disabled };
  if (state === "checked") return { value: element.checked === true || element.getAttribute("aria-checked") === "true" };
  if (state === "focused") return { value: document.activeElement === element || element.contains(document.activeElement) };
  if (state === "editable") return { value: Boolean(element.isContentEditable || ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && !disabled && !element.readOnly)) };
  if (state === "attached") return { value: true };
  return { error: "unknown" };
}`;

const GET_WHAT = ["text", "html", "value", "attr", "box", "title", "url", "count"] as const;
const IS_STATE = ["visible", "hidden", "enabled", "disabled", "checked", "focused", "editable", "attached"] as const;

function startupFailure(name: string, code: number | null, signal: NodeJS.Signals | null, stderr: string): string {
  const reason = code !== null ? `code ${code}` : signal ?? "no exit status";
  const inUse = /ProcessSingleton|SingletonLock|profile.*in use/iu.test(stderr)
    ? " Its HUI profile is in use by another browser process."
    : "";
  const last = stderr.trim().split("\n").filter(Boolean).at(-1);
  return `${name} exited while starting (${reason}).${inUse}${last ? ` Last output: ${clip(last.trim(), 300)}` : ""}`;
}

/** A launch deadline that expired under a browser that was still running: it had to be killed for it, and the output it
 * left on stderr is the only evidence of why. The deadline sentence stays first, and that output is clipped exactly as
 * `startupFailure` clips it, so the same fact reads the same way whichever way the browser failed. */
function stalledStartup(deadline: string, name: string, stderr: string): string {
  const last = stderr.trim().split("\n").filter(Boolean).at(-1);
  return `${deadline} ${name} was still running when that deadline expired, and was killed.${last ? ` Last output: ${clip(last.trim(), 300)}` : ""}`;
}

/** Whether a rejection is `CdpConnection.send`'s own deadline timer: the one launch failure that leaves the browser
 * running with its pipe open. That error carries no protocol code and names the command it waited for, with the
 * duration it counted as the connection chose to write it. Matching that shape is what keeps every other rejection — a
 * spawn failure, a stop, a real exit — out of the stalled path. */
function deadlineExpired(error: unknown, method: string): boolean {
  if (!(error instanceof CdpError) || error.code !== undefined) return false;
  const prefix = `The browser did not answer ${method} within `;
  return error.message.startsWith(prefix) && /^\d+ s\.$/u.test(error.message.slice(prefix.length));
}

function consoleText(args: unknown): string {
  if (!Array.isArray(args)) return "";
  return args.filter(isRecord).map((arg) => {
    const value = arg["value"];
    if (typeof value === "string") return value;
    if (value !== undefined) return JSON.stringify(value);
    return str(arg["description"]) || str(arg["unserializableValue"]) || str(arg["type"]);
  }).join(" ");
}

function exceptionText(details: unknown): string {
  if (!isRecord(details)) return "unknown error";
  const exception = isRecord(details["exception"]) ? details["exception"] : {};
  return clip((str(exception["description"]) || str(details["text"]) || "unknown error").split("\n")[0] ?? "unknown error", 300);
}

function polygonArea(quad: readonly number[]): number {
  let area = 0;
  for (let index = 0; index < 4; index += 1) {
    const next = (index + 1) % 4;
    area += (quad[index * 2] ?? 0) * (quad[next * 2 + 1] ?? 0) - (quad[next * 2] ?? 0) * (quad[index * 2 + 1] ?? 0);
  }
  return Math.abs(area) / 2;
}

function describeTarget(ref: string, target: SnapshotTarget): string {
  return `${ref} (${target.role}${target.name ? ` ${JSON.stringify(clip(target.name, 80))}` : ""})`;
}

function pngSize(bytes: Buffer): { width: number; height: number } | undefined {
  return bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47 ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) } : undefined;
}

function screenshotPath(cwd: string, raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 4_096 || /[\p{Cc}]/u.test(raw)) {
    throw new BrowserToolError("path must be a file path ending in .png.");
  }
  const path = isAbsolute(raw) ? raw : resolve(cwd, raw);
  if (extname(path).toLowerCase() !== ".png") throw new BrowserToolError("path must end in .png.");
  return path;
}

/** The largest single file `act upload` puts into a page. */
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/** Local files an upload puts into the page, resolved against the session directory. */
function uploadFiles(cwd: string, raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) throw new BrowserToolError("files must list 1 to 10 file paths.");
  return raw.map((entry) => {
    if (typeof entry !== "string" || !entry.trim() || entry.length > 4_096 || /[\p{Cc}]/u.test(entry)) {
      throw new BrowserToolError("every entry of files must be a file path.");
    }
    return isAbsolute(entry) ? entry : resolve(cwd, entry);
  });
}

/** A HAR path for `network`, beside the session's other artifacts. */
function harPath(cwd: string, raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 4_096 || /[\p{Cc}]/u.test(raw)) {
    throw new BrowserToolError("path must be a file path ending in .har.");
  }
  const path = isAbsolute(raw) ? raw : resolve(cwd, raw);
  if (extname(path).toLowerCase() !== ".har") throw new BrowserToolError("path must end in .har.");
  return path;
}

function headerRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, typeof entry === "string" ? entry : String(entry)]));
}

/** The cookie jar as the mirror carries it, dropping what only describes this machine. */
function capturedCookies(cookies: Record<string, unknown>[], at: number): StoredCookie[] {
  const sameSite = (value: unknown): StoredCookie["sameSite"] => value === "Strict" || value === "Lax" || value === "None" ? value : undefined;
  return cookies.map((cookie) => ({
    name: str(cookie["name"]), value: str(cookie["value"]), domain: str(cookie["domain"]), path: str(cookie["path"]) || "/",
    ...(num(cookie["expires"]) >= 0 ? { expires: num(cookie["expires"]) } : {}),
    ...(cookie["httpOnly"] === true ? { httpOnly: true } : {}),
    ...(cookie["secure"] === true ? { secure: true } : {}),
    ...(sameSite(cookie["sameSite"]) ? { sameSite: sameSite(cookie["sameSite"]) } : {}),
    at,
  }));
}

/** One origin's localStorage and IndexedDB as STATE_CAPTURE returned them. */
function capturedOrigin(origin: string, at: number, value: Record<string, unknown>): StoredOrigin {
  const strings = (item: unknown) => Array.isArray(item) ? item.filter((entry): entry is string => typeof entry === "string") : [];
  const indexedDB: StoredDatabase[] = (Array.isArray(value["indexedDB"]) ? value["indexedDB"] : []).filter(isRecord).flatMap((database) => {
    if (typeof database["name"] !== "string") return [];
    const stores = (Array.isArray(database["stores"]) ? database["stores"] : []).filter(isRecord).flatMap((store) => typeof store["name"] !== "string" ? [] : [{
      name: store["name"],
      records: (Array.isArray(store["records"]) ? store["records"] : []).filter(isRecord).flatMap((record) =>
        typeof record["key"] === "string" && typeof record["value"] === "string" ? [{ key: record["key"], value: record["value"], at }] : []),
    }]);
    return [{ name: database["name"], version: num(database["version"]), stores }];
  });
  return {
    origin, at, indexedDB, skipped: strings(value["skipped"]).slice(0, 20),
    localStorage: (Array.isArray(value["localStorage"]) ? value["localStorage"] : []).flatMap((entry) =>
      Array.isArray(entry) && typeof entry[0] === "string" ? [{ key: entry[0], value: typeof entry[1] === "string" ? entry[1] : null, at }] : []),
  };
}

const CONTAINS_HIT = String.raw`function (other, x, y) {
  // Some Chromium builds resolve the hit pseudo-element to such an object itself (its tagName is "::after", its parent
  // element beside it) instead of a { type, element } pair: same thing, named the way the branch below reads it.
  if (other && typeof other.type !== "string" && typeof other.tagName === "string" && other.tagName.startsWith("::") && other.parentElement instanceof Element) {
    other = { type: other.tagName, element: other.parentElement };
  }
  if (other && typeof other.type === "string" && other.element instanceof Element) {
    // Chromium's hit test reports the CSS pseudo-element it finds (for example a
    // decorative ::after overlay), and ignorePointerEventsNone does not filter
    // those. A pseudo-element never receives the pointer event itself: its
    // originating element does, unless the pseudo is transparent to the pointer,
    // and then the click reaches whatever is below it at the click point.
    let style;
    try { style = getComputedStyle(other.element, other.type); } catch { /* Unknown pseudo type; treat it as painted opaquely. */ }
    if (style && style.pointerEvents === "none") {
      const view = other.element.ownerDocument.defaultView;
      other = window === window.top && view && view === view.top ? other.element.ownerDocument.elementFromPoint(x, y) : null;
      if (!other) return { contains: true };
    } else {
      other = other.element;
    }
  }
  for (let node = other; node; node = node instanceof ShadowRoot ? node.host : node.parentNode) {
    if (node === this) return { contains: true };
  }
  if (other instanceof HTMLLabelElement && other.control === this) return { contains: true };
  const element = other instanceof Element ? other : other && other.parentElement;
  if (!element) return { contains: false, cover: "another element" };
  const classes = typeof element.className === "string" ? element.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
  return { contains: false, cover: element.tagName.toLowerCase() + (element.id ? "#" + element.id : "") + classes.map((name) => "." + name).join("") };
}`;

/** Draws numbered boxes over the refs of the latest snapshot, for one capture. */
function annotationScript(marker: string, boxes: ReadonlyArray<{ label: number; x: number; y: number; width: number; height: number }>): string {
  return `(() => {
    const boxes = ${JSON.stringify(boxes)};
    const selector = ${JSON.stringify(`[data-hui-annotations="${marker}"]`)};
    document.querySelector(selector)?.remove();
    const root = document.createElement("div");
    root.setAttribute("data-hui-annotations", ${JSON.stringify(marker)});
    root.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483647;";
    for (const box of boxes) {
      const outline = document.createElement("div");
      outline.style.cssText = "position:absolute;box-sizing:border-box;border:2px solid #e11d48;border-radius:3px;left:" + box.x + "px;top:" + box.y + "px;width:" + box.width + "px;height:" + box.height + "px;";
      const badge = document.createElement("span");
      badge.textContent = String(box.label);
      badge.style.cssText = "position:absolute;left:-2px;top:-20px;min-width:20px;height:20px;padding:0 5px;border-radius:4px;background:#e11d48;color:#ffffff;font:600 12px/20px system-ui,sans-serif;text-align:center;";
      outline.appendChild(badge);
      root.appendChild(outline);
    }
    document.documentElement.appendChild(root);
    return boxes.length;
  })()`;
}

/** A page's storage keys and their value sizes, never the values. */
function storageScript(kind: "local" | "session"): string {
  const store = `${kind}Storage`;
  return `Array.from({ length: ${store}.length }, (_, index) => ${store}.key(index))
    .map((key) => ({ key, size: (${store}.getItem(key) ?? "").length }))`;
}

/** The document's own navigation, paint and resource entries, in milliseconds. */
const TIMING_SCRIPT = String.raw`(() => {
  const navigation = performance.getEntriesByType("navigation")[0];
  const paints = performance.getEntriesByType("paint").map((entry) => ({ name: entry.name, start: entry.startTime }));
  const resources = performance.getEntriesByType("resource");
  const slow = resources
    .filter((entry) => entry.duration >= 500)
    .sort((left, right) => right.duration - left.duration)
    .slice(0, 5)
    .map((entry) => ({ name: (entry.name.split("/").pop() || entry.name).slice(0, 60), start: entry.duration }));
  return {
    navigation: navigation ? JSON.parse(JSON.stringify(navigation.toJSON())) : null,
    paints,
    resources: {
      count: resources.length,
      transferSize: resources.reduce((sum, entry) => sum + (entry.transferSize || 0), 0),
    },
    slow,
  };
})()`;
const UPLOAD_TARGET = String.raw`function () {
  const element = this instanceof HTMLLabelElement && this.control ? this.control : this;
  if (!(element instanceof HTMLInputElement) || element.type !== "file") return null;
  return { multiple: element.multiple, disabled: element.disabled, count: element.files ? element.files.length : 0 };
}`;
const UPLOAD_FILES = String.raw`function () {
  return Array.from(this.files ?? [], (file) => file.name);
}`;
/** Text typed as individual keys while the caller asked for at most this many
 * code points; longer text arrives in one insertion, because a dispatch per
 * character costs more than a page can tell apart. */
const TYPE_AS_KEYS = 200;
/** The pause between two typed characters: a person's fingers are not a loop. */
const TYPE_PAUSE_MIN_MS = 4;
const TYPE_PAUSE_JITTER_MS = 10;

const PREPARE_TYPING = String.raw`function (append) {
  let element = this;
  if (element instanceof HTMLLabelElement && element.control) element = element.control;
  const textTypes = ["text", "search", "email", "url", "tel", "password", "number"];
  const field = element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && textTypes.includes(element.type));
  if (!field && !element.isContentEditable) return "not-editable";
  if (element.disabled || element.readOnly) return "read-only";
  element.focus();
  if (field) {
    try {
      if (append) element.setSelectionRange(element.value.length, element.value.length);
      else element.select();
    } catch {
      if (!append) {
        element.value = "";
        element.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
  } else {
    const range = document.createRange();
    range.selectNodeContents(element);
    if (append) range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
  return "ready";
}`;

const SELECT_OPTIONS = String.raw`function (values) {
  if (!(this instanceof HTMLSelectElement)) return { error: "not-select" };
  const wanted = new Set(values);
  let matched = 0;
  for (const option of this.options) {
    const hit = wanted.has(option.value) || wanted.has(option.label) || wanted.has(option.textContent.trim());
    option.selected = hit && (this.multiple || matched === 0);
    if (hit) matched += 1;
  }
  if (matched === 0) return { error: "no-match", options: Array.from(this.options).slice(0, 20).map((option) => option.label || option.value) };
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
  return { selected: Array.from(this.selectedOptions).map((option) => option.label || option.value) };
}`;

/** What a native select holds, as the page sees it: enough to plan a selection
 * from the keyboard, and to check afterwards that it landed where it should. */
const SELECT_STATE = String.raw`function () {
  if (!(this instanceof HTMLSelectElement)) return null;
  return {
    multiple: this.multiple,
    disabled: this.disabled,
    value: this.value,
    selected: Array.from(this.selectedOptions, (option) => option.label || option.value),
    options: Array.from(this.options, (option, index) => ({
      index, value: option.value, label: option.label || option.value, text: (option.textContent || "").trim(), disabled: option.disabled,
    })),
  };
}`;

/** One option of a native select, as `SELECT_STATE` reads it. */
type SelectOptionState = { index: number; value: string; label: string; text: string; disabled: boolean };

/** A native select's shape and current selection, as `SELECT_STATE` reads it. */
type SelectState = { multiple: boolean; disabled: boolean; value: string; selected: string[]; options: SelectOptionState[] };

function selectStateOf(value: unknown): SelectState | undefined {
  if (!isRecord(value) || !Array.isArray(value["options"])) return undefined;
  return {
    multiple: value["multiple"] === true,
    disabled: value["disabled"] === true,
    value: str(value["value"]),
    selected: (Array.isArray(value["selected"]) ? value["selected"] : []).map(str),
    options: value["options"].filter(isRecord).flatMap((option) => typeof option["index"] === "number" ? [{
      index: option["index"], value: str(option["value"]), label: str(option["label"]), text: str(option["text"]), disabled: option["disabled"] === true,
    }] : []),
  };
}

/** The shortest leading text that only this option's label matches: what a
 * person types to jump to it. Undefined when another option shares the start of
 * the label (no prefix can name this one alone), or when a character of it is
 * not one a key produces, so it cannot be typed at all. */
function uniquePrefix(options: readonly SelectOptionState[], label: string): string | undefined {
  const wanted = label.toLowerCase();
  for (let length = 1; length <= wanted.length; length += 1) {
    const typed = wanted.slice(0, length);
    const matches = options.filter((option) => (option.label || option.value).toLowerCase().startsWith(typed));
    if (matches.length !== 1) continue;
    const prefix = label.slice(0, length);
    return [...prefix].every((character) => characterStroke(character)) ? prefix : undefined;
  }
  return undefined;
}

export class ManagedBrowser {
  readonly #profileDir: string;
  readonly #readSettings: () => Promise<BrowserSettings>;
  readonly #probe: ExecutableProbe;
  readonly #env: NodeJS.ProcessEnv;
  readonly #window: { width: number; height: number };
  readonly #idleTabMs: number;
  readonly #mirror: BrowserStateMirror | undefined;
  readonly #pending: BrowserPendingImport | undefined;
  readonly #stopRun: ((owner: string) => Promise<void>) | undefined;
  readonly #drainClock: NonNullable<ManagedBrowserOptions["drainClock"]>;
  readonly #drainTimeoutMs: number;
  readonly #launchTimeoutMs: number;
  /** Every transaction on the pending import's file, one after another: a read, a merge and a write are one step. */
  #pendingQueue: Promise<unknown> = Promise.resolve();
  #mirrorTimer: ReturnType<typeof setInterval> | undefined;
  #instance: Instance | undefined;
  #starting: Promise<Instance> | undefined;
  #stopping: Promise<void> | undefined;
  /** Bumped by stop/dispose so a launch that finishes afterwards is discarded. */
  #generation = 0;
  #lastError = "";
  #lastErrorKey = "";
  readonly #tabs = new Map<string, Tab>();
  readonly #byTarget = new Map<string, Tab>();
  readonly #bySession = new Map<string, Tab>();
  readonly #current = new Map<string, string>();
  #nextTab = 0;
  /** Tool calls still running; the browser never stops under one. */
  #calls = 0;
  /** Bumped when a conversation's tabs are closed, so a call already in
   * flight (an interrupted open) cannot leave a new tab behind. Never
   * deleted: restarting at 0 would let such a call through. */
  readonly #epochs = new Map<string, number>();
  readonly #idle = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #viewers = new Set<Viewer>();
  /** Each conversation's tab waiting for its operator; the agent's call waits with it, and a lease the
   * operator took holds it while the agent is stopped. */
  readonly #handoffs = new Map<string, Handoff>();
  readonly #quarantine = new BrowserQuarantine((id) => {
    const tab = this.#tabs.get(id);
    this.#inputOutcomes.delete(id);
    if (tab) this.#changed(tab.owner);
  });
  readonly #inputOutcomes = new Map<string, { cancelled: number; dropped: number; uncertain: boolean; releaseUnconfirmed: boolean }>();

  /** Freeze a tab around all operator mutations still awaiting an actual CDP response. */
  quarantineOperatorInput(owner: string, tabId: string): void {
    const tab = this.#tabs.get(tabId);
    const connection = this.#instance?.connection;
    if (!tab || tab.owner !== owner || !connection) return;
    this.#quarantine.hold(tab.id, connection.lateInputs(tab.session));
    this.#changed(owner);
  }
  /** Distinct ISO timestamps even when leases are replaced within one millisecond. */
  #lastHandoffTime = 0;

  #handoffSince(): string {
    this.#lastHandoffTime = Math.max(Date.now(), this.#lastHandoffTime + 1);
    return new Date(this.#lastHandoffTime).toISOString();
  }
  /** Settings → Tools → Browser's origin allowlist, refreshed by every call; empty is anywhere. */
  #origins: readonly string[] = [];
  readonly #secrets: BrowserSecretStore | undefined;
  /** Each conversation's latest agent action, for viewers that join later. */
  readonly #lastActions = new Map<string, BrowserViewAction>();
  readonly #casts = new Map<string, Screencast>();
  #frameSeq = 0;
  readonly #changedOwners = new Set<string>();
  #changedAll = false;
  #changeQueued = false;

  constructor(options: ManagedBrowserOptions) {
    this.#profileDir = options.profileDir;
    this.#readSettings = options.readSettings;
    this.#probe = options.probe ?? defaultExecutableProbe();
    this.#env = options.env ?? process.env;
    this.#window = options.window ?? { ...DEFAULT_WINDOW };
    this.#idleTabMs = options.idleTabMs ?? IDLE_TAB_MS;
    this.#mirror = options.mirror;
    this.#pending = options.pending;
    this.#secrets = options.secrets;
    this.#stopRun = options.stopRun;
    this.#drainClock = options.drainClock ?? { set: (callback, ms) => setTimeout(callback, ms), clear: (timer) => clearTimeout(timer) };
    this.#drainTimeoutMs = options.drainTimeoutMs ?? 5_000;
    this.#launchTimeoutMs = options.launchTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  get running(): boolean {
    return this.#instance !== undefined;
  }

  get activeTabs(): number {
    return this.#tabs.size;
  }

  /** Tabs currently streaming frames to at least one viewer. */
  get activeScreencasts(): number {
    return this.#casts.size;
  }

  /** Live view of one conversation's tabs: state now and on every change, the
   * watched tab's frames while it repaints, and each agent action. Viewing never
   * launches the browser or changes what the agent is doing. */
  watch(owner: string, listener: BrowserViewListener): BrowserViewHandle {
    const viewer: Viewer = { owner, listener, pinned: null, watching: null, closed: false, queued: 0, reserved: 0 };
    this.#viewers.add(viewer);
    // A late viewer (a reload, a preview scrolled back into view) still learns
    // what the agent did last, before the page: a snapshot viewer leaves on
    // its first frame. Without its point: the click is not happening now.
    this.#syncViewer(viewer, this.#lastActions.get(owner));
    return {
      select: (tabId) => {
        if (viewer.closed) return;
        viewer.pinned = typeof tabId === "string" && this.#tabs.get(tabId)?.owner === owner ? tabId : null;
        this.#syncViewer(viewer);
      },
      operator: (control, reply, admission) => {
        if (viewer.closed) { admission?.("closed"); return; }
        this.#operator(owner, control, reply, viewer, admission);
      },
      close: () => {
        if (viewer.closed) return;
        viewer.closed = true;
        const handoff = this.#handoffs.get(owner);
        if (handoff) this.#cancelPendingInput(handoff, viewer);
        if (handoff?.continuePending && handoff.continueOwner?.viewer === viewer) {
          handoff.continueOwner = undefined;
          handoff.continuePending = false;
          if (handoff.drainTimer !== undefined) this.#drainClock.clear(handoff.drainTimer);
          handoff.drainTimer = undefined;
        }
        if (handoff?.reservation?.viewer === viewer) {
          handoff.reservation = undefined;
          viewer.reserved--;
        }
        if (handoff && !handoff.settling && handoff.pointerViewer === viewer) this.#enqueueHandoff(handoff, async () => {
          if (handoff.pointerViewer === viewer) await this.#releaseHandoff(owner, handoff);
        });
        this.#viewers.delete(viewer);
        this.#setWatching(viewer, null);
      },
    };
  }

  /** Operator input for a tab the agent handed over or the operator took. Anything outside that tab's lease is
   * ignored: viewing never gives a conversation control over the browser. */
  operator(owner: string, control: BrowserViewControl, reply?: (text: string) => void): void {
    this.#operator(owner, control, reply);
  }

  #operator(owner: string, control: BrowserViewControl, reply?: (text: string) => void, viewer?: Viewer, admission?: (reason?: "congested" | "stale" | "closed") => void): void {
    if (control.action === "select") return;
    // A takeover comes before the lease: that is the request that creates it.
    if (control.action === "takeover") { this.#takeover(owner, control.tabId); return; }
    const handoff = this.#handoffs.get(owner);
    const instance = this.#instance;
    if (!instance || instance.connection.closed) { admission?.("closed"); return; }
    if (!handoff || control.tabId !== handoff.tabId || handoff.settling || handoff.continuePending || control.since !== handoff.since || control.by !== handoff.by) { admission?.("stale"); return; }
    const tab = this.#tabs.get(handoff.tabId);
    if (!tab || tab.owner !== owner) { admission?.("closed"); return; }
    if (control.action === "continue") {
      const request = { viewer };
      handoff.continueOwner = request;
      handoff.continuePending = true;
      handoff.drainTimer = this.#drainClock.set(() => {
        if (handoff.continueOwner === request) this.#retireHandoff(owner, handoff, handoff.outcome ?? "continued");
      }, this.#drainTimeoutMs);
      this.#enqueueHandoff(handoff, async () => {
        if (handoff.continueOwner !== request) return;
        handoff.continuePending = false;
        if (!viewer?.closed && !handoff.settling && this.#handoffs.get(owner) === handoff) void this.#settleHandoff(owner, "continued");
        else {
          handoff.continueOwner = undefined;
          if (handoff.drainTimer !== undefined) this.#drainClock.clear(handoff.drainTimer);
        }
      });
      admission?.();
      return;
    }
    if (handoff.inputClosed) { admission?.("stale"); return; }
    const down = control.action === "pointer" && control.kind === "down";
    const up = control.action === "pointer" && control.kind === "up";
    const reserved = handoff.reservation;
    const releases = up && reserved && reserved.viewer === viewer && reserved.button === control.button;
    const used = (handoff.queuedInput ?? 0) + (reserved ? 1 : 0);
    const viewerUsed = viewer ? viewer.queued + viewer.reserved : used;
    const cost = down ? 2 : releases ? 0 : 1;
    if ((down && reserved) || (control.action === "pointer" && reserved && reserved.viewer !== viewer) || (up && reserved && !releases) || used + cost > 128 || viewerUsed + cost > 128) {
      if (!handoff.inputRejected) {
        handoff.inputRejected = true;
        this.#emitAction(tab, "input", "Browser input is busy; some input was not sent. Try again.");
      }
      admission?.("congested");
      return;
    }
    if (releases) { handoff.reservation = undefined; if (viewer) viewer.reserved--; }
    if (down) { handoff.reservation = { viewer, button: control.button }; if (viewer) viewer.reserved++; }
    handoff.queuedInput = (handoff.queuedInput ?? 0) + 1;
    if (viewer) viewer.queued++;
    const pending = { viewer, cancelled: false };
    (handoff.pendingInput ??= new Set()).add(pending);
    this.#enqueueHandoff(handoff, async () => {
      if (pending.cancelled) return;
      handoff.pendingInput?.delete(pending);
      try {
        if (handoff.retired || handoff.inputFailed || viewer?.closed || handoff.outcome === "closed" || handoff.outcome === "stopped") return;
        handoff.activeInput = true;
        handoff.activePress = control.action === "pointer" && control.kind === "down";
      if (control.action === "key") { await this.#operatorKey(instance, tab, control.key, handoff); this.#casts.get(tab.id)?.acks.refresh(); return; }
      if (control.action === "copy") { await this.#copySelection(instance, tab, reply); return; }
      if (control.action === "insert") {
        // The operator pastes into the page: the text goes to the focused element and never
        // comes back out, so neither the action line nor a log carries it.
        if (!control.text) return;
          if (!await this.#focusEditable(instance, tab, handoff)) {
            this.#emitAction(tab, "click", "Click the page's field first");
            return;
          }
          if (handoff.retired || viewer?.closed || handoff.settling) return;
          await instance.connection.send("Input.insertText", { text: control.text }, tab.session, 5_000);
          this.#casts.get(tab.id)?.acks.refresh();
          this.#emitAction(tab, "type", "Inserted text into the page");
        return;
      }
      if (control.action === "wheel") {
        await instance.connection.send("Input.dispatchMouseEvent", {
          type: "mouseWheel", x: control.x, y: control.y, deltaX: control.deltaX, deltaY: control.deltaY,
        }, tab.session, 5_000);
        this.#casts.get(tab.id)?.acks.refresh();
        return;
      }
      // A different viewer cannot take over an in-progress drag or release its button.
      if (handoff.button && handoff.pointerViewer !== viewer) return;
      // A press and a release name their button and the moves between them name what is held: Blink
      // synthesizes the click from that pair, and a released "none" never becomes one.
      const held = control.kind === "move" ? handoff.button : control.button;
      const buttons = held === "left" ? 1 : held === "right" ? 2 : 0;
      const beforeRelease = control.kind === "up" ? new Set(instance.connection.lateInputs(tab.session).releases ?? []) : undefined;
      if (control.kind === "up") handoff.activeRelease = "pointer";
      const dispatch = instance.connection.send("Input.dispatchMouseEvent", {
        type: control.kind === "down" ? "mousePressed" : control.kind === "up" ? "mouseReleased" : "mouseMoved",
        x: control.x, y: control.y, button: control.button,
        buttons: control.kind === "up" ? 0 : buttons,
        clickCount: control.kind === "move" ? 0 : Math.min(3, Math.max(1, Math.round(control.clickCount ?? 1))),
      }, tab.session, 5_000);
      if (beforeRelease) handoff.activeReleaseTracked = (instance.connection.lateInputs(tab.session).releases ?? []).some((item) => !beforeRelease.has(item));
      try {
        await dispatch;
      } catch (error) {
        if (control.kind === "up") {
          this.#unconfirmedRelease(handoff, error);
          handoff.button = undefined;
          handoff.pointerViewer = undefined;
          handoff.pointerPoint = undefined;
        }
        throw error;
      } finally {
        handoff.activeRelease = undefined;
        handoff.activeReleaseTracked = undefined;
      }
      this.#casts.get(tab.id)?.acks.refresh();
      if (handoff.retired) return;
      // Only after the release is sent: the press is what the moves in between carry.
      if (control.kind === "down") {
        handoff.button = control.button;
        handoff.pointerViewer = viewer;
        handoff.lastPoint = { x: control.x, y: control.y };
      } else if (control.kind === "up") {
        handoff.button = undefined;
        handoff.pointerViewer = undefined;
        handoff.pointerPoint = undefined;
      }
      if (handoff.button) handoff.pointerPoint = { x: control.x, y: control.y };
      } catch (error) {
        if (handoff.activePress || handoff.keyHeld) {
          handoff.releaseUnconfirmed = true;
          handoff.untrackedRelease = true;
        }
        this.#inputFailure(tab, handoff);
      } finally {
        handoff.activeInput = false;
        handoff.activePress = false;
        handoff.queuedInput!--;
        if (handoff.queuedInput! < 128) handoff.inputRejected = false;
        if (viewer) viewer.queued--;
        // A press can finish after its viewer disconnected. Release it before
        // the next viewer's input, even when close saw no held button yet.
        if (!handoff.retired && viewer?.closed && handoff.pointerViewer === viewer) await this.#releaseHandoff(owner, handoff);
      }
    });
    admission?.();
  }

  /** Remove undispatched input immediately; already running CDP work is never counted as cancelled. */
  #cancelPendingInput(handoff: Handoff, viewer?: Viewer, reason: "cancelled" | "dropped" = "cancelled"): void {
    for (const pending of handoff.pendingInput ?? []) {
      if (viewer && pending.viewer !== viewer) continue;
      pending.cancelled = true;
      handoff.pendingInput!.delete(pending);
      handoff.queuedInput!--;
      if (pending.viewer) pending.viewer.queued--;
      handoff[reason] = (handoff[reason] ?? 0) + 1;
    }
    if ((handoff.queuedInput ?? 0) < 128) handoff.inputRejected = false;
  }

  #enqueueHandoff(handoff: Handoff, work: () => Promise<void>): Promise<void> {
    const next = (handoff.queue ?? Promise.resolve()).then(work, work).catch(() => undefined);
    handoff.queue = next;
    return next;
  }

  #inputFailure(tab: Tab, handoff: Handoff): void {
    if (handoff.inputFailed) return;
    handoff.inputFailed = true;
    handoff.inputClosed = true;
    this.#cancelPendingInput(handoff, undefined, "dropped");
    handoff.uncertain = true;
    this.#emitAction(tab, "input", "Browser input failed; its outcome is uncertain. Check the page before trying again.");
  }

  #unconfirmedRelease(handoff: Handoff, error: unknown): void {
    handoff.releaseUnconfirmed = true;
    if (error instanceof CdpInputTimeoutError && error.completion && !error.overflow) {
      (handoff.releaseCompletions ??= new Set()).add(error.completion);
    } else handoff.untrackedRelease = true;
  }

  async #releaseHandoff(owner: string, handoff: Handoff): Promise<void> {
    const tab = this.#tabs.get(handoff.tabId), instance = this.#instance, point = handoff.pointerPoint;
    if (handoff.button && point && tab?.owner === owner && instance && !instance.connection.closed) {
      const before = new Set(instance.connection.lateInputs(tab.session).releases ?? []);
      handoff.activeRelease = "pointer";
      const release = instance.connection.send("Input.dispatchMouseEvent", {
        type: "mouseReleased", ...point, button: handoff.button, buttons: 0, clickCount: 1,
      }, tab.session, 5_000);
      handoff.activeReleaseTracked = (instance.connection.lateInputs(tab.session).releases ?? []).some((item) => !before.has(item));
      await release.catch((error: unknown) => { this.#unconfirmedRelease(handoff, error); this.#inputFailure(tab, handoff); });
      handoff.activeRelease = undefined;
      handoff.activeReleaseTracked = undefined;
    } else if (handoff.button) {
      handoff.releaseUnconfirmed = true;
      handoff.untrackedRelease = true;
    }
    handoff.button = undefined;
    handoff.pointerViewer = undefined;
    handoff.pointerPoint = undefined;
  }

  /** The selection the page holds: a field's selected text, or the document's selection. */
  async #copySelection(instance: Instance, tab: Tab, reply?: (text: string) => void): Promise<void> {
    if (!reply) return;
    const result = await this.#evaluate(instance, this.#frame(tab), `(() => {
      const element = document.activeElement;
      if (element && (element.tagName === "INPUT" || element.tagName === "TEXTAREA")
          && typeof element.selectionStart === "number" && element.selectionStart !== element.selectionEnd) {
        return element.value.slice(element.selectionStart, element.selectionEnd);
      }
      return String(window.getSelection ? window.getSelection().toString() : "");
    })()`, { timeoutMs: 5_000 }).catch(() => undefined);
    const value = result && isRecord(result["result"]) ? str(result["result"]["value"]) : "";
    reply(value.slice(0, 64_000));
  }

  /** Focus the page's editable active element, or the field at the last press, before inserting. */
  async #focusEditable(instance: Instance, tab: Tab, handoff: Handoff): Promise<boolean> {
    const point = handoff.lastPoint;
    const hit = point ? `const hit = document.elementFromPoint(${Math.round(point.x)}, ${Math.round(point.y)});
      const target = hit && (editable(hit) ? hit : hit.closest && hit.closest("input, textarea, [contenteditable=''], [contenteditable='true']"));
      if (editable(target)) { target.focus(); return true; }` : "";
    const result = await this.#evaluate(instance, this.#frame(tab), `(() => {
      const editable = (element) => !!element && (element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.isContentEditable === true);
      if (editable(document.activeElement)) return true;
      ${hit}
      return false;
    })()`, { timeoutMs: 5_000, settlement: true });
    return Boolean(result && isRecord(result["result"]) && result["result"]["value"] === true);
  }

  /** The operator takes a tab from the agent: one lease, one stopped run, and the tab stays open so their
   * click or paste lands. A tab already held, or a stop still running, is not taken twice. */
  #takeover(owner: string, tabId: string): void {
    const tab = this.#tabs.get(tabId);
    if (!tab || tab.owner !== owner || this.#quarantine.has(tab.id)) return;
    // Whatever already holds the tab keeps it: a takeover only makes sure the operator's view shows it.
    const held = this.#handoffs.get(owner);
    if (held) {
      for (const viewer of this.#viewers) if (viewer.owner === owner) viewer.pinned = held.tabId;
      this.#changed(owner);
      return;
    }
    const handoff: Handoff = {
      tabId: tab.id, message: TAKEOVER_MESSAGE, since: this.#handoffSince(), resolve: () => {}, by: "operator",
    };
    // The lease exists before the run stops, so an agent call landing in between sees a tab the
    // operator holds instead of driving it. The agent's idle clock stops with it.
    clearTimeout(this.#idle.get(owner));
    this.#idle.delete(owner);
    this.#inputOutcomes.delete(tab.id);
    this.#handoffs.set(owner, handoff);
    this.#casts.get(tab.id)?.acks.refresh();
    for (const viewer of this.#viewers) if (viewer.owner === owner) viewer.pinned = tab.id;
    this.#emitAction(tab, "takeover", `You took control of tab ${tab.id}`);
    this.#changed(owner);
    // The lease makes every later takeover a no-op, so this is the one stop for it.
    void this.#stopAgent(owner, tab);
  }

  /** Stops the agent's run once for the lease the operator holds. The lease stays even when the stop fails:
   * an agent HUI could not stop still may not use the tab. */
  async #stopAgent(owner: string, tab: Tab): Promise<void> {
    try {
      await this.#stopRun?.(owner);
    } catch {
      this.#emitAction(tab, "takeover", "The agent could not be stopped, and it cannot use this tab.");
    }
  }

  async status(ownerTitle: (sessionId: string) => string = () => ""): Promise<BrowserStatus> {
    const settings = await this.#readSettings();
    const resolution = await resolveBrowserExecutable(settings.executablePath, this.#probe);
    const instance = this.#instance;
    if (instance) await this.#refreshAll(instance);
    return {
      enabled: settings.enabled,
      headless: settings.headless,
      executablePath: settings.executablePath,
      executable: resolution.executable
        ? { path: resolution.executable.path, name: resolution.executable.name, source: resolution.executable.source }
        : null,
      executableError: resolution.error ?? "",
      state: this.#stopping ? "stopping" : this.#starting ? "starting" : instance ? "running" : "stopped",
      ...(instance ? { mode: instance.headless ? "headless" as const : "windowed" as const, version: instance.version, startedAt: instance.startedAt } : {}),
      profileDir: this.#profileDir,
      lastError: this.#lastError,
      tabs: [...this.#tabs.values()].sort((a, b) => a.openedAt - b.openedAt).map((tab) => ({
        id: tab.id,
        ownerSessionId: tab.owner,
        ownerTitle: ownerTitle(tab.owner),
        title: clip(tab.title, 300),
        url: clip(tab.url, 2_048),
      })),
    };
  }

  /** Operator-initiated launch from Settings, using the saved configuration. */
  async start(): Promise<void> {
    const settings = await this.#readSettings();
    if (!settings.enabled) throw new BrowserToolError("Turn on the browser tool before starting the managed browser.", 409);
    await this.#ensure(settings);
  }

  async stop(): Promise<void> {
    this.#generation += 1;
    if (this.#starting) await this.#starting.catch(() => undefined);
    if (this.#stopping) { await this.#stopping; return; }
    const instance = this.#instance;
    if (!instance) return;
    if (!this.#stopping) {
      this.#stopping = this.#shutdown(instance).finally(() => {
        this.#stopping = undefined;
      });
    }
    await this.#stopping;
  }

  /** Cookies an import brought in: into a running browser now, or kept for the next start. Never `now` for a browser
   * that did not take them, so a caller cannot report a sign-in that did not happen. */
  async importCookies(cookies: StoredCookie[]): Promise<"now" | "next-start"> {
    if (!cookies.length) throw new BrowserToolError("There is no cookie to import.");
    // A launch or shutdown in flight decides whether there is a browser to take the import; wait for it, as `#ensure` does.
    for (let attempt = 0; attempt < 3 && (this.#starting || this.#stopping); attempt += 1) {
      if (this.#starting) await this.#starting.catch(() => undefined);
      else if (this.#stopping) await this.#stopping.catch(() => undefined);
    }
    const instance = this.#instance;
    if (instance) {
      try {
        await instance.connection.send("Storage.setCookies", { cookies: cdpCookies(cookies) }, undefined, 10_000);
      } catch {
        // A browser killed under the call keeps the import for the next start; anything else is its own refusal.
        if (!instance.connection.closed || !this.#pending) {
          throw new BrowserToolError("The managed browser refused the imported cookies.", 502);
        }
        return await this.#parkCookies(cookies);
      }
      // Kept in this profile's state, so an existing capture hands the import on like any other cookie.
      instance.state = mergeBrowserState(instance.state, { cookies, origins: [] });
      return "now";
    }
    return await this.#parkCookies(cookies);
  }

  /** Keeps an import for the next start, merged onto whatever already waits there. One transaction: the file is read,
   * the merged document is bounded, and only then written, so a refused import never touches the file. */
  async #parkCookies(cookies: StoredCookie[]): Promise<"next-start"> {
    const pending = this.#pending;
    if (!pending) throw new BrowserToolError("The managed browser cannot keep an import.", 500);
    await this.#pendingTransaction(async () => {
      const merged = mergeBrowserState(await pending.read().catch(() => EMPTY_BROWSER_STATE), { cookies, origins: [] });
      // Past either bound the document would come back cut: `BrowserStateFile.merge` trims it and
      // `normalizeBrowserState` keeps only the first `MAX_STATE_COOKIES`, both without telling the importer.
      if (merged.cookies.length > MAX_STATE_COOKIES || sizeOf({ cookies: merged.cookies, origins: [] }) > MAX_STATE_BYTES) {
        throw new BrowserToolError("Those cookies do not fit in the browser's pending import.", 409);
      }
      await pending.write(merged);
    });
    return "next-start";
  }

  /** Runs one pending-file transaction after every one before it: two imports cannot lose each other's cookie, and a
   * launch cannot remove an import it never read. A refused transaction settles the chain instead of wedging it. */
  #pendingTransaction<T>(transaction: () => Promise<T>): Promise<T> {
    const run = this.#pendingQueue.then(transaction);
    this.#pendingQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  /** A saved mode or executable applies to the next launch; a running browser
   * with the old configuration is closed now instead of lingering. */
  async applySettings(next: BrowserSettings): Promise<void> {
    if (this.#lastError && settingsKey(next) !== this.#lastErrorKey) this.#lastError = "";
    const instance = this.#instance;
    if (!instance) return;
    if (!next.enabled || instance.headless !== next.headless || instance.configuredPath !== next.executablePath) {
      // A tree that will not die must not fail the save that asked for this change: the settings are already written,
      // and `stop()` would report it as a failed save. It is kept as this configuration's error instead, so Settings
      // says why the old browser may still be running.
      await this.stop().catch((error: unknown) => {
        this.#fail(error instanceof Error ? error.message : String(error), next);
      });
    }
  }

  /** Tabs belong to a conversation; removing it, stopping its turn or leaving
   * the browser unused closes them. */
  closeOwner(owner: string): void {
    this.#epochs.set(owner, this.#epoch(owner) + 1);
    const settled = this.#settleHandoff(owner, "closed");
    clearTimeout(this.#idle.get(owner));
    this.#idle.delete(owner);
    const instance = this.#instance;
    const tabs = this.#ownerTabs(owner);
    void settled.then(() => {
      for (const tab of tabs) {
        this.#drop(tab.targetId);
        if (instance) void instance.connection.send("Target.closeTarget", { targetId: tab.targetId }).catch(() => undefined);
      }
    });
    this.#current.delete(owner);
    this.#lastActions.delete(owner);
  }

  /** Gateway shutdown: the pipe closing already makes Chromium exit; the
   * signal makes it prompt even if the event loop is about to end. */
  dispose(): void {
    this.#generation += 1;
    this.#stopMirrorClock();
    const instance = this.#instance;
    this.#instance = undefined;
    this.#forgetTabs();
    this.#changed();
    if (!instance) return;
    instance.connection.close("The HUI gateway stopped.");
    instance.child.kill("SIGTERM");
  }

  /** Operator preview for Settings. Never changes tab focus. */
  async preview(tabId: string): Promise<{ mimeType: string; data: string }> {
    const tab = this.#tabs.get(tabId);
    const instance = this.#instance;
    if (!tab || !instance) throw new BrowserToolError("That tab is no longer open.", 404);
    try {
      const result = await instance.connection.send("Page.captureScreenshot", { format: "jpeg", quality: 70 }, tab.session, 10_000);
      const data = str(result["data"]);
      if (!data) throw new Error("empty capture");
      return { mimeType: "image/jpeg", data };
    } catch {
      throw new BrowserToolError(instance.headless
        ? "The tab could not be captured."
        : "A background tab in a visible browser window cannot be captured without switching to it.", 409);
    }
  }

  async tool(owner: string, params: Record<string, unknown>, context: { cwd: string }): Promise<BrowserToolResult> {
    const action = params["action"];
    if (typeof action !== "string" || !(BROWSER_ACTIONS as readonly string[]).includes(action)) {
      throw new BrowserToolError(`action must be one of: ${BROWSER_ACTIONS.join(", ")}.`);
    }
    const epoch = this.#epoch(owner);
    clearTimeout(this.#idle.get(owner));
    this.#idle.delete(owner);
    this.#calls += 1;
    try {
      const settings = await this.#readSettings();
      if (!settings.enabled) throw new BrowserToolError("The browser tool is turned off in HUI Settings → Tools → Browser.", 409);
      this.#origins = settings.allowedOrigins;
      const name = action as BrowserAction;
      let result: BrowserToolResult;
      try {
        result = await this.#run(owner, name, params, settings, context, epoch);
      } catch (error) {
        // A browser killed under a live-looking instance closes the pipe
        // mid-call; name the exit the agent can recover from, not the pipe.
        if (error instanceof CdpError && (!this.#instance || this.#instance.connection.closed)) {
          throw new BrowserToolError("The managed browser exited. Call open to start it again.", 409);
        }
        throw error;
      }
      this.#narrate(owner, name, params, result);
      return result;
    } finally {
      this.#calls -= 1;
      // A tab the operator holds is theirs until Continue, however long ago the agent last called.
      if (!this.#handoffs.has(owner)) this.#armIdle(owner);
      this.#stopIfUnused();
    }
  }

  /** Restarts a conversation's idle clock: its tabs close after this long without a browser call or a lease. */
  #armIdle(owner: string): void {
    clearTimeout(this.#idle.get(owner));
    this.#idle.delete(owner);
    if (!this.#ownerTabs(owner).length) return;
    const timer = setTimeout(() => this.closeOwner(owner), this.#idleTabMs);
    timer.unref();
    this.#idle.set(owner, timer);
  }

  #epoch(owner: string): number {
    return this.#epochs.get(owner) ?? 0;
  }

  /** Chromium runs for agent tabs: once none is open and no call is running,
   * it stops and the next open launches it again. */
  #stopIfUnused(): void {
    if (this.#instance && !this.#tabs.size && !this.#calls) void this.stop();
  }

  async #run(
    owner: string,
    action: BrowserAction,
    params: Record<string, unknown>,
    settings: BrowserSettings,
    context: { cwd: string },
    epoch: number,
  ): Promise<BrowserToolResult> {
    const name = action;
    // Closing a tab disposes its CDP session; discovery and opening another tab remain safe.
    if (name !== "status" && name !== "tabs" && name !== "open" && name !== "close") {
      const raw = params["tabId"];
      const tab = this.#tabs.get(typeof raw === "string" ? raw : this.#current.get(owner) ?? "");
      if (tab?.owner === owner && this.#quarantine.has(tab.id)) throw new BrowserToolError(`Tab ${tab.id} is quarantined while operator input may still execute. Wait for it to settle or close the tab.`, 409);
    }
    // A tab the operator is working in is theirs until they continue.
    if (name !== "status" && name !== "tabs" && name !== "handoff" && this.#handoffs.has(owner)) {
      const waiting = this.#handoffs.get(owner)!;
      throw new BrowserToolError(waiting.by === "operator"
        ? `The operator has control of tab ${waiting.tabId}. Ask them in chat to continue.`
        : `The operator has taken over ${waiting.tabId}. Call handoff to wait for them, or stop and tell the user.`, 409);
    }
    switch (name) {
      case "status": return this.#statusResult(owner, settings);
      case "tabs": return this.#tabsResult(owner);
      case "open": return this.#open(owner, params, settings, epoch);
      case "navigate": {
        const tab = this.#tabFor(owner, params["tabId"]);
        const instance = this.#live();
        const url = normalizeBrowserUrl(params["url"]);
        this.#assertAllowed(url);
        const outcome = await this.#navigate(instance, tab, url, timeoutFrom(params["timeoutMs"]));
        return this.#pageResult(instance, tab, "navigate", `Navigated tab ${tab.id}.`, outcome, params);
      }
      case "back":
      case "forward":
      case "reload": return this.#history(owner, name, params);
      case "focus": {
        const tab = this.#tabFor(owner, params["tabId"] ?? "");
        const instance = this.#live();
        // Headless tabs sharing a window (a popup and its opener) hide each other.
        await this.#ensureVisible(instance, tab);
        await this.#refreshInfo(instance, tab);
        return { text: `Tab ${tab.id} is now current.\n${this.#header(tab)}`, details: { action, tab: this.#tabDetails(tab) } };
      }
      case "close": return this.#close(owner, params);
      case "snapshot": {
        const tab = this.#tabFor(owner, params["tabId"]);
        const instance = this.#live();
        const query = optionalText(params, "query", 200);
        const selector = optionalText(params, "selector", 1_000);
        const diffRequested = params["diff"] === true;
        // A diff compares like with like, so both sides are whole snapshots.
        if (diffRequested && (query || selector || params["interactive"] === true || depthFrom(params["depth"]) !== undefined)) {
          throw new BrowserToolError("snapshot diff compares whole snapshots; drop query, selector, interactive and depth.", 400);
        }
        const rootId = selector ? await this.#snapshotRoot(instance, tab, selector) : undefined;
        const snapshot = await this.#snapshot(instance, tab, {
          interactive: params["interactive"] === true,
          maxChars: clampSnapshotChars(params["maxChars"]),
          ...(query ? { query } : {}),
          ...(rootId ? { rootId } : {}),
          ...(depthFrom(params["depth"]) !== undefined ? { maxDepth: depthFrom(params["depth"]) } : {}),
        });
        const nonce = pageNonce();
        const origin = originOf(tab.url);
        const lines = [this.#header(tab)];
        if (selector) lines.push(`Scoped to ${selector}.`);
        if (snapshot.matched !== undefined) lines.push(`${snapshot.matched} matching line${snapshot.matched === 1 ? "" : "s"} for "${query}".`);
        const previous = tab.lastSnapshot;
        let body = snapshot.text || "(No accessible content matched.)";
        let change: { added: number; removed: number } | undefined;
        let bodyTruncated = snapshot.truncated;
        if (diffRequested) {
          if (!previous) {
            lines.push("No previous snapshot in this tab, so this one is the baseline.");
          } else if (previous.loaderId !== tab.loaderId) {
            lines.push("The page navigated since the previous snapshot, so this one is the new baseline.");
          } else {
            const delta = diffSnapshots(previous.lines, snapshot.allLines);
            lines.push(describeDiff(delta));
            change = { added: delta.added, removed: delta.removed };
            if (delta.coarse) {
              bodyTruncated ||= snapshot.truncated;
            } else {
              const kept: string[] = [];
              let length = 0;
              for (const line of delta.lines) {
                if (length + line.length + 1 > clampSnapshotChars(params["maxChars"])) { bodyTruncated = true; break; }
                kept.push(line);
                length += line.length + 1;
              }
              body = kept.length ? kept.join("\n") : "(No lines changed.)";
              if (delta.omitted) lines.push(`${delta.omitted} more changed line${delta.omitted === 1 ? "" : "s"} were left out; read the page with snapshot after an action that changes less.`);
            }
          }
        }
        // Only a whole unfiltered snapshot can be a baseline.
        if (!query && !selector && params["interactive"] !== true && depthFrom(params["depth"]) === undefined) {
          tab.lastSnapshot = { loaderId: tab.loaderId, lines: snapshot.allLines };
        }
        lines.push("", pageBoundary(nonce, origin, body));
        if (bodyTruncated) lines.push(TRUNCATED_NOTE);
        if (snapshot.depthLimited) lines.push(DEPTH_NOTE);
        return {
          text: lines.join("\n"),
          details: {
            action, tab: this.#tabDetails(tab), lines: snapshot.lines, truncated: bodyTruncated,
            ...(snapshot.depthLimited ? { depthLimited: true } : {}),
            ...(diffRequested ? { diff: { baseline: !previous || previous.loaderId !== tab.loaderId, ...(change ?? { added: 0, removed: 0 }) } } : {}),
            boundary: { nonce, origin },
          },
        };
      }
      case "act": return this.#act(owner, params, context.cwd);
      case "text": return this.#text(owner, params);
      case "screenshot": return this.#screenshot(owner, params, context.cwd);
      case "console": return this.#console(owner, params);
      case "get": return this.#get(owner, params);
      case "is": return this.#is(owner, params);
      case "network": return this.#network(owner, params, context.cwd);
      case "performance": return this.#performance(owner, params);
      case "storage": return this.#storage(owner, params);
      case "resize": return this.#resize(owner, params);
      case "handoff": return this.#handoff(owner, params);
      case "secret": return this.#secret(owner, params);
      case "steps": return this.#steps(owner, params, context.cwd);
    }
  }

  // ── Operator handoff ──────────────────────────────────────────────────────

  /** Give one tab to the operator and wait for them. The live view forwards their input to that tab only;
   * the call returns what the page looks like once they continue, or why they did not. */
  async #handoff(owner: string, params: Record<string, unknown>): Promise<BrowserToolResult> {
    const held = this.#handoffs.get(owner);
    if (held) {
      throw new BrowserToolError(held.by === "operator"
        ? `The operator has control of tab ${held.tabId}. Ask them in chat to continue.`
        : "A handoff is already waiting in this conversation.", 409);
    }
    const tab = this.#tabFor(owner, params["tabId"]);
    this.#live();
    const message = requiredText(params, "message", 500);
    const timeoutMs = handoffTimeoutFrom(params["timeoutMs"]);
    const since = this.#handoffSince();
    // Whoever was watching follows the agent, which is now this tab; an explicit pin is theirs to keep.
    for (const viewer of this.#viewers) if (viewer.owner === owner) viewer.pinned = null;
    let lease!: Handoff;
    const outcome = await new Promise<HandoffOutcome>((resolve) => {
      const timer = this.#drainClock.set(() => {
        const handoff = this.#handoffs.get(owner);
        if (handoff?.since !== since) return;
        if (handoff.settling || handoff.continuePending || handoff.activeInput || handoff.queuedInput || handoff.button || handoff.keyHeld || handoff.activeRelease) {
          this.#retireHandoff(owner, handoff, handoff.outcome ?? (handoff.continuePending ? "continued" : "timeout"));
        } else {
          void this.#settleHandoff(owner, "timeout");
        }
      }, timeoutMs);
      const settlementTimer = this.#drainClock.set(() => {
        const handoff = this.#handoffs.get(owner);
        if (handoff?.since !== since || handoff.settling || handoff.continuePending) return;
        // Close admission synchronously: cleanup is ordered after every admitted input,
        // and no new up can duplicate it or new down arrive after it.
        handoff.inputClosed = true;
        if (handoff.button || handoff.keyHeld || handoff.activeInput || handoff.queuedInput) {
          void this.#enqueueHandoff(handoff, async () => {
            if (!handoff.retired && !handoff.settling) await this.#releaseHandoff(owner, handoff);
          });
        }
      }, timeoutMs - Math.min(HANDOFF_SETTLEMENT_MARGIN_MS, timeoutMs / 2));
      timer.unref?.();
      settlementTimer.unref?.();
      const inputDeadline = new Date(Date.now() + timeoutMs - Math.min(HANDOFF_SETTLEMENT_MARGIN_MS, timeoutMs / 2)).toISOString();
      const handoff: Handoff = { tabId: tab.id, message, since, resolve, by: "agent", timer, settlementTimer, inputDeadline };
      lease = handoff;
      this.#inputOutcomes.delete(tab.id);
      this.#handoffs.set(owner, handoff);
      this.#casts.get(tab.id)?.acks.refresh();
      this.#emitAction(tab, "handoff", `Waiting for you in tab ${tab.id}: ${message}`);
      this.#changed(owner);
    });
    const waited = timeoutMs >= 60_000 ? `${Math.round(timeoutMs / 60_000)} minute${Math.round(timeoutMs / 60_000) === 1 ? "" : "s"}` : `${Math.round(timeoutMs / 1_000)} seconds`;
    let lines: string[];
    const live = this.#instance;
    const current = this.#tabs.get(tab.id);
    if (this.#quarantine.has(tab.id)) {
      lines = [`Operator input is unconfirmed; ${lease.dropped ?? 0} queued input(s) were not dispatched. Tab ${tab.id} is quarantined. Wait for settlement or close the tab.`];
    } else if (lease.inputFailed) {
      lines = [`Browser input failed; its outcome is uncertain. Check the page before trying again.`];
    } else if (lease.retired && lease.dropped) {
      lines = [`Operator input drain expired; ${lease.dropped} queued input(s) were not dispatched. Tab ${tab.id} is back in your control.`];
    } else if (outcome === "continued" && live && !live.connection.closed && current?.owner === owner) {
      await this.#refreshInfo(live, current);
      const snapshot = await this.#snapshot(live, current, { maxChars: PAGE_SNAPSHOT_CHARS });
      const blocked = this.#blockedLine(current);
      lines = [
        `The operator finished in tab ${current.id}.`,
        this.#header(current),
        ...(blocked ? [blocked] : []),
        "",
        pageBoundary(pageNonce(), originOf(current.url), snapshot.text || "(No accessible content matched.)"),
        ...(snapshot.truncated ? [TRUNCATED_NOTE] : []),
        "",
        "The snapshot above is current: act on its refs.",
      ];
    } else if (outcome === "timeout") {
      lines = [`The operator did not take over tab ${tab.id} within ${waited}; they may be away. The tab is back in your control. Ask them in chat with ask_user_question, or stop and report what needs a person.`];
    } else if (outcome === "continued") {
      lines = [`The operator continued, but tab ${tab.id} or the browser is gone now. Call open to start again.`];
    } else if (outcome === "closed") {
      lines = [`Tab ${tab.id} closed while the operator had it. Open a new tab to continue.`];
    } else {
      lines = [`The managed browser stopped while the operator had tab ${tab.id}. Call open to start it again.`];
    }
    return { text: lines.join("\n"), details: { action: "handoff", tab: this.#tabDetails(tab), outcome, quarantined: this.#quarantine.has(tab.id), cancelled: lease.cancelled ?? 0, dropped: lease.dropped ?? 0, uncertain: lease.uncertain ?? this.#quarantine.has(tab.id), releaseUnconfirmed: Boolean(lease.releaseUnconfirmed) } };
  }

  /** Type an operator's stored secret into a field on the origin it belongs to, without ever returning it. */
  async #secret(owner: string, params: Record<string, unknown>): Promise<BrowserToolResult> {
    const tab = this.#tabFor(owner, params["tabId"]);
    const instance = this.#live();
    const store = this.#secrets;
    if (!store) throw new BrowserToolError("Site secrets are not available for this browser.", 409);
    const name = requiredText(params, "name", 60).toLowerCase();
    const secret = await store.find(name);
    if (!secret) {
      const names = (await store.list()).map((entry) => entry.name);
      throw new BrowserToolError(
        names.length
          ? `No site secret named "${name}". Stored names: ${names.join(", ")}. The operator adds them in HUI Settings → Tools → Browser.`
          : `No site secret named "${name}". The operator can store one in HUI Settings → Tools → Browser.`,
        404);
    }
    const { target, label } = this.#target(tab, params["ref"]);
    const objectId = await this.#resolve(instance, tab, { backendNodeId: target.backendNodeId }, label, this.#frame(tab, target.frameId));
    // The field decides where the value goes: its own frame must be the secret's origin.
    const fieldOrigin = await this.#fieldOrigin(instance, tab, target.backendNodeId, target.frameId);
    if (fieldOrigin !== secret.origin) {
      throw new BrowserToolError(
        `The site secret "${name}" belongs to ${secret.origin}, and ${label} is on ${fieldOrigin || "an unknown origin"}. Refusing to type it there.`,
        409);
    }
    const state = await this.#call(instance, tab, objectId, PREPARE_TYPING, [params["append"] === true]);
    if (state === "not-editable") throw new BrowserToolError(`${label} is not a text field. Point ref at the login field itself.`, 409);
    if (state === "read-only") throw new BrowserToolError(`${label} is disabled or read-only.`, 409);
    await instance.connection.send("Input.insertText", { text: secret.value }, tab.session);
    if (params["submit"] === true) await this.#key(instance, tab, parseKey("Enter"));
    this.#emitAction(tab, "type", `Typed the site secret "${name}" into ${label}`);
    return {
      text: `Typed the site secret "${name}" into ${label} on ${secret.origin}${params["submit"] === true ? " and pressed Enter" : ""}. Its value was never shown to you and is not in this result.`,
      details: { action: "secret", tab: this.#tabDetails(tab), name, origin: secret.origin, typed: true, submitted: params["submit"] === true },
    };
  }

  /** The origin of the frame an element lives in: a main-frame node is the tab's document, a child frame is its own. */
  async #fieldOrigin(instance: Instance, tab: Tab, backendNodeId: number, knownFrameId?: string): Promise<string> {
    let frameId = knownFrameId || tab.frameId;
    if (!knownFrameId) {
      try {
        const described = await instance.connection.send("DOM.describeNode", { backendNodeId, depth: 0 }, tab.session);
        const node = isRecord(described["node"]) ? described["node"] : {};
        frameId = str(node["frameId"]) || tab.frameId;
      } catch {
        // Keep the main frame: the value stays on the tab's own origin, which is the strictest guess.
      }
    }
    if (frameId === tab.frameId) return originOf(tab.url);
    const tree = await instance.connection.send("Page.getFrameTree", {}, tab.session).catch(() => undefined);
    const found = frameUrlIn(tree, frameId);
    return originOf(found);
  }

  /** Dependent interactions in one call: menus, hovers and a form submit are transient, and one round
   * trip per step loses them. Each step is an `act` with the same rules, on this call's tab. */
  async #steps(owner: string, params: Record<string, unknown>, cwd: string): Promise<BrowserToolResult> {
    const tab = this.#tabFor(owner, params["tabId"]);
    const steps = params["steps"];
    if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_STEPS) {
      throw new BrowserToolError(`steps must list 1 to ${MAX_STEPS} steps, each with kind and its parameters.`);
    }
    const timeoutMs = params["timeoutMs"];
    const log: string[] = [];
    for (const [index, step] of steps.entries()) {
      const where = `Step ${index + 1}`;
      if (!isRecord(step)) throw new BrowserToolError(`${where} must be an object with kind and its parameters.`);
      const kind = str(step["kind"]);
      if (!(BROWSER_ACT_KINDS as readonly string[]).includes(kind)) {
        throw new BrowserToolError(`${where} needs kind: ${BROWSER_ACT_KINDS.join(", ")}.${log.length ? ` Steps before it: ${log.join("; ")}.` : ""}`);
      }
      try {
        if (this.#quarantine.has(tab.id)) throw new BrowserToolError(`Tab ${tab.id} is quarantined while operator input may still execute. Wait for it to settle or close the tab.`, 409);
        // One tab for the whole sequence: a step never retargets the call.
        const result = await this.#act(owner, { ...step, tabId: tab.id, ...(timeoutMs === undefined ? {} : { timeoutMs: step["timeoutMs"] ?? timeoutMs }) }, cwd);
        log.push(`${index + 1}. ${kind}: ${result.text.split("\n")[0] ?? kind}`);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "the step failed";
        throw new BrowserToolError(`${where} (${kind}) failed: ${reason}${log.length ? `\nSteps that ran: ${log.join("; ")}.` : ""}`, error instanceof BrowserToolError ? error.status : 500);
      }
    }
    return {
      text: [`Ran ${log.length} step${log.length === 1 ? "" : "s"} in tab ${tab.id}.`, this.#header(tab), "", ...log].join("\n"),
      details: { action: "steps", tab: this.#tabDetails(tab), steps: log.length },
    };
  }

  /** Retire synchronously before releasing the lease; unconfirmed held input freezes the tab until disposal. */
  #retireHandoff(owner: string, handoff: Handoff, outcome: HandoffOutcome): void {
    if (handoff.retired || this.#handoffs.get(owner) !== handoff) return;
    handoff.retired = true;
    handoff.settling = true;
    handoff.outcome = outcome;
    if (handoff.timer) this.#drainClock.clear(handoff.timer);
    if (handoff.settlementTimer) this.#drainClock.clear(handoff.settlementTimer);
    if (handoff.drainTimer) this.#drainClock.clear(handoff.drainTimer);
    if (outcome === "timeout" || outcome === "closed" || outcome === "stopped") this.#cancelPendingInput(handoff);
    handoff.dropped = (handoff.dropped ?? 0) + Math.max(0, (handoff.queuedInput ?? 0) - (handoff.activeInput ? 1 : 0));
    const tab = this.#tabs.get(handoff.tabId);
    const snapshot = tab ? this.#instance?.connection.lateInputs(tab.session) : undefined;
    handoff.uncertain = Boolean(handoff.uncertain || (snapshot && (snapshot.completions.length || snapshot.overflow)));
    const heldWithoutRelease = Boolean(handoff.activePress || (handoff.button && handoff.activeRelease !== "pointer") || (handoff.keyHeld && handoff.activeRelease !== "key"));
    handoff.releaseUnconfirmed = Boolean(handoff.releaseUnconfirmed || handoff.button || handoff.keyHeld || handoff.activePress);
    handoff.untrackedRelease ||= heldWithoutRelease || Boolean(handoff.activeRelease && !handoff.activeReleaseTracked);
    if (tab) this.#inputOutcomes.set(tab.id, { cancelled: handoff.cancelled ?? 0, dropped: handoff.dropped, uncertain: handoff.uncertain, releaseUnconfirmed: handoff.releaseUnconfirmed });
    if (tab && tab.owner === owner && snapshot) {
      this.#quarantine.hold(tab.id, { completions: snapshot.completions, releases: [...(snapshot.releases ?? []), ...(handoff.releaseCompletions ?? [])], overflow: snapshot.overflow || Boolean(handoff.untrackedRelease) });
    }
    this.#handoffs.delete(owner);
    this.#casts.get(handoff.tabId)?.acks.refresh();
    handoff.resolve(outcome);
    this.#armIdle(owner);
    if (tab && tab.owner === owner && !handoff.inputFailed) this.#emitAction(tab, "input", this.#quarantine.has(tab.id)
      ? `Input drain expired; ${handoff.dropped} queued input(s) dropped. The tab is quarantined.`
      : `Input drain expired; ${handoff.dropped} queued input(s) dropped.`);
    this.#changed(owner);
  }

  /** Ends the wait exactly once: the call, the timer and a closing tab all take this path. */
  #settleHandoff(owner: string, outcome: HandoffOutcome): Promise<void> {
    const handoff = this.#handoffs.get(owner);
    if (!handoff) return Promise.resolve();
    if (outcome === "closed" || outcome === "stopped") this.#cancelPendingInput(handoff);
    if (handoff.settling) {
      if (outcome === "closed" || outcome === "stopped") handoff.outcome = outcome;
      return handoff.queue ?? Promise.resolve();
    }
    handoff.settling = true;
    handoff.outcome = outcome;
    if (handoff.settlementTimer) this.#drainClock.clear(handoff.settlementTimer);
    return this.#enqueueHandoff(handoff, async () => {
      await this.#releaseHandoff(owner, handoff);
      if (handoff.retired) return;
      if (handoff.timer) this.#drainClock.clear(handoff.timer);
      if (handoff.drainTimer) this.#drainClock.clear(handoff.drainTimer);
      const heldTab = this.#tabs.get(handoff.tabId);
      const inputs = heldTab && this.#instance?.connection.lateInputs(heldTab.session);
      if (heldTab && inputs) {
        this.#quarantine.hold(heldTab.id, { completions: inputs.completions, releases: [...(inputs.releases ?? []), ...(handoff.releaseCompletions ?? [])], overflow: inputs.overflow || Boolean(handoff.untrackedRelease) });
        if (this.#quarantine.has(heldTab.id) || handoff.inputFailed || handoff.cancelled) this.#inputOutcomes.set(heldTab.id, { cancelled: handoff.cancelled ?? 0, dropped: handoff.dropped ?? 0, uncertain: Boolean(handoff.uncertain || inputs.completions.length || inputs.overflow), releaseUnconfirmed: Boolean(handoff.releaseUnconfirmed) });
      }
      outcome = handoff.outcome ?? outcome;
      if (this.#handoffs.get(owner) === handoff) {
        this.#handoffs.delete(owner);
        this.#casts.get(handoff.tabId)?.acks.refresh();
      }
      handoff.resolve(outcome);
      // The conversation is idle again; its tabs keep the ordinary idle clock from here. A tab or
      // browser that just went away has nothing to clock.
      if (outcome !== "closed" && outcome !== "stopped") this.#armIdle(owner);
      // The view's activity line stops claiming the tab is waiting, and a late
      // viewer replays how the wait ended rather than the wait itself.
      const tab = this.#tabs.get(handoff.tabId);
      if (tab && tab.owner === owner && handoff.inputFailed && this.#quarantine.has(tab.id)) {
        this.#emitAction(tab, "input", "This tab is quarantined until input settles or the tab closes.");
      } else if (tab && tab.owner === owner && !handoff.inputFailed && (outcome === "continued" || outcome === "timeout")) {
        // A lease belongs to an agent that was stopped, so finishing it resumes nothing.
        const finished = this.#quarantine.has(tab.id) ? "You finished; this tab is quarantined until input settles or the tab closes." : handoff.by === "operator" ? "You finished; the agent is stopped. Write in chat to continue." : "You finished; the agent is back in control";
        this.#emitAction(tab, "continue", outcome === "continued" ? finished : this.#quarantine.has(tab.id) ? "No answer; this tab is quarantined until input settles or the tab closes." : "No answer; the agent has the tab back");
      }
      this.#changed(owner);
    });
  }

  /** Their keys, through the same CDP input path the agent's actions use. Named keys and single letters
   * and digits arrive as key events; every other character is inserted as text. */
  async #operatorKey(instance: Instance, tab: Tab, key: string, handoff: Handoff): Promise<void> {
    const characters = [...key];
    if (characters.length === 1 && !/^[a-z0-9]$/iu.test(key)) {
      await instance.connection.send("Input.insertText", { text: key }, tab.session, 5_000);
      return;
    }
    let stroke: KeyStroke;
    try {
      stroke = parseKey(key === " " ? "space" : key);
    } catch (error) {
      if (error instanceof KeyParseError) return;
      throw error;
    }
    const base = {
      key: stroke.key, code: stroke.code, modifiers: stroke.modifiers,
      ...(stroke.keyCode ? { windowsVirtualKeyCode: stroke.keyCode, nativeVirtualKeyCode: stroke.keyCode } : {}),
    };
    handoff.keyHeld = true;
    await instance.connection.send("Input.dispatchKeyEvent", {
      type: stroke.text ? "keyDown" : "rawKeyDown", ...base, ...(stroke.text ? { text: stroke.text, unmodifiedText: stroke.text } : {}),
    }, tab.session, 5_000);
    if (handoff.retired) return;
    const before = new Set(instance.connection.lateInputs(tab.session).releases ?? []);
    handoff.activeRelease = "key";
    const release = instance.connection.send("Input.dispatchKeyEvent", { type: "keyUp", ...base }, tab.session, 5_000);
    handoff.activeReleaseTracked = (instance.connection.lateInputs(tab.session).releases ?? []).some((item) => !before.has(item));
    try {
      await release;
      if (!handoff.retired) handoff.keyHeld = false;
    } catch (error) {
      this.#unconfirmedRelease(handoff, error);
      handoff.keyHeld = false;
      throw error;
    } finally {
      handoff.activeRelease = undefined;
      handoff.activeReleaseTracked = undefined;
    }
  }

  /** Tells live viewers what the agent just did; act reports its own, with the pointer position. */
  #narrate(owner: string, action: BrowserAction, params: Record<string, unknown>, result: BrowserToolResult): void {
    const reference = isRecord(result.details["tab"]) ? str(result.details["tab"]["id"]) : "";
    const tab = reference ? this.#tabs.get(reference) : undefined;
    if (!tab || tab.owner !== owner) return;
    const blank = tab.url === "about:blank";
    const caption: Partial<Record<BrowserAction, string>> = {
      open: blank ? "Opened a blank tab" : `Opened ${tab.url}`,
      navigate: `Navigated to ${tab.url}`,
      back: "Went back",
      forward: "Went forward",
      reload: "Reloaded the page",
      focus: `Switched to ${tab.id}`,
      snapshot: "Read the page",
      text: typeof params["selector"] === "string" ? `Read the text of ${params["selector"]}` : "Read the page text",
      screenshot: "Took a screenshot",
      console: "Read the console",
      steps: "Ran a sequence of steps",
      secret: `Typed the site secret "${clip(str(params["name"]), 60)}"`,
      resize: typeof params["width"] === "number" && typeof params["height"] === "number"
        ? `Resized the viewport to ${params["width"]}×${params["height"]}`
        : "Restored the default viewport",
    };
    const text = caption[action];
    if (text) this.#emitAction(tab, action, text);
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  async #ensure(settings: BrowserSettings): Promise<Instance> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (this.#stopping) await this.#stopping;
      const instance = this.#instance;
      if (instance) {
        if (!instance.connection.closed && instance.headless === settings.headless && instance.configuredPath === settings.executablePath) return instance;
        await this.stop();
        continue;
      }
      if (!this.#starting) {
        const generation = this.#generation;
        this.#starting = this.#launch(settings, generation).finally(() => {
          this.#starting = undefined;
        });
      }
      return await this.#starting;
    }
    throw new BrowserToolError("The managed browser could not be restarted with the current settings.", 409);
  }

  async #launch(settings: BrowserSettings, generation: number): Promise<Instance> {
    const resolution = await resolveBrowserExecutable(settings.executablePath, this.#probe);
    if (!resolution.executable) {
      this.#fail(resolution.error, settings);
      throw new BrowserToolError(`${resolution.error} Configure it in HUI Settings → Tools → Browser.`, 409);
    }
    const executable = resolution.executable;
    if (!settings.headless && this.#probe.platform === "linux" && !this.#env["DISPLAY"] && !this.#env["WAYLAND_DISPLAY"]) {
      this.#fail("A visible browser window needs a display, and the HUI gateway has none. Turn headless back on in Settings → Tools → Browser.", settings);
      throw new BrowserToolError(this.#lastError, 409);
    }
    await mkdir(this.#profileDir, { recursive: true });
    const child = spawn(executable.path, browserLaunchArguments({
      profileDir: this.#profileDir,
      headless: settings.headless,
      ...this.#window,
      noSandbox: process.getuid?.() === 0,
    }), {
      stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
      env: browserEnvironment(this.#env),
      // POSIX: the browser leads its own process group, so a stop can reach Chromium's own children, which are
      // grandchildren to HUI. Windows has no group here and keeps spawning the browser exactly as it always has.
      detached: process.platform !== "win32",
    });
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-8_192);
    });
    let onExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
    let onError: ((error: Error) => void) | undefined;
    const failed = new Promise<never>((_resolve, reject) => {
      onExit = (code, signal) => reject(new BrowserToolError(startupFailure(executable.name, code, signal, stderr), 502));
      onError = (error) => reject(new BrowserToolError(`${executable.name} could not be started: ${error.message}`, 502));
      child.once("exit", onExit);
      child.once("error", onError);
    });
    failed.catch(() => undefined);
    const writer = child.stdio[3];
    const reader = child.stdio[4];
    if (!writer || !reader) {
      // Nothing can be driven over a missing pipe, and `#instance` is never assigned: this is the only place that can
      // wait for the tree the spawn already started.
      const survivors = await reapReport(this.#signalTree(child, "SIGKILL"));
      throw new BrowserToolError(`${executable.name} did not expose a DevTools pipe.${survivors}`, 502);
    }
    const connection = new CdpConnection(writer as Writable, reader as Readable);
    const instance: Instance = {
      child,
      connection,
      headless: settings.headless,
      configuredPath: settings.executablePath,
      executable,
      version: executable.name,
      userAgent: "",
      startedAt: new Date().toISOString(),
      startup: new Set(),
      startupCleaned: false,
      state: EMPTY_BROWSER_STATE,
      seeded: new Set(),
      capturedAt: new Map(),
    };
    // Subscribe before discovery: Chromium reports existing targets immediately.
    connection.on((event) => this.#onEvent(instance, event));
    // The readiness deadline is the one launch failure that leaves the browser running and its pipe open: recording it
    // here is what lets the catch below report the child it had to kill for it, instead of a bare timeout with no output.
    let stalledByDeadline = false;
    const readiness = connection.send("Browser.getVersion", {}, undefined, this.#launchTimeoutMs).catch((error: unknown) => {
      stalledByDeadline = !connection.closed && deadlineExpired(error, "Browser.getVersion");
      throw error;
    });
    try {
      const version = await Promise.race([readiness, failed]);
      instance.version = str(version["product"]) || executable.name;
      instance.userAgent = str(version["userAgent"]);
      await Promise.race([connection.send("Target.setDiscoverTargets", { discover: true }), failed]);
      await connection.send("Browser.setDownloadBehavior", { behavior: "deny" }).catch(() => undefined);
      const targets = await Promise.race([connection.send("Target.getTargets"), failed]);
      for (const info of Array.isArray(targets["targetInfos"]) ? targets["targetInfos"].filter(isRecord) : []) {
        if (info["type"] === "page" && str(info["url"]) === "about:blank") instance.startup.add(str(info["targetId"]));
      }
      await this.#seed(instance);
      if (generation !== this.#generation) throw new BrowserToolError("The managed browser was stopped while it was starting.", 409);
    } catch (error) {
      const connectionDied = connection.closed;
      connection.close();
      // Chromium's pipe closes before Node reaps the process, so give the exit a
      // moment: its status and stderr explain the failure (another Chrome owns
      // the profile, the process crashed) instead of the bare connection error.
      if (connectionDied && child.exitCode === null && child.signalCode === null) {
        await Promise.race([failed.catch(() => undefined), delay(1_000)]);
      }
      // Whether the browser was still running *before* the tree below is reaped: SIGKILL gives every child an exit status,
      // so asking afterwards cannot tell a browser that crashed on its own from one this launch had to kill.
      const aliveUntilReaped = child.exitCode === null && child.signalCode === null;
      // This launch started a tree that `stop()` cannot reach, because `#instance` is never assigned: reaping it here,
      // and waiting for it, is the only thing that keeps a failed launch from writing its profile afterwards.
      const survivors = await reapReport(this.#signalTree(child, "SIGKILL"));
      const died = child.exitCode !== null || child.signalCode !== null;
      const message = aliveUntilReaped && stalledByDeadline && error instanceof Error
        ? stalledStartup(error.message, executable.name, stderr)
        : died
          ? startupFailure(executable.name, child.exitCode, child.signalCode, stderr)
          : error instanceof Error ? error.message : "The managed browser could not be started.";
      // A tree that outlived SIGKILL is reported with its pids: the profile is not free to remove either. Settings shows
      // what the caller is told, so the report is completed once here rather than appended only to the throw.
      const report = survivors ? `${message}${survivors}` : message;
      this.#fail(report, settings);
      if (survivors) throw new BrowserToolError(report, 502);
      if (died || !(error instanceof BrowserToolError)) throw new BrowserToolError(report, 502);
      throw error;
    } finally {
      if (onExit) child.off("exit", onExit);
      if (onError) child.off("error", onError);
    }
    child.once("exit", (code, signal) => this.#onExit(instance, code, signal));
    this.#instance = instance;
    this.#lastError = "";
    this.#changed();
    return instance;
  }

  // ── Mirrored state ─────────────────────────────────────────────────────────

  /** A launching profile starts from what the mirror holds, then from whatever was imported while this browser was
   * stopped: every cookie now, each origin's storage when that origin is first visited. The import is merged into the
   * mirror's cookies by capture time and pushed as one set, so an older parked cookie never overwrites a rotated one
   * the mirror holds; its file goes only after that push resolved. Best effort throughout: neither store answering
   * never keeps a page from loading. */
  async #seed(instance: Instance): Promise<void> {
    if (!this.#mirror && !this.#pending) return;
    const mirrored = this.#mirror ? await this.#mirror.read().catch(() => EMPTY_BROWSER_STATE) : EMPTY_BROWSER_STATE;
    if (this.#mirror) {
      this.#mirrorTimer ??= setInterval(() => {
        const running = this.#instance;
        if (running) for (const tab of this.#tabs.values()) void this.#capture(running, tab);
      }, MIRROR_CAPTURE_MS);
      this.#mirrorTimer.unref();
    }
    const pending = this.#pending;
    if (!pending) {
      instance.state = mirrored;
      if (mirrored.cookies.length) await this.#setCookies(instance, mirrored.cookies);
      return;
    }
    // The whole pending path is one transaction: nothing can park between this read and the remove that follows the
    // push, so an import either reaches this launch or waits for the next one — it is never deleted unapplied.
    await this.#pendingTransaction(async () => {
      const parked = await pending.read().catch(() => EMPTY_BROWSER_STATE);
      // An import that expired while it waited is done with: nothing to push, and nothing to keep.
      const imported = parked.cookies.filter((cookie) => !expired(cookie, Date.now()));
      const merged = mergeBrowserState({ cookies: mirrored.cookies, origins: [] }, { cookies: imported, origins: [] });
      // What this profile holds: the mirror's state with the import on top, so a capture hands both back.
      instance.state = { cookies: merged.cookies, origins: mirrored.origins };
      if (merged.cookies.length && !await this.#setCookies(instance, merged.cookies)) return;
      await pending.remove().catch(() => undefined);
    });
  }

  /** Writes cookies into a launching profile at browser scope; false when the browser did not take them. The file an
   * import waits in is only removed once this resolved. */
  async #setCookies(instance: Instance, cookies: StoredCookie[]): Promise<boolean> {
    return instance.connection.send("Storage.setCookies", { cookies: cdpCookies(cookies) }, undefined, 10_000)
      .then(() => true, () => false);
  }

  /** Writes one origin's stored state into a hidden tab of that origin, before the agent's tab goes there. */
  async #seedOrigin(instance: Instance, origin: string | undefined): Promise<void> {
    if (!origin || !this.#mirror || instance.seeded.has(origin)) return;
    instance.seeded.add(origin);
    const stored = instance.state.origins.find((entry) => entry.origin === origin);
    if (!stored || (!stored.localStorage.length && !stored.indexedDB.length)) return;
    let targetId = "";
    try {
      const created = await instance.connection.send("Target.createTarget", {
        url: "about:blank",
        ...(instance.headless ? { newWindow: true, ...this.#window } : {}),
      });
      targetId = str(created["targetId"]);
      const attached = await instance.connection.send("Target.attachToTarget", { targetId, flatten: true });
      const session = str(attached["sessionId"]);
      // This hidden tab asks the origin for its own storage, so it says what any
      // other tab of this browser says: the same agent and the same screen, or the
      // one visible page would have told the site something its neighbour denies.
      await instance.connection.send("Page.enable", {}, session).catch(() => undefined);
      if (instance.headless) {
        const placement = await this.#placeWindow(instance, targetId, this.#window);
        const identity = userAgentOverride({ product: instance.version, userAgent: instance.userAgent });
        await Promise.all([
          instance.connection.send("Emulation.setDeviceMetricsOverride", deviceMetrics(this.#window, placement), session),
          ...(identity ? [instance.connection.send("Emulation.setUserAgentOverride", identity, session)] : []),
        ]);
      }
      // This hidden tab is nobody's tab: it gets a world of HUI's own in its own document,
      // created again whenever the navigation below has replaced the one it cached.
      const tree = await instance.connection.send("Page.getFrameTree", {}, session);
      const frameTree = isRecord(tree["frameTree"]) ? tree["frameTree"] : {};
      const frame = isRecord(frameTree["frame"]) ? frameTree["frame"] : {};
      const probe: ProbeFrame = { session, frameId: str(frame["id"]), worlds: new Map() };
      await instance.connection.send("Page.navigate", { url: origin }, session, 20_000);
      // Storage belongs to the document's origin: writing before this tab holds that origin writes nowhere.
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const href = await this.#evaluate(instance, probe, "location.href")
          .then((result) => str(isRecord(result["result"]) ? result["result"]["value"] : undefined))
          .catch(() => "");
        if (isHttpOrigin(href) === origin) break;
        await delay(100);
      }
      const payload = { localStorage: stored.localStorage.map(({ key, value }) => [key, value ?? ""]), indexedDB: stored.indexedDB };
      await this.#evaluate(instance, probe, `(${STATE_SEED})(${JSON.stringify(payload)})`, { awaitPromise: true, timeoutMs: 20_000 });
    } catch {
      // A page that refuses storage still browses; this origin is simply not seeded.
    } finally {
      if (targetId) await instance.connection.send("Target.closeTarget", { targetId }).catch(() => undefined);
    }
  }

  /** Reads what this browser holds — the cookie jar, and one tab's localStorage and IndexedDB — into its state, and
   * hands that to the mirror. */
  async #capture(instance: Instance, tab: Tab, force = false): Promise<void> {
    if (!this.#mirror || this.#instance !== instance) return;
    const at = Date.now();
    const origin = isHttpOrigin(tab.url);
    if (!force && at - (instance.capturedAt.get(origin ?? "") ?? 0) < CAPTURE_INTERVAL_MS) return;
    instance.capturedAt.set(origin ?? "", at);
    const origins: StoredOrigin[] = [];
    if (origin) {
      try {
        const result = await this.#evaluate(instance, this.#frame(tab), `(${STATE_CAPTURE})()`, { awaitPromise: true, timeoutMs: 20_000 });
        const value = isRecord(result["result"]) ? result["result"]["value"] : undefined;
        if (isRecord(value)) origins.push(capturedOrigin(origin, at, value));
      } catch {
        // A page mid-navigation has no storage to read yet.
      }
    }
    let cookies = instance.state.cookies;
    try {
      const result = await instance.connection.send("Storage.getCookies", {}, undefined, 5_000);
      cookies = capturedCookies((Array.isArray(result["cookies"]) ? result["cookies"] : []).filter(isRecord), at);
    } catch {
      // The browser may have gone between the call and the capture; what it had stays.
    }
    instance.state = trimBrowserState(mergeBrowserState(instance.state, { cookies, origins }));
    this.#mirror.write(instance.state);
  }

  async #shutdown(instance: Instance): Promise<void> {
    this.#stopMirrorClock();
    await Promise.all([...this.#handoffs.keys()].map((owner) => this.#settleHandoff(owner, "stopped")));
    // What this profile holds is the last thing the mirror can learn from it.
    await Promise.all([...this.#tabs.values()].map((tab) => this.#capture(instance, tab, true)));
    if (this.#instance === instance) this.#instance = undefined;
    this.#forgetTabs();
    this.#changed();
    const child = instance.child;
    const exited = child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve()
      : new Promise<void>((resolveExit) => child.once("exit", () => resolveExit()));
    // Browser.close lets Chromium flush cookies and the profile cleanly, and shut its own children down itself.
    void instance.connection.send("Browser.close", {}, undefined, 5_000).catch(() => undefined);
    // The browser process gets the close grace; past it its whole tree goes. Either way this returns only once nothing
    // of that tree is left running, because Chromium's own children outlive the browser process and the profile they
    // write is not removable until they are gone.
    let killed: Promise<void> | undefined;
    const kill = setTimeout(() => {
      killed = this.#signalTree(child, "SIGKILL");
      killed.catch(() => undefined);
    }, BROWSER_CLOSE_GRACE_MS);
    await exited;
    clearTimeout(kill);
    // `Browser.close` has been sent, so the connection has no use left: closing it before the tree is waited on is what
    // keeps a tree that outlives SIGKILL from throwing past this close and leaving its listeners on a discarded instance.
    instance.connection.close();
    await (killed ?? this.#signalTree(child, "SIGKILL"));
  }

  /** Signals a managed browser's whole process tree and resolves only once nothing of it is left running.
   *
   * On POSIX that tree is the browser's process group, which it leads because HUI spawns it detached: Chromium's own
   * children — its network service, GPU, zygote, renderers and crashpad handler — are grandchildren to HUI, keep
   * flushing the profile after the browser process exits, and are signalled and observed here too. Windows has no
   * process group here, so it keeps signalling the browser process alone, exactly as it always has. A tree that
   * outlives the bound is an error naming the pids still in it: this never resolves early and never continues. */
  async #signalTree(child: ChildProcess, signal: NodeJS.Signals): Promise<void> {
    const pgid = child.pid;
    if (pgid === undefined || process.platform === "win32") {
      try { child.kill(signal); } catch { /* already gone */ }
      return;
    }
    try { process.kill(-pgid, signal); } catch { /* the whole group is already gone */ }
    const deadline = Date.now() + TREE_EXIT_TIMEOUT_MS;
    while (groupAlive(pgid)) {
      if (Date.now() >= deadline) {
        const survivors = await survivingGroupPids(pgid);
        // It may have gone while its members were read: then the state this waits on holds after all.
        if (!groupAlive(pgid)) return;
        throw new BrowserToolError(`The managed browser's process group ${pgid} survived ${signal} (pids: ${survivors.join(", ")}), so its profile cannot be removed while they run.`, 500);
      }
      await delay(TREE_EXIT_POLL_MS);
    }
  }

  #onExit(instance: Instance, code: number | null, signal: NodeJS.Signals | null): void {
    instance.connection.close("The managed browser exited.");
    if (this.#instance !== instance) return;
    this.#instance = undefined;
    this.#forgetTabs();
    this.#changed();
    this.#fail(`The managed browser exited unexpectedly (${code !== null ? `code ${code}` : signal ?? "no exit status"}). It starts again on the next browser action.`, {
      enabled: true, headless: instance.headless, executablePath: instance.configuredPath,
    });
  }

  #stopMirrorClock(): void {
    if (!this.#mirrorTimer) return;
    clearInterval(this.#mirrorTimer);
    this.#mirrorTimer = undefined;
  }

  #fail(message: string, settings: LaunchSettings): void {
    this.#lastError = message;
    this.#lastErrorKey = settingsKey(settings);
  }

  #forgetTabs(): void {
    for (const owner of [...this.#handoffs.keys()]) this.#settleHandoff(owner, "stopped");
    this.#tabs.clear();
    this.#byTarget.clear();
    this.#bySession.clear();
    this.#current.clear();
    for (const cast of this.#casts.values()) cast.acks.dispose();
    this.#casts.clear();
    this.#lastActions.clear();
    for (const timer of this.#idle.values()) clearTimeout(timer);
    this.#idle.clear();
  }

  // ── Live view ─────────────────────────────────────────────────────────────

  /** Coalesces bursts of tab changes into one state message per viewer. */
  #changed(owner?: string): void {
    if (owner === undefined) this.#changedAll = true;
    else this.#changedOwners.add(owner);
    if (this.#changeQueued) return;
    this.#changeQueued = true;
    queueMicrotask(() => {
      this.#changeQueued = false;
      const all = this.#changedAll;
      const owners = new Set(this.#changedOwners);
      this.#changedAll = false;
      this.#changedOwners.clear();
      for (const viewer of [...this.#viewers]) if (all || owners.has(viewer.owner)) this.#syncViewer(viewer);
    });
  }

  #notify(viewer: Viewer, deliver: (listener: BrowserViewListener) => void): void {
    try {
      deliver(viewer.listener);
    } catch {
      // A broken viewer must not disturb the browser or other viewers.
    }
  }

  #syncViewer(viewer: Viewer, replay?: BrowserViewAction): void {
    if (viewer.closed) return;
    const current = this.#current.get(viewer.owner) ?? null;
    const pinned = viewer.pinned ? this.#tabs.get(viewer.pinned) : undefined;
    if (!pinned || pinned.owner !== viewer.owner || pinned.id === current) viewer.pinned = null;
    const next = viewer.pinned ?? current;
    const changed = this.#setWatching(viewer, next);
    const instance = this.#instance;
    const handoff = this.#handoffs.get(viewer.owner);
    const state: BrowserViewState = {
      running: instance !== undefined,
      ...(instance ? { mode: instance.headless ? "headless" as const : "windowed" as const } : {}),
      tabs: this.#ownerTabs(viewer.owner).map((tab) => ({ id: tab.id, title: clip(tab.title, 300), url: clip(tab.url, 2_048), quarantined: this.#quarantine.has(tab.id), ...(this.#inputOutcomes.has(tab.id) ? { inputOutcome: this.#inputOutcomes.get(tab.id)! } : {}) })),
      current,
      watching: viewer.watching,
      following: viewer.pinned === null,
      handoff: handoff ? { tabId: handoff.tabId, message: handoff.message, since: handoff.since, by: handoff.by, ...(handoff.inputDeadline ? { inputDeadline: handoff.inputDeadline } : {}) } : null,
    };
    this.#notify(viewer, (listener) => listener.state(state));
    if (replay) this.#notify(viewer, (listener) => listener.action(replay));
    const frame = changed && next ? this.#tabs.get(next)?.frame : undefined;
    if (frame) this.#notify(viewer, (listener) => listener.frame(frame));
  }

  #setWatching(viewer: Viewer, tabId: string | null): boolean {
    if (viewer.watching === tabId) return false;
    if (viewer.watching) this.#releaseCast(viewer.watching);
    viewer.watching = tabId;
    if (tabId) this.#acquireCast(tabId);
    return true;
  }

  #acquireCast(tabId: string): void {
    const tab = this.#tabs.get(tabId);
    const instance = this.#instance;
    if (!tab || !instance) return;
    let cast = this.#casts.get(tabId);
    if (!cast) {
      cast = { viewers: 0, acks: new ScreencastAcks(() => this.#handoffs.get(tab.owner)?.tabId === tab.id ? HANDOFF_FRAME_INTERVAL_MS : FRAME_INTERVAL_MS) };
      this.#casts.set(tabId, cast);
    }
    cast.viewers += 1;
    if (cast.viewers === 1) void this.#startCast(instance, tab);
  }

  #releaseCast(tabId: string): void {
    const cast = this.#casts.get(tabId);
    if (!cast || --cast.viewers > 0) return;
    this.#casts.delete(tabId);
    cast.acks.dispose();
    const tab = this.#tabs.get(tabId);
    const instance = this.#instance;
    if (tab && instance && !instance.connection.closed) {
      void instance.connection.send("Page.stopScreencast", {}, tab.session).catch(() => undefined);
    }
  }

  async #startCast(instance: Instance, tab: Tab): Promise<void> {
    const cast = this.#casts.get(tab.id);
    if (!cast) return;
    // A hidden tab paints nothing. Keep the agent's own tab in front, but only
    // headless: in a visible window this would switch the operator's tab.
    if (instance.headless && this.#current.get(tab.owner) === tab.id) await this.#ensureVisible(instance, tab);
    const deadline = Date.now() + SCREENCAST_START_MS;
    while (this.#casts.get(tab.id) === cast) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return;
      const started = await instance.connection.send("Page.startScreencast", SCREENCAST, tab.session, remaining).then(() => true, () => false);
      if (started) return;
      await delay(SCREENCAST_RETRY_MS);
    }
  }

  #onScreencastFrame(instance: Instance, tab: Tab, params: Record<string, unknown>): void {
    const cast = this.#casts.get(tab.id);
    if (!cast) {
      void instance.connection.send("Page.stopScreencast", {}, tab.session).catch(() => undefined);
      return;
    }
    const data = str(params["data"]);
    const metadata = isRecord(params["metadata"]) ? params["metadata"] : {};
    if (data) {
      const frame: BrowserViewFrame = {
        tabId: tab.id,
        width: Math.round(num(metadata["deviceWidth"])) || this.#window.width,
        height: Math.round(num(metadata["deviceHeight"])) || this.#window.height,
        seq: ++this.#frameSeq,
        image: Buffer.from(data, "base64"),
      };
      tab.frame = frame;
      for (const viewer of this.#viewers) if (viewer.watching === tab.id) this.#notify(viewer, (listener) => listener.frame(frame));
    }
    const ack = params["sessionId"];
    cast.acks.add(() => { void instance.connection.send("Page.screencastFrameAck", { sessionId: ack }, tab.session).catch(() => undefined); });
  }

  #emitAction(tab: Tab, kind: string, text: string, point?: { x: number; y: number }): void {
    const action: BrowserViewAction = {
      tabId: tab.id,
      kind: clip(kind, 64),
      text: clip(text, 300),
      ...(point ? { point: { x: Math.round(point.x), y: Math.round(point.y) } } : {}),
      at: new Date().toISOString(),
    };
    this.#lastActions.set(tab.owner, { tabId: action.tabId, kind: action.kind, text: action.text, at: action.at });
    for (const viewer of this.#viewers) if (viewer.owner === tab.owner) this.#notify(viewer, (listener) => listener.action(action));
  }

  #setInfo(tab: Tab, title: string, url: string): void {
    const nextUrl = url || tab.url;
    if (tab.title === title && tab.url === nextUrl) return;
    tab.title = title;
    tab.url = nextUrl;
    this.#changed(tab.owner);
  }

  #live(): Instance {
    const instance = this.#instance;
    if (!instance || instance.connection.closed) throw new BrowserToolError("The managed browser is not running. Call open to start it.", 409);
    return instance;
  }

  // ── Events and tabs ───────────────────────────────────────────────────────

  /** A link, redirect or script inside an allowed page may still land elsewhere: stop it and leave the tab blank. */
  #blockNavigation(instance: Instance, tab: Tab, url: string): void {
    tab.blocked = url;
    tab.refs.reset();
    void instance.connection.send("Page.stopLoading", {}, tab.session).catch(() => undefined);
    void instance.connection.send("Page.navigate", { url: "about:blank" }, tab.session).catch(() => undefined);
    this.#setInfo(tab, "Blocked by allowed origins", "about:blank");
    this.#emitAction(tab, "blocked", `Blocked ${clip(url, 200)}: not in this browser's allowed origins`);
  }

  /** Refuse an agent-requested navigation outright, before a tab goes anywhere. */
  #assertAllowed(url: string): void {
    if (!allowsUrl(this.#origins, url)) throw new BrowserToolError(blockedOriginMessage(this.#origins, url), 403);
  }

  /** One line for the call that follows a blocked page, then it is reported once. */
  #blockedLine(tab: Tab): string | undefined {
    const blocked = tab.blocked;
    if (!blocked) return undefined;
    tab.blocked = undefined;
    return `This tab tried to reach ${clip(blocked, 300)}, which is not in the browser's allowed origins; the navigation was stopped and the tab was left on about:blank.`;
  }

  #onEvent(instance: Instance, event: CdpEvent): void {
    const params = event.params;
    if (!event.sessionId) {
      const info = isRecord(params["targetInfo"]) ? params["targetInfo"] : undefined;
      switch (event.method) {
        case "Target.targetCreated": {
          if (!info || info["type"] !== "page") break;
          const opener = this.#byTarget.get(str(info["openerId"]));
          if (opener) void this.#adopt(instance, str(info["targetId"]), opener);
          else if (!instance.startupCleaned && str(info["url"]) === "about:blank") instance.startup.add(str(info["targetId"]));
          break;
        }
        case "Target.targetInfoChanged": {
          const tab = info ? this.#byTarget.get(str(info["targetId"])) : undefined;
          if (tab && info) this.#setInfo(tab, str(info["title"]), str(info["url"]));
          break;
        }
        case "Target.targetDestroyed":
          instance.startup.delete(str(params["targetId"]));
          this.#drop(str(params["targetId"]));
          break;
        case "Target.targetCrashed": {
          const tab = this.#byTarget.get(str(params["targetId"]));
          if (tab) tab.crashed = true;
          break;
        }
        case "Target.detachedFromTarget": {
          const tab = this.#bySession.get(str(params["sessionId"]));
          if (tab) this.#drop(tab.targetId);
          break;
        }
      }
      return;
    }
    const tab = this.#bySession.get(event.sessionId);
    if (!tab) return;
    switch (event.method) {
      case "Page.frameNavigated": {
        const frame = isRecord(params["frame"]) ? params["frame"] : undefined;
        // A frame that committed a new document has none of HUI's world left; the next
        // probe there asks for one again.
        if (frame) tab.worlds.delete(str(frame["id"]));
        if (!frame || frame["parentId"]) break;
        const landed = str(frame["url"]);
        if (landed && !allowsUrl(this.#origins, landed)) {
          this.#blockNavigation(instance, tab, landed);
          break;
        }
        this.#setInfo(tab, tab.title, landed);
        const loaderId = str(frame["loaderId"]);
        if (loaderId && loaderId !== tab.loaderId) {
          tab.loaderId = loaderId;
          tab.refs.reset();
        }
        break;
      }
      case "Page.navigatedWithinDocument":
        if (str(params["frameId"]) === tab.frameId) this.#setInfo(tab, tab.title, str(params["url"]));
        break;
      case "Page.screencastFrame":
        this.#onScreencastFrame(instance, tab, params);
        break;
      case "Page.lifecycleEvent":
        if (params["name"] === "load") {
          tab.loaded.push(str(params["loaderId"]));
          if (tab.loaded.length > 16) tab.loaded.shift();
        }
        break;
      case "Page.javascriptDialogOpening": {
        // An unanswered dialog blocks the page and every further input event.
        const type = str(params["type"]) || "dialog";
        const accept = tab.dialogPolicy ? tab.dialogPolicy === "accept" : type === "alert" || type === "beforeunload";
        const summary = `${type} ${JSON.stringify(clip(str(params["message"]), 200))} ${accept ? "accepted" : "dismissed"}`;
        tab.dialogs.push(summary);
        this.#log(tab, "dialog", summary);
        void instance.connection.send("Page.handleJavaScriptDialog", { accept }, tab.session).catch(() => undefined);
        break;
      }
      case "Runtime.consoleAPICalled":
        this.#log(tab, str(params["type"]) || "log", consoleText(params["args"]));
        break;
      case "Runtime.exceptionThrown":
        this.#log(tab, "error", exceptionText(params["exceptionDetails"]));
        break;
      case "Log.entryAdded": {
        const entry = isRecord(params["entry"]) ? params["entry"] : {};
        const url = str(entry["url"]);
        this.#log(tab, str(entry["level"]) || "info", `${str(entry["text"])}${url ? ` (${url})` : ""}`);
        break;
      }
      case "Network.requestWillBeSent": {
        if (!tab.network?.recording) break;
        const request = isRecord(params["request"]) ? params["request"] : {};
        tab.network.record({
          requestId: str(params["requestId"]), url: str(request["url"]), method: str(request["method"]),
          type: str(params["type"]), headers: headerRecord(request["headers"]), at: Date.now(),
        });
        break;
      }
      case "Network.responseReceived": {
        if (!tab.network?.recording) break;
        const response = isRecord(params["response"]) ? params["response"] : {};
        tab.network.record({
          requestId: str(params["requestId"]), status: num(response["status"]), statusText: str(response["statusText"]),
          mimeType: str(response["mimeType"]), responseHeaders: headerRecord(response["headers"]), at: Date.now(),
        });
        break;
      }
      case "Network.loadingFinished":
        if (tab.network?.recording) tab.network.record({ requestId: str(params["requestId"]), bytes: num(params["encodedDataLength"]), at: Date.now() });
        break;
      case "Network.loadingFailed":
        if (tab.network?.recording) tab.network.record({ requestId: str(params["requestId"]), failure: str(params["errorText"]) || "failed", at: Date.now() });
        break;
      case "Inspector.targetCrashed":
        tab.crashed = true;
        break;
    }
  }

  #log(tab: Tab, level: string, text: string): void {
    tab.console.push({ level, text: clip(text, 1_000) });
    if (tab.console.length > CONSOLE_LIMIT) tab.console.splice(0, tab.console.length - CONSOLE_LIMIT);
  }

  /** Popups inherit the opener's conversation. */
  async #adopt(instance: Instance, targetId: string, opener: Tab): Promise<void> {
    if (!targetId || this.#byTarget.has(targetId)) return;
    if (this.#ownerTabs(opener.owner).length >= MAX_TABS_PER_CONVERSATION || this.#tabs.size >= MAX_TABS_TOTAL) {
      this.#log(opener, "warning", "A popup was closed because the tab limit was reached.");
      await instance.connection.send("Target.closeTarget", { targetId }).catch(() => undefined);
      return;
    }
    const popup = await this.#attach(instance, targetId, opener.owner, this.#epoch(opener.owner)).catch(() => undefined);
    // A headless popup opens in its opener's window and hides it. Keep the
    // agent's current tab painting until it focuses the popup.
    if (popup && instance.headless && this.#current.get(opener.owner) === opener.id) await this.#ensureVisible(instance, opener);
  }

  async #attach(instance: Instance, targetId: string, owner: string, epoch: number): Promise<Tab> {
    const connection = instance.connection;
    const attached = await connection.send("Target.attachToTarget", { targetId, flatten: true });
    const session = str(attached["sessionId"]);
    if (!session) throw new BrowserToolError("The browser did not attach to the new tab.", 502);
    const tab: Tab = {
      id: `t${++this.#nextTab}`, targetId, session, frameId: targetId, owner, title: "", url: "about:blank",
      refs: new SnapshotRefs(), loaderId: "", loaded: [], console: [], dialogs: [], dialogPolicy: undefined,
      crashed: false, openedAt: Date.now(), worlds: new Map(),
    };
    this.#tabs.set(tab.id, tab);
    this.#byTarget.set(targetId, tab);
    this.#bySession.set(session, tab);
    try {
      // A headless window is sized and placed before any document the caller
      // asks for: its bounds are what the page's `screenX`/`screenY` and its
      // outer size come from, and a window nobody placed reports the screen's
      // own corner. See `#placeWindow` for the browser that refuses.
      const placement = instance.headless ? await this.#placeWindow(instance, targetId, this.#window) : undefined;
      const identity = instance.headless ? userAgentOverride({ product: instance.version, userAgent: instance.userAgent }) : undefined;
      const [tree] = await Promise.all([
        connection.send("Page.getFrameTree", {}, session),
        connection.send("Page.enable", {}, session),
        connection.send("Page.setLifecycleEventsEnabled", { enabled: true }, session),
        // `Runtime` is not enabled here: HUI's probes run in a world of their own, and a
        // page's console is recorded from the first read of it (see `#recordConsole`).
        connection.send("Log.enable", {}, session),
        // Headless windows include invisible browser chrome; pin the page to
        // the configured size so layouts and screenshots are predictable, and
        // to a screen big enough to hold that window.
        ...(instance.headless ? [connection.send("Emulation.setDeviceMetricsOverride", deviceMetrics(this.#window, placement), session)] : []),
        // The request header, the client hints and `navigator` have to tell one
        // story: only the headless window is told otherwise, because the
        // operator's own Chrome already names itself honestly.
        ...(identity ? [connection.send("Emulation.setUserAgentOverride", identity, session)] : []),
      ]);
      const frameTree = isRecord(tree["frameTree"]) ? tree["frameTree"] : {};
      const frame = isRecord(frameTree["frame"]) ? frameTree["frame"] : undefined;
      if (frame) {
        tab.frameId = str(frame["id"]) || targetId;
        tab.url = str(frame["url"]) || tab.url;
        tab.loaderId = str(frame["loaderId"]);
      }
      // A popup can commit its document before this attach, so its navigation
      // event is already gone: check where it landed instead of only watching.
      if (tab.url !== "about:blank" && !allowsUrl(this.#origins, tab.url)) this.#blockNavigation(instance, tab, tab.url);
      if (epoch !== this.#epoch(owner)) throw new BrowserToolError("This conversation's browser tabs were closed.", 409);
    } catch (error) {
      this.#drop(targetId);
      void connection.send("Target.closeTarget", { targetId }).catch(() => undefined);
      throw error;
    }
    this.#changed(owner);
    return tab;
  }

  /** A window this browser just created is not laid out yet: a page in it reads
   * `screenX === 0` and `screenY === 0`, the screen's own corner, whatever corner
   * the window really sits at. Give it the size the page is pinned to and read
   * back where it landed, so the metrics override can sit the page there. A
   * browser that refuses either command keeps whatever it has: an attach never
   * fails over geometry. */
  async #placeWindow(instance: Instance, targetId: string, size: { width: number; height: number }): Promise<Partial<WindowPlacement>> {
    const connection = instance.connection;
    const opened = await connection.send("Browser.getWindowForTarget", { targetId }).catch((): Record<string, unknown> => ({}));
    const windowId = num(opened["windowId"]);
    if (!windowId) return {};
    await connection.send("Browser.setWindowBounds", { windowId, bounds: { width: size.width, height: size.height } }, undefined, this.#launchTimeoutMs)
      .catch(() => undefined);
    const placed = await connection.send("Browser.getWindowBounds", { windowId }).catch((): Record<string, unknown> => ({}));
    const bounds = isRecord(placed["bounds"]) ? placed["bounds"] : {};
    return { left: num(bounds["left"]), top: num(bounds["top"]) };
  }

  #drop(targetId: string): void {
    const tab = this.#byTarget.get(targetId);
    if (!tab) return;
    // A locally discarded tab may never produce Target.detachedFromTarget.
    this.#instance?.connection.disposeSession(tab.session);
    this.#quarantine.dispose(tab.id);
    this.#inputOutcomes.delete(tab.id);
    if (this.#handoffs.get(tab.owner)?.tabId === tab.id) this.#settleHandoff(tab.owner, "closed");
    this.#tabs.delete(tab.id);
    this.#byTarget.delete(targetId);
    this.#bySession.delete(tab.session);
    const cast = this.#casts.get(tab.id);
    if (cast) {
      cast.acks.dispose();
      this.#casts.delete(tab.id);
    }
    if (this.#current.get(tab.owner) === tab.id) {
      const next = this.#ownerTabs(tab.owner).at(-1);
      if (next) this.#current.set(tab.owner, next.id);
      else this.#current.delete(tab.owner);
    }
    this.#changed(tab.owner);
    this.#stopIfUnused();
  }

  #ownerTabs(owner: string): Tab[] {
    return [...this.#tabs.values()].filter((tab) => tab.owner === owner).sort((a, b) => a.openedAt - b.openedAt);
  }

  #tabFor(owner: string, raw: unknown): Tab {
    if (raw !== undefined && (typeof raw !== "string" || !/^t\d{1,6}$/u.test(raw))) {
      throw new BrowserToolError("tabId must be a tab handle such as t1, as returned by open or tabs.");
    }
    const id = typeof raw === "string" ? raw : this.#current.get(owner);
    const tab = id ? this.#tabs.get(id) : undefined;
    if (!tab || tab.owner !== owner) {
      throw new BrowserToolError(typeof raw === "string"
        ? `Tab ${raw} is not open in this conversation. Call tabs to list your tabs, or open a new one.`
        : "No tab is open in this conversation. Call open with a URL first.", 404);
    }
    if (tab.crashed) throw new BrowserToolError(`Tab ${tab.id} crashed. Close it and open a new tab.`, 409);
    if (this.#current.get(owner) !== tab.id) {
      this.#current.set(owner, tab.id);
      this.#changed(owner);
    }
    return tab;
  }

  #closeStartupPages(instance: Instance): void {
    if (instance.startupCleaned) return;
    instance.startupCleaned = true;
    for (const targetId of instance.startup) {
      if (!this.#byTarget.has(targetId)) void instance.connection.send("Target.closeTarget", { targetId }).catch(() => undefined);
    }
    instance.startup.clear();
  }

  async #refreshInfo(instance: Instance, tab: Tab): Promise<void> {
    // A blocked page is reported as the blank tab this browser left in its place,
    // even if its target still names the refused document for a moment.
    if (tab.blocked) {
      this.#setInfo(tab, "Blocked by allowed origins", "about:blank");
      return;
    }
    try {
      const result = await instance.connection.send("Target.getTargetInfo", { targetId: tab.targetId }, undefined, 5_000);
      const info = isRecord(result["targetInfo"]) ? result["targetInfo"] : undefined;
      if (info) this.#setInfo(tab, str(info["title"]), str(info["url"]));
    } catch {
      // Keep the event-derived title and URL.
    }
  }

  /** Title changes are not reliably reported by events (for example in a
   * background popup); listings read the browser's current target list. */
  async #refreshAll(instance: Instance): Promise<void> {
    try {
      const result = await instance.connection.send("Target.getTargets", {}, undefined, 5_000);
      for (const info of Array.isArray(result["targetInfos"]) ? result["targetInfos"].filter(isRecord) : []) {
        const tab = this.#byTarget.get(str(info["targetId"]));
        if (tab) this.#setInfo(tab, str(info["title"]), str(info["url"]));
      }
    } catch {
      // Keep the event-derived titles and URLs.
    }
  }

  #header(tab: Tab): string {
    return `Tab ${tab.id} · ${clip(tab.title || "Untitled", 200)}\nURL: ${clip(tab.url, 2_048)}`;
  }

  #tabDetails(tab: Tab): { id: string; title: string; url: string } {
    return { id: tab.id, title: clip(tab.title, 200), url: clip(tab.url, 2_048) };
  }

  // ── Navigation ────────────────────────────────────────────────────────────

  /** Observes one tab's main frame from before an action until it settles. */
  #watch(instance: Instance, tab: Tab) {
    const state = { started: false, loader: "", loaded: false, stopped: false, sameDocument: false };
    const waiters = new Set<() => void>();
    const notify = () => {
      for (const waiter of [...waiters]) waiter();
    };
    const off = instance.connection.on((event) => {
      if (event.sessionId !== tab.session) return;
      const params = event.params;
      switch (event.method) {
        case "Page.frameRequestedNavigation":
          if (str(params["frameId"]) === tab.frameId && params["disposition"] === "currentTab") {
            state.started = true;
            notify();
          }
          break;
        case "Page.frameStartedLoading":
          if (str(params["frameId"]) === tab.frameId) {
            state.started = true;
            notify();
          }
          break;
        case "Page.frameNavigated": {
          const frame = isRecord(params["frame"]) ? params["frame"] : undefined;
          if (!frame || frame["parentId"]) break;
          state.started = true;
          state.loader = str(frame["loaderId"]);
          if (params["type"] === "BackForwardCacheRestore" || tab.loaded.includes(state.loader)) state.loaded = true;
          notify();
          break;
        }
        case "Page.navigatedWithinDocument":
          if (str(params["frameId"]) === tab.frameId) {
            state.started = true;
            state.sameDocument = true;
            if (!state.loader) state.loaded = true;
            notify();
          }
          break;
        case "Page.lifecycleEvent":
          if (params["name"] === "load" && state.loader && str(params["loaderId"]) === state.loader) {
            state.loaded = true;
            notify();
          }
          break;
        case "Page.frameStoppedLoading":
          if (str(params["frameId"]) === tab.frameId) {
            state.stopped = true;
            notify();
          }
          break;
      }
    });
    const until = (condition: () => boolean, ms: number) => new Promise<boolean>((resolveWait) => {
      if (condition()) {
        resolveWait(true);
        return;
      }
      let offClose = () => {};
      const finish = (value: boolean) => {
        waiters.delete(check);
        clearTimeout(timer);
        offClose();
        resolveWait(value);
      };
      const check = () => {
        if (condition()) finish(true);
      };
      const timer = setTimeout(() => finish(condition()), ms);
      waiters.add(check);
      offClose = instance.connection.onClose(() => finish(false));
    });
    return {
      state,
      expect(loaderId: string): void {
        state.started = true;
        state.loader = loaderId;
        if (tab.loaded.includes(loaderId)) state.loaded = true;
      },
      started: (ms: number) => until(() => state.started, ms),
      // A cancelled navigation (204, download) stops without committing a document.
      settled: (ms: number) => until(() => state.loaded || (state.stopped && !state.loader), ms),
      dispose: (): void => {
        off();
        waiters.clear();
      },
    };
  }

  async #navigate(instance: Instance, tab: Tab, url: string, timeoutMs: number): Promise<NavigationOutcome> {
    await this.#seedOrigin(instance, isHttpOrigin(url));
    const watch = this.#watch(instance, tab);
    try {
      const result = await instance.connection.send("Page.navigate", { url }, tab.session, timeoutMs + 5_000);
      if (result["isDownload"] === true) {
        throw new BrowserToolError(`${clip(url, 200)} is a download. Downloads are disabled in the managed browser; fetch the file with a command instead.`);
      }
      const errorText = str(result["errorText"]);
      if (errorText) throw new BrowserToolError(`${clip(url, 200)} could not be loaded: ${errorText}.`, 502);
      const loaderId = str(result["loaderId"]);
      if (!loaderId) return { navigated: true, loaded: true, sameDocument: true };
      watch.expect(loaderId);
      const outcome = { navigated: true, loaded: await watch.settled(timeoutMs), sameDocument: false };
      void this.#capture(instance, tab);
      return outcome;
    } finally {
      watch.dispose();
    }
  }

  async #history(owner: string, action: "back" | "forward" | "reload", params: Record<string, unknown>): Promise<BrowserToolResult> {
    const tab = this.#tabFor(owner, params["tabId"]);
    const instance = this.#live();
    const timeoutMs = timeoutFrom(params["timeoutMs"]);
    const connection = instance.connection;
    let trigger: () => Promise<unknown>;
    if (action === "reload") {
      trigger = () => connection.send("Page.reload", {}, tab.session);
    } else {
      const history = await connection.send("Page.getNavigationHistory", {}, tab.session);
      const entries = Array.isArray(history["entries"]) ? history["entries"].filter(isRecord) : [];
      const entry = entries[num(history["currentIndex"]) + (action === "back" ? -1 : 1)];
      if (!entry) throw new BrowserToolError(action === "back" ? "There is no earlier page in this tab's history." : "There is no later page in this tab's history.", 409);
      this.#assertAllowed(str(entry["url"]));
      trigger = () => connection.send("Page.navigateToHistoryEntry", { entryId: entry["id"] }, tab.session);
    }
    const watch = this.#watch(instance, tab);
    let outcome: NavigationOutcome;
    try {
      await trigger();
      const started = await watch.started(2_000);
      outcome = started
        ? { navigated: true, loaded: await watch.settled(timeoutMs), sameDocument: watch.state.sameDocument && !watch.state.loader }
        : { navigated: false, loaded: true, sameDocument: false };
    } finally {
      watch.dispose();
    }
    const verb = action === "reload" ? "Reloaded" : action === "back" ? "Went back in" : "Went forward in";
    return this.#pageResult(instance, tab, action, `${verb} tab ${tab.id}.`, outcome, params);
  }

  async #open(owner: string, params: Record<string, unknown>, settings: BrowserSettings, epoch: number): Promise<BrowserToolResult> {
    const url = normalizeBrowserUrl(params["url"] ?? "about:blank");
    this.#assertAllowed(url);
    const timeoutMs = timeoutFrom(params["timeoutMs"]);
    if (this.#ownerTabs(owner).length >= MAX_TABS_PER_CONVERSATION) {
      throw new BrowserToolError(`This conversation already has ${MAX_TABS_PER_CONVERSATION} tabs open. Close one first.`, 409);
    }
    if (this.#tabs.size >= MAX_TABS_TOTAL) throw new BrowserToolError(`The managed browser already has ${MAX_TABS_TOTAL} tabs open.`, 409);
    // A browser killed between two calls can accept one more write before its
    // pipe reports EOF; drop that dead process and relaunch instead of
    // surfacing the connection error for an open that can still succeed.
    for (let attempt = 0; ; attempt += 1) {
      const instance = await this.#ensure(settings);
      try {
        // Headless windows are free: one per tab keeps every conversation's tab
        // visible, so none stops painting (or stalls input) when another opens.
        // A window that is born at the configured size reports a real `outerWidth`
        // to its very first document; one created unsized reports zero until the
        // browser lays it out, which no real browser ever does.
        const created = await instance.connection.send("Target.createTarget", {
          url: "about:blank",
          ...(instance.headless ? { newWindow: true, ...this.#window } : {}),
        });
        const tab = await this.#attach(instance, str(created["targetId"]), owner, epoch);
        this.#current.set(owner, tab.id);
        this.#changed(owner);
        this.#closeStartupPages(instance);
        const outcome = url === "about:blank"
          ? { navigated: false, loaded: true, sameDocument: false }
          : await this.#navigate(instance, tab, url, timeoutMs);
        return await this.#pageResult(instance, tab, "open", `Opened tab ${tab.id}.`, outcome, params);
      } catch (error) {
        if (attempt > 0 || !(error instanceof CdpError) || !instance.connection.closed) throw error;
        // Another call may already have replaced the dead instance; stopping
        // that replacement would kill a browser someone else is using.
        if (this.#instance === instance) await this.stop();
      }
    }
  }

  async #pageResult(
    instance: Instance,
    tab: Tab,
    action: string,
    lead: string,
    outcome: NavigationOutcome,
    params: Record<string, unknown>,
  ): Promise<BrowserToolResult> {
    const snapshot = await this.#snapshot(instance, tab, {
      interactive: params["interactive"] === true,
      maxChars: params["maxChars"] === undefined ? PAGE_SNAPSHOT_CHARS : clampSnapshotChars(params["maxChars"]),
    });
    const nonce = pageNonce();
    const origin = originOf(tab.url);
    const lines = [lead, this.#header(tab)];
    const blocked = this.#blockedLine(tab);
    if (blocked) lines.push(blocked);
    const antibot = await readAntibotChallenge(instance.connection, tab.session, tab.url);
    if (antibot) lines.push(antibotLine(antibot));
    if (!outcome.loaded) lines.push("The page was still loading when the timeout elapsed; this is its current state.");
    lines.push("", pageBoundary(nonce, origin, snapshot.text || "(The page has no accessible content yet.)"));
    if (snapshot.truncated) lines.push(TRUNCATED_NOTE);
    return {
      text: lines.join("\n"),
      details: { action, tab: this.#tabDetails(tab), loaded: outcome.loaded, truncated: snapshot.truncated, boundary: { nonce, origin }, ...(antibot ? { antibot } : {}) },
    };
  }

  async #snapshot(instance: Instance, tab: Tab, options: SnapshotOptions): Promise<SnapshotResult> {
    let result: SnapshotResult | undefined;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const loaderId = tab.loaderId;
      const tree = await instance.connection.send("Accessibility.getFullAXTree", {}, tab.session);
      await this.#refreshInfo(instance, tab);
      const nodes = Array.isArray(tree["nodes"]) ? tree["nodes"].filter(isRecord) as unknown as AxNode[] : [];
      const inlined = await this.#inlineFrames(instance, tab, nodes);
      result = renderSnapshot(inlined.nodes, tab.refs, { ...options, pageUrl: tab.url, ...(inlined.frameIds.size ? { frameIds: inlined.frameIds } : {}) });
      // A document committed while the tree was read: its refs would be stale.
      if (loaderId === tab.loaderId) break;
      tab.refs.reset();
    }
    return result ?? { text: "", lines: 0, truncated: false, allLines: [] };
  }

  /** One level of child frames is read by frame id and hung under its Iframe node, so a form
   * inside a frame is in the snapshot and its refs carry the frame they belong to. */
  async #inlineFrames(instance: Instance, tab: Tab, nodes: readonly AxNode[]): Promise<{ nodes: AxNode[]; frameIds: Map<string, string> }> {
    const frameIds = new Map<string, string>();
    let tree: Record<string, unknown> | undefined;
    try {
      const result = await instance.connection.send("Page.getFrameTree", {}, tab.session);
      tree = isRecord(result["frameTree"]) ? result["frameTree"] : undefined;
    } catch {
      return { nodes: [...nodes], frameIds };
    }
    const children = Array.isArray(tree?.["childFrames"]) ? tree!["childFrames"] as unknown[] : [];
    if (!children.length) return { nodes: [...nodes], frameIds };
    const merged = [...nodes];
    for (const entry of children) {
      const node = isRecord(entry) ? entry : {};
      const frame = isRecord(node["frame"]) ? node["frame"] : {};
      const frameId = str(frame["id"]);
      if (!frameId || !/^https?:/iu.test(str(frame["url"]))) continue;
      // A frame can still be loading when the main document fires load; give it a moment.
      let childNodes: AxNode[] = [];
      for (let attempt = 0; attempt < 3 && childNodes.length === 0; attempt += 1) {
        if (attempt > 0) await delay(100);
        const childTree = await instance.connection.send("Accessibility.getFullAXTree", { frameId }, tab.session, 5_000).catch(() => undefined);
        childNodes = childTree && Array.isArray(childTree["nodes"]) ? childTree["nodes"].filter(isRecord) as unknown as AxNode[] : [];
      }
      if (!childNodes.length) continue;
      let ownerId: number | undefined;
      try {
        const owner = await instance.connection.send("DOM.getFrameOwner", { frameId }, tab.session);
        ownerId = typeof owner["backendNodeId"] === "number" ? owner["backendNodeId"] as number : undefined;
      } catch {
        ownerId = undefined;
      }
      const host = ownerId === undefined ? undefined : nodes.find((candidate) => candidate.backendDOMNodeId === ownerId);
      if (!host) continue;
      // Frame trees number their nodes per document; prefix them so they cannot collide.
      const prefix = `f${frameId.slice(0, 8)}:`;
      for (const child of childNodes) {
        const copy: AxNode = {
          ...child,
          nodeId: `${prefix}${child.nodeId}`,
          ...(child.parentId ? { parentId: `${prefix}${child.parentId}` } : {}),
          childIds: (child.childIds ?? []).map((id) => `${prefix}${id}`),
        };
        merged.push(copy);
        frameIds.set(copy.nodeId, frameId);
      }
      const root = childNodes.find((child) => !child.parentId);
      if (root) host.childIds = [...(host.childIds ?? []), `${prefix}${root.nodeId}`];
    }
    return { nodes: merged, frameIds };
  }

  // ── Interaction ───────────────────────────────────────────────────────────

  #target(tab: Tab, raw: unknown): { ref: string; target: SnapshotTarget; label: string } {
    if (typeof raw !== "string" || !/^e\d{1,7}$/u.test(raw)) throw new BrowserToolError("ref must be an element ref such as e12 from the latest snapshot.");
    const target = tab.refs.target(raw);
    if (!target) {
      throw new BrowserToolError(`Ref ${raw} is not in tab ${tab.id}'s latest snapshot. Take a new snapshot; refs do not carry across pages or tabs.`, 404);
    }
    return { ref: raw, target, label: describeTarget(raw, target) };
  }

  /** A ref as it is now: if its node was replaced, re-bind it to the one element with the same role and name. */
  async #liveTarget(instance: Instance, tab: Tab, raw: unknown): Promise<{ target: SnapshotTarget; label: string; relinked: boolean }> {
    const { ref, target, label } = this.#target(tab, raw);
    if (!target.role || !target.name) return { target, label, relinked: false };
    let attached = false;
    try {
      const objectId = await this.#resolve(instance, tab, { backendNodeId: target.backendNodeId }, label, this.#frame(tab, target.frameId));
      const state = await this.#call(instance, tab, objectId, ELEMENT_STATE);
      attached = !isRecord(state) || state["connected"] !== false;
    } catch {
      attached = false;
    }
    // A detached node can still resolve (the accessibility tree keeps it alive), so ask the page.
    if (attached) return { target, label, relinked: false };
    let candidates: number[] = [];
    try {
      const doc = await instance.connection.send("DOM.getDocument", { depth: 0 }, tab.session);
      const rootId = isRecord(doc["root"]) ? num(doc["root"]["nodeId"]) : 0;
      const found = await instance.connection.send("Accessibility.queryAXTree", { nodeId: rootId, accessibleName: target.name, role: target.role }, tab.session);
      candidates = (Array.isArray(found["nodes"]) ? found["nodes"].filter(isRecord) : [])
        .flatMap((node) => typeof node["backendDOMNodeId"] === "number" ? [node["backendDOMNodeId"] as number] : []);
    } catch {
      candidates = [];
    }
    // The old node can linger in the accessibility tree with no layout; only a
    // candidate the page still lays out may take the ref.
    const visible: number[] = [];
    for (const blackendNodeId of candidates) {
      try {
        const objectId = await this.#resolve(instance, tab, { backendNodeId: blackendNodeId }, label, this.#frame(tab, target.frameId));
        const state = await this.#call(instance, tab, objectId, ELEMENT_STATE);
        if (isRecord(state) && state["connected"] !== false && state["hidden"] !== true) visible.push(blackendNodeId);
      } catch {
        // A candidate the browser cannot resolve is not the replacement.
      }
    }
    if (visible.length === 1) {
      const next = { ...target, backendNodeId: visible[0]! };
      tab.refs.relink(ref, next);
      return { target: next, label, relinked: true };
    }
    throw new BrowserToolError(
      visible.length === 0
        ? `${label} is no longer in the page and nothing with the same role and name is. Take a new snapshot.`
        : `${label} was replaced and ${visible.length} elements now share its role and name, so the ref is ambiguous. Take a new snapshot.`,
      404);
  }

  /** A DOM node as a JS object the page can be asked about, resolved inside HUI's world of
   * the frame it lives in: every object one probe is called on comes from that one world. */
  async #resolve(instance: Instance, tab: Tab, address: NodeAddress, label: string, frame?: ProbeFrame): Promise<string> {
    try {
      const probe = frame ?? await this.#nodeFrame(instance, tab, address);
      const objectId = await this.#inWorld(instance, probe, async (contextId) => {
        const resolved = await instance.connection.send("DOM.resolveNode", { ...address, executionContextId: contextId, objectGroup: OBJECT_GROUP }, tab.session);
        return isRecord(resolved["object"]) ? str(resolved["object"]["objectId"]) : "";
      });
      if (objectId) return objectId;
    } catch {
      // Reported below.
    }
    throw new BrowserToolError(`${label} is no longer in the page. Take a new snapshot.`, 404);
  }

  /** A tab's world in its own document, or in the child frame a snapshot inlined it from. */
  #frame(tab: Tab, frameId?: string): ProbeFrame {
    return { session: tab.session, frameId: frameId ?? tab.frameId, worlds: tab.worlds };
  }

  /** The same, for a node addressed by selector or hit test: only the protocol knows which
   * frame it lives in. */
  async #nodeFrame(instance: Instance, tab: Tab, address: NodeAddress): Promise<ProbeFrame> {
    const described = await instance.connection.send("DOM.describeNode", { ...address, depth: 0 }, tab.session);
    const node = isRecord(described["node"]) ? described["node"] : {};
    return this.#frame(tab, str(node["frameId"]) || undefined);
  }

  /** HUI's world in one frame, created on first use. A frame keeps it until it commits a new
   * document, which `Page.frameNavigated` forgets. */
  async #world(instance: Instance, probe: ProbeFrame): Promise<number> {
    const known = probe.worlds.get(probe.frameId);
    if (known !== undefined) return known;
    const created = await instance.connection.send("Page.createIsolatedWorld", { frameId: probe.frameId, worldName: WORLD_NAME }, probe.session);
    const contextId = num(created["executionContextId"]);
    if (!contextId) throw new BrowserToolError("The browser did not give HUI a world of its own in this page.", 502);
    probe.worlds.set(probe.frameId, contextId);
    return contextId;
  }

  /** Runs one probe inside a frame's own world, and once more in a world created again when
   * the cached one belongs to a document the frame has already replaced. */
  async #inWorld<T>(instance: Instance, probe: ProbeFrame, run: (contextId: number) => Promise<T>): Promise<T> {
    try {
      return await run(await this.#world(instance, probe));
    } catch (error) {
      if (!staleWorld(error)) throw error;
      probe.worlds.delete(probe.frameId);
      return run(await this.#world(instance, probe));
    }
  }

  /** One expression read in HUI's world of a tab's frame, so a page neither sees the probe nor
   * can break it. The result is the protocol's own, `exceptionDetails` and all. */
  async #evaluate(
    instance: Instance,
    probe: ProbeFrame,
    expression: string,
    options: { awaitPromise?: boolean; timeoutMs?: number; settlement?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    return this.#inWorld(instance, probe, (contextId) => instance.connection.send("Runtime.evaluate", {
      expression, returnByValue: true, contextId,
      ...(options.awaitPromise ? { awaitPromise: true } : {}),
    }, probe.session, options.timeoutMs, options.settlement ? { trackSettlement: true } : undefined));
  }

  async #call(instance: Instance, tab: Tab, objectId: string, declaration: string, args: unknown[] = []): Promise<unknown> {
    const result = await instance.connection.send("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: declaration,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
      awaitPromise: true,
    }, tab.session);
    if (isRecord(result["exceptionDetails"])) throw new BrowserToolError(`The page rejected the action: ${exceptionText(result["exceptionDetails"])}`);
    return isRecord(result["result"]) ? result["result"]["value"] : undefined;
  }

  async #box(instance: Instance, tab: Tab, backendNodeId: number, label: string): Promise<number[]> {
    try {
      await instance.connection.send("DOM.scrollIntoViewIfNeeded", { backendNodeId }, tab.session);
    } catch {
      throw new BrowserToolError(`${label} is no longer in the page. Take a new snapshot.`, 404);
    }
    let quads: unknown[] = [];
    try {
      const result = await instance.connection.send("DOM.getContentQuads", { backendNodeId }, tab.session);
      quads = Array.isArray(result["quads"]) ? result["quads"] : [];
    } catch {
      // No layout box; reported below.
    }
    const quad = quads.find((candidate): candidate is number[] =>
      Array.isArray(candidate) && candidate.length === 8 && candidate.every((value) => typeof value === "number") && polygonArea(candidate) > 1);
    if (!quad) throw new BrowserToolError(`${label} has no visible box. It may be hidden, collapsed or outside the page.`, 409);
    return quad;
  }

  async #point(instance: Instance, tab: Tab, target: SnapshotTarget, label: string, requireHit: boolean): Promise<{ x: number; y: number }> {
    const quad = await this.#box(instance, tab, target.backendNodeId, label);
    // A person does not land on the exact centre of a target, and a page can
    // tell when a click does; the point is checked for an overlay as it is,
    // before anything is pressed. Rounded here, so the pixel the overlay check
    // asked about, the pixel the pointer moves to and the pixel it presses on
    // are one and the same.
    const landed = landingPoint(quad, Math.random);
    const point = { x: Math.round(landed.x), y: Math.round(landed.y) };
    // What sits at a page coordinate is the frame element, not the node inside it.
    if (requireHit && !target.frameId) await this.#assertHit(instance, tab, target, label, point.x, point.y);
    return point;
  }

  /** A real mouse click lands on whatever is on top; refuse to click an
   * overlay (cookie banner, modal) instead of the element the agent chose. */
  async #assertHit(instance: Instance, tab: Tab, target: SnapshotTarget, label: string, x: number, y: number): Promise<void> {
    let hitNode: number | undefined;
    try {
      const hit = await instance.connection.send("DOM.getNodeForLocation", {
        x: Math.round(x), y: Math.round(y), includeUserAgentShadowDOM: false, ignorePointerEventsNone: true,
      }, tab.session);
      hitNode = typeof hit["backendNodeId"] === "number" ? hit["backendNodeId"] : undefined;
    } catch {
      return;
    }
    if (hitNode === undefined || hitNode === target.backendNodeId) return;
    // Both objects of one call have to come from the same world, so the hit node is read in
    // the target's frame: the overlay check only runs for a target in this document.
    const frame = this.#frame(tab, target.frameId);
    const element = await this.#resolve(instance, tab, { backendNodeId: target.backendNodeId }, label, frame);
    let other = "";
    try {
      other = await this.#resolve(instance, tab, { backendNodeId: hitNode }, label, frame);
    } catch {
      return;
    }
    if (!other) return;
    const result = await instance.connection.send("Runtime.callFunctionOn", {
      objectId: element, functionDeclaration: CONTAINS_HIT,
      arguments: [{ objectId: other }, { value: Math.round(x) }, { value: Math.round(y) }], returnByValue: true,
    }, tab.session);
    const value = isRecord(result["result"]) ? result["result"]["value"] : undefined;
    if (isRecord(value) && value["contains"] === false) {
      throw new BrowserToolError(`${label} is covered by ${str(value["cover"]) || "another element"}. Close or scroll past the overlay, then take a new snapshot.`, 409);
    }
  }

  /** Moves this tab's pointer to `point` the way a hand does: several eased
   * `mouseMoved` events that carry their own movement, starting wherever the
   * last move left the pointer (the centre of the viewport the first time), so
   * a page sees travel instead of a cursor that appears on its target. */
  async #moveTo(instance: Instance, tab: Tab, point: { x: number; y: number }): Promise<void> {
    let previous = tab.cursor ?? await this.#viewportCentre(instance, tab);
    let moved = false;
    for (const step of cursorPath(previous, point, Math.random)) {
      const x = Math.round(step.x);
      const y = Math.round(step.y);
      // A pointer already on a pixel does not report moving to it.
      if (x === previous.x && y === previous.y) continue;
      // The browser derives `movementX`/`movementY` from the position it last saw, which is why a
      // travel of several steps reports real movement where one jump reported none.
      await instance.connection.send("Input.dispatchMouseEvent", {
        type: "mouseMoved", x, y, button: "none", buttons: 0,
      }, tab.session);
      previous = { x, y };
      moved = true;
    }
    // A pointer parked on the target's own pixel would otherwise report a hover
    // that moved nothing at all, so the last step is repeated: a real pointer
    // still reports the position it settles on.
    if (!moved) {
      await instance.connection.send("Input.dispatchMouseEvent", {
        type: "mouseMoved", x: point.x, y: point.y, button: "none", buttons: 0,
      }, tab.session);
    }
    tab.cursor = { x: point.x, y: point.y };
  }

  /** Where the pointer rests before this tab has moved it: the middle of what
   * the page shows, not a corner nobody would leave it in. */
  async #viewportCentre(instance: Instance, tab: Tab): Promise<{ x: number; y: number }> {
    const metrics = await instance.connection.send("Page.getLayoutMetrics", {}, tab.session).catch(() => undefined);
    const viewport = metrics && isRecord(metrics["cssVisualViewport"]) ? metrics["cssVisualViewport"] : {};
    return { x: Math.round((num(viewport["clientWidth"]) || this.#window.width) / 2), y: Math.round((num(viewport["clientHeight"]) || this.#window.height) / 2) };
  }

  /** Presses and releases at `point`: a click a person made holds the button for
   * a moment, and a double click sends two of them. */
  async #mouse(instance: Instance, tab: Tab, point: { x: number; y: number }, clicks: number): Promise<void> {
    const send = (params: Record<string, unknown>) => instance.connection.send("Input.dispatchMouseEvent", { ...point, ...params }, tab.session);
    for (let count = 1; count <= clicks; count += 1) {
      await send({ type: "mousePressed", button: "left", buttons: 1, clickCount: count });
      await delay(pressDwell(Math.random));
      await send({ type: "mouseReleased", button: "left", buttons: 0, clickCount: count });
    }
  }

  async #key(instance: Instance, tab: Tab, stroke: KeyStroke): Promise<void> {
    const base = {
      modifiers: stroke.modifiers, key: stroke.key, code: stroke.code,
      windowsVirtualKeyCode: stroke.keyCode, nativeVirtualKeyCode: stroke.keyCode,
    };
    await instance.connection.send("Input.dispatchKeyEvent", {
      type: stroke.text ? "keyDown" : "rawKeyDown",
      ...base,
      ...(stroke.text ? { text: stroke.text, unmodifiedText: stroke.text } : {}),
    }, tab.session);
    await instance.connection.send("Input.dispatchKeyEvent", { type: "keyUp", ...base }, tab.session);
  }

  /** Types text as keys, one per character and with a person's pause between
   * them, so a page's `keydown`, `keyup` and `input` handlers all run and see
   * trusted events. Text of no key at all (non-ASCII, IME output) is inserted as
   * that character instead, and a long text arrives in one insertion: the cost
   * of a dispatch per character stops paying for itself past a couple of
   * hundred of them. */
  async #typeText(instance: Instance, tab: Tab, text: string): Promise<void> {
    const characters = [...text];
    if (characters.length > TYPE_AS_KEYS) {
      await instance.connection.send("Input.insertText", { text }, tab.session);
      return;
    }
    for (const [index, character] of characters.entries()) {
      const stroke = characterStroke(character);
      if (stroke) await this.#key(instance, tab, stroke);
      else await instance.connection.send("Input.insertText", { text: character }, tab.session);
      if (index < characters.length - 1) await delay(TYPE_PAUSE_MIN_MS + Math.random() * TYPE_PAUSE_JITTER_MS);
    }
  }

  /** Chooses one option of a single select from the keyboard: type the shortest
   * prefix of its label no other option starts with, or walk to it from Home or
   * End with the shorter run of arrow keys. The page then sees trusted `input`
   * and `change` events, and its own `change` handler runs. Returns the labels
   * the page settles on, or undefined when it did not land on the requested
   * option, so the caller sets it directly instead of leaving a wrong value. */
  async #selectFromKeyboard(instance: Instance, tab: Tab, target: SnapshotTarget, objectId: string, state: SelectState, value: string): Promise<string[] | undefined> {
    const option = state.options.find((candidate) => candidate.value === value || candidate.label === value || candidate.text === value);
    if (!option || state.disabled) return undefined;
    const chosen = option.label || option.value;
    const selectable = state.options.filter((candidate) => !candidate.disabled);
    const position = selectable.findIndex((candidate) => candidate.index === option.index);
    const typed = uniquePrefix(selectable, chosen);
    if (!typed && position < 0) return undefined;
    try {
      await instance.connection.send("DOM.focus", { backendNodeId: target.backendNodeId }, tab.session);
    } catch {
      return undefined;
    }
    if (typed) {
      const characters = [...typed];
      for (const [index, character] of characters.entries()) {
        const stroke = characterStroke(character);
        if (!stroke) return undefined;
        await this.#key(instance, tab, stroke);
        if (index < characters.length - 1) await delay(TYPE_PAUSE_MIN_MS + Math.random() * TYPE_PAUSE_JITTER_MS);
      }
    } else {
      // Home selects the first option and End the last, so reach the chosen
      // option from whichever end needs fewer presses.
      const fromEnd = selectable.length - 1 - position;
      const stop = fromEnd < position ? "End" : "Home";
      const presses = stop === "End" ? fromEnd : position;
      await this.#key(instance, tab, parseKey(stop));
      for (let press = 0; press < presses; press += 1) await this.#key(instance, tab, parseKey(stop === "End" ? "ArrowUp" : "ArrowDown"));
    }
    const after = selectStateOf(await this.#call(instance, tab, objectId, SELECT_STATE));
    if (!after || after.value !== option.value) return undefined;
    return after.selected.length ? after.selected : [chosen];
  }

  /** Chromium stops producing frames for a hidden tab (for example the opener
   * of a popup), and input sent to it then waits for a frame that never comes.
   * Only a hidden tab is brought to the front; a visible one is left alone. */
  async #ensureVisible(instance: Instance, tab: Tab): Promise<void> {
    const result = await this.#evaluate(instance, this.#frame(tab), "document.visibilityState", { timeoutMs: 5_000 })
      .catch(() => undefined);
    const state = result && isRecord(result["result"]) ? result["result"]["value"] : undefined;
    if (state !== "visible") await instance.connection.send("Page.bringToFront", {}, tab.session).catch(() => undefined);
  }

  async #perform(instance: Instance, tab: Tab, kind: BrowserActKind, params: Record<string, unknown>, cwd: string): Promise<{ text: string; point?: { x: number; y: number } }> {
    if (kind !== "wait") await this.#ensureVisible(instance, tab);
    switch (kind) {
      case "click": {
        const { target, label, relinked } = await this.#liveTarget(instance, tab, params["ref"]);
        const objectId = await this.#resolve(instance, tab, { backendNodeId: target.backendNodeId }, label, this.#frame(tab, target.frameId));
        const state = await this.#call(instance, tab, objectId, ELEMENT_STATE);
        if (isRecord(state) && state["hidden"] === true) throw new BrowserToolError(`${label} is not visible; scroll it into view or take a new snapshot.`, 409);
        if (isRecord(state) && state["disabled"] === true) throw new BrowserToolError(`${label} is disabled; nothing was clicked.`, 409);
        const point = await this.#point(instance, tab, target, label, true);
        await this.#moveTo(instance, tab, point);
        await this.#mouse(instance, tab, point, params["double"] === true ? 2 : 1);
        return { text: `${params["double"] === true ? "Double-clicked" : "Clicked"} ${label}.${relinked ? RELINKED_NOTE : ""}`, point };
      }
      case "hover": {
        const { target, label, relinked } = await this.#liveTarget(instance, tab, params["ref"]);
        const point = await this.#point(instance, tab, target, label, false);
        await this.#moveTo(instance, tab, point);
        return { text: `Hovered ${label}.${relinked ? RELINKED_NOTE : ""}`, point };
      }
      case "type": {
        const text = params["text"];
        if (typeof text !== "string" || text.length > 20_000) throw new BrowserToolError("text must be a string of at most 20000 characters.");
        const { target, label, relinked } = await this.#liveTarget(instance, tab, params["ref"]);
        const objectId = await this.#resolve(instance, tab, { backendNodeId: target.backendNodeId }, label, this.#frame(tab, target.frameId));
        const state = await this.#call(instance, tab, objectId, PREPARE_TYPING, [params["append"] === true]);
        if (state === "not-editable") throw new BrowserToolError(`${label} is not a text field. Click it instead, or type into a textbox ref.`, 409);
        if (state === "read-only") throw new BrowserToolError(`${label} is disabled or read-only.`, 409);
        if (text) await this.#typeText(instance, tab, text);
        if (params["submit"] === true) await this.#key(instance, tab, parseKey("Enter"));
        return { text: `Typed ${[...text].length} character${[...text].length === 1 ? "" : "s"} into ${label}${params["submit"] === true ? " and pressed Enter" : ""}.${relinked ? RELINKED_NOTE : ""}` };
      }
      case "press": {
        const raw = params["key"];
        if (typeof raw !== "string") throw new BrowserToolError("key must be a key name such as Enter, Tab, ArrowDown or Control+A.");
        let stroke: KeyStroke;
        try {
          stroke = parseKey(raw);
        } catch (error) {
          throw new BrowserToolError(error instanceof KeyParseError ? error.message : "Unknown key.");
        }
        if (params["ref"] !== undefined) {
          const { target, label } = await this.#liveTarget(instance, tab, params["ref"]);
          try {
            await instance.connection.send("DOM.focus", { backendNodeId: target.backendNodeId }, tab.session);
          } catch {
            throw new BrowserToolError(`${label} cannot receive keyboard focus.`, 409);
          }
        }
        await this.#key(instance, tab, stroke);
        return { text: `Pressed ${raw.trim()}.` };
      }
      case "select": {
        const values = params["values"];
        if (!Array.isArray(values) || values.length === 0 || values.length > 20 || !values.every((value) => typeof value === "string" && value.length <= 500)) {
          throw new BrowserToolError("values must list 1 to 20 option values or labels.");
        }
        const { target, label } = await this.#liveTarget(instance, tab, params["ref"]);
        const objectId = await this.#resolve(instance, tab, { backendNodeId: target.backendNodeId }, label, this.#frame(tab, target.frameId));
        // One option of a single select can be chosen the way a person chooses
        // it, so the page's own `input` and `change` handlers run; anything
        // else is set directly below, as before.
        if (values.length === 1) {
          const shape = selectStateOf(await this.#call(instance, tab, objectId, SELECT_STATE));
          if (shape && !shape.multiple) {
            const driven = await this.#selectFromKeyboard(instance, tab, target, objectId, shape, String(values[0]));
            if (driven) return { text: `Selected ${driven.join(", ")} in ${label}.` };
          }
        }
        const result = await this.#call(instance, tab, objectId, SELECT_OPTIONS, [values]);
        if (isRecord(result) && result["error"] === "not-select") throw new BrowserToolError(`${label} is not a native select. Click it and then click the option instead.`, 409);
        if (isRecord(result) && result["error"] === "no-match") {
          const options = Array.isArray(result["options"]) ? result["options"].map(String).join(", ") : "";
          throw new BrowserToolError(`No option of ${label} matches ${values.join(", ")}. Options: ${options}.`, 409);
        }
        const selected = isRecord(result) && Array.isArray(result["selected"]) ? result["selected"].map(String) : [];
        return { text: `Selected ${selected.join(", ") || values.join(", ")} in ${label}.` };
      }
      case "upload": {
        const files = uploadFiles(cwd, params["files"]);
        for (const file of files) {
          const info = await stat(file).catch(() => undefined);
          if (!info?.isFile()) throw new BrowserToolError(`${file} is not a file that can be uploaded.`, 404);
          if (info.size > MAX_UPLOAD_BYTES) throw new BrowserToolError(`${file} is larger than ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB; that is more than the browser uploads in one action.`, 413);
        }
        // A page often hides its file input behind a styled button, so a selector
        // addresses one the snapshot cannot see.
        const selector = typeof params["selector"] === "string" ? params["selector"] : "";
        let objectId: string;
        let label: string;
        if (selector) {
          const nodeId = await this.#elementNode(instance, tab, selector);
          objectId = await this.#resolve(instance, tab, { nodeId }, selector).catch(() => "");
          if (!objectId) throw new BrowserToolError(`No element to upload to at ${selector}.`, 404);
          label = selector;
        } else {
          if (params["ref"] === undefined) throw new BrowserToolError("upload needs ref to the file input, or selector when the page hides it.");
          const live = await this.#liveTarget(instance, tab, params["ref"]);
          objectId = await this.#resolve(instance, tab, { backendNodeId: live.target.backendNodeId }, live.label, this.#frame(tab, live.target.frameId));
          label = live.label;
        }
        const described = await this.#call(instance, tab, objectId, UPLOAD_TARGET);
        if (!isRecord(described)) throw new BrowserToolError(`${label} is not a file input. Point ref at the file input itself, or at its label.`, 409);
        if (described["disabled"] === true) throw new BrowserToolError(`${label} is disabled; nothing was uploaded.`, 409);
        if (files.length > 1 && described["multiple"] !== true) throw new BrowserToolError(`${label} accepts one file, but ${files.length} were given.`, 409);
        try {
          await instance.connection.send("DOM.setFileInputFiles", { files, objectId }, tab.session);
        } catch (error) {
          throw new BrowserToolError(`${label} did not accept the files: ${error instanceof Error ? error.message : "the browser refused"}`, 409);
        }
        const picked = await this.#call(instance, tab, objectId, UPLOAD_FILES);
        const names = Array.isArray(picked) ? picked.map(String) : [];
        if (!names.length) throw new BrowserToolError(`${label} kept no file after the upload; the page may have cleared it.`, 409);
        const shown = names.length > 4 ? [...names.slice(0, 4), `and ${names.length - 4} more`] : names;
        return { text: `Uploaded ${shown.join(", ")} to ${label} (${names.length} file${names.length === 1 ? "" : "s"}).` };
      }
      case "scroll": {
        if (params["ref"] !== undefined) {
          const { target, label } = await this.#liveTarget(instance, tab, params["ref"]);
          await this.#box(instance, tab, target.backendNodeId, label);
          return { text: `Scrolled ${label} into view.` };
        }
        const deltaY = params["deltaY"] ?? 600;
        if (typeof deltaY !== "number" || !Number.isFinite(deltaY) || Math.abs(deltaY) > 20_000) throw new BrowserToolError("deltaY must be a number of pixels between -20000 and 20000.");
        const metrics = await instance.connection.send("Page.getLayoutMetrics", {}, tab.session);
        const viewport = isRecord(metrics["cssVisualViewport"]) ? metrics["cssVisualViewport"] : {};
        // A wheel gesture arrives as several ticks from slightly different
        // points near the middle of the page, not one jump from its exact centre.
        for (const chunk of scrollChunks(deltaY, Math.random)) {
          await instance.connection.send("Input.dispatchMouseEvent", {
            type: "mouseWheel", x: Math.round(num(viewport["clientWidth"]) / 2) + chunk.offsetX, y: Math.round(num(viewport["clientHeight"]) / 2) + chunk.offsetY,
            deltaX: 0, deltaY: chunk.deltaY,
          }, tab.session);
        }
        const position = await this.#evaluate(instance, this.#frame(tab),
          "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done([Math.round(scrollY), Math.round(document.documentElement.scrollHeight), innerHeight]))))",
          { awaitPromise: true, timeoutMs: 5_000 }).catch(() => undefined);
        const value = position && isRecord(position["result"]) ? position["result"]["value"] : undefined;
        const [top, height, visible] = Array.isArray(value) ? value.map(num) : [];
        return { text: `Scrolled by ${deltaY} px at the center of the viewport${top !== undefined ? `; the page is at y=${top} of ${height} (${visible} px visible)` : ""}.` };
      }
      case "wait": return { text: await this.#wait(instance, tab, params) };
    }
  }

  async #wait(instance: Instance, tab: Tab, params: Record<string, unknown>): Promise<string> {
    const conditions = {
      text: optionalText(params, "text", 1_000) ?? null,
      textGone: optionalText(params, "textGone", 1_000) ?? null,
      selector: optionalText(params, "selector", 1_000) ?? null,
      url: optionalText(params, "url", 2_048) ?? null,
    };
    const state = params["state"];
    if (state !== undefined && state !== "visible" && state !== "hidden" && state !== "attached" && state !== "detached") {
      throw new BrowserToolError("state must be visible, hidden, attached or detached.");
    }
    if (state !== undefined && conditions.selector === null) throw new BrowserToolError("wait state needs selector.");
    if (Object.values(conditions).every((value) => value === null)) {
      throw new BrowserToolError("wait needs at least one of text, textGone, selector or url.");
    }
    const timeoutMs = timeoutFrom(params["timeoutMs"]);
    const expression = `(() => {
      const c = ${JSON.stringify(conditions)};
      const state = ${JSON.stringify(state ?? null)};
      const body = document.body ? document.body.innerText : "";
      let elementState = true;
      if (state !== null) {
        const element = document.querySelector(c.selector);
        if (state === "attached") elementState = element !== null;
        else if (state === "detached") elementState = element === null;
        else if (element) {
          const style = getComputedStyle(element);
          const visible = style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
          elementState = state === "visible" ? visible : !visible;
        } else elementState = state === "hidden";
      }
      return (c.text === null || body.includes(c.text)) && (c.textGone === null || !body.includes(c.textGone)) && (state !== null || c.selector === null || document.querySelector(c.selector) !== null) && (c.url === null || location.href.includes(c.url)) && elementState;
    })()`;
    const started = Date.now();
    for (;;) {
      let met = false;
      try {
        const result = await this.#evaluate(instance, this.#frame(tab), expression, { timeoutMs: 5_000 });
        if (isRecord(result["exceptionDetails"])) {
          const message = exceptionText(result["exceptionDetails"]);
          if (/selector/iu.test(message)) throw new BrowserToolError(`selector is not valid CSS: ${message}`);
        } else {
          met = isRecord(result["result"]) && result["result"]["value"] === true;
        }
      } catch (error) {
        if (error instanceof BrowserToolError) throw error;
        // The document is being replaced; poll the next one.
      }
      if (met) return `Waited ${Date.now() - started} ms until the condition was met.`;
      if (Date.now() - started >= timeoutMs || instance.connection.closed) {
        const wanted = [
          ...Object.entries(conditions).filter(([, value]) => value !== null).map(([key, value]) => `${key} ${JSON.stringify(value)}`),
          ...(state !== undefined ? [`state ${JSON.stringify(state)}`] : []),
        ].join(", ");
        throw new BrowserToolError(`Timed out after ${timeoutMs} ms waiting for ${wanted}.`, 408);
      }
      await delay(150);
    }
  }

  async #act(owner: string, params: Record<string, unknown>, cwd: string): Promise<BrowserToolResult> {
    const kind = params["kind"];
    if (typeof kind !== "string" || !(BROWSER_ACT_KINDS as readonly string[]).includes(kind)) {
      throw new BrowserToolError(`act needs kind: ${BROWSER_ACT_KINDS.join(", ")}.`);
    }
    const dialog = params["dialog"];
    if (dialog !== undefined && dialog !== "accept" && dialog !== "dismiss") throw new BrowserToolError("dialog must be accept or dismiss.");
    const tab = this.#tabFor(owner, params["tabId"]);
    const instance = this.#live();
    const timeoutMs = timeoutFrom(params["timeoutMs"]);
    tab.dialogs = [];
    tab.dialogPolicy = dialog;
    const popups: string[] = [];
    const offPopups = instance.connection.on((event) => {
      if (event.sessionId || event.method !== "Target.targetCreated" || !isRecord(event.params["targetInfo"])) return;
      if (str(event.params["targetInfo"]["openerId"]) === tab.targetId) popups.push(str(event.params["targetInfo"]["targetId"]));
    });
    const watch = this.#watch(instance, tab);
    let summary: string;
    let outcome: NavigationOutcome = { navigated: false, loaded: true, sameDocument: false };
    try {
      const performed = await this.#perform(instance, tab, kind as BrowserActKind, params, cwd);
      summary = performed.text;
      this.#emitAction(tab, kind, summary.replace(/\.$/u, ""), performed.point);
      if (kind !== "wait" && (await watch.started(NAVIGATION_START_MS))) {
        const loaded = await watch.settled(timeoutMs);
        outcome = { navigated: true, loaded, sameDocument: watch.state.sameDocument && !watch.state.loader };
      }
    } finally {
      watch.dispose();
      offPopups();
      tab.dialogPolicy = undefined;
      void instance.connection.send("Runtime.releaseObjectGroup", { objectGroup: OBJECT_GROUP }, tab.session).catch(() => undefined);
    }
    await this.#refreshInfo(instance, tab);
    const lines = [summary, this.#header(tab)];
    const blocked = this.#blockedLine(tab);
    if (blocked) lines.push(blocked);
    if (outcome.navigated && outcome.sameDocument) lines.push("The URL changed within the page; existing refs still apply.");
    else if (outcome.navigated && outcome.loaded) lines.push("The page navigated; refs from the previous page no longer apply. Take a new snapshot.");
    else if (outcome.navigated) lines.push("A navigation started but the page was still loading when the timeout elapsed.");
    if (tab.dialogs.length) lines.push(`Dialogs: ${tab.dialogs.join("; ")}.`);
    for (const targetId of popups) {
      const opened = this.#byTarget.get(targetId);
      lines.push(opened ? `New tab ${opened.id} opened. Use focus with tabId ${opened.id} to work in it.` : "A new tab opened; call tabs to see it.");
    }
    return {
      text: lines.join("\n"),
      details: { action: "act", kind, tab: this.#tabDetails(tab), navigated: outcome.navigated, ...(tab.dialogs.length ? { dialogs: tab.dialogs } : {}) },
    };
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  /** A CSS selector's DOM node, for a scoped snapshot or a selector-based read. */
  async #elementNode(instance: Instance, tab: Tab, selector: string): Promise<number> {
    const doc = await instance.connection.send("DOM.getDocument", { depth: 0 }, tab.session);
    const rootId = isRecord(doc["root"]) ? num(doc["root"]["nodeId"]) : 0;
    let nodeId = 0;
    try {
      const found = await instance.connection.send("DOM.querySelector", { nodeId: rootId, selector }, tab.session);
      nodeId = isRecord(found) ? num(found["nodeId"]) : 0;
    } catch (error) {
      throw new BrowserToolError(`selector is not valid CSS: ${error instanceof Error ? error.message : selector}`);
    }
    if (!nodeId) throw new BrowserToolError(`No element matches ${selector}.`, 404);
    return nodeId;
  }

  /** The accessibility node a scoped snapshot starts from. */
  async #snapshotRoot(instance: Instance, tab: Tab, selector: string): Promise<string> {
    const nodeId = await this.#elementNode(instance, tab, selector);
    const partial = await instance.connection.send("Accessibility.getPartialAXTree", { nodeId, fetchRelatives: false }, tab.session);
    const nodes = Array.isArray(partial["nodes"]) ? partial["nodes"].filter(isRecord) : [];
    const rootId = nodes.length > 0 ? str(nodes[0]?.["nodeId"]) : "";
    if (!rootId) throw new BrowserToolError(`No accessible content at ${selector}; it may be hidden.`, 404);
    return rootId;
  }

  /** One element from a ref or a selector, as a JS object the page can be asked about. */
  async #element(instance: Instance, tab: Tab, params: Record<string, unknown>): Promise<{ label: string; objectId?: string }> {
    const ref = params["ref"];
    const selector = optionalText(params, "selector", 1_000);
    if (ref !== undefined && selector) throw new BrowserToolError("Use either ref or selector, not both.");
    if (ref === undefined && !selector) throw new BrowserToolError("Needs a ref from the latest snapshot or a CSS selector.");
    if (ref !== undefined) {
      const { target, label } = await this.#liveTarget(instance, tab, ref);
      return { label, objectId: await this.#resolve(instance, tab, { backendNodeId: target.backendNodeId }, label, this.#frame(tab, target.frameId)) };
    }
    let nodeId: number;
    try {
      nodeId = await this.#elementNode(instance, tab, selector!);
    } catch (error) {
      if (error instanceof BrowserToolError && error.status === 404) return { label: selector! };
      throw error;
    }
    const objectId = await this.#resolve(instance, tab, { nodeId }, selector!).catch(() => "");
    if (!objectId) throw new BrowserToolError(`No element matches ${selector}.`, 404);
    return { label: selector!, objectId };
  }

  /** One property of one element: cheaper to read and to check than a whole snapshot. */
  async #get(owner: string, params: Record<string, unknown>): Promise<BrowserToolResult> {
    const tab = this.#tabFor(owner, params["tabId"]);
    const instance = this.#live();
    const what = params["what"];
    if (typeof what !== "string" || !(GET_WHAT as readonly string[]).includes(what)) {
      throw new BrowserToolError(`get needs what: ${GET_WHAT.join(", ")}.`);
    }
    if (what === "title" || what === "url") {
      const result = await this.#evaluate(instance, this.#frame(tab), what === "title" ? "document.title" : "location.href");
      await this.#refreshInfo(instance, tab);
      const value = isRecord(result["result"]) ? str(result["result"]["value"]) : "";
      return { text: `${what === "title" ? "Title" : "URL"}: ${value}`, details: { action: "get", what, tab: this.#tabDetails(tab) } };
    }
    if (what === "count") {
      const selector = optionalText(params, "selector", 1_000);
      if (!selector) throw new BrowserToolError("get count needs selector.");
      const result = await this.#evaluate(instance, this.#frame(tab), `document.querySelectorAll(${JSON.stringify(selector)}).length`);
      if (isRecord(result["exceptionDetails"])) throw new BrowserToolError(`selector is not valid CSS: ${exceptionText(result["exceptionDetails"])}`);
      const count = isRecord(result["result"]) ? num(result["result"]["value"]) : 0;
      return { text: `${count} element${count === 1 ? "" : "s"} ${count === 1 ? "matches" : "match"} ${selector}.`, details: { action: "get", what, count, tab: this.#tabDetails(tab) } };
    }
    const attribute = what === "attr" ? optionalText(params, "attribute", 100) : undefined;
    if (what === "attr" && !attribute) throw new BrowserToolError("get attr needs attribute.");
    const maximum = typeof params["maxChars"] === "number" && Number.isFinite(params["maxChars"])
      ? Math.min(TEXT_MAX_CHARS, Math.max(100, Math.floor(params["maxChars"])))
      : 2_000;
    const { label, objectId } = await this.#element(instance, tab, params);
    if (!objectId) throw new BrowserToolError(`No element matches ${label}.`, 404);
    const result = await this.#call(instance, tab, objectId, ELEMENT_GET, [what, attribute ?? "", maximum]);
    if (isRecord(result) && result["error"] === "password") {
      throw new BrowserToolError(`Refusing to read the value of ${label}: it is a password field.`, 409);
    }
    if (isRecord(result) && isRecord(result["box"])) {
      const box = result["box"];
      const values = { x: num(box["x"]), y: num(box["y"]), width: num(box["width"]), height: num(box["height"]) };
      return { text: `${label} is at ${values.x},${values.y} with ${values.width}×${values.height} px.`, details: { action: "get", what, tab: this.#tabDetails(tab), box: values } };
    }
    const value = isRecord(result) ? str(result["value"]) : "";
    if (what === "text" || what === "html") {
      const nonce = pageNonce();
      const origin = originOf(tab.url);
      return {
        text: `${what} of ${label}:\n${pageBoundary(nonce, origin, value || "(empty)")}`,
        details: { action: "get", what, tab: this.#tabDetails(tab), characters: value.length, boundary: { nonce, origin } },
      };
    }
    if (what === "attr" && !value) return { text: `${label} has no attribute ${attribute}.`, details: { action: "get", what, tab: this.#tabDetails(tab) } };
    return { text: `${what} of ${label}: ${JSON.stringify(value)}`, details: { action: "get", what, tab: this.#tabDetails(tab) } };
  }

  /** One yes/no state of one element, so verifying an action does not cost a whole snapshot. */
  async #is(owner: string, params: Record<string, unknown>): Promise<BrowserToolResult> {
    const tab = this.#tabFor(owner, params["tabId"]);
    const instance = this.#live();
    const state = params["state"];
    if (typeof state !== "string" || !(IS_STATE as readonly string[]).includes(state)) {
      throw new BrowserToolError(`is needs state: ${IS_STATE.join(", ")}.`);
    }
    let label = typeof params["selector"] === "string" ? params["selector"] : "the ref";
    let objectId: string | undefined;
    try {
      ({ label, objectId } = await this.#element(instance, tab, params));
    } catch (error) {
      if (error instanceof BrowserToolError && error.status === 404 && state === "attached") {
        return { text: `${label} is not attached (nothing matches).`, details: { action: "is", state, value: false, tab: this.#tabDetails(tab) } };
      }
      throw error;
    }
    if (!objectId) {
      if (state === "attached") return { text: `${label} is not attached (nothing matches).`, details: { action: "is", state, value: false, tab: this.#tabDetails(tab) } };
      if (state === "hidden") return { text: `${label} is hidden (nothing matches).`, details: { action: "is", state, value: true, tab: this.#tabDetails(tab) } };
      throw new BrowserToolError(`No element matches ${label}.`, 404);
    }
    const result = await this.#call(instance, tab, objectId, ELEMENT_IS, [state]);
    const value = isRecord(result) && result["value"] === true;
    return { text: `${label} is ${value ? "" : "not "}${state}.`, details: { action: "is", state, value, tab: this.#tabDetails(tab) } };
  }

  /** What the page keeps: its cookies and storage, by name only. */
  async #storage(owner: string, params: Record<string, unknown>): Promise<BrowserToolResult> {
    const tab = this.#tabFor(owner, params["tabId"]);
    const instance = this.#live();
    const what = params["what"] ?? "cookies";
    if (what !== "cookies" && what !== "local" && what !== "session") {
      throw new BrowserToolError("storage needs what: cookies, local or session.");
    }
    const filter = typeof params["filter"] === "string" ? params["filter"].slice(0, 200) : "";
    const lines = [this.#header(tab)];
    let count = 0;
    if (what === "cookies") {
      if (!tab.cookiesEnabled) {
        await instance.connection.send("Network.enable", {}, tab.session);
        tab.cookiesEnabled = true;
      }
      const reported = await instance.connection.send("Network.getCookies", { urls: [tab.url] }, tab.session);
      const cookies: CookieInfo[] = (Array.isArray(reported["cookies"]) ? reported["cookies"] : []).flatMap((entry) => {
        if (!isRecord(entry)) return [];
        const name = str(entry["name"]);
        if (!name) return [];
        return [{
          name,
          ...(typeof entry["domain"] === "string" ? { domain: entry["domain"] } : {}),
          ...(typeof entry["path"] === "string" ? { path: entry["path"] } : {}),
          ...(typeof entry["expires"] === "number" ? { expires: entry["expires"] } : {}),
          ...(typeof entry["httpOnly"] === "boolean" ? { httpOnly: entry["httpOnly"] } : {}),
          ...(typeof entry["secure"] === "boolean" ? { secure: entry["secure"] } : {}),
          ...(typeof entry["sameSite"] === "string" ? { sameSite: entry["sameSite"] } : {}),
          ...(typeof entry["size"] === "number" ? { size: entry["size"] } : {}),
        }];
      });
      const shown = matching(cookies, filter);
      count = shown.length;
      lines.push("", ...describeCookies(shown, { url: tab.url, now: Date.now() }));
      if (filter && shown.length !== cookies.length) lines.push(`Filtered to "${filter}" from ${cookies.length}.`);
    } else {
      const result = await this.#evaluate(instance, this.#frame(tab), storageScript(what), { timeoutMs: 5_000 });
      if (isRecord(result["exceptionDetails"])) throw new BrowserToolError("The page refused a storage read; it may block storage in this context.");
      const value = isRecord(result["result"]) ? result["result"]["value"] : undefined;
      const entries: StorageEntry[] = (Array.isArray(value) ? value : []).flatMap((entry) => {
        if (!isRecord(entry)) return [];
        const key = str(entry["key"]);
        return key ? [{ key, size: num(entry["size"]) }] : [];
      });
      const shown = matching(entries, filter);
      count = shown.length;
      lines.push("", ...describeStorage(what, shown, originOf(tab.url)));
      if (filter && shown.length !== entries.length) lines.push(`Filtered to "${filter}" from ${entries.length}.`);
    }
    lines.push("", "Values are never read: a cookie or storage value is usually a session token.");
    return { text: lines.join("\n"), details: { action: "storage", what, tab: this.#tabDetails(tab), entries: count } };
  }

  /** What the page costs: the renderer's counters, or the document's own timings. */
  async #performance(owner: string, params: Record<string, unknown>): Promise<BrowserToolResult> {
    const tab = this.#tabFor(owner, params["tabId"]);
    const instance = this.#live();
    const operation = params["operation"] ?? "metrics";
    if (operation !== "metrics" && operation !== "timings") {
      throw new BrowserToolError("performance needs operation: metrics or timings.");
    }
    const lines = [this.#header(tab)];
    if (operation === "metrics") {
      // Counters accumulate from the moment the domain is enabled, so it is enabled once per tab.
      if (!tab.metricsEnabled) {
        await instance.connection.send("Performance.enable", {}, tab.session);
        tab.metricsEnabled = true;
      }
      const reported = await instance.connection.send("Performance.getMetrics", {}, tab.session);
      const metrics: Record<string, number> = {};
      for (const entry of Array.isArray(reported["metrics"]) ? reported["metrics"] : []) {
        if (!isRecord(entry) || typeof entry["name"] !== "string" || typeof entry["value"] !== "number") continue;
        metrics[entry["name"]] = entry["value"];
      }
      lines.push("", ...describeMetrics(metrics as MetricMap), "Counters accumulate from this tab's first performance call.");
      return {
        text: lines.join("\n"),
        details: { action: "performance", operation, tab: this.#tabDetails(tab), nodes: Math.round(metrics["Nodes"] ?? 0), heapBytes: Math.round(metrics["JSHeapUsedSize"] ?? 0) },
      };
    }
    const result = await this.#evaluate(instance, this.#frame(tab), TIMING_SCRIPT, { awaitPromise: true, timeoutMs: 5_000 });
    if (isRecord(result["exceptionDetails"])) throw new BrowserToolError("The page refused a timing read; try again after it finishes loading.");
    const value = isRecord(result["result"]) && isRecord(result["result"]["value"]) ? result["result"]["value"] : {};
    const navigation = isRecord(value["navigation"]) ? value["navigation"] : undefined;
    const paints: PaintTiming[] = (Array.isArray(value["paints"]) ? value["paints"] : []).flatMap((entry) => {
      if (!isRecord(entry)) return [];
      const name = str(entry["name"]);
      const start = num(entry["start"]);
      return name && Number.isFinite(start) ? [{ name, start }] : [];
    });
    const resources = isRecord(value["resources"]) ? value["resources"] : undefined;
    lines.push("", ...describeTimings(navigationFromEntry(navigation), paints));
    if (resources) {
      const count = num(resources["count"]);
      const transferred = num(resources["transferSize"]);
      if (count > 0) lines.push(`Resources: ${count} request${count === 1 ? "" : "s"}, ${formatBytes(transferred)} transferred.`);
    }
    if (Array.isArray(value["slow"])) {
      const slow = value["slow"].flatMap((entry) => (isRecord(entry) ? [`${str(entry["name"])} ${num(entry["start"]).toFixed(0)} ms`] : []));
      if (slow.length) lines.push(`Slowest marks: ${slow.join(", ")}.`);
    }
    return {
      text: lines.join("\n"),
      details: {
        action: "performance", operation, tab: this.#tabDetails(tab),
        ...(navigation && typeof navigation["loadEventEnd"] === "number" ? { load: Math.round(navigation["loadEventEnd"]) } : {}),
      },
    };
  }

  /** Capture the tab's requests for one conversation, read them, and write a redacted HAR. */
  async #network(owner: string, params: Record<string, unknown>, cwd: string): Promise<BrowserToolResult> {
    const tab = this.#tabFor(owner, params["tabId"]);
    const instance = this.#live();
    const operation = params["operation"];
    if (typeof operation !== "string" || !["start", "stop", "clear", "requests", "request", "har"].includes(operation)) {
      throw new BrowserToolError("network needs operation: start, stop, clear, requests, request or har.");
    }
    if (operation === "start") {
      tab.network ??= new NetworkLog();
      tab.network.start();
      try {
        await instance.connection.send("Network.enable", { maxTotalBufferSize: 20_000_000, maxResourceBufferSize: 5_000_000 }, tab.session);
      } catch (error) {
        throw new BrowserToolError(`The page's requests could not be watched: ${error instanceof Error ? error.message : "the browser refused"}`, 502);
      }
      return { text: `Capturing requests in tab ${tab.id}. Navigate or act, then read them with network requests.`, details: { action: "network", operation, tab: this.#tabDetails(tab) } };
    }
    if (operation === "stop") {
      const count = tab.network?.size ?? 0;
      tab.network?.stop();
      await instance.connection.send("Network.disable", {}, tab.session).catch(() => undefined);
      return { text: `Stopped capturing in tab ${tab.id}; ${count} request${count === 1 ? "" : "s"} kept.`, details: { action: "network", operation, entries: count, tab: this.#tabDetails(tab) } };
    }
    if (operation === "clear") {
      tab.network?.clear();
      return { text: "Cleared the captured requests.", details: { action: "network", operation, entries: 0, tab: this.#tabDetails(tab) } };
    }
    const log = tab.network;
    if (!log) throw new BrowserToolError("No capture has run in this tab. Call network with operation start first.", 409);
    if (operation === "requests") {
      const filter = typeof params["filter"] === "string" ? params["filter"].toLowerCase() : "";
      const type = typeof params["type"] === "string" ? params["type"].toLowerCase() : "";
      const method = typeof params["method"] === "string" ? params["method"].toUpperCase() : "";
      const status = typeof params["status"] === "string" ? params["status"] : "";
      const matches = log.entries().filter((entry) => {
        if (filter && !entry.url.toLowerCase().includes(filter)) return false;
        if (type && entry.type.toLowerCase() !== type) return false;
        if (method && entry.method.toUpperCase() !== method) return false;
        if (status) {
          const family = /^(\d)xx$/iu.exec(status);
          const range = /^(\d{3})-(\d{3})$/u.exec(status);
          if (family) { if (entry.status === undefined || Math.floor(entry.status / 100) !== Number(family[1])) return false; }
          else if (range) { if (entry.status === undefined || entry.status < Number(range[1]) || entry.status > Number(range[2])) return false; }
          else if (entry.status !== Number(status)) return false;
        }
        return true;
      });
      const shown = matches.slice(-50);
      const lines = [`${log.size} request${log.size === 1 ? "" : "s"} captured in tab ${tab.id}${log.recording ? " (capturing)" : ""}.`];
      if (matches.length > shown.length) lines.push(`Showing the latest 50 of ${matches.length} matching requests.`);
      lines.push("", shown.length ? shown.map(describeEntry).join("\n") : "No request matches. Start a capture and navigate, or loosen the filter.");
      return { text: lines.join("\n"), details: { action: "network", operation, entries: log.size, matching: matches.length, tab: this.#tabDetails(tab) } };
    }
    if (operation === "request") {
      const id = params["id"];
      if (typeof id !== "string" || !/^n\d{1,6}$/u.test(id)) throw new BrowserToolError("request needs id, such as n3 from network requests.");
      const entry = log.find(id);
      if (!entry) throw new BrowserToolError(`No captured request ${id}. Read network requests for the ids.`, 404);
      const lines = [
        describeEntry(entry),
        `${entry.method} ${entry.url}`,
        `Type ${entry.type || "Other"}${entry.mimeType ? ` · ${entry.mimeType}` : ""}${entry.failure ? ` · failed: ${entry.failure}` : ""}`,
        "",
        "Request headers:",
        entry.requestHeaders.length ? entry.requestHeaders.map((header) => `  ${header.name}: ${header.value}`).join("\n") : "  (none)",
        "Response headers:",
        entry.responseHeaders.length ? entry.responseHeaders.map((header) => `  ${header.name}: ${header.value}`).join("\n") : "  (none)",
      ];
      return { text: lines.join("\n"), details: { action: "network", operation, id, tab: this.#tabDetails(tab) } };
    }
    const path = harPath(cwd, params["path"]);
    const entries = log.entries();
    const har = buildHar(entries, { creator: "HUI", version: "1.0.0" });
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(har, null, 2)}\n`, "utf8");
    return {
      text: `Wrote ${entries.length} request${entries.length === 1 ? "" : "s"} to ${path}. Credential headers and secret query values are [redacted].`,
      details: { action: "network", operation, path, entries: entries.length, tab: this.#tabDetails(tab) },
    };
  }

  async #text(owner: string, params: Record<string, unknown>): Promise<BrowserToolResult> {
    const tab = this.#tabFor(owner, params["tabId"]);
    const instance = this.#live();
    const selector = optionalText(params, "selector", 1_000);
    const maxChars = typeof params["maxChars"] === "number" && Number.isFinite(params["maxChars"])
      ? Math.min(TEXT_MAX_CHARS, Math.max(100, Math.floor(params["maxChars"])))
      : TEXT_DEFAULT_CHARS;
    const expression = `(() => { const selector = ${JSON.stringify(selector ?? null)}; const root = selector ? document.querySelector(selector) : (document.querySelector("article") || document.querySelector("main, [role=main]") || document.body); return root ? { found: true, text: root.innerText || "" } : { found: false, text: "" }; })()`;
    const result = await this.#evaluate(instance, this.#frame(tab), expression);
    if (isRecord(result["exceptionDetails"])) throw new BrowserToolError(`selector is not valid CSS: ${exceptionText(result["exceptionDetails"])}`);
    const value = isRecord(result["result"]) && isRecord(result["result"]["value"]) ? result["result"]["value"] : {};
    if (value["found"] !== true) throw new BrowserToolError(`No element matches ${selector}.`, 404);
    const full = str(value["text"]).replace(/\n{3,}/gu, "\n\n").trim();
    const truncated = full.length > maxChars;
    await this.#refreshInfo(instance, tab);
    const nonce = pageNonce();
    const origin = originOf(tab.url);
    const lines = [this.#header(tab), "", pageBoundary(nonce, origin, truncated ? full.slice(0, maxChars) : full || "(No visible text.)")];
    if (truncated) lines.push(`[Text truncated at ${maxChars} of ${full.length} characters. Use selector or a larger maxChars.]`);
    return { text: lines.join("\n"), details: { action: "text", tab: this.#tabDetails(tab), characters: full.length, truncated, boundary: { nonce, origin } } };
  }

  async #screenshot(owner: string, params: Record<string, unknown>, cwd: string): Promise<BrowserToolResult> {
    const tab = this.#tabFor(owner, params["tabId"]);
    const instance = this.#live();
    const connection = instance.connection;
    const savePath = params["path"] === undefined ? undefined : screenshotPath(cwd, params["path"]);
    // Only a visible tab paints.
    await this.#ensureVisible(instance, tab);
    const annotate = params["annotate"] === true;
    if (annotate && params["ref"] !== undefined) {
      throw new BrowserToolError("annotate labels the viewport or a full page; capture one element without it.");
    }
    if (annotate && tab.refs.size === 0) {
      throw new BrowserToolError("annotate numbers the refs of the latest snapshot, so take a snapshot first.", 409);
    }
    let region: Record<string, number> | undefined;
    let subject = "viewport";
    if (params["ref"] !== undefined) {
      const { target, label } = await this.#liveTarget(instance, tab, params["ref"]);
      const quad = await this.#box(instance, tab, target.backendNodeId, label);
      const xs = [quad[0] ?? 0, quad[2] ?? 0, quad[4] ?? 0, quad[6] ?? 0];
      const ys = [quad[1] ?? 0, quad[3] ?? 0, quad[5] ?? 0, quad[7] ?? 0];
      const metrics = await connection.send("Page.getLayoutMetrics", {}, tab.session);
      const layout = isRecord(metrics["cssLayoutViewport"]) ? metrics["cssLayoutViewport"] : {};
      region = {
        x: Math.min(...xs) + num(layout["pageX"]), y: Math.min(...ys) + num(layout["pageY"]),
        width: Math.max(1, Math.max(...xs) - Math.min(...xs)), height: Math.max(1, Math.max(...ys) - Math.min(...ys)), scale: 1,
      };
      subject = label;
    } else if (params["fullPage"] === true) {
      const metrics = await connection.send("Page.getLayoutMetrics", {}, tab.session);
      const content = isRecord(metrics["cssContentSize"]) ? metrics["cssContentSize"] : {};
      region = {
        x: 0, y: 0, scale: 1,
        width: Math.max(1, Math.min(Math.ceil(num(content["width"])), MAX_FULL_PAGE.width)),
        height: Math.max(1, Math.min(Math.ceil(num(content["height"])), MAX_FULL_PAGE.height)),
      };
      subject = "full page";
    }
    const capture = async (format: "png" | "jpeg") => str((await connection.send("Page.captureScreenshot", {
      format, ...(format === "jpeg" ? { quality: 75 } : {}), ...(region ? { clip: region, captureBeyondViewport: true } : {}),
    }, tab.session, 60_000))["data"]);
    // Numbers are drawn into the page for the capture and removed again, so the
    // screenshot and the refs the agent will act on carry the same labels.
    let annotated: { marker: string; count: number } | undefined;
    if (annotate) {
      const metrics = await connection.send("Page.getLayoutMetrics", {}, tab.session);
      const layout = isRecord(metrics["cssLayoutViewport"]) ? metrics["cssLayoutViewport"] : {};
      const scrollX = num(layout["pageX"]);
      const scrollY = num(layout["pageY"]);
      const viewWidth = num(layout["clientWidth"]);
      const viewHeight = num(layout["clientHeight"]);
      const boxes: Array<{ label: number; x: number; y: number; width: number; height: number }> = [];
      for (const entry of tab.refs.entries()) {
        if (boxes.length >= MAX_ANNOTATIONS) break;
        const quad = await connection.send("DOM.getContentQuads", { backendNodeId: entry.target.backendNodeId }, tab.session, 2_000)
          .then((reported) => (Array.isArray(reported["quads"]) ? reported["quads"].find((value) => Array.isArray(value) && value.length >= 8) : undefined))
          .catch(() => undefined) as number[] | undefined;
        if (!quad) continue;
        const xs = [num(quad[0]), num(quad[2]), num(quad[4]), num(quad[6])];
        const ys = [num(quad[1]), num(quad[3]), num(quad[5]), num(quad[7])];
        const left = Math.min(...xs) + scrollX;
        const top = Math.min(...ys) + scrollY;
        const width = Math.max(...xs) - Math.min(...xs);
        const height = Math.max(...ys) - Math.min(...ys);
        if (width < 1 || height < 1) continue;
        // A viewport capture can only show what is on screen; a full page shows all of it.
        if (!region && (left + width < scrollX || top + height < scrollY || left > scrollX + viewWidth || top > scrollY + viewHeight)) continue;
        boxes.push({ label: Number(entry.ref.slice(1)), x: Math.round(left), y: Math.round(top), width: Math.round(width), height: Math.round(height) });
      }
      const marker = pageNonce();
      annotated = { marker, count: boxes.length };
      if (boxes.length) {
        await this.#evaluate(instance, this.#frame(tab), annotationScript(marker, boxes), { timeoutMs: 5_000 });
      }
    }
    // The overlay stays until every capture of this call is done, so a JPEG
    // fallback gets the same labels, and is removed even when a capture throws.
    let png = "";
    let bytes = Buffer.alloc(0);
    let image = { data: "", mimeType: "image/png" };
    try {
      png = await capture("png");
      bytes = Buffer.from(png, "base64");
      image = { data: png, mimeType: "image/png" };
      if (bytes.length > MAX_IMAGE_BYTES) image = { data: await capture("jpeg"), mimeType: "image/jpeg" };
    } finally {
      if (annotated) {
        await this.#evaluate(instance, this.#frame(tab),
          `document.querySelector(${JSON.stringify(`[data-hui-annotations="${annotated.marker}"]`)})?.remove()`,
          { timeoutMs: 2_000 }).catch(() => undefined);
      }
    }
    if (savePath) {
      await mkdir(dirname(savePath), { recursive: true });
      await writeFile(savePath, bytes);
    }
    if (Buffer.byteLength(image.data, "base64") > MAX_IMAGE_BYTES) {
      throw new BrowserToolError("The screenshot is too large to return. Capture the viewport or one element ref instead.", 413);
    }
    await this.#refreshInfo(instance, tab);
    const size = pngSize(bytes);
    const lines = [
      `Screenshot of the ${subject}${size ? ` (${size.width}×${size.height})` : ""}.`,
      this.#header(tab),
      ...(annotated ? [annotated.count ? `Annotated with ${annotated.count} number${annotated.count === 1 ? "" : "s"}: a number marks the ref with the same digits (3 is e3).` : "No element was on screen to annotate."] : []),
      ...(savePath ? [`Saved to ${savePath}; use present_media to show it in HUI.`] : []),
    ];
    return {
      text: lines.join("\n"),
      image,
      details: { action: "screenshot", tab: this.#tabDetails(tab), ...(size ?? {}), bytes: bytes.length, ...(annotated ? { annotated: annotated.count } : {}), ...(savePath ? { path: savePath } : {}) },
    };
  }

  /** Starts recording a tab's console the first time a caller reads it. `Runtime.enable`
   * replays what the page logged before this, and one more command awaited on the same
   * session is what proves that replay was dispatched; a tab that went away answers with
   * what HUI already holds instead of failing the read. */
  async #recordConsole(instance: Instance, tab: Tab): Promise<void> {
    if (tab.consoleEnabled) return;
    await instance.connection.send("Runtime.enable", {}, tab.session);
    // Marked before the flush below: a flush that could not land must not enable this tab
    // again, which would replay every entry it already recorded.
    tab.consoleEnabled = true;
    await this.#evaluate(instance, this.#frame(tab), "1");
  }

  async #console(owner: string, params: Record<string, unknown>): Promise<BrowserToolResult> {
    const tab = this.#tabFor(owner, params["tabId"]);
    const instance = this.#instance;
    if (instance) await this.#recordConsole(instance, tab).catch(() => undefined);
    const errorsOnly = params["errorsOnly"] === true;
    const entries = tab.console.filter((entry) => !errorsOnly || entry.level === "error" || entry.level === "warning" || entry.level === "assert");
    const recent = entries.slice(-50);
    const nonce = pageNonce();
    const origin = originOf(tab.url);
    const lines = [this.#header(tab)];
    if (entries.length > recent.length) lines.push(`Showing the latest 50 of ${entries.length} entries.`);
    lines.push("", pageBoundary(nonce, origin, recent.length
      ? recent.map((entry) => `[${entry.level}] ${entry.text}`).join("\n")
      : errorsOnly ? "No errors or warnings recorded." : "No console messages recorded."));
    if (params["clear"] === true) tab.console = [];
    return { text: lines.join("\n"), details: { action: "console", tab: this.#tabDetails(tab), entries: entries.length, boundary: { nonce, origin } } };
  }

  /** Resolves after the page has laid out and painted twice, so the next
   * snapshot or screenshot reflects a change that applies on the next frame. */
  async #nextFrames(instance: Instance, tab: Tab): Promise<void> {
    await this.#evaluate(instance, this.#frame(tab),
      "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))",
      { awaitPromise: true, timeoutMs: 5_000 }).catch(() => undefined);
  }

  async #resize(owner: string, params: Record<string, unknown>): Promise<BrowserToolResult> {
    const tab = this.#tabFor(owner, params["tabId"]);
    const instance = this.#live();
    const { width, height } = params;
    if (width === undefined && height === undefined) {
      if (instance.headless) {
        const placement = await this.#placeWindow(instance, tab.targetId, this.#window);
        await instance.connection.send("Emulation.setDeviceMetricsOverride", deviceMetrics(this.#window, placement), tab.session);
      } else {
        await instance.connection.send("Emulation.clearDeviceMetricsOverride", {}, tab.session);
      }
      await this.#nextFrames(instance, tab);
      return { text: `Restored the default viewport of tab ${tab.id}.`, details: { action: "resize", tab: this.#tabDetails(tab) } };
    }
    const valid = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 200 && value <= 4_096;
    if (!valid(width) || !valid(height)) throw new BrowserToolError("width and height must both be integers from 200 to 4096.");
    await this.#ensureVisible(instance, tab);
    // A resized page sits in a window of its own size: keeping the old bounds
    // would leave `outerWidth` at the old width and a screen smaller than it.
    // Only a headless window is placed and given a screen of its own; a visible
    // one is the operator's, on their real screen, so its resize changes the
    // page and nothing else.
    const placement = instance.headless ? await this.#placeWindow(instance, tab.targetId, { width, height }) : undefined;
    await instance.connection.send("Emulation.setDeviceMetricsOverride", instance.headless
      ? deviceMetrics({ width, height }, placement)
      : { width, height, deviceScaleFactor: 1, mobile: false }, tab.session);
    await this.#nextFrames(instance, tab);
    return {
      text: `The viewport of tab ${tab.id} is now ${width}×${height}. Take a new snapshot or screenshot to see the layout.`,
      details: { action: "resize", tab: this.#tabDetails(tab), width, height },
    };
  }

  // ── Listings ──────────────────────────────────────────────────────────────

  #statusResult(owner: string, settings: BrowserSettings): BrowserToolResult {
    const instance = this.#instance;
    const tabs = this.#ownerTabs(owner);
    const current = this.#current.get(owner);
    const lines = [instance
      ? `The managed browser is running ${instance.headless ? "headless" : "in a visible window"} (${instance.executable.name}, ${instance.version}).`
      : `The managed browser is stopped; open starts it ${settings.headless ? "headless" : "in a visible window"}.`];
    lines.push(tabs.length
      ? `Tabs in this conversation: ${tabs.map((tab) => `${tab.id}${tab.id === current ? " (current)" : ""}`).join(", ")}.`
      : "No tabs are open in this conversation.");
    return {
      text: lines.join("\n"),
      details: { action: "status", running: instance !== undefined, ...(instance ? { mode: instance.headless ? "headless" : "windowed" } : {}), tabs: tabs.length },
    };
  }

  async #tabsResult(owner: string): Promise<BrowserToolResult> {
    if (this.#instance) await this.#refreshAll(this.#instance);
    const tabs = this.#ownerTabs(owner);
    const current = this.#current.get(owner);
    return {
      text: tabs.length
        ? tabs.map((tab) => `${tab.id}${tab.id === current ? " (current)" : ""} · ${clip(tab.title || "Untitled", 120)} — ${clip(tab.url, 300)}${tab.blocked ? " (blocked: not in the allowed origins)" : ""}`).join("\n")
        : "No tabs are open in this conversation. Call open with a URL.",
      details: { action: "tabs", tabs: tabs.map((tab) => this.#tabDetails(tab)) },
    };
  }

  async #close(owner: string, params: Record<string, unknown>): Promise<BrowserToolResult> {
    const tab = this.#tabFor(owner, params["tabId"]);
    const instance = this.#instance;
    if (instance) await this.#capture(instance, tab, true);
    this.#drop(tab.targetId);
    if (instance) await instance.connection.send("Target.closeTarget", { targetId: tab.targetId }).catch(() => undefined);
    const current = this.#current.get(owner);
    return {
      text: `Closed tab ${tab.id}.${current ? ` The current tab is now ${current}.` : " No tabs remain open in this conversation."}`,
      details: { action: "close", closed: tab.id },
    };
  }
}
