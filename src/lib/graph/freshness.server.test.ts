import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkFreshness,
  firstArchived,
  firstCert,
  keptFreshness,
  setFetchForTests,
} from "@/lib/graph/freshness.server";

// Nothing here goes out: every answer comes from the fake below.

const NOW = Date.UTC(2026, 5, 1);
let home: string;
let asked: string[];

const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

function answer(url: string): Response {
  const u = new URL(url);
  if (u.hostname === "crt.sh") {
    const q = u.searchParams.get("q");
    if (q === "old.northwind.example") {
      return json([
        {
          name_value: "old.northwind.example\nwww.northwind.example",
          not_before: "2019-03-01T00:00:00",
        },
        { name_value: "old.northwind.example", not_before: "2021-01-01T00:00:00" },
        // A certificate for another name that only contains this one.
        { name_value: "x.old.northwind.example", not_before: "2010-01-01T00:00:00" },
      ]);
    }
    if (q === "slow.northwind.example" || q === "spotted.northwind.example") {
      return new Response("busy", { status: 502 });
    }
    return json([]);
  }
  if (u.hostname === "api.certspotter.com") {
    if (u.searchParams.get("domain") === "spotted.northwind.example") {
      return json([
        { dns_names: ["spotted.northwind.example"], not_before: "2026-05-20T00:00:00Z" },
        { dns_names: ["*.northwind.example"], not_before: "2020-01-01T00:00:00Z" },
      ]);
    }
    return new Response("rate limited", { status: 429 });
  }
  if (u.hostname === "web.archive.org") {
    if (u.searchParams.get("url") === "old.northwind.example") {
      return json([["timestamp"], ["20180405060708"]]);
    }
    return new Response("[]", { status: 200 });
  }
  if (u.hostname === "internetdb.shodan.io") {
    if (u.pathname === "/8.8.8.8") {
      return json({ ip: "8.8.8.8", hostnames: ["old.northwind.example"], vulns: ["CVE-1"] });
    }
    if (u.pathname === "/104.16.0.1")
      return json({ ip: "104.16.0.1", hostnames: [], vulns: ["CVE-2"] });
    return new Response("{}", { status: 404 });
  }
  if (u.hostname === "raw.githubusercontent.com") {
    return new Response(
      u.pathname.endsWith("domains.txt") ? "old.northwind.example\n" : "*.contoso.example\n",
    );
  }
  throw new Error(`unexpected request to ${url}`);
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "lattice-fresh-"));
  process.env.LATTICE_HOME = home;
  asked = [];
  setFetchForTests(async (url) => {
    asked.push(url);
    return answer(url);
  });
});
afterEach(async () => {
  setFetchForTests(null);
  delete process.env.LATTICE_HOME;
  await rm(home, { recursive: true, force: true });
});

describe("the lookups", () => {
  it("takes the oldest certificate that names exactly this name", async () => {
    expect(await firstCert("old.northwind.example")).toBe(Date.UTC(2019, 2, 1));
    expect(await firstCert("new.northwind.example")).toBe("none");
    // crt.sh down: Cert Spotter answers instead, and if it can't either, nothing is known.
    expect(await firstCert("spotted.northwind.example")).toBe(Date.UTC(2026, 4, 20));
    expect(await firstCert("slow.northwind.example")).toBeNull();
  });

  it("reads the Archive's first capture, and tells nothing archived from no answer", async () => {
    expect(await firstArchived("old.northwind.example")).toBe(Date.UTC(2018, 3, 5, 6, 7, 8));
    expect(await firstArchived("new.northwind.example")).toBe("none");
    setFetchForTests(async () => new Response("offline", { status: 503 }));
    expect(await firstArchived("old.northwind.example")).toBeNull();
  });
});

describe("checkFreshness", () => {
  it("looks names up, scores what it can, and keeps the answers", async () => {
    const report = await checkFreshness(
      [
        { name: "old.northwind.example", ips: ["8.8.8.8", "104.16.0.1", "10.0.0.1"] },
        { name: "new.contoso.example", ips: [] },
        { name: "slow.northwind.example", ips: ["1.1.1.1"] },
        { name: "spotted.northwind.example", ips: [] },
      ],
      NOW,
    );
    const by = Object.fromEntries(report.checked.map((c) => [c.name, c.signals]));
    expect(by["old.northwind.example"]).toEqual({
      firstCert: Date.UTC(2019, 2, 1),
      firstArchived: Date.UTC(2018, 3, 5, 6, 7, 8),
      // The CDN address's CVE isn't the name's.
      shodan: { name: true, address: true, vulns: 1 },
      listed: "name",
    });
    expect(by["new.contoso.example"]).toEqual({
      firstCert: "none",
      firstArchived: "none",
      shodan: null,
      listed: "wildcard",
    });
    expect(by["slow.northwind.example"]).toMatchObject({
      firstCert: null,
      shodan: { name: false, address: false, vulns: 0 },
      listed: "none",
    });
    // crt.sh down, Cert Spotter answering: only current certificates were seen.
    expect(by["spotted.northwind.example"]).toMatchObject({
      firstCert: Date.UTC(2026, 4, 20),
      certCurrentOnly: true,
    });
    expect(report.unanswered).toEqual({ certificates: 1, archive: 0, shodan: 0, lists: false });
    // A private address never leaves the machine.
    expect(asked.some((u) => u.includes("10.0.0.1"))).toBe(false);

    // Kept for a week, then gone.
    const kept = await keptFreshness(["old.northwind.example", "never.northwind.example"], NOW);
    expect(kept.map((k) => k.name)).toEqual(["old.northwind.example"]);
    expect(await keptFreshness(["old.northwind.example"], NOW + 8 * 24 * 3600_000)).toEqual([]);
  });

  it("keeps what a source said before when it doesn't answer this time", async () => {
    await checkFreshness([{ name: "old.northwind.example", ips: [] }], NOW);
    setFetchForTests(async (url) =>
      url.includes("web.archive.org") ? new Response("offline", { status: 503 }) : answer(url),
    );
    const again = await checkFreshness([{ name: "old.northwind.example", ips: [] }], NOW + 1000);
    expect(again.checked[0].signals.firstArchived).toBe(Date.UTC(2018, 3, 5, 6, 7, 8));
    expect(again.unanswered.archive).toBe(1);
  });

  it("downloads the public lists once a day", async () => {
    await checkFreshness([{ name: "a.northwind.example", ips: [] }], NOW);
    await checkFreshness([{ name: "b.northwind.example", ips: [] }], NOW + 3600_000);
    expect(asked.filter((u) => u.includes("githubusercontent")).length).toBe(2);
  });
});
