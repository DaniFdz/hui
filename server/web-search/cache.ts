/**
 * The bounded cache a search answers from: a value kept for a fixed time, the least recently used entry dropped when
 * the cache is full.
 *
 * It owns the storage policy and nothing else: what a key is and what a value means belongs to its caller (`search.ts`
 * decides that a query's answer is worth caching, `pages.ts` what a fetched page is). Its only clock is the `now` a
 * caller passes (each call defaulting to when it is made), so a test moves time instead of waiting.
 *
 * `size` counts what is held, including an entry whose time has run out but which nobody has read since: expiry is
 * decided when a key is read, not by a sweep, and the entry cap bounds what can pile up in the meantime.
 */
export class TtlCache<V> {
  readonly #ttlMs: number;
  readonly #maxEntries: number;
  /** Insertion order is recency order: the oldest entry is the first key, the freshest is the last. */
  readonly #entries = new Map<string, { value: V; expiresAt: number }>();

  constructor(options: { ttlMs: number; maxEntries: number }) {
    this.#ttlMs = Math.max(0, options.ttlMs);
    this.#maxEntries = Math.max(1, Math.trunc(options.maxEntries));
  }

  /** The value kept under `key`, or `undefined` when it was never set or its time has run out. A hit is a use. */
  get(key: string, now = Date.now()): V | undefined {
    const entry = this.#entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt <= now) {
      this.#entries.delete(key);
      return undefined;
    }
    // Reading is using: the entry moves to the end, so the least recently read is the one a full cache drops.
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    return entry.value;
  }

  /** Keeps `value` under `key` for the cache's time from `now`, dropping the least recently used entry if full. */
  set(key: string, value: V, now = Date.now()): void {
    this.#entries.delete(key);
    this.#entries.set(key, { value, expiresAt: now + this.#ttlMs });
    while (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next();
      if (oldest.done === true) break;
      this.#entries.delete(oldest.value);
    }
  }

  /** How many entries are held, expired ones included until they are read again. */
  get size(): number {
    return this.#entries.size;
  }
}
