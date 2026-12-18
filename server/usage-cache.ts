/**
 * The cache of Usage scans: one file in HUI's config directory holding, per time zone, the counters a scan produced
 * together with the registry snapshot it was made from. It holds no transcript body, and a gateway restart continues
 * from it instead of reading every history again. A file HUI cannot read, or one another store or another HUI version
 * wrote, is a cache miss and never an error.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { UsageMetrics, UsageModel, UsageTool } from "./api/diagnostics.ts";
import type { PullRequestRef } from "./integrations/pull-requests.ts";
import type { SessionRecord } from "./sessions/sessions.ts";
import { modelKeyOf, type CostReport, type UsageScan, type UsageScanCache } from "./usage.ts";

const VERSION = 1;
/** The page offers Local and UTC, so a third zone would evict the one being used. */
const ZONES = 2;

type Day = { date: string; lastActivityAt: number; metrics: UsageMetrics; models: UsageModel[]; tools: UsageTool[] };

type Zone = {
  writtenAt: number;
  sessions: SessionRecord[];
  readings: { id: string; days: Day[] }[];
  marks: [number, number][];
  claimed: number[];
  recordedSpend: [number, number, number][];
  pullRequests: [string, PullRequestRef[]][];
  reportedCost: [string, CostReport][];
  unplacedSpend: { totalTokens: number; costUsd: number };
  undatedRecords: [string, number][];
  unavailable: { sessionId: string; reason: string }[];
  registeredSessions: number;
  readSessions: number;
};

type CacheFile = { version: number; store: string; zones: Record<string, Zone> };

function scanHeld(zone: Zone): { scan: UsageScan; sessions: readonly SessionRecord[] } {
  const sessions = zone.sessions.filter((session) => typeof session?.id === "string");
  const known = new Map(sessions.map((session) => [session.id, session]));
  const scan: UsageScan = {
    sessions: new Map(), marks: new Map(zone.marks), claimed: new Set(zone.claimed),
    recordedSpend: new Map(zone.recordedSpend.map(([id, totalTokens, cost]) => [id, { totalTokens, cost }])),
    pullRequests: new Map(zone.pullRequests), reportedCost: new Map(zone.reportedCost),
    unplacedSpend: zone.unplacedSpend, registeredSessions: zone.registeredSessions,
    undatedRecords: new Map(zone.undatedRecords), unavailable: zone.unavailable, readSessions: zone.readSessions,
  };
  for (const { id, days } of zone.readings) {
    const session = known.get(id);
    if (!session) continue;
    scan.sessions.set(id, { session, days: new Map(days.map((day) => [day.date, {
      metrics: day.metrics, lastActivityAt: day.lastActivityAt,
      models: new Map(day.models.map((model) => [modelKeyOf(model.provider, model.model), model])),
      tools: new Map(day.tools.map((tool) => [tool.name, tool])),
    }])) });
  }
  return { scan, sessions };
}

function zoneWritten(value: { scan: UsageScan; sessions: readonly SessionRecord[] }): Zone {
  const { scan } = value;
  return {
    writtenAt: Date.now(),
    sessions: value.sessions.map((session) => ({ ...session })),
    readings: [...scan.sessions].map(([id, held]) => ({ id, days: [...held.days].map(([date, bucket]) => ({
      date, lastActivityAt: bucket.lastActivityAt, metrics: { ...bucket.metrics },
      models: [...bucket.models.values()], tools: [...bucket.tools.values()],
    })) })),
    marks: [...scan.marks], claimed: [...scan.claimed],
    recordedSpend: [...scan.recordedSpend].map(([id, spend]): [number, number, number] => [id, spend.totalTokens, spend.cost]),
    pullRequests: [...scan.pullRequests], reportedCost: [...scan.reportedCost],
    unplacedSpend: scan.unplacedSpend, undatedRecords: [...scan.undatedRecords], unavailable: scan.unavailable,
    registeredSessions: scan.registeredSessions, readSessions: scan.readSessions,
  };
}

export function createUsageScanCache(options: { file: string; store: string }): UsageScanCache {
  const { file, store } = options;
  let queue: Promise<void> = Promise.resolve();

  async function heldZones(): Promise<Record<string, Zone>> {
    try {
      const held = JSON.parse(await readFile(file, "utf8")) as Partial<CacheFile>;
      return held.version === VERSION && held.store === store && typeof held.zones === "object" && held.zones !== null ? held.zones : {};
    } catch {
      return {};
    }
  }

  async function save(zones: Record<string, Zone>): Promise<void> {
    const kept = Object.entries(zones)
      .toSorted(([, left], [, right]) => left.writtenAt - right.writtenAt)
      .slice(-ZONES);
    await mkdir(dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ version: VERSION, store, zones: Object.fromEntries(kept) })}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, file);
  }

  return {
    async read(timeZone) {
      try {
        const zone = (await heldZones())[timeZone];
        return zone && scanHeld(zone);
      } catch {
        return undefined;
      }
    },

    async write(timeZone, value) {
      const entry = zoneWritten(value);
      const operation = queue.then(async () => {
        // A cache that cannot be written is only a miss next time; it never fails the report it was made from.
        try {
          const held = Object.entries(await heldZones()).filter(([zone]) => zone !== timeZone);
          await save(Object.fromEntries([...held, [timeZone, entry]]));
        } catch {}
      });
      queue = operation;
      return operation;
    },
  };
}
