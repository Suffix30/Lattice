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

const { launch, runnerInfo, jobStatus, stopJob, startJob, previewJob, runHistory } =
  await import("@/lib/scan/runner.server");

let dir: string;
const WATCH = "0123456789abcdef";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "lattice-runner-"));
  // The run log goes to the data folder: never the real one.
  process.env.LATTICE_HOME = join(dir, "home");
  await writeFile(join(dir, "scope.txt"), "example.com\n*.example.com\n!dev.example.com\n");
});
afterAll(async () => {
  delete process.env.LATTICE_HOME;
  await rm(dir, { recursive: true, force: true });
});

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
      launch({ ...base, engine: "bbot", exclude: ["127.0.0.9"] }, { origin: "hand" }),
    ).rejects.toThrow(/BBOT takes names/);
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

const hand = { location: "local", engine: "nmap" as const, target: "127.0.0.1", authorized: true };

describe("a scan started by hand", () => {
  it("passes the skip list to nmap, the built-in scanner and BBOT, each in its own way", async () => {
    await startJob({ ...hand, target: "127.0.0.0/24", skip: "127.0.0.9, 127.0.0.64/30" });
    expect(launched.at(-1)!.args).toEqual(
      expect.arrayContaining(["--exclude", "127.0.0.9,127.0.0.64/30"]),
    );
    await new Promise((r) => setTimeout(r, 5));
    await startJob({ ...hand, engine: "builtin", target: "127.0.0.0/24", skip: "127.0.0.9" });
    const agent = JSON.parse(launched.at(-1)!.args.at(-1)!);
    expect(agent.skip).toEqual(["127.0.0.9"]);
    await new Promise((r) => setTimeout(r, 5));
    await startJob({
      ...hand,
      engine: "bbot",
      target: "example.com",
      skip: "dev.example.com old.example.com",
      authorized: true,
    });
    const run = launched.at(-1)!;
    expect(run.args.slice(run.args.indexOf("-b") + 1)).toEqual([
      "dev.example.com",
      "old.example.com",
    ]);
  });

  it("refuses a skip list that is not addresses (nmap) or names (BBOT), or covers the target", async () => {
    await expect(startJob({ ...hand, skip: "example.com" })).rejects.toThrow(
      /addresses and ranges/,
    );
    await expect(startJob({ ...hand, skip: "-oX" })).rejects.toThrow();
    await expect(
      startJob({ ...hand, engine: "bbot", target: "example.com", skip: "-x" }),
    ).rejects.toThrow(/can't be skipped/);
    await expect(startJob({ ...hand, target: "127.0.0.5", skip: "127.0.0.0/24" })).rejects.toThrow(
      /nothing to scan/,
    );
    expect(launched).toEqual([]);
  });

  it("takes ports and a slower speed for nmap, in place of the profile's", async () => {
    await startJob({ ...hand, ports: "22, 80,8000-8100", timing: "polite" });
    const args = launched.at(-1)!.args;
    expect(args.slice(0, 3)).toEqual(["-T2", "-p", "22,80,8000-8100"]);
    expect(args).not.toContain("-F");
    expect(args).not.toContain("-T4");
    await new Promise((r) => setTimeout(r, 5));
    await startJob({ ...hand, nmapProfile: "services", ports: "443" });
    const svc = launched.at(-1)!.args;
    expect(svc).toEqual(expect.arrayContaining(["-sV", "--version-light", "-T4", "-p", "443"]));
    expect(svc).not.toContain("--top-ports");
    await new Promise((r) => setTimeout(r, 5));
    await startJob({ ...hand, timing: "normal" });
    expect(launched.at(-1)!.args).toEqual(expect.arrayContaining(["-T3", "-F"]));
  });

  it("checks ports on the server, and only lets nmap have them", async () => {
    for (const ports of ["0", "70000", "80;id", "-p", "1-", "9-3", "a"]) {
      await expect(startJob({ ...hand, ports })).rejects.toThrow();
    }
    await expect(
      startJob({ ...hand, engine: "bbot", target: "example.com", ports: "80" }),
    ).rejects.toThrow(/only for nmap/);
    await expect(
      startJob({ ...hand, engine: "builtin", timing: "polite" } as never),
    ).rejects.toThrow(/only for nmap/);
    expect(launched).toEqual([]);
  });

  it("stays inside the page's scope rules, and passes their exclusions to BBOT", async () => {
    const scopeRules = "*.example.com\nexample.com\n!dev.example.com\n@rate 3";
    await expect(
      startJob({ ...hand, engine: "bbot", target: "example.org", scopeRules }),
    ).rejects.toThrow("No rule in your scope rules covers example.org.");
    await expect(
      startJob({ ...hand, engine: "nmap", target: "dev.example.com", scopeRules }),
    ).rejects.toThrow(/excluded by line 3 of your scope rules/);
    // A line Lattice can't read stops every scan, a private one too.
    await expect(
      startJob({ ...hand, scopeRules: "example.com\n!dev.example.com/x\n@header Host: x" }),
    ).rejects.toThrow(/can't read/);
    expect(launched).toEqual([]);
    // Rules narrow, never widen: the permission tick is still needed.
    await expect(
      startJob({ ...hand, engine: "bbot", target: "example.com", scopeRules, authorized: false }),
    ).rejects.toThrow(/permission/);
    await startJob({ ...hand, engine: "bbot", target: "example.com", scopeRules });
    const run = launched.at(-1)!;
    expect(run.args.slice(run.args.indexOf("-b") + 1)).toEqual(["dev.example.com"]);
    // Private targets are allowed whatever the rules say, as with the scope file.
    await new Promise((r) => setTimeout(r, 5));
    await startJob({ ...hand, scopeRules });
  });

  it("sends the program's rate and header to each engine, and says what one can't do", async () => {
    const program = { rate: 4, header: "X-Bug-Bounty: someone" };
    await startJob({ ...hand, program });
    expect(launched.at(-1)!.args).toEqual(expect.arrayContaining(["--max-rate", "4"]));
    await new Promise((r) => setTimeout(r, 5));
    await startJob({ ...hand, engine: "builtin", program });
    const agent = JSON.parse(launched.at(-1)!.args.at(-1)!);
    expect(agent.rate).toBe(4);
    expect(agent.header).toEqual({ name: "X-Bug-Bounty", value: "someone" });
    await new Promise((r) => setTimeout(r, 5));
    await startJob({ ...hand, engine: "bbot", target: "example.com", program });
    expect(launched.at(-1)!.args.slice(-3)).toEqual([
      "-c",
      "web.http_headers={X-Bug-Bounty: 'someone'}",
      "modules.httpx.threads=4",
    ]);
    await new Promise((r) => setTimeout(r, 5));
    const preview = await previewJob({ ...hand, program });
    expect(preview.ok && preview.notes).toEqual([
      "nmap can't send X-Bug-Bounty: its requests go without it.",
    ]);
    await expect(startJob({ ...hand, program: { header: "Host: x" } })).rejects.toThrow();
  });

  it("pins to a network interface the way a watch does", async () => {
    await startJob({ ...hand, iface: "eth9" });
    const args = launched.at(-1)!.args;
    expect(args[args.indexOf("-e") + 1]).toBe("eth9");
    await new Promise((r) => setTimeout(r, 5));
    await expect(startJob({ ...hand, iface: "tun0" })).rejects.toThrow(/tun0 isn't up/);
    await expect(startJob({ ...hand, iface: "eth9; id" })).rejects.toThrow(/not valid/);
  });
});

describe("the scope lock on scans started by hand", () => {
  const outside = { ...hand, target: "example.org", authorized: true };

  it("changes nothing without LATTICE_SCOPE: a public target needs the tick", async () => {
    await expect(startJob({ ...hand, target: "203.0.113.9", authorized: false })).rejects.toThrow(
      /permission/,
    );
    const note = await previewJob({ ...hand, target: "203.0.113.9" });
    expect(note.scope).toEqual({ lock: false });
  });

  it("refuses a target outside the file, quoting why, even with the tick", async () => {
    process.env.LATTICE_SCOPE = join(dir, "scope.txt");
    await expect(startJob(outside)).rejects.toThrow(
      /No rule in the scope file covers example\.org/,
    );
    await expect(
      startJob({ ...hand, target: "dev.example.com", authorized: true }),
    ).rejects.toThrow(/"!dev\.example\.com"/);
    expect(launched).toEqual([]);
  });

  it("lets a target the file covers start without the tick, and says which rule", async () => {
    process.env.LATTICE_SCOPE = join(dir, "scope.txt");
    const job = await startJob({ ...hand, target: "example.com", authorized: false });
    expect(job.log.join("\n")).toMatch(/Inside the scope file: line 1 of the scope file/);
    const note = await previewJob({ ...hand, target: "example.com" });
    expect(note.scope).toMatchObject({ lock: true, covered: true });
  });

  it("still wants the tick for a private target, which no rule covers", async () => {
    process.env.LATTICE_SCOPE = join(dir, "scope.txt");
    await expect(startJob({ ...hand, authorized: false })).rejects.toThrow(/permission/);
    await new Promise((r) => setTimeout(r, 5));
    await startJob(hand);
    expect(launched.length).toBe(1);
  });

  it("shows the refusal in the preview, and the page is told a lock is on", async () => {
    process.env.LATTICE_SCOPE = join(dir, "scope.txt");
    const p = await previewJob({ ...hand, target: "example.org" });
    expect(p.ok).toBe(false);
    expect(p.scope).toMatchObject({ lock: true, covered: false });
    const info = await runnerInfo();
    expect(info.enabled && info.scopeLock).toBe(true);
    delete process.env.LATTICE_SCOPE;
    const off = await runnerInfo();
    expect(off.enabled && off.scopeLock).toBe(false);
  });

  it("names a BBOT scan, not a watch, when it refuses one", async () => {
    await writeFile(join(dir, "narrow.txt"), "example.com\n");
    process.env.LATTICE_SCOPE = join(dir, "narrow.txt");
    await expect(
      startJob({ ...hand, engine: "bbot", target: "example.com", authorized: true }),
    ).rejects.toThrow(/A BBOT scan on example\.com also scans the names under it/);
  });
});

describe("Will run, and the run log", () => {
  it("shows the exact command without starting anything", async () => {
    const p = await previewJob({
      location: "local",
      engine: "nmap",
      target: "192.0.2.0/24",
      ports: "22,443",
      skip: "192.0.2.1",
    });
    expect(p).toMatchObject({ ok: true, where: "This PC" });
    expect(p.ok && p.command).toBe(
      "nmap -T4 -p 22,443 --stats-every 3s -oX - --exclude 192.0.2.1 -- 192.0.2.0/24",
    );
    expect(launched).toEqual([]);
  });

  it("says why it can't run, in the same words Start would", async () => {
    const p = await previewJob({ location: "local", engine: "nmap", target: "192.0.2.0/8" });
    expect(p.ok).toBe(false);
    expect(!p.ok && p.reason).toMatch(/too wide|valid IPv4 CIDR/);
    const q = await previewJob({
      location: "local",
      engine: "nmap",
      target: "192.0.2.5",
      ports: "x",
    });
    expect(!q.ok && q.reason).toMatch(/isn't a port/);
  });

  it("keeps a log of every scan, by whom, with the command and where it left from", async () => {
    const mineIn = async () => (await runHistory()).filter((e) => /^127.0.0.[234]$/.test(e.target));
    const ended = async (n: number) =>
      vi.waitFor(async () => {
        const got = await mineIn();
        expect(got.length).toBe(n);
        expect(got.every((e) => e.endedAt != null)).toBe(true);
      });
    await startJob({ ...hand, target: "127.0.0.2" });
    await ended(1);
    await startJob({ ...hand, target: "127.0.0.3", auto: true });
    await ended(2);
    await launch(
      { ...base, targets: ["127.0.0.4"] },
      { origin: "watch", watchId: WATCH, watchName: "Home" },
    );
    await ended(3);
    const mine = await mineIn();
    expect(mine.map((e) => [e.target, e.by, e.result])).toEqual([
      ["127.0.0.4", "watch", "done"],
      ["127.0.0.3", "monitor", "done"],
      ["127.0.0.2", "you", "done"],
    ]);
    expect(mine[0].watch).toBe("Home");
    expect(mine[2].command).toMatch(/^nmap .* -- 127\.0\.0\.2$/);
    expect(mine[2].from).toBe("eth9 192.0.2.5");
    expect(mine[2].location).toBe("This PC");
    expect(mine[2].endedAt).toBeGreaterThanOrEqual(mine[2].startedAt);
  });
});
