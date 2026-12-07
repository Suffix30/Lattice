import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { refusalFor } from "@/lib/ai/access.server";
import { refusal } from "@/lib/ai/act.server";
import { parseScopeFile } from "@/lib/scan/scopefile";
import { answer, handleMcp } from "@/lib/ai/mcp.server";
import { addProjectRun, createProject, saveProjectState } from "@/lib/project/projects.server";
import { PROJECT_KIND } from "@/lib/project/state";
import { sampleRuns } from "@/lib/monitor/sample";

const KEY = "testkey-0123456789abcdef";
const URL_ = "http://localhost:8137/mcp";

function req(headers: Record<string, string>, body = "{}", method = "POST") {
  return new Request(URL_, {
    method,
    headers: { host: "localhost:8137", "content-type": "application/json", ...headers },
    ...(method === "POST" ? { body } : {}),
  });
}

describe("who may use the MCP address", () => {
  afterEach(() => {
    delete process.env.LATTICE_AI;
  });

  it("takes the key as a header or a bearer token, from this computer only", () => {
    expect(refusalFor(req({ "x-lattice-key": KEY }), "127.0.0.1", KEY)).toBeNull();
    expect(refusalFor(req({ authorization: `Bearer ${KEY}` }), "::1", KEY)).toBeNull();
    expect(refusalFor(req({}), "127.0.0.1", KEY)?.status).toBe(401);
    expect(refusalFor(req({ "x-lattice-key": "wrong-key-0000000000" }), "::1", KEY)?.status).toBe(
      401,
    );
    expect(refusalFor(req({ "x-lattice-key": KEY }), "192.0.2.7", KEY)?.status).toBe(403);
  });

  it("refuses another website and a name that isn't localhost", () => {
    const site = req({ "x-lattice-key": KEY, origin: "http://evil.example" });
    expect(refusalFor(site, "127.0.0.1", KEY)?.status).toBe(403);
    const own = req({ "x-lattice-key": KEY, origin: "http://localhost:8137" });
    expect(refusalFor(own, "127.0.0.1", KEY)).toBeNull();
    const rebound = new Request(URL_, {
      method: "POST",
      headers: { host: "attacker.example:8137", "x-lattice-key": KEY },
    });
    expect(refusalFor(rebound, "127.0.0.1", KEY)?.status).toBe(403);
  });

  it("is off with LATTICE_AI=off", () => {
    process.env.LATTICE_AI = "off";
    expect(refusalFor(req({ "x-lattice-key": KEY }), "127.0.0.1", KEY)?.status).toBe(404);
  });
});

describe("the MCP messages", () => {
  it("introduces itself and lists read-only tools", async () => {
    const init = await answer({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    expect(init).toMatchObject({
      id: 1,
      result: { protocolVersion: "2025-03-26", serverInfo: { name: "lattice" } },
    });
    const list = (await answer({ jsonrpc: "2.0", id: 2, method: "tools/list" })) as {
      result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] };
    };
    expect(list.result.tools.map((t) => t.name)).toContain("lattice_hosts");
    expect(list.result.tools.every((t) => t.annotations.readOnlyHint)).toBe(true);
  });

  it("answers a newer protocol with its own, and nothing to a notification", async () => {
    const init = await answer({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2099-01-01" },
    });
    expect(init).toMatchObject({ result: { protocolVersion: "2025-06-18" } });
    expect(await answer({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
  });

  it("says what is wrong: an unknown method, tool or argument", async () => {
    expect(await answer({ jsonrpc: "2.0", id: 3, method: "resources/list" })).toMatchObject({
      error: { code: -32601 },
    });
    expect(
      await answer({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope" } }),
    ).toMatchObject({ error: { code: -32602 } });
    const bad = await answer({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "lattice_hosts", arguments: { program: "x", limit: 99999 } },
    });
    expect(bad).toMatchObject({ result: { isError: true } });
    expect(await answer({ id: 6, method: "ping" })).toMatchObject({ error: { code: -32600 } });
  });

  it("answers over HTTP, with 202 for a notification", async () => {
    process.env.LATTICE_KEY = KEY;
    try {
      const ping = await handleMcp(
        req({ "x-lattice-key": KEY }, '{"jsonrpc":"2.0","id":1,"method":"ping"}'),
        "127.0.0.1",
      );
      expect(ping.status).toBe(200);
      expect(await ping.json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
      const note = await handleMcp(
        req({ "x-lattice-key": KEY }, '{"jsonrpc":"2.0","method":"notifications/initialized"}'),
        "127.0.0.1",
      );
      expect(note.status).toBe(202);
      const get = await handleMcp(req({ "x-lattice-key": KEY }, "", "GET"), "127.0.0.1");
      expect(get.status).toBe(405);
      const notJson = await handleMcp(req({ "x-lattice-key": KEY }, "{"), "127.0.0.1");
      expect(notJson.status).toBe(400);
    } finally {
      delete process.env.LATTICE_KEY;
    }
  });
});

describe("the tools, over a project on disk", () => {
  let home: string;
  let program: string;
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await answer({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    })) as { result: { isError?: boolean; content: { text: string }[] } };
    if (r.result.isError) throw new Error(r.result.content[0].text);
    return JSON.parse(r.result.content[0].text);
  };

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "lattice-ai-"));
    process.env.LATTICE_HOME = home;
    const p = await createProject("Northwind", 1);
    program = `project:${p.id}`;
    const runs = sampleRuns();
    await addProjectRun(p.id, "run 4", runs[3], 4);
    await addProjectRun(p.id, "run 5", runs[4], 5);
    await saveProjectState(p.id, {
      kind: PROJECT_KIND,
      version: 1,
      app: "test",
      at: 5,
      set: {
        labels: { "jenkins.northwind.example": "Build box" },
        scope: {},
        rules: "*.northwind.example\n!vpn.northwind.example",
        notes: {
          "jenkins.northwind.example": { status: "interesting", note: "try /script", at: 5 },
        },
      },
      histories: {},
    });
  });
  afterEach(async () => {
    delete process.env.LATTICE_HOME;
    await rm(home, { recursive: true, force: true });
  });

  it("lists the program and its runs, newest first", async () => {
    const list = await call("lattice_programs", {});
    expect(list).toEqual([
      expect.objectContaining({ program, kind: "project", name: "Northwind", runs: 2 }),
    ]);
    const { runs } = await call("lattice_runs", { program });
    expect(runs.map((r: { name: string }) => r.name)).toEqual(["run 5", "run 4"]);
  });

  it("gives hosts with the user's own name, status, note and scope", async () => {
    const r = await call("lattice_hosts", { program, query: "jenkins" });
    const jenkins = r.hosts.find(
      (h: { address: string }) => h.address === "jenkins.northwind.example",
    );
    expect(jenkins).toMatchObject({
      yourName: "Build box",
      status: "interesting",
      note: "try /script",
      scope: { state: "in", by: "rule" },
      fingerprints: { favicon: ["81586312"] },
    });
    const vpn = await call("lattice_hosts", { program, query: "vpn.northwind" });
    expect(vpn.hosts[0].scope).toMatchObject({ state: "out" });
    const paged = await call("lattice_hosts", { program, limit: 1, offset: 1 });
    expect(paged.hosts).toHaveLength(1);
    expect(paged.total).toBeGreaterThan(2);
  });

  it("gives findings, changes, leads, scope and raw text", async () => {
    const f = await call("lattice_findings", { program, severity: "HIGH" });
    expect(f.findings.map((x: { title: string }) => x.title)).toEqual([
      "Jenkins script console without login",
    ]);
    const c = await call("lattice_changes", { program });
    expect(c.newHosts.map((h: { address: string }) => h.address)).toContain(
      "build.northwind.example",
    );
    const l = await call("lattice_leads", { program });
    expect(l.takeover.map((t: { name: string }) => t.name)).toContain("promo.northwind.example");
    expect(l.possibleRealServers[0]).toMatchObject({ address: "198.51.100.23" });
    const s = await call("lattice_scope", {
      program,
      targets: ["api.northwind.example", "vpn.northwind.example", "other.example"],
    });
    expect(s.verdicts.map((v: { state: string }) => v.state)).toEqual(["in", "out", "unlisted"]);
    const { runs } = await call("lattice_runs", { program });
    const raw = await call("lattice_raw", { program, run: runs[0].run, offset: 0, length: 40 });
    expect(raw.text).toHaveLength(40);
    expect(raw.total).toBeGreaterThan(40);
  });

  it("finds variants of a host, and says when a program or run doesn't exist", async () => {
    const v = await call("lattice_variants", { program, host: "jenkins.northwind.example" });
    expect(v.hits.map((h: { host: string }) => h.host)).toEqual(["build.northwind.example"]);
    expect(v.carriers).toMatchObject({ "favicon 81586312": 1 });
    await expect(call("lattice_hosts", { program: "project:0000000000000000" })).rejects.toThrow(
      /no program/,
    );
    await expect(call("lattice_raw", { program, run: "nope" })).rejects.toThrow(/no run/);
  });

  it("has a rhythm only for a watch", async () => {
    await expect(call("lattice_rhythm", { program })).rejects.toThrow(/Only a watch/);
  });

  it("reads duplicate risk from earlier lookups only", async () => {
    const f = await call("lattice_freshness", { program });
    expect(f.program).toBe(program);
    // Names that lead only to documentation addresses aren't worth looking up; one with no
    // address is, and nothing has looked it up yet.
    expect(f.names).toEqual([]);
    expect(f.notLookedUp).toEqual(["promo.northwind.example"]);
  });
});

describe("the stdio bridge", () => {
  let server: Server;
  let port = 0;
  const seen: { key?: string; body: string }[] = [];

  beforeAll(async () => {
    server = createServer((rq, rs) => {
      let body = "";
      rq.on("data", (c) => (body += c));
      rq.on("end", () => {
        seen.push({ key: rq.headers["x-lattice-key"] as string | undefined, body });
        const msg = JSON.parse(body);
        if (!("id" in msg)) {
          rs.writeHead(202).end();
          return;
        }
        rs.writeHead(200, { "content-type": "application/json" });
        rs.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { echo: msg.method } }));
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => new Promise<void>((done) => server.close(() => done())));

  function bridge(input: string, env: Record<string, string>): Promise<string> {
    return new Promise((done, failed) => {
      const child = spawn(process.execPath, [join("scripts", "lattice-mcp.mjs")], {
        env: { ...process.env, LATTICE_HOME: join(tmpdir(), "lattice-none"), ...env },
      });
      let out = "";
      child.stdout.on("data", (c) => (out += c));
      child.on("error", failed);
      child.on("close", () => done(out));
      child.stdin.end(input);
    });
  }

  it("passes each message on with the key, in order, and answers nothing to a notification", async () => {
    const out = await bridge(
      [
        '{"jsonrpc":"2.0","id":1,"method":"initialize"}',
        '{"jsonrpc":"2.0","method":"notifications/initialized"}',
        '{"jsonrpc":"2.0","id":2,"method":"tools/list"}',
        "",
      ].join("\n"),
      { LATTICE_URL: `http://127.0.0.1:${port}/mcp`, LATTICE_KEY: KEY },
    );
    expect(
      out
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l)),
    ).toEqual([
      { jsonrpc: "2.0", id: 1, result: { echo: "initialize" } },
      { jsonrpc: "2.0", id: 2, result: { echo: "tools/list" } },
    ]);
    expect(seen.every((s) => s.key === KEY)).toBe(true);
    expect(seen).toHaveLength(3);
  });

  it("connects anyway and says why when Lattice can't be used", async () => {
    const noKey = await bridge('{"jsonrpc":"2.0","id":7,"method":"resources/list"}\n', {
      LATTICE_URL: `http://127.0.0.1:${port}/mcp`,
      LATTICE_KEY: "",
    });
    expect(JSON.parse(noKey)).toMatchObject({ id: 7, error: { message: /launch key/ } });
    // With LATTICE_URL set the bridge never starts Lattice itself, so this stays down.
    const down = (
      await bridge(
        [
          '{"jsonrpc":"2.0","id":8,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}',
          '{"jsonrpc":"2.0","id":9,"method":"tools/list"}',
          '{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"lattice_not_running"}}',
          "",
        ].join("\n"),
        { LATTICE_URL: "http://127.0.0.1:9/mcp", LATTICE_KEY: KEY },
      )
    )
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(down[0]).toMatchObject({ id: 8, result: { protocolVersion: "2025-03-26" } });
    expect(down[1].result.tools.map((t: { name: string }) => t.name)).toEqual([
      "lattice_not_running",
    ]);
    expect(down[2]).toMatchObject({ id: 10, result: { isError: true } });
    expect(down[2].result.content[0].text).toMatch(/isn't running/);
  });
});

describe("scans an AI tool may start", () => {
  let home: string;
  let withRules: string;
  let noRules: string;
  const call = async (name: string, args: Record<string, unknown>) =>
    (await answer({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    })) as { result?: { isError?: boolean; content: { text: string }[] }; error?: unknown };
  const names = async () =>
    (
      (await answer({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as {
        result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] };
      }
    ).result.tools;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "lattice-ai-act-"));
    process.env.LATTICE_HOME = home;
    const a = await createProject("Scoped", 1);
    withRules = `project:${a.id}`;
    await addProjectRun(a.id, "run", sampleRuns()[4], 1);
    await saveProjectState(a.id, {
      kind: PROJECT_KIND,
      version: 1,
      app: "test",
      at: 1,
      set: {
        labels: {},
        scope: {},
        rules: "*.northwind.example\n!vpn.northwind.example\n@rate 5",
        notes: {},
      },
      histories: {},
    });
    const b = await createProject("No rules", 2);
    noRules = `project:${b.id}`;
  });
  afterEach(async () => {
    delete process.env.LATTICE_HOME;
    delete process.env.LATTICE_AI_SCAN;
    await rm(home, { recursive: true, force: true });
  });

  it("are not offered, and can't be called, unless LATTICE_AI_SCAN=on", async () => {
    expect((await names()).some((t) => t.name === "lattice_scan")).toBe(false);
    const r = await call("lattice_scan", {
      program: withRules,
      target: "a.example",
      engine: "nmap",
    });
    expect(r.error).toMatchObject({ code: -32602 });
    process.env.LATTICE_AI_SCAN = "on";
    const tools = await names();
    const scanTool = tools.find((t) => t.name === "lattice_scan");
    expect(scanTool?.annotations.readOnlyHint).toBe(false);
    expect(tools.find((t) => t.name === "lattice_hosts")?.annotations.readOnlyHint).toBe(true);
  });

  it("hold a project's scan to its scope rules", async () => {
    process.env.LATTICE_AI_SCAN = "on";
    const text = async (args: Record<string, unknown>) => {
      const r = await call("lattice_scan", { engine: "nmap", ...args });
      expect(r.result?.isError).toBe(true);
      return r.result!.content[0].text;
    };
    expect(await text({ program: withRules, target: "vpn.northwind.example" })).toMatch(/excluded/);
    expect(await text({ program: withRules, target: "other.example" })).toMatch(/No rule/);
    // The page lets a private address through; an AI tool must have it in the rules.
    expect(await text({ program: withRules, target: "192.168.1.10" })).toMatch(/Not scanned/);
    expect(await text({ program: noRules, target: "-oN x" })).toMatch(/dash/);
  });

  it("scan what the person asks for with nothing saved, kept in a project of its own", async () => {
    process.env.LATTICE_AI_SCAN = "on";
    process.env.LATTICE_SCAN = "off";
    // Scanning is off here, so nothing starts: what matters is that no rules are asked for.
    const r = await call("lattice_scan", { target: "a.northwind.example", engine: "nmap" });
    expect(r.result?.content[0].text).not.toMatch(/scope rules|project/);
    delete process.env.LATTICE_SCAN;
  });

  it("check takeover only for names in scope, and can't touch scans they didn't start", async () => {
    process.env.LATTICE_AI_SCAN = "on";
    const r = await call("lattice_takeover_check", {
      program: withRules,
      names: ["vpn.northwind.example", "other.example"],
    });
    expect(r.result?.content[0].text).toMatch(/None of those names/);
    const stop = await call("lattice_scan_stop", { id: "scan-abc-12345" });
    expect(stop.result?.content[0].text).toMatch(/isn't a scan this AI connection started/);
  });
});

describe("what an AI scan's rules cover", () => {
  const rules = (text: string) => ({ text, scope: parseScopeFile(text) });
  it("lets through what the rules cover, private addresses only when listed", () => {
    const r = rules("192.0.2.0/24\n10.0.0.5\n*.app.example\napp.example");
    expect(refusal("192.0.2.0/28", "nmap", r)).toBeNull();
    expect(refusal("10.0.0.5", "builtin", r)).toBeNull();
    expect(refusal("app.example", "bbot", r)).toBeNull();
    expect(refusal("10.0.0.6", "builtin", r)).toMatch(/10\.0\.0\.6/);
    expect(refusal("198.51.100.0/24", "nmap", r)).not.toBeNull();
    expect(refusal("-oN x", "nmap", r)).toMatch(/dash/);
  });
});

describe("everything else an AI tool may do", () => {
  let home: string;
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await answer({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    })) as { result?: { isError?: boolean; content: { text: string }[] }; error?: unknown };
    if (!r.result) throw new Error("No such tool.");
    const text = r.result.content[0].text;
    if (r.result.isError) throw new Error(text);
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  };
  const listed = async () =>
    (
      (await answer({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as {
        result: { tools: { name: string; annotations: Record<string, boolean> }[] };
      }
    ).result.tools;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "lattice-ai-manage-"));
    process.env.LATTICE_HOME = home;
    process.env.LATTICE_AI_SCAN = "on";
  });
  afterEach(async () => {
    delete process.env.LATTICE_HOME;
    delete process.env.LATTICE_AI_SCAN;
    delete process.env.LATTICE_WATCHES;
    // Reading config.json refreshes its backup in the background: retry while that lands.
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  it("has a guide that names every tool it offers", async () => {
    const guide = (await call("lattice_guide")) as string;
    const tools = await listed();
    expect(tools.length).toBeGreaterThan(30);
    for (const t of tools) expect(guide, t.name).toContain(t.name);
    expect(tools.find((t) => t.name === "lattice_watch_remove")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: false,
    });
    delete process.env.LATTICE_AI_SCAN;
    const reading = (await listed()).map((t) => t.name);
    expect(reading).toContain("lattice_guide");
    expect(reading).not.toContain("lattice_watch_set");
  });

  it("makes a project and sets its scope rules, refusing a line it can't read", async () => {
    const made = await call("lattice_project_create", { name: "Shop", rules: "*.shop.example" });
    expect(made.program).toMatch(/^project:/);
    await expect(
      call("lattice_scope_set", { program: made.program, rules: "*.shop.example\n!!bad line" }),
    ).rejects.toThrow(/Not saved/);
    const saved = await call("lattice_scope_set", {
      program: made.program,
      rules: "*.shop.example\n!admin.shop.example\n@rate 3",
    });
    expect(saved).toMatchObject({ saved: "Shop", rules: 2, program: { rate: 3 } });
    const scope = await call("lattice_scope", {
      program: made.program,
      targets: ["a.shop.example", "admin.shop.example"],
    });
    expect(JSON.stringify(scope)).toMatch(/admin\.shop\.example/);
  });

  it("adds, replaces and removes a watch, checked before anything is written", async () => {
    await expect(
      call("lattice_watch_set", {
        watch: { name: "Lab", source: { kind: "scan", location: "local", engine: "nmap" } },
      }),
    ).rejects.toThrow(/Not saved/);
    expect((await call("lattice_watch_config")).watches).toEqual([]);
    const watch = {
      name: "Lab",
      source: {
        kind: "scan",
        location: "local",
        engine: "nmap",
        targets: ["127.0.0.1"],
        every: "6h",
      },
    };
    expect(await call("lattice_watch_set", { watch })).toMatchObject({
      saved: "Lab",
      replaced: false,
      running: true,
    });
    const again = { ...watch, source: { ...watch.source, every: "1d" } };
    expect(await call("lattice_watch_set", { watch: again })).toMatchObject({ replaced: true });
    const cfg = await call("lattice_watch_config");
    expect(cfg.watches).toEqual([again]);
    expect(cfg.running.scans).toBe(1);
    await call("lattice_watch_remove", { name: "lab" });
    expect((await call("lattice_watch_config")).watches).toEqual([]);
    process.env.LATTICE_WATCHES = "[]";
    await expect(call("lattice_watch_set", { watch })).rejects.toThrow(/LATTICE_WATCHES/);
  });

  it("sets the webhook and hands back only a masked address", async () => {
    const secret = "https://hooks.example/abcdef0123456789/secret-token-value";
    const view = await call("lattice_webhook_set", { url: secret, kind: "json" });
    expect(view.active).toBe(true);
    expect(JSON.stringify(view)).not.toContain("secret-token-value");
    expect(JSON.stringify(await call("lattice_watch_config"))).not.toContain("secret-token");
    expect((await call("lattice_webhook_remove")).active).toBe(false);
  });

  it("refuses what the page refuses", async () => {
    await expect(call("lattice_exposure", { ips: ["192.168.1.10"] })).rejects.toThrow(/public/);
    const p = await createProject("Plain", 1);
    await expect(call("lattice_mark_reviewed", { program: `project:${p.id}` })).rejects.toThrow(
      /Only a watch/,
    );
    expect(await call("lattice_screenshots", { urls: ["https://a.example/"] })).toEqual([]);
    const preview = await call("lattice_scan_preview", { target: "127.0.0.1", engine: "builtin" });
    expect(preview).toMatchObject({ ok: true });
  });
});
