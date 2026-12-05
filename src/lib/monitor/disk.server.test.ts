import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appendLine,
  dataDir,
  newId,
  pathFor,
  readJson,
  readLines,
  refreshBackup,
  safeId,
  writeJson,
} from "@/lib/monitor/disk.server";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "lattice-test-"));
  process.env.LATTICE_HOME = home;
});
afterEach(async () => {
  delete process.env.LATTICE_HOME;
  await rm(home, { recursive: true, force: true });
});

describe("data folder", () => {
  it("uses LATTICE_HOME", () => {
    expect(dataDir()).toBe(home);
  });
  it("only builds paths from ids it made", () => {
    expect(pathFor("inventory", newId())).toContain(home);
    expect(() => pathFor("inventory", "../../etc/passwd")).toThrow();
    expect(() => safeId("ABCDEF0123456789")).toThrow();
  });
});

describe("writeJson", () => {
  it("writes whole files and leaves no temp file behind", async () => {
    const path = join(home, "a", "state.json");
    await Promise.all(Array.from({ length: 20 }, (_, i) => writeJson(path, { i })));
    const read = await readJson<{ i: number }>(path);
    expect(read).toEqual({ state: "ok", value: { i: 19 } });
    expect((await readdir(join(home, "a"))).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("never overwrites a file it cannot read", async () => {
    const path = join(home, "state.json");
    await writeFile(path, "{ half a file");
    await expect(writeJson(path, { ok: true })).rejects.toThrow(/left it alone/);
    expect(await readFile(path, "utf8")).toBe("{ half a file");
  });
});

describe("refreshBackup", () => {
  it("keeps a copy of the config next to it", async () => {
    const path = join(home, "config.json");
    await writeFile(path, '{"watches":[]}');
    await refreshBackup(path);
    expect(await readFile(`${path}.bak`, "utf8")).toBe('{"watches":[]}');
  });
});

describe("logs", () => {
  it("ignores a torn last line and starts the next entry on its own line", async () => {
    const path = join(home, "log.jsonl");
    await appendLine(path, { n: 1 });
    await writeFile(path, (await readFile(path, "utf8")) + '{"n":2,"tor');
    expect(await readLines(path)).toEqual([{ n: 1 }]);
    await appendLine(path, { n: 3 });
    expect(await readLines(path)).toEqual([{ n: 1 }, { n: 3 }]);
  });
  it("reads a missing log as empty", async () => {
    expect(await readLines(join(home, "none.jsonl"))).toEqual([]);
  });
});
