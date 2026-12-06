import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DATA_FOLDER_REFUSAL,
  driveFromWslShare,
  isInside,
  pointsAtDataFolder,
  refuseDataFolder,
  wslDataFolder,
} from "@/lib/scan/datafolder.server";
import { followFile } from "@/lib/scan/fileread.server";
import { listRunFiles } from "@/lib/monitor/folder.server";

let home: string;
let other: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "lattice-data-"));
  other = await mkdtemp(join(tmpdir(), "lattice-other-"));
  process.env.LATTICE_HOME = home;
});
afterEach(async () => {
  delete process.env.LATTICE_HOME;
  await rm(home, { recursive: true, force: true });
  await rm(other, { recursive: true, force: true });
});

describe("the data folder is never read", () => {
  it("refuses Follow on the webhook file and on anything else in the folder", async () => {
    await writeFile(join(home, "webhook.json"), JSON.stringify({ url: "https://hooks.example/x" }));
    await mkdir(join(home, "inventory"));
    await writeFile(join(home, "inventory", "0123456789abcdef.json"), "{}");
    await expect(followFile("local", join(home, "webhook.json"), 0, false)).rejects.toThrow(
      DATA_FOLDER_REFUSAL,
    );
    await expect(
      followFile("local", join(home, "inventory", "0123456789abcdef.json"), 0, false),
    ).rejects.toThrow(DATA_FOLDER_REFUSAL);
  });

  it("refuses a path that climbs back into it, and one that is not there yet", async () => {
    await writeFile(join(home, "config.json"), "{}");
    const climbing = join(other, "..", home.split(/[\\/]/).pop() ?? "", "config.json");
    await expect(followFile("local", climbing, 0, false)).rejects.toThrow(DATA_FOLDER_REFUSAL);
    await expect(followFile("local", join(home, "later.json"), 0, false)).rejects.toThrow(
      DATA_FOLDER_REFUSAL,
    );
  });

  it("refuses a link that points into it", async () => {
    await writeFile(join(home, "webhook.json"), "{}");
    const link = join(other, "innocent.json");
    try {
      await symlink(join(home, "webhook.json"), link);
    } catch {
      return; // creating links needs a privilege on some Windows set-ups
    }
    await expect(followFile("local", link, 0, false)).rejects.toThrow(DATA_FOLDER_REFUSAL);
  });

  it("still reads a scan file anywhere else", async () => {
    const file = join(other, "output.json");
    await writeFile(file, '{"type":"SCAN"}\n');
    const tail = await followFile("local", file, 0, false);
    expect(tail.text).toContain("SCAN");
  });

  it("refuses a folder watch on the data folder, and still lists another folder", async () => {
    await expect(listRunFiles("local", home)).rejects.toThrow(DATA_FOLDER_REFUSAL);
    await mkdir(join(home, "sub"));
    await expect(listRunFiles("local", join(home, "sub"))).rejects.toThrow(DATA_FOLDER_REFUSAL);
    await expect(listRunFiles("local", other)).resolves.toEqual([]);
  });

  it("checks the real path of the data folder when it is itself reached through a link", async () => {
    await writeFile(join(home, "webhook.json"), "{}");
    const linkedHome = join(other, "home-link");
    try {
      await symlink(home, linkedHome, "junction");
    } catch {
      return;
    }
    await expect(refuseDataFolder(join(linkedHome, "webhook.json"))).rejects.toThrow(
      DATA_FOLDER_REFUSAL,
    );
  });
});

describe("path comparison", () => {
  it("knows inside from outside", () => {
    expect(isInside("/a/b", "/a/b", false)).toBe(true);
    expect(isInside("/a/b/c.json", "/a/b", false)).toBe(true);
    expect(isInside("/a/bc/c.json", "/a/b", false)).toBe(false);
    expect(isInside("/a", "/a/b", false)).toBe(false);
  });

  it("ignores case where the file system does", () => {
    expect(isInside("/A/B/c.json", "/a/b", true)).toBe(true);
    // (Node's own path functions already ignore case on Windows.)
    if (process.platform !== "win32") expect(isInside("/A/B/c.json", "/a/b", false)).toBe(false);
  });
});

describe("the data folder as WSL sees it", () => {
  it("turns a Windows path into the /mnt form", () => {
    expect(wslDataFolder("C:\\Users\\someone\\.lattice", "win32")).toBe(
      "/mnt/c/Users/someone/.lattice",
    );
    expect(wslDataFolder("D:/data/lattice/", "win32")).toBe("/mnt/d/data/lattice");
  });

  it("reads a Windows drive reached through a distro's share", () => {
    expect(
      driveFromWslShare("\\\\wsl.localhost\\lab-distro\\mnt\\c\\Users\\someone\\.lattice"),
    ).toBe("C:\\Users\\someone\\.lattice");
    expect(driveFromWslShare("//wsl$/lab-distro/mnt/d/data/webhook.json")).toBe(
      "D:\\data\\webhook.json",
    );
    expect(driveFromWslShare("\\\\wsl.localhost\\lab-distro\\home\\me")).toBeNull();
    expect(driveFromWslShare("C:\\Users\\someone")).toBeNull();
  });

  it.skipIf(process.platform !== "win32")(
    "refuses the data folder reached through a distro's share",
    async () => {
      const m = home.match(/^([a-zA-Z]):\\(.*)$/);
      if (!m) return;
      const share = `\\\\wsl.localhost\\lab-distro\\mnt\\${m[1].toLowerCase()}\\${m[2]}\\webhook.json`;
      await expect(refuseDataFolder(share)).rejects.toThrow(DATA_FOLDER_REFUSAL);
    },
  );

  it("has none off Windows", () => {
    expect(wslDataFolder("/home/me/.lattice", "linux")).toBeNull();
    expect(pointsAtDataFolder("/mnt/c/Users/me/.lattice/webhook.json", null)).toBe(false);
  });

  it("sees a path into it, however it is written", () => {
    const data = "/mnt/c/Users/someone/.lattice";
    expect(pointsAtDataFolder("/mnt/c/Users/someone/.lattice/webhook.json", data)).toBe(true);
    expect(pointsAtDataFolder("/mnt/C/users/SOMEONE/.Lattice/webhook.json", data)).toBe(true);
    expect(pointsAtDataFolder("/mnt/c/Users/someone/x/../.lattice/config.json", data)).toBe(true);
    expect(pointsAtDataFolder("/mnt/c/Users//someone/./.lattice", data)).toBe(true);
    expect(pointsAtDataFolder("/mnt/c/Users/someone/.lattice-other/a.json", data)).toBe(false);
    expect(pointsAtDataFolder("/home/me/scans/output.json", data)).toBe(false);
  });
});
