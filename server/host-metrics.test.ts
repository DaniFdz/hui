import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { test, vi } from "vitest";
import {
  collect,
  createGauge,
  createHostMetrics,
  metricsBetween,
  parseIoregGpu,
  parseMeminfoSwap,
  parseNetstat,
  parseNvidiaSmi,
  parseProcNetDev,
  parseSwapUsage,
  parseVmStat,
  type RawSample,
} from "./host-metrics.ts";
import { CONFIG_DIR } from "./paths.ts";

const NETSTAT = `Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
lo0        16384 <Link#1>                      28358242     0 66692630524 28358242     0 66692630524     0
lo0        16384 127           localhost       28358242     - 66692630524 28358242     - 66692630524     -
gif0*      1280  <Link#2>                             0     0          0        0     0          0     0
en0        1500  <Link#11>   aa:bb:cc:dd:ee:ff   900000     0  1000000000   500000     0   200000000     0
en0        1500  fe80::1c2:3 fe80:b::1c2:3       900000     -  1000000000   500000     -   200000000     -
utun3      1380  <Link#19>                           10     0       5000       20     0        7000     0
bridge0    1500  <Link#20>   aa:bb:cc:dd:ee:00       10     0       5000       20     0        7000     0
en1        1500  <Link#12>   aa:bb:cc:dd:ee:01       10     0       5000       20     0        7000     0
`;

const PROC_NET_DEV = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 9999999   100    0    0    0     0          0         0  9999999   100    0    0    0     0       0          0
  eth0: 4000000  3000    0    0    0     0          0         0  1500000  2000    0    0    0     0       0          0
 wlan0:    1000    10    0    0    0     0          0         0      500     5    0    0    0     0       0          0
docker0:   8000    10    0    0    0     0          0         0     8000     5    0    0    0     0       0          0
vethab12:  8000    10    0    0    0     0          0         0     8000     5    0    0    0     0       0          0
`;

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                     3792.
Pages active:                                1000000.
Pages inactive:                              1365624.
Pages speculative:                             40716.
Pages wired down:                             400000.
Pages purgeable:                               73675.
Pages occupied by compressor:                 100000.
`;

test("netstat sums each physical interface's link row once, leaving loopback, tunnels and bridges out", () => {
  assert.deepEqual(parseNetstat(NETSTAT), { rx: 1_000_005_000, tx: 200_007_000 });
  assert.equal(parseNetstat("Name Mtu Network Address\n"), null);
});

test("/proc/net/dev sums receive and transmit bytes, leaving loopback and container interfaces out", () => {
  assert.deepEqual(parseProcNetDev(PROC_NET_DEV), { rx: 4_001_000, tx: 1_500_500 });
  assert.equal(parseProcNetDev("Inter-| Receive\n"), null);
});

test("vm_stat counts active, wired and compressed pages as used", () => {
  assert.equal(parseVmStat(VM_STAT), 1_500_000 * 16384);
  assert.equal(parseVmStat("Pages active: 3."), null);
});

test("swap use reads from sysctl on macOS and /proc/meminfo on Linux", () => {
  assert.equal(parseSwapUsage("vm.swapusage: total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)"), 1024.5 * 1024 ** 2);
  assert.equal(parseSwapUsage("vm.swapusage: total = 0.00M  used = 0.00M  free = 0.00M  (encrypted)"), 0);
  assert.equal(parseMeminfoSwap("MemTotal: 100 kB\nSwapTotal:     2048 kB\nSwapFree:       512 kB\n"), 1536 * 1024);
  assert.equal(parseMeminfoSwap("MemTotal: 100 kB\n"), null);
});

test("the busiest GPU's utilization is reported", () => {
  const ioreg = `+-o AGXAcceleratorG14X  <class AGXAcceleratorG14X>
    "PerformanceStatistics" = {"In use system memory"=123,"Device Utilization %"=18,"Renderer Utilization %"=12}
    "PerformanceStatistics" = {"Device Utilization %"=42}`;
  assert.equal(parseIoregGpu(ioreg), 42);
  assert.equal(parseIoregGpu("no accelerator"), null);
  assert.equal(parseNvidiaSmi("12\n87\n"), 87);
  assert.equal(parseNvidiaSmi(""), null);
});

test("a Windows host samples its CPU, memory and disk and reports no network, GPU or swap", async () => {
  // collect() measures the disk HUI's configuration lives on, and this file's is a temporary folder nothing made yet.
  await mkdir(CONFIG_DIR, { recursive: true });
  const sample = await collect("win32");
  assert.ok(sample.cores > 0, "CPU counters come from os.cpus(), on every platform");
  // os.cpus() answers the time since the previous call, which another test may already have made: the invariant is what
  // this can claim, not a positive total.
  assert.ok(Number.isFinite(sample.cpu.total) && sample.cpu.total >= sample.cpu.idle);
  assert.ok(sample.memory.totalBytes > 0 && sample.memory.usedBytes > 0, "and memory from os.totalmem() and os.freemem()");
  assert.ok(sample.disk && sample.disk.totalBytes > 0, "and the disk the configuration lives on, from statfs");
  assert.equal(sample.network, null, "Windows has neither /proc/net/dev nor netstat -ib: no rate, never a wrong one");
  assert.equal(sample.gpuPercent, null, "and no GPU reader: one for Windows is a later option");
  assert.equal(sample.memory.swapUsedBytes, undefined, "nor a swap reader");
  // On a Windows host os.loadavg() is [0, 0, 0]; here it reports the machine running this test, so only its shape is
  // this test's to claim.
  assert.equal(sample.load.length, 3);
  const metrics = metricsBetween(sample, { ...sample, at: sample.at + 1_000 }, "win32");
  assert.equal(metrics.host.platform, "win32");
  assert.equal(metrics.network, null);
  assert.equal(metrics.gpu, null);
});

function raw(at: number, overrides: Partial<RawSample> = {}): RawSample {
  return {
    at,
    cpu: { idle: 0, total: 0 },
    load: [1.234, 2, 3],
    cores: 8,
    memory: { totalBytes: 100, usedBytes: 40 },
    disk: { path: "/config", totalBytes: 1000, usedBytes: 900 },
    network: { rx: 0, tx: 0 },
    gpuPercent: null,
    process: { cpuMicros: 0, rssBytes: 50 },
    ...overrides,
  };
}

test("percentages and rates are deltas against the previous sample", () => {
  const metrics = metricsBetween(
    raw(1_000),
    raw(3_000, { cpu: { idle: 750, total: 1000 }, network: { rx: 4_000, tx: 1_000 }, process: { cpuMicros: 500_000, rssBytes: 60 }, gpuPercent: 30 }),
    "darwin",
  );
  assert.equal(metrics.cpu.percent, 25);
  assert.deepEqual(metrics.cpu.load, [1.2, 2, 3]);
  assert.deepEqual(metrics.network, { rxBytesPerSecond: 2_000, txBytesPerSecond: 500 });
  assert.deepEqual(metrics.gpu, { percent: 30 });
  assert.deepEqual(metrics.gateway, { cpuPercent: 25, rssBytes: 60 });
  assert.equal(metrics.sampledAt, new Date(3_000).toISOString());
  const reset = metricsBetween(raw(0, { network: { rx: 10, tx: 10 } }), raw(1_000, { network: null }), "linux");
  assert.equal(reset.network, null, "a host without counters has no network rate");
  assert.equal(metricsBetween(raw(0, { network: { rx: 10, tx: 10 } }), raw(1_000), "linux").network?.rxBytesPerSecond, 0, "a reset counter never reads negative");
});

test("a gauge reads once, answers from its last reading while the next one runs, and waits only for the first", async () => {
  vi.useFakeTimers();
  try {
    const reads: Array<(value: number) => void> = [];
    const gauge = createGauge(() => new Promise<number>((resolve) => { reads.push(resolve); }), 20_000);
    const first = gauge();
    assert.equal(reads.length, 1, "the first reading waits for a read");
    reads[0]!(1);
    assert.equal(await first, 1);
    assert.equal(await gauge(), 1, "a reading within its cadence answers at once");
    assert.equal(reads.length, 1);
    await vi.advanceTimersByTimeAsync(20_000);
    assert.equal(await gauge(), 1, "an expired reading answers at once with the value it has and reads again");
    assert.equal(reads.length, 2);
    reads[1]!(2);
    await Promise.resolve();
    assert.equal(await gauge(), 2, "then the newer reading answers");
    assert.equal(reads.length, 2);
  } finally {
    vi.useRealTimers();
  }
});

test("a baseline read slower than the gap it needs is not padded, and its rates cover the read", async () => {
  vi.useFakeTimers();
  try {
    let reads = 0;
    const hostMetrics = createHostMetrics(async () => {
      const at = Date.now();
      vi.setSystemTime(at + 400);
      reads += 1;
      return raw(at, { cpu: { idle: reads * 50, total: reads * 100 }, network: { rx: reads * 1_000, tx: 0 } });
    }, "darwin");
    const first = hostMetrics();
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(reads, 2, "the sample follows a slow baseline at once");
    assert.deepEqual((await first).network, { rxBytesPerSecond: 2_500, txBytesPerSecond: 0 });
    assert.equal((await first).cpu.percent, 50);
  } finally {
    vi.useRealTimers();
  }
});

test("a sampler keeps the samples its chart asks for, oldest first", async () => {
  vi.useFakeTimers();
  try {
    let reads = 0;
    const hostMetrics = createHostMetrics(async () => raw(Date.now(), { cpu: { idle: ++reads * 50, total: reads * 100 } }), "darwin");
    const first = hostMetrics();
    await vi.advanceTimersByTimeAsync(250);
    await first;
    await vi.advanceTimersByTimeAsync(2_500);
    await hostMetrics();
    await vi.advanceTimersByTimeAsync(2_500);
    await hostMetrics();
    const kept = hostMetrics.history(5);
    assert.equal(kept.length, 3, "one sample per read, and the baseline is not one");
    assert.deepEqual(kept.map((sample) => sample.cpu.percent), [50, 50, 50]);
    assert.ok(Date.parse(kept[0]!.sampledAt) < Date.parse(kept.at(-1)!.sampledAt), "oldest first");
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    await hostMetrics();
    assert.equal(hostMetrics.history(30).length, 1, "a sample older than half an hour is dropped");
  } finally {
    vi.useRealTimers();
  }
});

test("one sample serves every caller for two seconds, and a read in flight is shared", async () => {
  vi.useFakeTimers();
  try {
    let reads = 0;
    const hostMetrics = createHostMetrics(async () => raw(Date.now(), { cpu: { idle: ++reads * 50, total: reads * 100 } }), "darwin");
    const first = hostMetrics();
    const concurrent = hostMetrics();
    await vi.advanceTimersByTimeAsync(250);
    assert.equal(await first, await concurrent);
    assert.equal(reads, 2, "the first read takes a baseline and a sample");
    assert.equal((await first).cpu.percent, 50);
    await vi.advanceTimersByTimeAsync(1_000);
    await hostMetrics();
    assert.equal(reads, 2, "a read within two seconds reuses the last sample");
    await vi.advanceTimersByTimeAsync(1_500);
    await hostMetrics();
    assert.equal(reads, 3, "a later read takes one sample against the last");
    await vi.advanceTimersByTimeAsync(60_000);
    const late = hostMetrics();
    await vi.advanceTimersByTimeAsync(250);
    await late;
    assert.equal(reads, 5, "after a long pause the read takes a fresh baseline");
  } finally {
    vi.useRealTimers();
  }
});
