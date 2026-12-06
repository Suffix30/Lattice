import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { followFile } from "@/lib/scan/fileread.server";
import { listRunFiles } from "@/lib/monitor/folder.server";
import { NETWORK_REFUSAL, NOT_FOLLOWABLE } from "@/lib/scan/pathrules";

// Wrap the file functions so a test can see what was touched (and make one path "resolve" to
// a share, which cannot be set up on a test machine).
const touched: string[] = [];
let shareFor: string | null = null;
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: (async (path: string, ...rest: unknown[]) => {
      touched.push(`open ${path}`);
      return (real.open as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof real.open,
    stat: (async (path: string, ...rest: unknown[]) => {
      touched.push(`stat ${path}`);
      return (real.stat as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof real.stat,
    lstat: (async (path: string, ...rest: unknown[]) => {
      touched.push(`lstat ${path}`);
      return (real.lstat as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof real.lstat,
    readdir: (async (path: string, ...rest: unknown[]) => {
      touched.push(`readdir ${path}`);
      return (real.readdir as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof real.readdir,
    realpath: (async (path: string, ...rest: unknown[]) => {
      touched.push(`realpath ${path}`);
      if (shareFor && String(path).includes(shareFor)) return "\\\\server.example\\share\\x.json";
      return (real.realpath as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof real.realpath,
  };
});

let home: string;
let dir: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "lattice-data-"));
  dir = await mkdtemp(join(tmpdir(), "lattice-scans-"));
  process.env.LATTICE_HOME = home;
  touched.length = 0;
  shareFor = null;
});
afterEach(async () => {
  delete process.env.LATTICE_HOME;
  await rm(home, { recursive: true, force: true });
  await rm(dir, { recursive: true, force: true });
});

const NETWORK_FORMS = [
  "\\\\server.example\\share\\output.json",
  // `//server/share` is a network path on Windows only; elsewhere it is an ordinary path.
  ...(process.platform === "win32" ? ["//server.example/share/output.json"] : []),
  "\\\\?\\UNC\\server.example\\share\\output.json",
  "\\\\.\\UNC\\server.example\\share\\output.json",
  '"\\\\server.example\\share\\output.json"',
];

describe("Follow and network paths", () => {
  it("refuses every UNC form before anything touches it", async () => {
    for (const p of NETWORK_FORMS) {
      await expect(followFile("local", p, 0, false), p).rejects.toThrow(NETWORK_REFUSAL);
    }
    expect(touched.filter((t) => t.includes("server.example"))).toEqual([]);
  });

  it("refuses a folder watch on a network path before anything touches it", async () => {
    const forms = ["\\\\server.example\\share\\scans"];
    if (process.platform === "win32") forms.push("//server.example/share/scans");
    for (const p of forms) {
      await expect(listRunFiles("local", p), p).rejects.toThrow(NETWORK_REFUSAL);
    }
    expect(touched.filter((t) => t.includes("server.example"))).toEqual([]);
  });

  it("refuses a local path that turns out to be on a share once resolved", async () => {
    await writeFile(join(dir, "link.json"), "{}");
    shareFor = "link.json";
    await expect(followFile("local", join(dir, "link.json"), 0, false)).rejects.toThrow(
      NETWORK_REFUSAL,
    );
    expect(touched.some((t) => t.startsWith("open "))).toBe(false);
  });

  it("refuses a watch folder that resolves to a share, and opens nothing in it", async () => {
    await mkdir(join(dir, "behind"));
    shareFor = "behind";
    await expect(listRunFiles("local", join(dir, "behind"))).rejects.toThrow(NETWORK_REFUSAL);
    expect(touched.some((t) => t.startsWith("readdir "))).toBe(false);
  });
});

describe("Follow resolves the real path", () => {
  it("reads an ordinary file, and says what it could not find", async () => {
    await writeFile(join(dir, "output.json"), '{"type":"SCAN"}\n');
    const tail = await followFile("local", join(dir, "output.json"), 0, false);
    expect(tail.text).toBe('{"type":"SCAN"}\n');
    await expect(followFile("local", join(dir, "nope.json"), 0, false)).rejects.toThrow(
      /There is no file at/,
    );
  });

  it("checks the extension on the real file: a link named .json to something else is refused", async () => {
    await writeFile(join(dir, "secret.txt"), "not a scan");
    const link = join(dir, "output.json");
    try {
      await symlink(join(dir, "secret.txt"), link, "file");
    } catch {
      return; // creating links needs a privilege some machines don't give
    }
    await expect(followFile("local", link, 0, false)).rejects.toThrow(NOT_FOLLOWABLE);
  });

  it("checks the data folder on the real file: a link into it is refused", async () => {
    await writeFile(join(home, "webhook.json"), '{"url":"https://hooks.example/x"}');
    const link = join(dir, "output.json");
    try {
      await symlink(join(home, "webhook.json"), link, "file");
    } catch {
      return;
    }
    await expect(followFile("local", link, 0, false)).rejects.toThrow(/data folder/);
  });

  it("follows a link to an event file", async () => {
    await writeFile(join(dir, "real.json"), "line\n");
    const link = join(dir, "output.json");
    try {
      await symlink(join(dir, "real.json"), link, "file");
    } catch {
      return;
    }
    expect((await followFile("local", link, 0, false)).text).toBe("line\n");
  });
});

describe("a watch lists real scan folders only", () => {
  it("leaves out a scan folder that is a link", async () => {
    await mkdir(join(dir, "real_scan"));
    await writeFile(join(dir, "real_scan", "output.json"), "{}\n");
    await mkdir(join(dir, "elsewhere"));
    await writeFile(join(dir, "elsewhere", "output.json"), "{}\n");
    try {
      await symlink(join(dir, "elsewhere"), join(dir, "linked_scan"), "junction");
    } catch {
      return;
    }
    const names = (await listRunFiles("local", dir)).map((f) => f.dir).sort();
    expect(names).toEqual(["elsewhere", "real_scan"]);
  });
});
