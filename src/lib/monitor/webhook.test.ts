import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { emptyTally } from "@/lib/monitor/inventory";
import {
  buildDigestRequest,
  buildRequest,
  cleanText,
  digestSection,
  guessKind,
  maskUrl,
  sendDigest,
  sendWebhook,
  summaryParts,
  webhookUrlProblem,
  worthSending,
  type RunNote,
} from "@/lib/monitor/webhook";

const note = (over: Partial<RunNote> = {}): RunNote => ({
  watch: "example.com",
  subject: "example.com",
  scan: "scan_1",
  at: Date.UTC(2026, 11, 5, 3, 12),
  baseline: false,
  hosts: 412,
  ports: 31,
  tally: { ...emptyTally(), newHosts: 2, newPorts: 1, goneHosts: 1 },
  newNames: ["new.example.com", "dev.example.com"],
  ...over,
});

describe("cleanText", () => {
  it("strips control and direction-changing characters", () => {
    const code = (n: number) => String.fromCodePoint(n);
    const dirty = [
      "a",
      code(7),
      "b",
      code(0x202e),
      "c",
      code(0x2066),
      "d",
      code(0x200b),
      "e",
      code(10),
      "f",
    ].join("");
    expect(cleanText(dirty)).toBe("a b c d e f");
  });
  it("cuts long text", () => {
    expect(cleanText("x".repeat(500), 20)).toHaveLength(20);
  });
});

describe("messages", () => {
  const cfg = (kind: "discord" | "ntfy" | "json", names = false) => ({
    url: "http://x.example/h",
    kind,
    names,
  });

  it("carries counts only by default", () => {
    for (const kind of ["discord", "ntfy", "json"] as const) {
      const { body } = buildRequest(note(), cfg(kind));
      expect(body).not.toContain("new.example.com");
    }
    expect(JSON.parse(buildRequest(note(), cfg("json")).body).newHosts).toBeUndefined();
    expect(buildRequest(note(), cfg("discord")).body).toContain("2 new hosts");
  });

  it("adds the names of new hosts when the setting is on", () => {
    expect(buildRequest(note(), cfg("discord", true)).body).toContain("new.example.com");
    expect(JSON.parse(buildRequest(note(), cfg("json", true)).body).newHosts).toEqual([
      "new.example.com",
      "dev.example.com",
    ]);
  });

  it("allows no mentions in Discord, and shows scan text as code", () => {
    const hostile = note({ newNames: ["@everyone [x](https://evil.example)"], scan: "<@123> `x`" });
    const body = JSON.parse(buildRequest(hostile, cfg("discord", true)).body);
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.content).toContain("`@everyone [x](https://evil.example)`");
    expect(body.content.length).toBeLessThan(2000);
  });

  it("keeps a header-safe title for ntfy", () => {
    const { headers } = buildRequest(
      note({
        watch: [
          "caf",
          String.fromCodePoint(0xe9),
          String.fromCodePoint(13),
          String.fromCodePoint(10),
          "X-Evil: 1",
        ].join(""),
      }),
      cfg("ntfy"),
    );
    expect(headers.title).not.toMatch(/[\r\n]/);
  });

  it("guesses the kind from the address", () => {
    expect(guessKind("https://discord.com/api/webhooks/1/x")).toBe("discord");
    expect(guessKind("https://ntfy.sh/topic")).toBe("ntfy");
    expect(guessKind("http://127.0.0.1:9/h")).toBe("json");
  });

  it("only sends a run that has something to say", () => {
    expect(worthSending(note({ tally: emptyTally() }))).toBe(false);
    expect(worthSending(note({ tally: emptyTally(), baseline: true }))).toBe(true);
    expect(worthSending(note())).toBe(true);
  });
});

describe("sendWebhook", () => {
  async function listener(status: number) {
    const got: Array<{ req: IncomingMessage; body: string }> = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        got.push({ req, body });
        res.statusCode = status;
        res.end("ok");
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    // Closing waits for open connections, and fetch keeps one alive: on a busy machine the
    // server can count it as still in use and wait out its 5-second keep-alive, as long as a
    // test may take. Drop them all first.
    const close = () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(done);
      });
    return { got, url, close };
  }

  it("posts to a local listener", async () => {
    const l = await listener(204);
    await sendWebhook(note(), { url: l.url, kind: "json", names: true });
    await l.close();
    expect(l.got).toHaveLength(1);
    expect(JSON.parse(l.got[0].body).newHosts).toContain("new.example.com");
  });

  it("fails without showing the address", async () => {
    const l = await listener(500);
    await expect(sendWebhook(note(), { url: l.url, kind: "json", names: false })).rejects.toThrow(
      /answered 500/,
    );
    await l.close();
    await expect(
      sendWebhook(note(), { url: l.url, kind: "json", names: false }),
    ).rejects.not.toThrow(/127\.0\.0\.1/);
  });
});

describe("notices", () => {
  it("sends a notice about the watch itself in place of counts", () => {
    const n = note({ tally: emptyTally(), newNames: [], notice: "Lab failed 3 runs in a row." });
    expect(worthSending(n)).toBe(true);
    const discord = JSON.parse(
      buildRequest(n, { url: "https://example.com/x", kind: "discord", names: true }).body,
    );
    expect(discord.content).toContain("Lab failed 3 runs in a row.");
    expect(discord.content).not.toContain("412");
    const json = JSON.parse(
      buildRequest(n, { url: "https://example.com/x", kind: "json", names: false }).body,
    );
    expect(json.notice).toBe("Lab failed 3 runs in a row.");
  });
});

describe("counts for the new kinds", () => {
  it("lists findings first, with the high ones noted, and words for the rest", () => {
    const parts = summaryParts({
      ...emptyTally(),
      newFindings: 2,
      highFindings: 1,
      newWeb: 1,
      newHosts: 3,
      newPorts: 1,
      newTech: 2,
      goneFindings: 1,
    });
    expect(parts).toEqual([
      "2 new findings (1 high)",
      "1 new web origin",
      "3 new hosts",
      "1 new port",
      "2 new technologies",
      "1 finding gone",
    ]);
  });

  it("reads a tally kept before the new kinds as zero for them", () => {
    const old = {
      newHosts: 1,
      newPorts: 0,
      backHosts: 0,
      backPorts: 0,
      goneHosts: 0,
      gonePorts: 0,
    };
    expect(summaryParts(old)).toEqual(["1 new host"]);
    expect(worthSending(note({ tally: old }))).toBe(true);
  });

  it("carries counts only by default, and names only with the setting, for findings too", () => {
    const withFinding = note({
      tally: { ...emptyTally(), newFindings: 1, highFindings: 1 },
      newNames: [],
      items: [
        {
          type: "new",
          kind: "finding",
          label: "Exposed admin panel on app.example.com",
          severity: "HIGH",
        },
      ],
    });
    const counts = buildRequest(withFinding, {
      url: "http://x.example/h",
      kind: "json",
      names: false,
    });
    expect(counts.body).not.toContain("Exposed admin panel");
    expect(JSON.parse(counts.body).newItems).toBeUndefined();
    const named = JSON.parse(
      buildRequest(withFinding, { url: "http://x.example/h", kind: "json", names: true }).body,
    );
    expect(named.newItems).toEqual([
      {
        type: "new",
        kind: "finding",
        label: "Exposed admin panel on app.example.com",
        severity: "HIGH",
      },
    ]);
    expect(
      buildRequest(withFinding, { url: "http://x.example/h", kind: "discord", names: true }).body,
    ).toContain("Exposed admin panel on app.example.com");
  });
});

describe("the daily digest", () => {
  const runNote = (watch: string, over: Partial<RunNote> = {}) => note({ watch, ...over });
  const cfg = (kind: "discord" | "ntfy" | "json", names = false) => ({
    url: "http://x.example/h",
    kind,
    names,
    digest: true,
  });

  it("adds a watch's runs together into one section", () => {
    const section = digestSection("Lab", [
      runNote("Lab", {
        tally: { ...emptyTally(), newHosts: 1 },
        newNames: ["a.example.com"],
        hosts: 10,
      }),
      runNote("Lab", {
        at: Date.UTC(2026, 11, 6),
        tally: { ...emptyTally(), newHosts: 2, newFindings: 1, highFindings: 1 },
        newNames: ["b.example.com"],
        hosts: 13,
        items: [
          { type: "new", kind: "finding", label: "Exposed admin panel", severity: "HIGH" },
          { type: "new", kind: "host", label: "b.example.com" },
        ],
      }),
    ]);
    expect(section).toMatchObject({ watch: "Lab", runs: 2, hosts: 13 });
    expect(section?.tally).toMatchObject({ newHosts: 3, newFindings: 1, highFindings: 1 });
    // Most important first, and the earlier run's host (known only by name) is kept.
    expect(section?.items.map((i) => i.label)).toEqual([
      "Exposed admin panel",
      "a.example.com",
      "b.example.com",
    ]);
  });

  it("leaves notices out, and says nothing for a watch with only notices", () => {
    expect(digestSection("Lab", [note({ notice: "Lab failed 3 runs in a row." })])).toBeNull();
  });

  it("sends one message with a line per watch and counts only by default", () => {
    const a = digestSection("Lab", [runNote("Lab", { newNames: ["secret.example.com"] })])!;
    const b = digestSection("Office", [
      runNote("Office", { tally: { ...emptyTally(), newFindings: 1 }, newNames: [] }),
    ])!;
    for (const kind of ["discord", "ntfy", "json"] as const) {
      const { body } = buildDigestRequest([a, b], cfg(kind));
      expect(body).not.toContain("secret.example.com");
      expect(body).toContain("Lab");
      expect(body).toContain("Office");
    }
    const json = JSON.parse(buildDigestRequest([a, b], cfg("json")).body);
    expect(json).toMatchObject({ source: "lattice", digest: true });
    expect(json.watches).toHaveLength(2);
    expect(json.watches[0].newItems).toBeUndefined();
    expect(buildDigestRequest([a, b], cfg("discord")).body).toContain("2 new hosts");
  });

  it("adds names when the setting is on, as code that cannot mention anyone", () => {
    const a = digestSection("Lab", [runNote("Lab", { newNames: ["@everyone"] })])!;
    const body = JSON.parse(buildDigestRequest([a], cfg("discord", true)).body);
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.content).toContain("`@everyone`");
  });

  it("posts to a local listener", async () => {
    const got: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        got.push(body);
        res.statusCode = 204;
        res.end();
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    await sendDigest([digestSection("Lab", [runNote("Lab")])!], { ...cfg("json"), url });
    await new Promise((done) => {
      server.closeAllConnections();
      server.close(done);
    });
    expect(got).toHaveLength(1);
    expect(JSON.parse(got[0]).digest).toBe(true);
  });
});

describe("the address", () => {
  it("masks the path, which is where the secret is, and everything after it", () => {
    const discord =
      "https://discord.com/api/webhooks/123456789012345678/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
    const masked = maskUrl(discord);
    expect(masked).toBe("https://discord.com/••••••••6789");
    expect(masked).not.toContain("webhooks");
    expect(masked).not.toContain("AbCdEf");
  });

  it("shows no part of a short path, a user name, a query or a fragment", () => {
    expect(maskUrl("https://ntfy.sh/mytopic")).toBe("https://ntfy.sh/••••••••");
    const m = maskUrl("https://user:pass@hooks.example:8443/a?token=sekrit#frag");
    expect(m).toBe("https://hooks.example:8443/••••••••");
    for (const secret of ["user", "pass", "sekrit", "frag"]) expect(m).not.toContain(secret);
    expect(maskUrl("http://127.0.0.1:9000/")).toBe("http://127.0.0.1:9000/");
  });

  it("masks anything that is not an address", () => {
    expect(maskUrl("not a url")).toBe("••••••••");
  });

  it("accepts web addresses and says why it refuses the rest", () => {
    expect(webhookUrlProblem("https://hooks.example/abc")).toBeNull();
    expect(webhookUrlProblem("http://127.0.0.1:8123/h")).toBeNull();
    expect(webhookUrlProblem("")).toMatch(/Enter/);
    expect(webhookUrlProblem("hooks.example/abc")).toMatch(/isn't a web address/);
    expect(webhookUrlProblem("ftp://hooks.example/abc")).toMatch(/https:\/\//);
    expect(webhookUrlProblem("https://hooks.example/a b")).toMatch(/spaces/);
    expect(webhookUrlProblem(`https://hooks.example/${"a".repeat(3000)}`)).toMatch(/too long/);
  });
});
