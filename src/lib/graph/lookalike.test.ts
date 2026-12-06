import { describe, expect, it } from "vitest";
import { parseBbot } from "@/lib/graph/bbot";
import { combineGraphs } from "@/lib/graph/combine";
import { parseScan } from "@/lib/graph/import";
import {
  cleanMark,
  lookGroups,
  marksOf,
  originLeads,
  sharedBy,
  withLookAlikes,
} from "@/lib/graph/lookalike";
import { slimResponse } from "@/lib/graph/webevidence";
import { sampleRuns } from "@/lib/monitor/sample";
import { dns, ip, run } from "@/test/bbot-fixtures";

// Made-up fingerprints.
const CERT_A = "11".repeat(20);
const CERT_B = "22".repeat(20);
const PAGE = "ab".repeat(32);

/** An httpx JSON line for a site, with the fingerprints httpx writes. */
function httpx(
  url: string,
  address: string,
  fp: { cert?: string; page?: string; favicon?: string; jarm?: string },
) {
  return JSON.stringify({
    url,
    a: [address],
    status_code: 200,
    ...(fp.cert ? { tls: { fingerprint_hash: { sha1: fp.cert } } } : {}),
    ...(fp.page ? { hash: { body_sha256: fp.page } } : {}),
    ...(fp.favicon ? { favicon: fp.favicon } : {}),
    ...(fp.jarm ? { jarm_hash: fp.jarm } : {}),
  });
}

function graphOf(text: string) {
  const r = parseBbot(text);
  if (!r.ok) throw new Error(r.error);
  return r.graph;
}

describe("marks", () => {
  it("keeps well-formed fingerprints and drops ones that say nothing", () => {
    expect(cleanMark("cert", "AB:CD:".repeat(1) + "ef".repeat(18))).toBe(`abcd${"ef".repeat(18)}`);
    expect(
      cleanMark("page", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    ).toBeNull();
    expect(cleanMark("jarm", "0".repeat(62))).toBeNull();
    expect(cleanMark("favicon", "0")).toBeNull();
    expect(cleanMark("favicon", "-1234567")).toBe("-1234567");
    expect(cleanMark("cert", "not a hash")).toBeNull();
  });

  it("reads httpx's shape and Lattice's own", () => {
    expect(
      marksOf({ tls: { fingerprint_hash: { sha1: CERT_A } }, hash: { body_sha256: PAGE } }),
    ).toEqual({
      cert: CERT_A,
      page: PAGE,
    });
    expect(marksOf({ cert_sha1: CERT_B, favicon: 99 })).toEqual({ cert: CERT_B, favicon: "99" });
  });
});

describe("look-alikes", () => {
  const text = [
    httpx("https://a.example.com", "192.0.2.10", { cert: CERT_A, page: PAGE }),
    httpx("https://b.example.com", "192.0.2.20", { cert: CERT_A }),
    httpx("https://c.example.com", "192.0.2.30", { page: PAGE }),
    httpx("https://d.example.com", "192.0.2.40", { cert: CERT_B }),
  ].join("\n");

  it("links hosts that share a certificate or a page, and puts the fingerprint on the site", () => {
    const g = graphOf(`${text}\n`);
    const site = g.nodes.find((n) => n.id === "web:https://a.example.com");
    expect(site?.facts).toContainEqual({ k: "Certificate SHA-1", v: CERT_A });
    expect(site?.facts).toContainEqual({ k: "Page SHA-256", v: PAGE });
    const looks = g.links.filter((l) => l.label.startsWith("same "));
    expect(looks).toEqual(
      expect.arrayContaining([
        { source: "dns:a.example.com", target: "dns:b.example.com", label: "same certificate" },
        { source: "dns:a.example.com", target: "dns:c.example.com", label: "same page" },
      ]),
    );
    expect(looks).toHaveLength(2);
    expect(sharedBy("dns:a.example.com", lookGroups(g)).map((s) => [s.kind, s.others])).toEqual([
      ["cert", ["dns:b.example.com"]],
      ["page", ["dns:c.example.com"]],
    ]);
  });

  it("doesn't link a name to its own address, and can run again without doubling", () => {
    const g = graphOf(
      run([dns("a.example.com", { resolved: ["192.0.2.10"] }), ip("192.0.2.10")]) +
        httpx("https://a.example.com", "192.0.2.10", { cert: CERT_A }) +
        "\n" +
        httpx("https://192.0.2.10", "192.0.2.10", { cert: CERT_A }) +
        "\n",
    );
    expect(g.links.some((l) => l.label === "same certificate")).toBe(false);
    const twice = withLookAlikes(withLookAlikes(graphOf(`${text}\n`)));
    expect(twice.links.filter((l) => l.label.startsWith("same "))).toHaveLength(2);
  });

  it("links hosts found in two files laid on one map", () => {
    const one = graphOf(`${httpx("https://a.example.com", "192.0.2.10", { cert: CERT_A })}\n`);
    const two = graphOf(`${httpx("https://b.example.com", "192.0.2.20", { cert: CERT_A })}\n`);
    expect(one.links.some((l) => l.label === "same certificate")).toBe(false);
    const { graph } = combineGraphs(one, two);
    expect(graph.links).toContainEqual({
      source: "dns:a.example.com",
      target: "dns:b.example.com",
      label: "same certificate",
    });
  });

  it("keeps slim BBOT responses' fingerprints", () => {
    const line = JSON.stringify({
      type: "HTTP_RESPONSE",
      data: {
        url: "https://a.example.com/",
        status_code: 200,
        tls: { fingerprint_hash: { sha1: CERT_A } },
      },
    });
    expect(JSON.parse(slimResponse(line)!).data.cert_sha1).toBe(CERT_A);
  });
});

describe("nmap certificates", () => {
  const host = (ip: string, sha1: string, structured: boolean) => `
<host><status state="up"/><address addr="${ip}" addrtype="ipv4"/>
<ports><port protocol="tcp" portid="443"><state state="open"/><service name="https"/>
<script id="ssl-cert" output="Subject: commonName=device-admin&#xa;Not valid after:  2030-01-01T00:00:00&#xa;MD5:   0000 0000 0000 0000 0000 0000 0000 0000&#xa;SHA-1: ${structured ? "" : sha1}">
<table key="subject"><elem key="commonName">device-admin</elem></table>
${structured ? `<elem key="sha1">${sha1.replace(/ /g, "")}</elem>` : ""}
</script></port></ports></host>`;
  const xml = (a: string, b: string) =>
    `<?xml version="1.0"?><nmaprun scanner="nmap" args="nmap" start="1700000000">${a}${b}</nmaprun>`;

  it("links two addresses with the same certificate when its names tie nothing together", () => {
    const sha1 = "1234 5678 9abc def0 1234 5678 9abc def0 1234 5678";
    const r = parseScan(xml(host("192.0.2.10", sha1, false), host("192.0.2.20", sha1, true)));
    if (!r.ok) throw new Error(r.error);
    expect(r.format).toBe("nmap");
    expect(r.graph.nodes.find((n) => n.id === "port:192.0.2.10:443/tcp")?.facts).toContainEqual({
      k: "Certificate SHA-1",
      v: "123456789abcdef0123456789abcdef012345678",
    });
    expect(r.graph.links).toContainEqual({
      source: "ip:192.0.2.10",
      target: "ip:192.0.2.20",
      label: "same certificate",
    });
  });
});

describe("possible real servers", () => {
  it("names an address outside the CDN that shares the CDN name's certificate", () => {
    const g = parseScan(sampleRuns()[4]);
    if (!g.ok) throw new Error(g.error);
    expect(originLeads(g.graph)).toEqual([
      {
        hostId: "ip:198.51.100.23",
        fronted: ["shop.northwind.example"],
        cdn: "Cloudflare",
        kind: "cert",
      },
    ]);
    expect(g.graph.links).toContainEqual(
      expect.objectContaining({ label: "same certificate", target: "ip:198.51.100.23" }),
    );
  });
});
