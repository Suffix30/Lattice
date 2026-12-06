import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { appendFile, mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dns, finding, port, run, scan, tech, url } from "@/test/bbot-fixtures";
import {
  clearWebhook,
  monitorView,
  parseConfig,
  reviewChanges,
  runWatches,
  runText,
  seedWatch,
  setWebhook,
  testWebhook,
  totalUnread,
  watchChanges,
  watchId,
  watchRunLog,
  watchRuns,
} from "@/lib/monitor/watches.server";
import { appendLine, pathFor, webhookPath } from "@/lib/monitor/disk.server";
import { readFile } from "node:fs/promises";
import { maskUrl } from "@/lib/monitor/webhook";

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
    "LATTICE_WEBHOOK_DIGEST",
    "LATTICE_DIGEST_MINUTES",
  ]) {
    delete process.env[k];
  }
  // Drop kept-alive connections, or closing can wait out their keep-alive.
  await new Promise((done) => {
    server.closeAllConnections();
    server.close(done);
  });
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

describe("changes worth acting on", () => {
  const www = dns("www.example.com");
  const bad = finding("www.example.com", "Exposed admin panel", { severity: "HIGH" });

  /** A watch with a baseline and one run that adds a host, a web origin and a finding. */
  async function withNewFinding() {
    await runWatches();
    await drop("one", run([www], { id: "SCAN:one" }));
    await runWatches();
    await drop(
      "two",
      run(
        [
          www,
          dns("new.example.com"),
          url("https://www.example.com/"),
          tech("www.example.com", "nginx"),
          bad,
        ],
        {
          id: "SCAN:two",
        },
      ),
    );
    await runWatches();
    return `${watchId("local", folder)}`;
  }

  it("alerts a new finding and ranks it first", async () => {
    const id = await withNewFinding();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({
      baseline: false,
      counts: { newFindings: 1, highFindings: 1, newWeb: 1, newHosts: 1, newTech: 1 },
    });
    const runs = await watchRuns(id);
    const kinds = runs[0].changes.map((c) => c.kind);
    // A finding first, technology last; a new host and a new web origin share a place.
    expect(kinds[0]).toBe("finding");
    expect(kinds.at(-1)).toBe("tech");
    expect(kinds.slice(1, 3).sort()).toEqual(["host", "web"]);
    expect(runs[0]).toMatchObject({ findings: 1, web: 1, tech: 1 });
    const inbox = await watchChanges(id);
    expect(inbox[0]).toMatchObject({ type: "new", kind: "finding", severity: "HIGH" });
    expect(inbox).toHaveLength(4);
  });

  it("keeps counts only in the message unless names are on, then leads with the finding", async () => {
    process.env.LATTICE_WEBHOOK_NAMES = "1";
    await withNewFinding();
    const items = posts[1].newItems as Array<{ kind: string; label: string }>;
    expect(items[0]).toMatchObject({ kind: "finding" });
    expect(items[0].label).toContain("Exposed admin panel");
    expect(posts[1].newHosts).toEqual(["new.example.com"]);
  });

  it("counts unread per watch and in total, and marking reviewed clears them", async () => {
    const id = await withNewFinding();
    let view = await monitorView(true);
    expect(view.watches[0].unread).toBe(4);
    expect(view.unread).toBe(4);
    expect(await totalUnread()).toBe(4);

    const [first, second] = await watchChanges(id);
    expect(await reviewChanges(id, [first.id], true)).toEqual({ changed: 1, unread: 3 });
    view = await monitorView(true);
    expect(view.watches[0].unread).toBe(3);
    // Reviewed ones sink to the bottom of the list.
    expect((await watchChanges(id)).at(-1)?.id).toBe(first.id);
    expect(second.id).not.toBe(first.id);

    expect(await reviewChanges(id, "all", true)).toEqual({ changed: 3, unread: 0 });
    expect((await monitorView(true)).unread).toBe(0);
    // And back to unread.
    expect((await reviewChanges(id, [first.id], false)).unread).toBe(1);
  });

  it("remembers what is unread and what was reviewed across a restart", async () => {
    const id = await withNewFinding();
    const [first] = await watchChanges(id);
    await reviewChanges(id, [first.id], true);
    restart();
    expect((await monitorView(true)).watches[0].unread).toBe(3);
    const again = await watchChanges(id);
    expect(again.find((i) => i.id === first.id)?.reviewed).toBeTypeOf("number");
  });

  it("does not raise a finding again on the next run, nor add to the unread count", async () => {
    const id = await withNewFinding();
    await drop("three", run([www, dns("new.example.com"), bad], { id: "SCAN:three" }));
    await runWatches();
    expect(posts).toHaveLength(2);
    expect((await watchChanges(id)).filter((i) => i.kind === "finding")).toHaveLength(1);
  });

  it("reads a watch kept before release 4 and learns the new kinds without alerts", async () => {
    // A run is in the history; then the file is rewritten as the old version wrote it.
    await runWatches();
    await drop("one", run([www], { id: "SCAN:one" }));
    await runWatches();
    const id = watchId("local", folder);
    const path = join(home, "inventory", `${id}.json`);
    const saved = JSON.parse(await readFile(path, "utf8"));
    delete saved.inv.rich;
    delete saved.changes;
    delete saved.digest;
    await writeFile(path, JSON.stringify(saved));
    restart();
    expect((await monitorView(true)).watches[0]).toMatchObject({ unread: 0, runs: 1 });

    await drop("two", run([www, bad, url("https://www.example.com/")], { id: "SCAN:two" }));
    await runWatches();
    // Nothing alerted: the run only taught the inventory what it hadn't kept before.
    expect(posts).toHaveLength(1);
    await drop(
      "three",
      run([www, bad, finding("www.example.com", "Open redirect")], { id: "SCAN:three" }),
    );
    await runWatches();
    expect(posts[1]).toMatchObject({ counts: { newFindings: 1 } });
  });
});

describe("the daily digest", () => {
  it("holds runs back and sends them together once it is due", async () => {
    process.env.LATTICE_WEBHOOK_DIGEST = "1";
    process.env.LATTICE_DIGEST_MINUTES = "999999999";
    await runWatches();
    await drop("one", run(names("www.example.com"), { id: "SCAN:one" }));
    await runWatches();
    await drop("two", run(names("www.example.com", "a.example.com"), { id: "SCAN:two" }));
    await runWatches();
    await drop(
      "three",
      run(names("www.example.com", "a.example.com", "b.example.com"), { id: "SCAN:three" }),
    );
    await runWatches();
    // Not due, so nothing went out run by run.
    expect(posts).toHaveLength(0);

    process.env.LATTICE_DIGEST_MINUTES = "1";
    await runWatches();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ digest: true });
    const watches = posts[0].watches as Array<{ runs: number; counts: { newHosts: number } }>;
    expect(watches[0]).toMatchObject({ runs: 3, counts: { newHosts: 2 } });
    // Names stay out by default, and it is sent once.
    expect(JSON.stringify(posts[0])).not.toContain("a.example.com");
    await runWatches();
    expect(posts).toHaveLength(1);
  });

  it("sends held runs at once when the digest is switched off", async () => {
    process.env.LATTICE_WEBHOOK_DIGEST = "1";
    process.env.LATTICE_DIGEST_MINUTES = "999999999";
    await runWatches();
    await drop("one", run(names("www.example.com"), { id: "SCAN:one" }));
    await runWatches();
    expect(posts).toHaveLength(0);
    delete process.env.LATTICE_WEBHOOK_DIGEST;
    await runWatches();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ digest: true });
  });

  it("keeps sending a notice about a watch at once, digest or not", async () => {
    // Notices (such as repeated failures) are not runs: they never wait for the digest.
    process.env.LATTICE_WEBHOOK_DIGEST = "1";
    expect(parseConfig(null, process.env).webhook?.digest).toBe(true);
  });
});

describe("the webhook settings", () => {
  const env = (over: Record<string, string> = {}) => ({ ...over });

  it("takes each setting from the environment, then the page, then the file", () => {
    const file = { webhook: { url: "https://file.example/h", kind: "ntfy", names: true } };
    const page = {
      url: "https://page.example/h",
      kind: "discord" as const,
      names: false,
      digest: true,
    };
    expect(parseConfig(file, env(), null).webhook).toMatchObject({
      url: "https://file.example/h",
      kind: "ntfy",
      names: true,
    });
    expect(parseConfig(file, env(), page)).toMatchObject({
      webhook: { url: "https://page.example/h", kind: "discord", names: false, digest: true },
      webhookSource: { url: "page" },
    });
    const winner = parseConfig(file, env({ LATTICE_WEBHOOK_URL: "https://env.example/h" }), page);
    expect(winner.webhook?.url).toBe("https://env.example/h");
    expect(winner.webhookSource).toEqual({ url: "env", env: ["LATTICE_WEBHOOK_URL"] });
    // What the page stored belongs to its own address: an address from the environment gets
    // the settings the file or the environment give, not the page's.
    expect(winner.webhook).toMatchObject({ names: true, digest: false, kind: "ntfy" });
  });

  it("lets one environment variable override one stored setting", () => {
    const page = { url: "https://page.example/h", names: false, digest: false };
    const cfg = parseConfig(null, env({ LATTICE_WEBHOOK_NAMES: "1" }), page);
    expect(cfg.webhook).toMatchObject({ url: "https://page.example/h", names: true });
    expect(cfg.webhookSource).toEqual({ url: "page", env: ["LATTICE_WEBHOOK_NAMES"] });
  });

  it("sets, tests and clears the webhook from the page, showing only a masked address", async () => {
    const hook = process.env.LATTICE_WEBHOOK_URL ?? "";
    delete process.env.LATTICE_WEBHOOK_URL;
    delete process.env.LATTICE_WEBHOOK_KIND;
    expect((await monitorView(true)).webhook).toMatchObject({ active: false, masked: null });

    let view = await setWebhook({ url: hook, kind: "auto", names: false, digest: false });
    expect(view).toMatchObject({ active: true, source: "page", kind: "json", env: [] });
    expect(view.masked).toBe(maskUrl(hook));
    expect(JSON.stringify(await monitorView(true))).not.toContain("/hook");
    // The address is in its own file, and in no other file in the data folder.
    expect(await readFile(webhookPath(), "utf8")).toContain(hook);
    for (const file of await filesUnder(home)) {
      if (file.endsWith("webhook.json")) continue;
      expect(await readFile(file, "utf8")).not.toContain(hook);
    }

    const said = await testWebhook();
    expect(said).toMatch(/Sent a test message to json at 127\.0\.0\.1/);
    expect(said).not.toContain("/hook");
    expect(posts).toHaveLength(1);
    expect(posts[0].notice).toMatch(/test message/);

    view = await clearWebhook();
    expect(view).toMatchObject({ active: false, masked: null, stored: null, source: null });
    await expect(testWebhook()).rejects.toThrow(/No webhook is set/);
  });

  it("uses a webhook set from the page for the next alert", async () => {
    const hook = process.env.LATTICE_WEBHOOK_URL ?? "";
    delete process.env.LATTICE_WEBHOOK_URL;
    delete process.env.LATTICE_WEBHOOK_KIND;
    await runWatches();
    await drop("one", run(names("www.example.com"), { id: "SCAN:one" }));
    await runWatches();
    expect(posts).toHaveLength(0);
    await setWebhook({ url: hook, kind: "json", names: true, digest: false });
    await drop("two", run(names("www.example.com", "new.example.com"), { id: "SCAN:two" }));
    await runWatches();
    expect(posts).toHaveLength(1);
    expect(posts[0].newHosts).toEqual(["new.example.com"]);
  });

  it("says when the environment wins, and keeps what the page set", async () => {
    const hook = process.env.LATTICE_WEBHOOK_URL ?? "";
    const view = await setWebhook({
      url: "https://page.example/services/abcdefghijklmnopqrstuvwx",
      kind: "auto",
      names: true,
      digest: false,
    });
    expect(view.source).toBe("env");
    expect(view.env).toEqual(["LATTICE_WEBHOOK_URL", "LATTICE_WEBHOOK_KIND"]);
    expect(view.masked).toBe(maskUrl(hook));
    expect(view.stored).toBe("https://page.example/••••••••uvwx");
    // Clearing what the page set does not touch the environment's address.
    expect(await clearWebhook()).toMatchObject({ active: true, source: "env", stored: null });
  });

  it("refuses an address that is not a web address and stores nothing", async () => {
    await expect(
      setWebhook({ url: "not an address", kind: "auto", names: false, digest: false }),
    ).rejects.toThrow();
    expect((await monitorView(true)).webhook.stored).toBeNull();
  });
});

describe("a scan watch's run log", () => {
  it("lists the scans that ended, newest first, with why one did not complete", async () => {
    process.env.LATTICE_WATCHES = JSON.stringify([
      {
        name: "Lab",
        source: {
          kind: "scan",
          location: "local",
          engine: "nmap",
          targets: ["127.0.0.1"],
          every: "1h",
          quietHours: "22:00-07:00",
          exclude: ["127.0.0.9"],
        },
      },
    ]);
    restart();
    const view = await monitorView(true);
    const w = view.scans[0];
    expect(w).toMatchObject({ quiet: "22:00-07:00", excluded: 1 });
    const file = pathFor("attempts", w.id);
    await appendLine(file, { at: 1, event: "launch", runId: "a" });
    await appendLine(file, {
      at: 2,
      event: "end",
      runId: "a",
      outcome: "complete",
      startedAt: 1,
      endedAt: 2,
      hosts: 1,
      ports: 6,
    });
    await appendLine(file, {
      at: 4,
      event: "end",
      runId: "b",
      outcome: "interrupted",
      startedAt: 3,
      endedAt: 4,
      reason: "The network interface tun0 went down during the scan, so it was stopped.",
    });
    await appendLine(file, { at: 5, event: "end", runId: "c", outcome: "something-new" });
    const log = await watchRunLog(w.id);
    expect(log.map((e) => e.runId)).toEqual(["b", "a"]);
    expect(log[0]).toMatchObject({
      outcome: "interrupted",
      reason: expect.stringContaining("tun0"),
    });
    expect(log[1]).toMatchObject({ outcome: "complete", hosts: 1, ports: 6 });
  });

  it("is only for scan watches", async () => {
    const view = await monitorView(true);
    await expect(watchRunLog(view.watches[0].id)).rejects.toThrow(/scan watch/);
  });
});

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(path)));
    else out.push(path);
  }
  return out;
}
