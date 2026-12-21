/**
 * The shell's rail counts: what needs the operator on the Dashboard's total and on the Agents, Bots and Factory
 * destinations. One read of `GET /__hui/attention` is in flight at a time and the next is scheduled only once it
 * settled, so a slow gateway is never asked twice; the counts are assigned, and the shell redrawn, only when a number
 * changed. A hidden document asks nothing and tries on its next tick, a failed read keeps the counts that last
 * answered, and `stop()` cancels the read in flight. The gateway owns what each number means; this controller owns
 * only the reading.
 */
import type { ReactiveController, ReactiveControllerHost } from "lit";
import { fetchAttention } from "../api/attention.ts";
import type { AttentionCounts } from "../api/attention.ts";

export const ATTENTION_POLL_MS = 5_000;

export type AttentionControllerDeps = {
  fetchAttention: (signal?: AbortSignal) => Promise<{ counts: AttentionCounts }>;
};

const ZERO: AttentionCounts = { dashboard: 0, agents: 0, bots: 0, factory: 0 };

const same = (left: AttentionCounts, right: AttentionCounts): boolean =>
  left.dashboard === right.dashboard && left.agents === right.agents
  && left.bots === right.bots && left.factory === right.factory;

/** What this controller needs of its host: request a redraw, and register as its controller. */
export type AttentionHost = Pick<ReactiveControllerHost, "requestUpdate" | "addController">;

export class AttentionController implements ReactiveController {
  counts: AttentionCounts = ZERO;
  #host: AttentionHost;
  #deps: AttentionControllerDeps;
  #started = false;
  #pending: Promise<void> | undefined;
  #abort: AbortController | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(host: AttentionHost, deps: AttentionControllerDeps = { fetchAttention }) {
    this.#host = host;
    this.#deps = deps;
    host.addController(this);
  }

  hostConnected(): void {}

  hostDisconnected(): void {
    this.stop();
  }

  /** Begins polling: the first read goes out at once when the page is visible, and the next is scheduled after each
   * settle. Coming back to the tab reads at once instead of waiting for the next tick. */
  start(): void {
    if (this.#started) return;
    this.#started = true;
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.#onVisibility);
    if (!this.#visible()) {
      this.#scheduleNext();
      return;
    }
    void this.#read();
  }

  /** Stops polling and drops a read still in flight, whose answer is then ignored. */
  stop(): void {
    this.#started = false;
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.#onVisibility);
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#abort?.abort();
    this.#abort = undefined;
    this.#pending = undefined;
  }

  /** Reads now unless a read is already in flight or the page is hidden: a hidden page asks nothing. */
  refresh = (): void => {
    if (!this.#started || this.#pending || !this.#visible()) return;
    void this.#read();
  };

  #visible(): boolean {
    return typeof document === "undefined" || !document.hidden;
  }

  #onVisibility = (): void => {
    if (this.#visible()) this.refresh();
  };

  #read(): Promise<void> {
    const controller = new AbortController();
    this.#abort = controller;
    const read = this.#deps.fetchAttention(controller.signal).then((response) => {
      if (controller.signal.aborted) return;
      if (same(this.counts, response.counts)) return;
      this.counts = response.counts;
      this.#host.requestUpdate();
    }, () => {
      // A failed read keeps the counts that last answered; the next poll tries again.
    }).finally(() => {
      if (this.#abort === controller) this.#abort = undefined;
      if (this.#pending === read) this.#pending = undefined;
      this.#scheduleNext();
    });
    this.#pending = read;
    return read;
  }

  #scheduleNext(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (!this.#started) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (!this.#started) return;
      // A hidden page asks nothing; the next tick tries again, and a tab that comes back reads on its visibilitychange.
      if (!this.#visible()) {
        this.#scheduleNext();
        return;
      }
      this.refresh();
    }, ATTENTION_POLL_MS);
  }
}
