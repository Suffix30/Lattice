import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findBrowser } from "@/lib/shots/browser.server";
import { shotImage, shotsFor, takeShots } from "@/lib/shots/shots.server";

// Everything here stays on this computer: two local servers, one standing in for the target
// and one for a third-party host the target's page tries to load from.

let home: string;
let target: Server;
let other: Server;
let base: string;
let otherBase: string;
let otherHits = 0;
const seen: IncomingMessage[] = [];
let look: "light" | "dark" = "light";

const listen = (s: Server) =>
  new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));
const close = (s: Server) =>
  new Promise<void>((r) => {
    s.closeAllConnections();
    s.close(() => r());
  });

beforeAll(async () => {
  // No WSL distros asked: these pages are all on this computer.
  process.env.LATTICE_SHOTS_VIA = "off";
  home = await mkdtemp(join(tmpdir(), "lattice-shots-test-"));
  process.env.LATTICE_HOME = home;
  other = createServer((_req, res) => {
    otherHits += 1;
    res.end("x");
  });
  otherBase = `http://localhost:${await listen(other)}`;
  target = createServer((req, res) => {
    seen.push(req);
    if (req.url === "/away") {
      res.writeHead(302, { Location: `${otherBase}/` });
      res.end();
      return;
    }
    if (req.url === "/app.css") {
      res.writeHead(200, { "content-type": "text/css" });
      res.end("h1 { font: 48px sans-serif }");
      return;
    }
    const bg = look === "light" ? "#ffffff" : "#000000";
    const fg = look === "light" ? "#000000" : "#ffffff";
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><title>Northwind</title><link rel=stylesheet href=/app.css>
      <body style="margin:0;background:${bg};color:${fg}">
      <div style="height:400px;background:${fg}"></div><h1>Northwind</h1>
      <img src="${otherBase}/pixel.png"><script src="${otherBase}/track.js"></script>`);
  });
  base = `http://127.0.0.1:${await listen(target)}`;
});

afterAll(async () => {
  await close(target);
  await close(other);
  delete process.env.LATTICE_HOME;
  await rm(home, { recursive: true, force: true });
});

describe.skipIf(!findBrowser())("takeShots with a real browser", () => {
  it("loads only the page's own host, with the program's header", async () => {
    const report = await takeShots({
      urls: [base],
      program: { header: "X-Bug-Bounty: tester" },
      by: "you",
    });
    expect(report.results).toHaveLength(1);
    const r = report.results[0];
    expect(r.state).toBe("new");
    expect(r.note).toContain("localhost");
    expect(otherHits).toBe(0);
    expect(seen.some((q) => q.url === "/app.css")).toBe(true);
    expect(seen.every((q) => q.headers["x-bug-bounty"] === "tester")).toBe(true);

    const [entry] = await shotsFor([base]);
    expect(entry.versions).toHaveLength(1);
    expect(entry.versions[0].title).toBe("Northwind");
    expect(entry.versions[0].status).toBe(200);
    const img = await shotImage(base, entry.versions[0].at);
    expect(img?.startsWith("data:image/jpeg;base64,")).toBe(true);
  }, 60_000);

  it("keeps a page again only when it looks different", async () => {
    const same = await takeShots({ urls: [base], by: "you" });
    expect(same.results[0].state).toBe("same");
    look = "dark";
    const changed = await takeShots({ urls: [base], by: "you" });
    expect(changed.results[0].state).toBe("changed");
    const [entry] = await shotsFor([base]);
    expect(entry.versions).toHaveLength(2);
    const files = await readdir(join(home, "shots"), { recursive: true });
    expect(files.filter((f) => f.endsWith(".jpg"))).toHaveLength(2);
  }, 60_000);

  it("doesn't follow a redirect to a host it may not load", async () => {
    const report = await takeShots({ urls: [`${base}/away`], by: "you" });
    expect(report.results[0].state).toBe("failed");
    expect(report.results[0].note).toContain("localhost");
    expect(otherHits).toBe(0);
  }, 60_000);
});

describe("takeShots scope", () => {
  it("refuses a page the scope rules don't cover, before anything starts", async () => {
    const report = await takeShots({
      urls: ["https://www.example.com"],
      pageRules: "*.northwind.example",
      by: "you",
    });
    expect(report.results).toEqual([
      expect.objectContaining({ url: "https://www.example.com", state: "refused" }),
    ]);
  });

  it("refuses a public page for a watch when there is no scope file", async () => {
    const report = await takeShots({ urls: ["https://www.example.com"], by: "watch" });
    expect(report.results[0].state).toBe("refused");
    expect(report.results[0].note).toContain("LATTICE_SCOPE");
  });

  it("ignores anything that isn't a web address", async () => {
    const report = await takeShots({ urls: ["file:///etc/passwd"], by: "you" });
    expect(report.results).toEqual([]);
  });
});
