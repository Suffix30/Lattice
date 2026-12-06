import { describe, expect, it } from "vitest";
import { parseDuration, parseWatches } from "@/lib/monitor/config";
import { parseConfig } from "@/lib/monitor/watches.server";

const scan = (source: Record<string, unknown>, name = "Lab") => ({
  name,
  source: {
    kind: "scan",
    location: "local",
    engine: "nmap",
    targets: ["127.0.0.1"],
    every: "1h",
    ...source,
  },
});

describe("watch settings", () => {
  it("reads quiet hours and an nmap exclusion list, and refuses them where they don't fit", () => {
    const scan = (extra: Record<string, unknown>, engine = "nmap") => ({
      name: "W",
      source: {
        kind: "scan",
        location: "local",
        engine,
        targets: ["127.0.0.1"],
        every: "1h",
        ...extra,
      },
    });
    const ok = parseWatches([
      scan({ quietHours: "22:00-07:00", exclude: ["127.0.0.9", "127.0.2.0/24"] }),
    ]);
    expect(ok.problems).toEqual([]);
    expect(ok.scans[0]).toMatchObject({
      exclude: ["127.0.0.9", "127.0.2.0/24"],
      quiet: { from: 1320, to: 420 },
      quietText: "22:00-07:00",
    });
    for (const bad of [
      scan({ quietHours: "late" }),
      scan({ exclude: ["example.com"] }),
      scan({ exclude: ["127.0.0.9"] }, "builtin"),
      scan({ rate: 0 }),
      scan({ rate: 1.5 }),
      scan({ header: "Host: example.com" }),
      scan({ header: "X-A: it's" }),
    ])
      expect(parseWatches([bad]).scans).toEqual([]);
    const program = parseWatches([scan({ rate: 3, header: "X-Bug-Bounty: someone" })]);
    expect(program.problems).toEqual([]);
    expect(program.scans[0].program).toEqual({ rate: 3, header: "X-Bug-Bounty: someone" });
  });

  it("reads which pages get screenshots, off unless named", () => {
    const scan = (extra: Record<string, unknown>) => ({
      name: "W",
      source: {
        kind: "scan",
        location: "local",
        engine: "nmap",
        targets: ["127.0.0.1"],
        every: "1h",
        ...extra,
      },
    });
    expect(parseWatches([scan({})]).scans[0].screenshots).toEqual([]);
    const on = parseWatches([
      scan({ screenshots: ["*.App.Example", "admin.*", "www.example.com", "*", "*"] }),
    ]);
    expect(on.problems).toEqual([]);
    expect(on.scans[0].screenshots).toEqual(["*.app.example", "admin.*", "www.example.com", "*"]);
    for (const bad of [["a b"], ["*foo"], ["../x"], [""]])
      expect(parseWatches([scan({ screenshots: bad })]).scans).toEqual([]);
  });

  it("reads folder watches both ways, and scan watches", () => {
    const out = parseWatches([
      { location: "wsl:lab-distro", folder: "~/.bbot/scans" },
      { name: "Docker", source: { kind: "files", folder: "/srv/bbot" } },
      scan({ engine: "builtin", every: "5m", timeLimit: "2m" }),
      scan(
        {
          engine: "bbot",
          targets: ["192.0.2.0/28"],
          every: "1d",
          profile: "both",
          blacklist: ["x.example"],
        },
        "Range",
      ),
    ]);
    expect(out.problems).toEqual([]);
    expect(out.folders.map((f) => f.name)).toEqual(["scans", "Docker"]);
    expect(out.scans).toHaveLength(2);
    expect(out.scans[0]).toMatchObject({
      engine: "builtin",
      everyMs: 300_000,
      timeLimitMs: 120_000,
    });
    expect(out.scans[1]).toMatchObject({
      everyMs: 86_400_000,
      blacklist: ["x.example"],
      profile: "both",
    });
    expect(out.scans[0].id).toMatch(/^[a-f0-9]{16}$/);
  });

  it("drops a stored target that begins with a dash, and says why", () => {
    for (const target of ["-oX /tmp/x", "--script=x", "-iL/etc/passwd"]) {
      const out = parseWatches([scan({ targets: ["127.0.0.1", target] })]);
      expect(out.scans).toEqual([]);
      expect(out.problems[0]).toMatch(/Watch 1 \(Lab\) was left out: targets\.1/);
    }
  });

  it("drops what is outside the lists or the limits", () => {
    const bad = [
      scan({ engine: "masscan" }),
      scan({ profile: "-sS" }),
      scan({ engine: "bbot", profile: "quick", every: "2h" }),
      scan({ every: "1m" }),
      scan({ engine: "bbot", every: "30m" }),
      scan({ every: "often" }),
      scan({ timeLimit: "3d" }),
      scan({ targets: ["10.0.0.0/8"] }),
      scan({ engine: "builtin", targets: ["127.0.0.1", "127.0.0.2"] }),
      scan({ location: "vbox:00000000-0000-0000-0000-000000000000" }),
      scan({ sshUser: "kali" }),
      scan({ startVm: true }),
      scan({ location: "wsl:x", via: "y" }),
      scan({ blacklist: ["x.example"] }),
      scan({ engine: "bbot", every: "2h", blacklist: ["-x"] }),
      scan({ interface: "eth0; reboot" }),
      scan({ authorized: true }),
      scan({ targets: [] }),
      { name: "No source" },
    ];
    const out = parseWatches(bad);
    expect(out.scans).toEqual([]);
    expect(out.problems).toHaveLength(bad.length);
  });

  it("reads durations", () => {
    expect(parseDuration("90m")).toBe(5_400_000);
    expect(parseDuration("1.5h")).toBe(5_400_000);
    expect(parseDuration(30)).toBe(1_800_000);
    expect(parseDuration("1w")).toBeNull();
    expect(parseDuration(-1)).toBeNull();
  });

  it("keeps folder and scan watches apart in the config", () => {
    const cfg = parseConfig({ watches: [{ folder: "/x" }, scan({})] }, {});
    expect(cfg.watches).toHaveLength(1);
    expect(cfg.scans).toHaveLength(1);
  });
});

describe("the scope file at load", () => {
  it("leaves out a public scan watch the scope file doesn't cover, quoting the rule", async () => {
    const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { loadConfig } = await import("@/lib/monitor/watches.server");
    const home = await mkdtemp(join(tmpdir(), "lattice-cfg-"));
    const before = { home: process.env.LATTICE_HOME, scope: process.env.LATTICE_SCOPE };
    try {
      process.env.LATTICE_HOME = home;
      await writeFile(
        join(home, "config.json"),
        JSON.stringify({
          watches: [
            scan({ targets: ["127.0.0.1"] }, "Loopback"),
            scan({ targets: ["shop.example.com"] }, "Shop"),
            scan({ targets: ["dev.example.com"] }, "Dev"),
            scan({ targets: ["example.org"] }, "Other"),
          ],
        }),
      );
      delete process.env.LATTICE_SCOPE;
      let cfg = await loadConfig();
      expect(cfg.scans.map((w) => w.name)).toEqual(["Loopback"]);
      expect(cfg.problems.join("\n")).toMatch(/LATTICE_SCOPE/);

      await writeFile(join(home, "scope.txt"), "*.example.com\n!dev.example.com\n");
      process.env.LATTICE_SCOPE = join(home, "scope.txt");
      cfg = await loadConfig();
      expect(cfg.scans.map((w) => w.name)).toEqual(["Loopback", "Shop"]);
      expect(cfg.problems.join("\n")).toContain(
        'Dev was left out: dev.example.com is excluded by line 2 of the scope file, "!dev.example.com"',
      );
      expect(cfg.problems.join("\n")).toContain("Other was left out: No rule");
    } finally {
      if (before.home == null) delete process.env.LATTICE_HOME;
      else process.env.LATTICE_HOME = before.home;
      if (before.scope == null) delete process.env.LATTICE_SCOPE;
      else process.env.LATTICE_SCOPE = before.scope;
      // loadConfig refreshes config.json.bak in the background; writes run in order, so an
      // empty job finishes only after it.
      const { enqueue } = await import("@/lib/monitor/disk.server");
      await enqueue(async () => undefined);
      await rm(home, { recursive: true, force: true });
    }
  });
});
