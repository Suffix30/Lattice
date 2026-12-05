import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { emptyTally } from "@/lib/monitor/inventory";
import {
  buildRequest,
  cleanText,
  guessKind,
  sendWebhook,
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
    return { got, url, close: () => new Promise((done) => server.close(done)) };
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
