import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseWatches, type ScanWatch } from "@/lib/monitor/config";
import {
  loadState,
  resetScheduler,
  scanStatus,
  scheduleScans,
  type Deps,
} from "@/lib/monitor/scheduler.server";
import type { JobEnd, LaunchOpts } from "@/lib/scan/runner.server";
import type { LaunchInput } from "@/lib/scan/schema";
import type { JobView } from "@/lib/scan/types";

const MIN = 60_000;

let home: string;
let clock: number;
let calls: { input: LaunchInput; opts: LaunchOpts; id: string }[];
let busy: Map<string, string>;
let settled: { complete: boolean; empty?: boolean };
let released: string[];
let prepared: (string | undefined)[];
let alerts: string[];

function watch(source: Record<string, unknown>, name = "W"): ScanWatch {
  const out = parseWatches([
    {
      name,
      source: {
        kind: "scan",
        location: "local",
        engine: "nmap",
        targets: ["127.0.0.1"],
        every: "10m",
        ...source,
      },
    },
  ]);
  if (!out.scans[0]) throw new Error(out.problems.join("; "));
  return out.scans[0];
}

function deps(over: Partial<Deps> = {}): Deps {
  return {
    launch: async (input, opts) => {
      const id = `scan-${calls.length}`;
      calls.push({ input, opts, id });
      busy.set(input.location, id);
      return { id, state: "running" } as JobView;
    },
    runningAt: (location) =>
      busy.has(location) ? ({ id: busy.get(location) } as JobView) : undefined,
    release: (id) => released.push(id),
    alert: async (_w, text) => {
      alerts.push(text);
    },
    prepare: async (_w, via) => {
      prepared.push(via);
      return { via };
    },
    now: () => clock,
    random: () => 0,
    settle: async () => settled,
    ...over,
  };
}

function end(i: number, over: Partial<JobEnd> = {}): void {
  const call = calls[i];
  busy.delete(call.input.location);
  call.opts.onEnd?.({
    id: call.id,
    state: "done",
    reason: "exited",
    exitCode: 0,
    partial: false,
    startedAt: clock - MIN,
    endedAt: clock,
    events: 3,
    output: "",
    ...over,
  });
}

const flush = () => new Promise((r) => setTimeout(r, 20));

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "lattice-sched-"));
  process.env.LATTICE_HOME = home;
  delete process.env.LATTICE_SCAN;
  delete process.env.LATTICE_MONITOR;
  resetScheduler();
  clock = Date.UTC(2026, 0, 1);
  calls = [];
  busy = new Map();
  settled = { complete: true };
  released = [];
  prepared = [];
  alerts = [];
});

afterEach(async () => {
  delete process.env.LATTICE_HOME;
  await rm(home, { recursive: true, force: true });
});

describe("scan watch scheduler", () => {
  it("runs a new watch at once, then times the next run from the end of the last", async () => {
    const w = watch({ targets: ["127.0.0.1", "127.0.0.2"], every: "10m", timeLimit: "3m" });
    await scheduleScans([w], deps());
    expect(calls).toHaveLength(1);
    expect(calls[0].input).toMatchObject({
      targets: ["127.0.0.1", "127.0.0.2"],
      timeLimitMs: 3 * MIN,
    });
    expect(calls[0].opts).toMatchObject({ origin: "watch", watchId: w.id });

    clock += 2 * MIN;
    end(0);
    await flush();
    const state = await loadState(w.id);
    expect(state.last?.outcome).toBe("complete");
    expect(state.nextDue).toBe(clock + 10 * MIN);

    clock += 9 * MIN;
    await scheduleScans([w], deps());
    expect(calls).toHaveLength(1);
    clock += MIN;
    await scheduleScans([w], deps());
    expect(calls).toHaveLength(2);
  });

  it("adds at most a tenth of the interval, up to ten minutes, as jitter", async () => {
    const w = watch({ every: "1d" });
    await scheduleScans([w], deps({ random: () => 0.999 }));
    end(0);
    await flush();
    const state = await loadState(w.id);
    expect(state.nextDue! - clock).toBeGreaterThan(24 * 60 * MIN);
    expect(state.nextDue! - clock).toBeLessThanOrEqual(24 * 60 * MIN + 10 * MIN);
  });

  it("runs once on waking, not once per missed interval", async () => {
    const w = watch({ every: "5m" });
    await scheduleScans([w], deps());
    end(0);
    await flush();
    clock += 7 * 24 * 60 * MIN;
    for (let i = 0; i < 5; i++) await scheduleScans([w], deps());
    expect(calls).toHaveLength(2);
  });

  it("runs one scan per location and queues the rest", async () => {
    const a = watch({ targets: ["127.0.0.1"] }, "A");
    const b = watch({ targets: ["127.0.0.2"] }, "B");
    const c = watch({ targets: ["127.0.0.3"], location: "wsl:example" }, "C");
    await scheduleScans([a, b, c], deps());
    expect(calls.map((x) => x.input.targets[0])).toEqual(["127.0.0.1", "127.0.0.3"]);
    expect((await scanStatus(b)).state).toBe("queued");
    await scheduleScans([a, b, c], deps());
    expect(calls).toHaveLength(2);
    end(0);
    await flush();
    await scheduleScans([a, b, c], deps());
    expect(calls.map((x) => x.input.targets[0])).toEqual(["127.0.0.1", "127.0.0.3", "127.0.0.2"]);
  });

  it("waits while someone's own scan holds the location", async () => {
    busy.set("local", "scan-by-hand");
    const w = watch({});
    await scheduleScans([w], deps());
    expect(calls).toHaveLength(0);
    expect((await scanStatus(w)).state).toBe("queued");
  });

  it("stops when LATTICE_SCAN=off or LATTICE_MONITOR=off", async () => {
    const w = watch({});
    process.env.LATTICE_SCAN = "off";
    await scheduleScans([w], deps());
    delete process.env.LATTICE_SCAN;
    process.env.LATTICE_MONITOR = "off";
    await scheduleScans([w], deps());
    expect(calls).toHaveLength(0);
    delete process.env.LATTICE_MONITOR;
    await scheduleScans([w], deps());
    expect(calls).toHaveLength(1);
  });

  it("records a refused launch as failed and tries again later", async () => {
    const w = watch({});
    await scheduleScans(
      [w],
      deps({
        launch: async () => {
          throw new Error("No rule in the scope file covers example.com.");
        },
      }),
    );
    const state = await loadState(w.id);
    expect(state.last).toMatchObject({
      outcome: "failed",
      reason: expect.stringContaining("scope file"),
    });
    expect(state.running).toBeUndefined();
    expect(state.nextDue).toBe(clock + 10 * MIN);
  });

  it("treats a run left over from before a restart as interrupted, then runs again", async () => {
    const w = watch({});
    await scheduleScans([w], deps());
    resetScheduler();
    calls = [];
    busy.clear();
    await scheduleScans([w], deps());
    const state = await loadState(w.id);
    expect(calls).toHaveLength(1);
    expect(state.running?.runId).toBeTruthy();
  });

  it("keeps a watch run's output on disk and lets the runner forget it", async () => {
    const w = watch({});
    await scheduleScans([w], deps());
    end(0, { output: "<nmaprun></nmaprun>\n" });
    await flush();
    const state = await loadState(w.id);
    expect(released).toEqual(["scan-0"]);
    expect(state.last?.output).toMatch(/^[a-f0-9]{16}\.xml$/);
    const { readFile } = await import("node:fs/promises");
    const text = await readFile(join(home, "output", w.id, state.last!.output!), "utf8");
    expect(text).toBe("<nmaprun></nmaprun>\n");
  });

  it("re-queues a run stopped for a scan by hand, without counting it as a failure", async () => {
    const w = watch({});
    await scheduleScans([w], deps());
    end(0, { state: "stopped", reason: "preempted", exitCode: null });
    await flush();
    const state = await loadState(w.id);
    expect(state.last?.outcome).toBe("preempted");
    expect(state.failStreak).toBe(0);
    expect(state.nextDue).toBe(clock);
    busy.set("local", "scan-by-hand");
    await scheduleScans([w], deps());
    expect(calls).toHaveLength(1);
    expect((await scanStatus(w)).state).toBe("queued");
    busy.clear();
    await scheduleScans([w], deps());
    expect(calls).toHaveLength(2);
  });

  it("remembers the distro a This PC tool ran through, and asks for it next time", async () => {
    const w = watch({});
    await scheduleScans([w], deps());
    expect(prepared).toEqual([undefined]);
    end(0, { via: "example-distro" });
    await flush();
    expect((await loadState(w.id)).via).toBe("example-distro");
    clock += 11 * MIN;
    await scheduleScans([w], deps());
    expect(prepared).toEqual([undefined, "example-distro"]);
    expect(calls[1].input.via).toBe("example-distro");

    end(1);
    await flush();
    const named = watch({ via: "named-distro", targets: ["127.0.0.9"] });
    await scheduleScans([named], deps());
    expect(prepared.at(-1)).toBe("named-distro");
  });

  it("records a location that can't be got ready as a failed run", async () => {
    const w = watch({});
    await scheduleScans(
      [w],
      deps({
        prepare: async () => {
          throw new Error("example-vm is turned off, and this watch doesn't start it (startVm).");
        },
      }),
    );
    expect(calls).toHaveLength(0);
    expect((await loadState(w.id)).last).toMatchObject({
      outcome: "failed",
      reason: expect.stringContaining("startVm"),
    });
  });

  it("names each outcome, and only failures count towards backing off", async () => {
    const w = watch({ every: "10m" });
    const run = async (over: Partial<JobEnd>, result = settled) => {
      settled = result;
      clock += 60 * MIN;
      await scheduleScans([w], deps());
      end(calls.length - 1, over);
      await flush();
      return loadState(w.id);
    };
    expect((await run({ state: "stopped", reason: "timeout", exitCode: null })).last?.outcome).toBe(
      "timed-out",
    );
    expect(
      (await run({ state: "stopped", reason: "interrupted", exitCode: null })).last?.outcome,
    ).toBe("interrupted");
    expect((await run({}, { complete: true, empty: true })).last?.outcome).toBe("empty");
    expect((await run({}, { complete: false })).last?.outcome).toBe("failed");
    let state = await run({ state: "failed", exitCode: 2, error: "nmap exited with code 2." });
    expect(state.last).toMatchObject({ outcome: "failed", reason: "nmap exited with code 2." });
    expect(state.failStreak).toBe(2);
    expect(alerts).toEqual([]);
    expect(state.nextDue! - clock).toBe(10 * MIN);

    // The third failure in a row doubles the interval and sends one alert.
    state = await run({ state: "failed", exitCode: 1 });
    expect(state.failStreak).toBe(3);
    expect(state.nextDue! - clock).toBe(20 * MIN);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatch(/failed 3 runs in a row/);
    for (let i = 0; i < 3; i++) state = await run({ state: "failed", exitCode: 1 });
    expect(state.nextDue! - clock).toBe(40 * MIN);
    expect(alerts).toHaveLength(1);
    // A timed-out run changes nothing; a complete run resets it all.
    state = await run({ state: "stopped", reason: "timeout", exitCode: null });
    expect(state.failStreak).toBe(6);
    state = await run({}, { complete: true });
    expect(state.failStreak).toBe(0);
    expect(state.nextDue! - clock).toBe(10 * MIN);
  });

  it("never backs off past a day", async () => {
    const w = watch({ every: "6h" });
    const { intervalFor } = await import("@/lib/monitor/scheduler.server");
    expect(intervalFor(w, { v: 1, failStreak: 3 })).toBe(12 * 60 * MIN);
    expect(intervalFor(w, { v: 1, failStreak: 9 })).toBe(24 * 60 * MIN);
    expect(intervalFor(watch({ every: "3d" }), { v: 1, failStreak: 9 })).toBe(3 * 24 * 60 * MIN);
  });
});

describe("what a finished run is worth", () => {
  const scanLine = (status: string) =>
    JSON.stringify({
      type: "SCAN",
      id: "SCAN:abc",
      data: { id: "SCAN:abc", name: "lattice_x", status, target: { seeds: ["example.com"] } },
      timestamp: 1767225600,
    });
  const events = [
    JSON.stringify({
      type: "DNS_NAME",
      data: "example.com",
      scope_distance: 0,
      resolved_hosts: ["192.0.2.1"],
    }),
    JSON.stringify({ type: "DNS_NAME", data: "www.example.com", scope_distance: 0 }),
    JSON.stringify({
      type: "OPEN_TCP_PORT",
      data: "www.example.com:443",
      host: "www.example.com",
      port: 443,
      scope_distance: 0,
    }),
  ];
  const endWith = (output: string): JobEnd => ({
    id: "scan-x",
    state: "done",
    reason: "exited",
    exitCode: 0,
    partial: false,
    startedAt: clock - MIN,
    endedAt: clock,
    events: 5,
    output,
  });

  it("folds a finished BBOT run into the inventory, and refuses one that didn't finish", async () => {
    const { settle } = await import("@/lib/monitor/scheduler.server");
    const { readLines, pathFor } = await import("@/lib/monitor/disk.server");
    const w = watch({ engine: "bbot", targets: ["192.0.2.0/28"], every: "1h" });
    const lines = (status: string) => [scanLine("RUNNING"), ...events, scanLine(status)].join("\n");
    const unfinished = await settle(w, "1111111111111111", endWith(lines("ABORTED")));
    expect(unfinished).toMatchObject({
      complete: false,
      reason: expect.stringContaining("finished"),
    });
    expect(await readLines(pathFor("runs", w.id))).toEqual([]);

    const out = await settle(w, "2222222222222222", endWith(lines("FINISHED")));
    expect(out).toMatchObject({ complete: true, empty: false, hosts: 2, ports: 1 });
    const runs = await readLines<{ dir: string; baseline: boolean }>(pathFor("runs", w.id));
    expect(runs).toEqual([
      expect.objectContaining({ dir: "2222222222222222.ndjson", baseline: true }),
    ]);
  });

  it("calls a built-in run with nothing in it complete and empty", async () => {
    const { settle } = await import("@/lib/monitor/scheduler.server");
    const w = watch({ engine: "builtin", targets: ["127.0.0.1"] });
    expect(await settle(w, "3333333333333333", endWith(""))).toMatchObject({
      complete: true,
      empty: true,
    });
  });
});
