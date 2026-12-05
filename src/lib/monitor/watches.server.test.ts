import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dns, port, run, scan } from "@/test/bbot-fixtures";
import {
  monitorView,
  parseConfig,
  runWatches,
  runText,
  seedWatch,
  watchId,
  watchRuns,
} from "@/lib/monitor/watches.server";

let home: string;
let folder: string;
let server: Server;
let posts: Array<Record<string, unknown>>;
let status: number;
let clock: number;

async function listen() {
  posts = [];
  status = 204;
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (status < 300) posts.push(JSON.parse(body) as Record<string, unknown>);
      res.statusCode = status;
      res.end();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
}

/** Put a scan in the watched folder, with its own modified time so the order is known. */
async function drop(name: string, text: string) {
  const dir = join(folder, name);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "output.json");
  await writeFile(file, text);
  clock += 10;
  await utimes(file, clock, clock);
  return file;
}

const names = (...list: string[]) => list.map((n) => dns(n));
const restart = () => {
  delete (globalThis as { __latticeWatches?: unknown }).__latticeWatches;
};

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "lattice-home-"));
  folder = await mkdtemp(join(tmpdir(), "lattice-scans-"));
  clock = 1_700_000_000;
  process.env.LATTICE_HOME = home;
  process.env.LATTICE_WATCHES = JSON.stringify([{ name: "example", folder }]);
  process.env.LATTICE_WEBHOOK_URL = await listen();
  process.env.LATTICE_WEBHOOK_KIND = "json";
  delete process.env.LATTICE_WEBHOOK_NAMES;
  restart();
});

afterEach(async () => {
  for (const k of [
    "LATTICE_HOME",
    "LATTICE_WATCHES",
    "LATTICE_WEBHOOK_URL",
    "LATTICE_WEBHOOK_KIND",
    "LATTICE_WEBHOOK_NAMES",
  ]) {
    delete process.env[k];
  }
  await new Promise((done) => server.close(done));
  restart();
  await rm(home, { recursive: true, force: true });
  await rm(folder, { recursive: true, force: true });
});

describe("a folder watch", () => {
  it("reports a new in-scope subdomain from a finished run", async () => {
    await runWatches(); // the watch begins on an empty folder
    await drop("one", run(names("www.example.com"), { id: "SCAN:one" }));
    await runWatches();
    expect(posts).toHaveLength(1);
    expect(posts[0].baseline).toBe(true);

    await drop("two", run(names("www.example.com", "new.example.com"), { id: "SCAN:two" }));
    await runWatches();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ baseline: false, counts: { newHosts: 1 } });
    expect(posts[1].newHosts).toBeUndefined();
  });

  it("includes names only when the setting says so", async () => {
    process.env.LATTICE_WEBHOOK_NAMES = "1";
    await runWatches();
    await drop("one", run(names("www.example.com"), { id: "SCAN:one" }));
    await runWatches();
    await drop("two", run(names("www.example.com", "new.example.com"), { id: "SCAN:two" }));
    await runWatches();
    expect(posts[1].newHosts).toEqual(["new.example.com"]);
  });

  it("never uses a run that has not finished", async () => {
    await runWatches();
    await drop("one", run(names("a.example.com"), { id: "SCAN:one" }));
    await runWatches();
    const file = await drop(
      "two",
      run(names("a.example.com", "b.example.com"), { id: "SCAN:two", status: null }),
    );
    await drop(
      "three",
      run(names("a.example.com", "c.example.com"), { id: "SCAN:three", status: "ABORTED" }),
    );
    await runWatches();
    expect(posts).toHaveLength(1);
    // The scan finishes: its closing event arrives, and only then is it compared.
    await appendFile(file, JSON.stringify(scan("FINISHED", { id: "SCAN:two" })) + "\n");
    await runWatches();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ counts: { newHosts: 1 } });
  });

  it("raises nothing for a name that vanishes for one run and returns", async () => {
    await runWatches();
    await drop("r1", run(names("a.example.com", "flicker.example.com"), { id: "SCAN:1" }));
    await runWatches();
    await drop("r2", run(names("a.example.com"), { id: "SCAN:2" }));
    await runWatches();
    await drop("r3", run(names("a.example.com", "flicker.example.com"), { id: "SCAN:3" }));
    await runWatches();
    expect(posts).toHaveLength(1); // the baseline only
    const view = await monitorView(true);
    expect(view.watches[0]).toMatchObject({ state: "ok", runs: 3, hosts: 2 });
  });

  it("treats scans already in the folder as history, not news", async () => {
    await drop("old1", run(names("a.example.com"), { id: "SCAN:old1" }));
    await drop("old2", run(names("a.example.com", "b.example.com"), { id: "SCAN:old2" }));
    await runWatches();
    expect(posts).toHaveLength(0);
    await drop(
      "fresh",
      run(names("a.example.com", "b.example.com", "c.example.com"), { id: "SCAN:fresh" }),
    );
    await runWatches();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ baseline: false, counts: { newHosts: 1 } });
  });

  it("resumes after a restart without alerting twice", async () => {
    await runWatches();
    await drop("one", run(names("a.example.com"), { id: "SCAN:one" }));
    await drop("two", run(names("a.example.com", "b.example.com"), { id: "SCAN:two" }));
    await runWatches();
    expect(posts).toHaveLength(2);
    restart();
    await runWatches();
    expect(posts).toHaveLength(2);
    await drop(
      "three",
      run(names("a.example.com", "b.example.com", "c.example.com"), { id: "SCAN:three" }),
    );
    await runWatches();
    expect(posts).toHaveLength(3);
  });

  it("holds a message while the webhook is down, then delivers it", async () => {
    await runWatches();
    status = 500;
    await drop("one", run(names("a.example.com"), { id: "SCAN:one" }));
    await runWatches();
    expect(posts).toHaveLength(0);
    expect((await monitorView(true)).watches[0].pending).toBe(1);
    status = 204;
    restart();
    await runWatches();
    expect(posts).toHaveLength(1);
    expect((await monitorView(true)).watches[0].pending).toBe(0);
  });

  it("keeps a list of runs and can read one back to draw", async () => {
    await runWatches();
    await drop(
      "one",
      run([...names("a.example.com"), port("a.example.com", 443)], { id: "SCAN:one" }),
    );
    await runWatches();
    await drop("two", run(names("a.example.com", "b.example.com"), { id: "SCAN:two" }));
    await runWatches();
    const id = watchId("local", folder);
    const runs = await watchRuns(id);
    expect(runs.map((r) => r.key)).toEqual(["SCAN:two", "SCAN:one"]);
    expect(runs[0].changes.map((c) => c.key)).toContain("dns:b.example.com");
    const back = await runText(id, "SCAN:one");
    expect(back.text).toContain("a.example.com");
    expect(back.text).toContain('"SCAN"');
  });

  it("starts a watch's history from an existing file", async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), "lattice-seed-"));
    const file = join(elsewhere, "output.json");
    await writeFile(file, run(names("a.example.com", "b.example.com"), { id: "SCAN:seed" }));
    await runWatches();
    const id = watchId("local", folder);
    expect(await seedWatch(id, file)).toEqual({ hosts: 2, ports: 0 });
    await expect(seedWatch(id, file)).rejects.toThrow(/already has history/);
    // The very first new run is compared and alerts: there was something to compare with.
    await drop(
      "next",
      run(names("a.example.com", "b.example.com", "c.example.com"), { id: "SCAN:next" }),
    );
    await runWatches();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ baseline: false, counts: { newHosts: 1 } });
    await rm(elsewhere, { recursive: true, force: true });
  });

  it("says plainly when the folder is missing", async () => {
    process.env.LATTICE_WATCHES = JSON.stringify([{ name: "x", folder: join(folder, "nope") }]);
    restart();
    await runWatches();
    const view = await monitorView(true);
    expect(view.watches[0].state).toBe("error");
    expect(view.watches[0].error).toMatch(/no folder/i);
  });
});

describe("settings", () => {
  it("reads watches and the webhook from the environment", () => {
    const cfg = parseConfig(null, {
      LATTICE_WATCHES: JSON.stringify([{ location: "wsl:Ubuntu", folder: "~/.bbot/scans" }]),
      LATTICE_WEBHOOK_URL: "https://discord.com/api/webhooks/1/x",
    });
    expect(cfg.watches[0]).toMatchObject({ location: "wsl:Ubuntu", name: "scans" });
    expect(cfg.watches[0].id).toMatch(/^[a-f0-9]{16}$/);
    expect(cfg.webhook).toMatchObject({ kind: "discord", names: false });
  });
  it("leaves out what it can't use and says so", () => {
    const cfg = parseConfig(
      {
        watches: [{ folder: "" }, { folder: "/x", location: "vbox:abc" }],
        webhook: { url: "ftp://x" },
      },
      {},
    );
    expect(cfg.watches).toEqual([]);
    expect(cfg.webhook).toBeNull();
    expect(cfg.problems).toHaveLength(3);
  });
});
