import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Every command the runner would have started. */
const launched: { cmd: string; args: string[]; child: EventEmitter }[] = [];
/** While on, fake scans run until stopped. */
const hold = vi.hoisted(() => ({ on: false }));
/** The networks the location reports; a test may take one away. */
const nets = vi.hoisted(() => ({
  list: [{ name: "eth9", address: "192.0.2.5", cidr: "192.0.2.0/24", kind: "lan" }],
}));

vi.mock("@/lib/scan/locations.server", () => {
  const loc = { id: "local", kind: "local", name: "pc", label: "This PC", state: "running" };
  const tool = { available: true };
  return {
    HOST_OS: "linux",
    MARKER: /^[a-f0-9]{16}$/,
    findLocation: async (id: string) => {
      if (id !== "local") throw new Error("That location is no longer available. Look again.");
      return loc;
    },
    listLocations: async () => [loc],
    locationDetail: async () => ({
      ok: true,
      os: "linux",
      tools: { builtin: tool, nmap: tool, bbot: tool },
      networks: nets.list,
    }),
    findLocalTool: async (name: string) => name,
    startLocation: async () => undefined,
    sshKeyInfo: async () => ({ exists: false, path: "" }),
    launchAt: (_loc: unknown, cmd: string, args: string[]) => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
      });
      // Each fake scan ends as soon as the test has looked at it.
      if (!hold.on) setTimeout(() => child.emit("close", 0), 0);
      launched.push({ cmd, args, child });
      const kill = async () => {
        setTimeout(() => child.emit("close", null), 0);
      };
      return { child, marker: "", takePidLine: () => false, pid: () => null, kill };
    },
  };
});

const { launch, runnerInfo, jobStatus, stopJob, startJob } =
  await import("@/lib/scan/runner.server");

let dir: string;
const WATCH = "0123456789abcdef";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "lattice-runner-"));
  await writeFile(join(dir, "scope.txt"), "example.com\n*.example.com\n!dev.example.com\n");
});
afterAll(() => rm(dir, { recursive: true, force: true }));

beforeEach(async () => {
  // Let fake scans from the last test end before the next one starts on the same location.
  await new Promise((r) => setTimeout(r, 5));
  launched.length = 0;
  delete process.env.LATTICE_SCAN;
  delete process.env.LATTICE_MONITOR;
  delete process.env.LATTICE_SCOPE;
});

const base = { location: "local", engine: "nmap" as const, targets: ["127.0.0.1"] };

describe("launch re-checks everything a request would", () => {
  it("never launches a stored target that begins with a dash", async () => {
    for (const target of ["-oX /tmp/x", "--script=evil", " -iL /etc/passwd", "-"]) {
      await expect(
        launch({ ...base, targets: [target] }, { origin: "watch", watchId: WATCH }),
      ).rejects.toThrow();
      await expect(
        launch({ ...base, targets: ["127.0.0.1", target] }, { origin: "watch", watchId: WATCH }),
      ).rejects.toThrow();
    }
    expect(launched).toEqual([]);
  });

  it("refuses an engine, profile, location or login name outside the lists", async () => {
    const cases = [
      { ...base, engine: "masscan" },
      { ...base, nmapProfile: "-sS" },
      { ...base, bbotPreset: "everything" },
      { ...base, location: "local; rm -rf /" },
      { ...base, location: "wsl:../x" },
      { ...base, sshUser: "root -oProxyCommand=x" },
      { ...base, blacklist: ["a b"] },
      { ...base, blacklist: ["-x"] },
      { ...base, targets: [] },
    ];
    for (const input of cases) {
      await expect(launch(input as never, { origin: "watch", watchId: WATCH })).rejects.toThrow(
        /not valid/,
      );
    }
    expect(launched).toEqual([]);
  });

  it("keeps each engine's range limit", async () => {
    await expect(
      launch({ ...base, engine: "builtin", targets: ["10.0.0.0/16"] }, { origin: "hand" }),
    ).rejects.toThrow(/too wide/);
    await expect(
      launch({ ...base, targets: ["10.0.0.0/8"] }, { origin: "watch", watchId: WATCH }),
    ).rejects.toThrow(/too wide/);
    expect(launched).toEqual([]);
  });

  it("honours LATTICE_SCAN=off for everyone and LATTICE_MONITOR=off for watches", async () => {
    process.env.LATTICE_SCAN = "off";
    await expect(launch(base, { origin: "hand" })).rejects.toThrow(/LATTICE_SCAN=off/);
    await expect(launch(base, { origin: "watch", watchId: WATCH })).rejects.toThrow(
      /LATTICE_SCAN=off/,
    );
    delete process.env.LATTICE_SCAN;
    process.env.LATTICE_MONITOR = "off";
    await expect(launch(base, { origin: "watch", watchId: WATCH })).rejects.toThrow(
      /LATTICE_MONITOR=off/,
    );
    expect(launched).toEqual([]);
  });

  it("refuses a public watch target outside the scope file, quoting the rule", async () => {
    const watch = { origin: "watch" as const, watchId: WATCH };
    await expect(launch({ ...base, targets: ["example.com"] }, watch)).rejects.toThrow(
      /LATTICE_SCOPE/,
    );
    process.env.LATTICE_SCOPE = join(dir, "scope.txt");
    await expect(launch({ ...base, targets: ["dev.example.com"] }, watch)).rejects.toThrow(
      /"!dev\.example\.com"/,
    );
    await expect(launch({ ...base, targets: ["example.org"] }, watch)).rejects.toThrow(/No rule/);
    expect(launched).toEqual([]);
  });

  it("passes the scope file's exclusions to BBOT as its blacklist", async () => {
    process.env.LATTICE_SCOPE = join(dir, "scope.txt");
    await launch(
      {
        ...base,
        location: "local",
        engine: "bbot",
        targets: ["example.com"],
        blacklist: ["old.example.com"],
      },
      { origin: "watch", watchId: WATCH },
    );
    const run = launched.at(-1)!;
    expect(run.cmd).toBe("bbot");
    const b = run.args.indexOf("-b");
    expect(run.args.slice(b + 1)).toEqual(["old.example.com", "dev.example.com"]);
  });

  it("ends nmap's options before the targets", async () => {
    await launch(
      { ...base, location: "local", targets: ["127.0.0.1", "127.0.0.2"] },
      { origin: "watch", watchId: WATCH },
    );
    const run = launched.at(-1)!;
    expect(run.args.slice(-3)).toEqual(["--", "127.0.0.1", "127.0.0.2"]);
  });

  it("gives nmap its exclusions before the targets, and refuses them for other engines", async () => {
    await launch(
      { ...base, location: "local", exclude: ["127.0.0.9", "127.0.5.0/24", "127.0.0.9"] },
      { origin: "watch", watchId: WATCH },
    );
    const run = launched.at(-1)!;
    const at = run.args.indexOf("--exclude");
    expect(run.args[at + 1]).toBe("127.0.0.9,127.0.5.0/24");
    expect(at).toBeLessThan(run.args.indexOf("--"));
    await expect(
      launch({ ...base, engine: "builtin", exclude: ["127.0.0.9"] }, { origin: "hand" }),
    ).rejects.toThrow(/Only nmap/);
    await expect(launch({ ...base, exclude: ["example.com"] }, { origin: "hand" })).rejects.toThrow(
      /address or a range/,
    );
  });

  it("still asks a person to confirm permission", async () => {
    await expect(
      startJob({ location: "local", engine: "nmap", target: "127.0.0.1", authorized: false }),
    ).rejects.toThrow(/permission/);
  });
});

describe("nmap output", () => {
  it("keeps what a login shell prints before nmap out of the XML", async () => {
    hold.on = true;
    try {
      let output = "";
      await launch(base, {
        origin: "watch",
        watchId: WATCH,
        onEnd: (e) => (output = e.output ?? ""),
      });
      const { child } = launched[0];
      const out = child as unknown as { stdout: { emit: (e: string, d: Buffer) => void } };
      out.stdout.emit(
        "data",
        Buffer.from(
          'Agent pid 4321\n<?xml version="1.0"?>\n<nmaprun scanner="nmap">\n</nmaprun>\n',
        ),
      );
      child.emit("close", 0);
      await new Promise((r) => setTimeout(r, 10));
      expect(output.startsWith("<?xml")).toBe(true);
      expect(output).not.toContain("Agent pid");
    } finally {
      hold.on = false;
    }
  });
});

describe("watch runs and scans by hand", () => {
  it("keeps watch runs out of the page's jobs, and a scan by hand makes them give way", async () => {
    hold.on = true;
    try {
      const ends: string[] = [];
      const watchJob = await launch(base, {
        origin: "watch",
        watchId: WATCH,
        watchName: "Lab",
        onEnd: (e) => ends.push(e.reason),
      });
      let info = await runnerInfo();
      expect(info.enabled && info.jobs.map((j) => j.id)).not.toContain(watchJob.id);
      expect(info.enabled && info.watchRuns).toEqual([
        expect.objectContaining({ location: "local", watch: "Lab" }),
      ]);
      expect(jobStatus(watchJob.id, true)).toBeNull();
      expect(stopJob(watchJob.id)).toBeNull();

      // Another watch may not take the location; a scan by hand may.
      await expect(launch(base, { origin: "watch", watchId: WATCH })).rejects.toThrow(
        /already running/,
      );
      const mine = await launch(base, { origin: "hand" });
      await new Promise((r) => setTimeout(r, 10));
      expect(ends).toEqual(["preempted"]);
      info = await runnerInfo();
      expect(info.enabled && info.jobs.map((j) => j.id)).toContain(mine.id);
      expect(info.enabled && info.watchRuns).toEqual([]);

      // And a scan by hand is never pushed aside by a watch.
      await expect(launch(base, { origin: "watch", watchId: WATCH })).rejects.toThrow(
        /already running/,
      );
      stopJob(mine.id);
      await new Promise((r) => setTimeout(r, 10));
    } finally {
      hold.on = false;
    }
  });
});

describe("shutdown", () => {
  it("writes where a watch scan will run before starting it, under the watch's marker", async () => {
    const seen: { location: string; marker: string; launchedYet: number }[] = [];
    await launch(base, {
      origin: "watch",
      watchId: WATCH,
      marker: "00112233aabbccdd",
      beforeSpawn: async (where) => {
        seen.push({ ...where, launchedYet: launched.length });
      },
    });
    expect(seen).toEqual([{ location: "local", marker: "00112233aabbccdd", launchedYet: 0 }]);
    expect(launched).toHaveLength(1);
  });

  it("stops every running scan and ends watch runs as interrupted", async () => {
    hold.on = true;
    try {
      const { stopAll } = await import("@/lib/scan/runner.server");
      const ends: string[] = [];
      await launch(base, {
        origin: "watch",
        watchId: WATCH,
        onEnd: (end) => ends.push(end.reason),
      });
      expect(launched).toHaveLength(1);
      await stopAll("interrupted", 2000);
      expect(ends).toEqual(["interrupted"]);
    } finally {
      hold.on = false;
    }
  });
});

describe("required network interface", () => {
  it("refuses to start when the interface is not there", async () => {
    await expect(
      launch({ ...base, iface: "eth0" }, { origin: "watch", watchId: WATCH }),
    ).rejects.toThrow(/eth0 isn't up/);
    expect(launched).toEqual([]);
  });

  it("sends nmap's packets from it when it is", async () => {
    await launch({ ...base, iface: "eth9" }, { origin: "watch", watchId: WATCH });
    const args = launched[0].args;
    expect(args.slice(args.indexOf("-e"), args.indexOf("-e") + 2)).toEqual(["-e", "eth9"]);
    expect(args.indexOf("-e")).toBeLessThan(args.indexOf("--"));
  });

  it("says the interface went down when nmap dies because it did", async () => {
    hold.on = true;
    const saved = nets.list;
    try {
      for (const gone of [true, false]) {
        launched.length = 0;
        nets.list = saved;
        const ends: { reason: string; error?: string }[] = [];
        await launch(
          { ...base, iface: "eth9" },
          { origin: "watch", watchId: WATCH, onEnd: (e) => ends.push(e) },
        );
        if (gone) nets.list = [];
        launched[0].child.emit("close", 1);
        await new Promise((r) => setTimeout(r, 10));
        expect(ends).toHaveLength(1);
        if (gone) {
          expect(ends[0].reason).toBe("interface-down");
          expect(ends[0].error).toMatch(/eth9 went down during the scan/);
        } else {
          expect(ends[0].reason).toBe("exited");
        }
      }
    } finally {
      nets.list = saved;
      hold.on = false;
    }
  });
});
