import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Trouble } from "@/lib/scan/lookup.server";

// A made-up DNS: each name's CNAME and addresses, or missing (NXDOMAIN). Nothing real is asked.
type Entry = { cname?: string; a?: string[]; missing?: boolean };
const zone: Record<string, Entry> = {
  "promo.example.com": { cname: "promo-1234.herokuapp.com" },
  "promo-1234.herokuapp.com": { missing: true },
  "docs.example.com": { cname: "org-docs.github.io" },
  "blog.example.com": { cname: "org-blog.github.io" },
  "org-docs.github.io": { a: ["127.0.0.1"] },
  "org-blog.github.io": { a: ["127.0.0.1"] },
  "www.example.com": { a: ["192.0.2.10"] },
  "cdn.example.com": { cname: "d1234.cloudfront.net" },
  "d1234.cloudfront.net": { a: ["192.0.2.20"] },
  "inner.example.com": { cname: "inner-1.github.io" },
  "inner-1.github.io": { a: ["10.0.0.5"] },
  "old.example.com": { missing: true },
};

vi.mock("@/lib/scan/lookup.server", async (original) => {
  const real = await original<typeof import("@/lib/scan/lookup.server")>();
  const records = async (name: string, type: string, trouble: Trouble) => {
    const e = zone[name];
    if (!e || e.missing) {
      trouble.missing.add(name);
      return [];
    }
    if (type === "CNAME") return e.cname ? [e.cname] : [];
    return type === "A" && !e.cname ? (e.a ?? []) : [];
  };
  return {
    ...real,
    records,
    addressesOf: (name: string, trouble: Trouble) => records(name, "A", trouble),
  };
});

const { checkTakeovers } = await import("@/lib/graph/takeover.server");

// Answers as GitHub Pages would: a site for blog, the "nothing here" page for anything else.
const seen: Array<{ host?: string; bounty?: string }> = [];
const server = http.createServer((req, res) => {
  seen.push({ host: req.headers.host, bounty: req.headers["x-bug-bounty"] as string });
  if (req.headers.host === "blog.example.com") res.end("<title>Our blog</title>");
  else {
    res.statusCode = 404;
    res.end("<h1>404</h1><p>There isn't a GitHub Pages site here.</p>");
  }
});
let net: { httpPort: number; httpsPort: number; mayFetch: (ip: string) => boolean };

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  // HTTPS goes to a port nothing listens on, so the check falls back to HTTP.
  const closed = http.createServer();
  await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
  const httpsPort = (closed.address() as AddressInfo).port;
  await new Promise((r) => closed.close(r));
  net = {
    httpPort: (server.address() as AddressInfo).port,
    httpsPort,
    mayFetch: (ip) => ip === "127.0.0.1",
  };
});
afterAll(() => new Promise((r) => server.close(r)));

const verdicts = (r: Awaited<ReturnType<typeof checkTakeovers>>) =>
  Object.fromEntries(r.checked.map((c) => [c.name, c.verdict]));

describe("checkTakeovers", () => {
  it("calls a name likely when it points at a missing name on a service that gives names away", async () => {
    const r = await checkTakeovers(["promo.example.com"], undefined, net);
    expect(r.checked[0]).toMatchObject({
      verdict: "likely",
      service: "Heroku",
      chain: ["promo.example.com", "promo-1234.herokuapp.com"],
    });
    expect(r.checked[0].evidence).toContain("NXDOMAIN");
  });

  it("reads the service's page: its 'no such site' text is likely, a real site is fine", async () => {
    const r = await checkTakeovers(["docs.example.com", "blog.example.com"], undefined, net);
    expect(verdicts(r)).toEqual({ "docs.example.com": "likely", "blog.example.com": "fine" });
    expect(r.checked.find((c) => c.name === "docs.example.com")?.evidence).toContain(
      "There isn't a GitHub Pages site here",
    );
    expect(r.checked.find((c) => c.name === "blog.example.com")?.evidence).toContain("Our blog");
  });

  it("says when a name no longer points at a service on the list", async () => {
    const r = await checkTakeovers(
      ["www.example.com", "cdn.example.com", "old.example.com"],
      undefined,
      net,
    );
    expect(verdicts(r)).toEqual({
      "www.example.com": "gone",
      "cdn.example.com": "gone",
      "old.example.com": "gone",
    });
  });

  it("doesn't fetch a page from a private address", async () => {
    const before = seen.length;
    const r = await checkTakeovers(["inner.example.com"], undefined, net);
    expect(r.checked[0].verdict).toBe("unknown");
    expect(r.checked[0].evidence).toContain("private address");
    expect(seen.length).toBe(before);
  });

  it("sends the program's header", async () => {
    seen.length = 0;
    await checkTakeovers(["docs.example.com"], { header: "X-Bug-Bounty: tester" }, net);
    expect(seen).toContainEqual({ host: "docs.example.com", bounty: "tester" });
  });
});
