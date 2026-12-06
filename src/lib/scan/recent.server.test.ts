import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recentLocal } from "@/lib/scan/recent.server";
import { isScanName, MAX_RECENT, readWslListing } from "@/lib/scan/recent";
import { DATA_FOLDER_REFUSAL } from "@/lib/scan/datafolder.server";
import { NETWORK_REFUSAL } from "@/lib/scan/pathrules";

let home: string;
let root: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "lattice-data-"));
  root = await mkdtemp(join(tmpdir(), "lattice-bbot-"));
  process.env.LATTICE_HOME = home;
});
afterEach(async () => {
  delete process.env.LATTICE_HOME;
  await rm(home, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
});

/** A scan folder with an output.json last touched `minutesAgo` minutes ago. */
async function scan(name: string, minutesAgo: number, body = "{}\n") {
  await mkdir(join(root, name), { recursive: true });
  const file = join(root, name, "output.json");
  await writeFile(file, body);
  const when = new Date(Date.now() - minutesAgo * 60_000);
  await utimes(file, when, when);
}

describe("recent scans on this PC", () => {
  it("lists scans newest first with folder name, size and time", async () => {
    await scan("old_scan", 600, "{}\n");
    await scan("new_scan", 2, '{"a":1}\n{"b":2}\n');
    await scan("middle_scan", 90);
    const list = await recentLocal(root);
    expect(list.map((s) => s.name)).toEqual(["new_scan", "middle_scan", "old_scan"]);
    expect(list[0]).toMatchObject({
      name: "new_scan",
      size: 16,
      path: join(root, "new_scan", "output.json"),
    });
    expect(Math.abs(list[0].mtime - (Date.now() - 2 * 60_000))).toBeLessThan(5000);
  });

  it("offers at most twenty", async () => {
    for (let i = 0; i < MAX_RECENT + 7; i++) await scan(`scan_${i}`, i + 1);
    const list = await recentLocal(root);
    expect(list).toHaveLength(MAX_RECENT);
    expect(list[0].name).toBe("scan_0");
    expect(list.at(-1)?.name).toBe(`scan_${MAX_RECENT - 1}`);
  });

  it("lists only <scan>/output.json directly inside the folder", async () => {
    await scan("good", 5);
    await mkdir(join(root, "no_output"));
    await writeFile(join(root, "stray.json"), "{}");
    await writeFile(join(root, "output.json"), "{}");
    await mkdir(join(root, "good", "nested"));
    await writeFile(join(root, "good", "nested", "output.json"), "{}");
    await mkdir(join(root, "other"));
    await writeFile(join(root, "other", "report.json"), "{}");
    expect((await recentLocal(root)).map((s) => s.name)).toEqual(["good"]);
  });

  it("is an empty list when BBOT has not run here yet", async () => {
    expect(await recentLocal(join(root, "missing"))).toEqual([]);
  });

  it("leaves out a scan folder that is a link", async () => {
    await scan("real", 5);
    const target = await mkdtemp(join(tmpdir(), "lattice-target-"));
    try {
      await writeFile(join(target, "output.json"), "{}");
      try {
        await symlink(target, join(root, "linked"), "junction");
      } catch {
        return;
      }
      expect((await recentLocal(root)).map((s) => s.name)).toEqual(["real"]);
    } finally {
      await rm(target, { recursive: true, force: true });
    }
  });

  it("refuses a network folder before touching it, and never lists the data folder", async () => {
    await expect(recentLocal("\\\\server.example\\share\\.bbot\\scans")).rejects.toThrow(
      NETWORK_REFUSAL,
    );
    await mkdir(join(home, "scans", "x"), { recursive: true });
    await writeFile(join(home, "scans", "x", "output.json"), "{}");
    await expect(recentLocal(join(home, "scans"))).rejects.toThrow(DATA_FOLDER_REFUSAL);
  });
});

describe("a distro's listing", () => {
  const out = [
    "120 1700000300 newest/output.json",
    "5 1700000100 oldest/output.json",
    "50 1700000200 with space/output.json",
    "9 1700000999 ../escape/output.json",
    "9 1700000999 a/b/output.json",
    "not a line",
    "7 1700000050 elsewhere/report.json",
    "",
  ].join("\n");

  it("reads size, time and name, newest first, with a path under ~/.bbot/scans", () => {
    const list = readWslListing(out);
    expect(list.map((s) => s.name)).toEqual(["newest", "with space", "oldest"]);
    expect(list[0]).toEqual({
      name: "newest",
      path: "~/.bbot/scans/newest/output.json",
      size: 120,
      mtime: 1_700_000_300_000,
    });
  });

  it("drops names that could leave the folder or carry control characters", () => {
    expect(isScanName("sweet_alice")).toBe(true);
    for (const bad of ["", "..", ".", "a/b", "a\\b", "a\nb", "a‮b", "x".repeat(201)]) {
      expect(isScanName(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("cuts to twenty", () => {
    const many = Array.from({ length: 30 }, (_, i) => `1 ${1_700_000_000 + i} s${i}/output.json`);
    expect(readWslListing(many.join("\n"))).toHaveLength(MAX_RECENT);
  });
});
