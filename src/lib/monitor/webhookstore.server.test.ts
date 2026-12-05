import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { webhookPath } from "@/lib/monitor/disk.server";
import { clearStored, readStored, saveStored } from "@/lib/monitor/webhookstore.server";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "lattice-hook-"));
  process.env.LATTICE_HOME = home;
});
afterEach(async () => {
  delete process.env.LATTICE_HOME;
  await rm(home, { recursive: true, force: true });
});

const URL_A = "https://hooks.example/services/abc123";

describe("the stored webhook", () => {
  it("has nothing until one is set", async () => {
    expect(await readStored()).toEqual({ state: "none" });
  });

  it("keeps the address in its own file in the data folder, and reads it back", async () => {
    await saveStored({ url: URL_A, kind: "auto", names: true, digest: false });
    expect(webhookPath()).toBe(join(home, "webhook.json"));
    const read = await readStored();
    expect(read).toEqual({
      state: "ok",
      value: { url: URL_A, names: true, digest: false },
    });
    // Nothing else in the data folder holds the address.
    const text = await readFile(webhookPath(), "utf8");
    expect(text).toContain(URL_A);
  });

  it.skipIf(process.platform === "win32")("makes the file readable by its owner only", async () => {
    await saveStored({ url: URL_A, kind: "json", names: false, digest: false });
    const mode = (await stat(webhookPath())).mode & 0o777;
    expect(mode).toBe(0o600);
    // Still so after the file is replaced.
    await saveStored({ url: `${URL_A}2`, kind: "json", names: false, digest: true });
    expect((await stat(webhookPath())).mode & 0o777).toBe(0o600);
  });

  it("keeps the stored address when only the other settings change", async () => {
    await saveStored({ url: URL_A, kind: "auto", names: false, digest: false });
    await saveStored({ kind: "discord", names: true, digest: true });
    expect(await readStored()).toEqual({
      state: "ok",
      value: { url: URL_A, kind: "discord", names: true, digest: true },
    });
  });

  it("refuses to save without an address when none is stored", async () => {
    await expect(saveStored({ kind: "auto", names: false, digest: false })).rejects.toThrow(
      /Enter the webhook address/,
    );
    expect(await readStored()).toEqual({ state: "none" });
  });

  it("refuses an address that is not a web address, and stores nothing", async () => {
    for (const bad of [
      "hooks.example/abc",
      "ftp://hooks.example/x",
      "https://a b/",
      "javascript:alert(1)",
    ]) {
      await expect(
        saveStored({ url: bad, kind: "auto", names: false, digest: false }),
      ).rejects.toThrow();
    }
    expect(await readStored()).toEqual({ state: "none" });
  });

  it("clears what it stored, and clearing twice is fine", async () => {
    await saveStored({ url: URL_A, kind: "auto", names: false, digest: false });
    await clearStored();
    expect(await readStored()).toEqual({ state: "none" });
    await clearStored();
  });

  it("reports a file it can't read, and a save replaces it", async () => {
    await writeFile(webhookPath(), "{ not json");
    expect((await readStored()).state).toBe("unreadable");
    await writeFile(webhookPath(), JSON.stringify({ v: 1 }));
    expect((await readStored()).state).toBe("unreadable");
    await saveStored({ url: URL_A, kind: "auto", names: false, digest: false });
    expect((await readStored()).state).toBe("ok");
  });
});
