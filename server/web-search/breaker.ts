/**
 * One engine's health, in memory only: whether an engine is currently worth asking, and for how long it is not.
 *
 * It owns the verdict and the cooldown clock, and nothing about what a search is (`types.ts`) or how an engine is
 * asked (`http.ts`, `adapters/`). A challenge page is recognised before it gets here: the caller names it as a
 * challenge and this only decides how long the engine stays skipped, so a rate-limited or challenged engine is not
 * asked again on every later call.
 *
 * Two kinds of trouble, two clocks. A block — 202, 403, 429, or a challenge the caller detected — is hard: the engine
 * answered, and answering HUI again soon will not go better. A network error or a 5xx is soft: one flaky second must
 * not hide an engine for twelve minutes, so it takes a run of consecutive soft failures to skip it. A success on an
 * engine that is already skipped does **not** shorten its cooldown: whatever answered once while blocked does not
 * prove the block lifted, and an engine flapping in and out of the rotation costs every caller the wait again. The
 * cooldown holds until it expires; the engine then starts with a fresh run of chances.
 */
import { HARD_COOLDOWN_MS, SOFT_COOLDOWN_MS } from "./types.ts";

/** What a caller saw of an engine, so this can decide how long to skip it. */
export type BreakerSignal = {
  /** The HTTP status the engine answered with, when it answered at all. */
  status?: number | undefined;
  /** True when the caller's page reader recognised a challenge rather than content. */
  challenge?: boolean | undefined;
  /** What the caller called this failure. Kept for the caller's own log; never used as a verdict's reason. */
  reason: string;
};

/** What is remembered of one engine: how many soft failures in a row, and until when it is skipped. */
type Health = {
  softFailures: number;
  /** Zero when the engine is not being skipped; HUI's own words for the last skip otherwise. */
  openUntil: number;
  reason: string;
};

/** The statuses that mean the engine answered and does not want to be asked again soon. */
const HARD_STATUSES = new Set([202, 403, 429]);

export class Breaker {
  readonly #hardCooldownMs: number;
  readonly #softCooldownMs: number;
  readonly #threshold: number;
  readonly #engines = new Map<string, Health>();

  constructor(options: { hardCooldownMs?: number; softCooldownMs?: number; softFailures?: number } = {}) {
    this.#hardCooldownMs = options.hardCooldownMs ?? HARD_COOLDOWN_MS;
    this.#softCooldownMs = options.softCooldownMs ?? SOFT_COOLDOWN_MS;
    this.#threshold = Math.max(1, options.softFailures ?? 2);
  }

  /** Whether an engine may be asked now, and in HUI's words why it may not. */
  verdict(engine: string, now = Date.now()): { open: true; reason: string } | { open: false } {
    const health = this.#live(engine, now);
    if (health === undefined || health.openUntil === 0) return { open: false };
    return { open: true, reason: health.reason };
  }

  /** The engine answered: its run of soft failures ends. A cooldown already running keeps its clock. */
  success(engine: string, now = Date.now()): void {
    const health = this.#live(engine, now);
    if (health !== undefined) health.softFailures = 0;
  }

  /** The engine failed: a block skips it at once, and a network error or a 5xx skips it after a run of them. */
  failure(engine: string, signal: BreakerSignal, now = Date.now()): void {
    const hard = signal.challenge === true || (signal.status !== undefined && HARD_STATUSES.has(signal.status));
    const soft = !hard && (signal.status === undefined || signal.status >= 500);
    const health = this.#live(engine, now) ?? { softFailures: 0, openUntil: 0, reason: "" };
    this.#engines.set(engine, health);
    if (hard) {
      health.softFailures = 0;
      // HUI's own words, with nothing from the engine: a status number is all a verdict ever repeats.
      this.#skip(health, now, now + this.#hardCooldownMs, signal.challenge === true ? "answered a bot challenge" : `answered ${signal.status}`);
      return;
    }
    if (!soft) return;
    health.softFailures++;
    if (health.softFailures < this.#threshold) return;
    const why = signal.status === undefined
      ? `did not answer ${health.softFailures} times in a row`
      : `answered ${signal.status} ${health.softFailures} times in a row`;
    this.#skip(health, now, now + this.#softCooldownMs, why);
  }

  /**
   * The engine's health, with a cooldown that has run out cleared: the engine starts again with a fresh run of
   * chances rather than one failure away from being skipped again.
   */
  #live(engine: string, now: number): Health | undefined {
    const health = this.#engines.get(engine);
    if (health === undefined) return undefined;
    if (health.openUntil !== 0 && health.openUntil <= now) {
      health.openUntil = 0;
      health.softFailures = 0;
      health.reason = "";
    }
    return health;
  }

  /**
   * Skips an engine until `until`, keeping a later end when one is already recorded: a hard block that interrupts a
   * soft cooldown escalates the clock, but a second failure inside a running cooldown never doubles it.
   */
  #skip(health: Health, now: number, until: number, reason: string): void {
    if (health.openUntil > now && health.openUntil >= until) return;
    health.openUntil = until;
    health.reason = reason;
  }
}
