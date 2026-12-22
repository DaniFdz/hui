/**
 * The in-app "needs you" events, for the shell's attention popover: one record each time a needs-input item is raised —
 * a chat or bot starts waiting, or a Factory decision, pending draft, lane completed or lane failed arrives. Events are
 * streamed to every connected browser as they happen (never replayed on connect), so a page load never resurrects an
 * old popover and a dismissed one stays gone. Each event carries a rising millisecond number for the shell to tell a
 * newer event from an older one.
 */
import type { AttentionEvent } from "../api/attention.ts";

/** What a publisher hands over: everything but the rising number and timestamp the store adds. */
export type AttentionEventInput = Omit<AttentionEvent, "seq" | "at">;

type Subscriber = (event: AttentionEvent) => void;

export class AttentionEvents {
  #seq = 0;
  #now: () => Date;
  readonly #subscribers = new Set<Subscriber>();

  constructor(options: { now?: () => Date } = {}) {
    this.#now = options.now ?? (() => new Date());
  }

  /** Records a newly raised item and hands it to every connected stream. */
  publish(input: AttentionEventInput): AttentionEvent {
    const now = this.#now();
    this.#seq = Math.max(this.#seq + 1, now.getTime());
    const event: AttentionEvent = { seq: this.#seq, at: now.toISOString(), ...input };
    for (const subscriber of this.#subscribers) subscriber(event);
    return event;
  }

  /** Streams every event raised from now on until the signal aborts (the browser left). */
  async *stream(signal: AbortSignal): AsyncGenerator<AttentionEvent> {
    const queue: AttentionEvent[] = [];
    let wake: (() => void) | undefined;
    const push: Subscriber = (event) => {
      queue.push(event);
      wake?.();
      wake = undefined;
    };
    this.#subscribers.add(push);
    const onAbort = () => { wake?.(); wake = undefined; };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      while (!signal.aborted) {
        const next = queue.shift();
        if (next) {
          yield next;
          continue;
        }
        await new Promise<void>((resolve) => { wake = resolve; });
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      this.#subscribers.delete(push);
    }
  }
}
