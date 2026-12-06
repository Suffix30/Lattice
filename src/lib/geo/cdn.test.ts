import { describe, expect, it } from "vitest";
import { parseBbot } from "@/lib/graph/bbot";
import { cdnByOrg, cdnByRange, cdnByTags, cdnOf } from "@/lib/geo/cdn";
import { geolocateGraph } from "@/lib/geo/from-graph";
import { apexOf, certCovers, originTargets, spfAddresses, titleOf } from "@/lib/geo/origin";
import { placeAll } from "@/lib/geo/place";
import { dns, port, run } from "@/test/bbot-fixtures";

// The ranges are the providers' own published lists (see cdn.ts); every other address here is
// a reserved documentation address.

describe("CDN addresses", () => {
  it("knows the providers' published ranges", () => {
    expect(cdnByRange("104.16.0.1")).toBe("Cloudflare");
    expect(cdnByRange("2606:4700::6810:1")).toBe("Cloudflare");
    expect(cdnByRange("151.101.1.1")).toBe("Fastly");
    expect(cdnByRange("198.51.100.1")).toBeNull();
    expect(cdnByRange("2001:db8::1")).toBeNull();
    expect(cdnByRange("not an address")).toBeNull();
  });

  it("reads BBOT's tags and an organisation's name", () => {
    expect(cdnByTags(["in-scope", "cdn-cloudflare"])).toBe("Cloudflare");
    expect(cdnByTags(["waf-akamai"])).toBe("Akamai");
    expect(cdnByTags(["cloudflare-ip"])).toBe("Cloudflare");
    expect(cdnByTags(["cdn-ip"])).toBeNull();
    // Providers that also sell plain servers: their tags alone don't make an edge.
    expect(cdnByTags(["cdn-gcore", "cdn", "gcore-ip"])).toBeNull();
    expect(cdnByTags(["cdn-github", "cloud-microsoft"])).toBeNull();
    expect(cdnByTags(["in-scope", "a-record"])).toBeNull();
    expect(cdnByOrg("AWS CloudFront (GLOBAL)")).toBe("CloudFront");
    expect(cdnByOrg("Example Hosting Ltd")).toBeNull();
  });

  it("never calls an address with SSH or mail open an edge, unless it is in a CDN's range", () => {
    expect(cdnOf("198.51.100.9", { tags: ["cdn-cloudflare"], ports: [80, 443] })).toBe(
      "Cloudflare",
    );
    expect(cdnOf("198.51.100.9", { tags: ["cdn-cloudflare"], ports: [22, 443] })).toBeNull();
    expect(cdnOf("198.51.100.9", { org: "Akamai Technologies", ports: [25] })).toBeNull();
    expect(cdnOf("104.16.0.1", { ports: [22] })).toBe("Cloudflare");
  });
});

const graphOf = (events: Record<string, unknown>[]) => {
  const r = parseBbot(run(events));
  if (!r.ok) throw new Error("expected ok");
  return r.graph;
};

describe("placing to the city", () => {
  it("uses the server's places, and the country table for the rest", async () => {
    const fine = async (ips: string[]) => {
      expect(ips).toEqual(["198.51.100.7", "203.0.113.9"]);
      return {
        "198.51.100.7": {
          lat: 52.37,
          lon: 4.9,
          cc: "NL",
          city: "Amsterdam",
          region: "North Holland",
          source: "city" as const,
        },
      };
    };
    const out = await placeAll(["198.51.100.7", "203.0.113.9"], fine);
    const p = out.get("198.51.100.7")!;
    expect(p).toMatchObject({ city: "Amsterdam", cc: "NL", source: "city" });
    // Fanned out a little, but still in the city.
    expect(Math.abs(p.lat - 52.37)).toBeLessThan(0.03);
    // Reserved addresses have no country either: left off.
    expect(out.has("203.0.113.9")).toBe(false);
  });

  it("carries on when the server can't answer", async () => {
    const out = await placeAll(["198.51.100.7"], async () => {
      throw new Error("offline");
    });
    expect(out.size).toBe(0);
  });

  it("marks a name's addresses as a CDN's when BBOT tagged the name", async () => {
    const name = dns("www.example.com", { resolved: ["198.51.100.20"] });
    name.tags = ["cdn-cloudflare"];
    const g = graphOf([name, port("www.example.com", 443)]);
    const { hosts } = await geolocateGraph(g, async () => ({
      "198.51.100.20": { lat: 40.7, lon: -74, cc: "US", city: "Newark", source: "city" },
    }));
    expect(hosts).toHaveLength(1);
    expect(hosts[0]).toMatchObject({
      ip: "198.51.100.20",
      city: "Newark",
      cdn: "Cloudflare",
      precision: "city",
    });
  });
});

describe("finding the real server", () => {
  it("picks the names behind a CDN and the scan's other addresses in the same domain", () => {
    const front = dns("www.example.com", { resolved: ["198.51.100.20"] });
    // Many tags, the scope one last: it is still kept.
    front.tags = [
      ...["a-record", "waf", "cloudflare-ip", "cloud", "mx-record", "domain", "ns-record"],
      ...["txt-record", "soa-record", "target", "cloud-google", "google-ip", "waf-cloudflare"],
      "in-scope",
    ];
    // A VPS BBOT tagged as a Gcore CDN, with SSH open: a server, so a candidate.
    const vps = dns("oob.example.com", { resolved: ["203.0.113.40"] });
    vps.tags = ["cdn-gcore", "cdn", "in-scope"];
    // Out of scope: a CDN's own name server, and another company's address.
    const ns = dns("ns1.cdn.example.net", { resolved: ["198.51.100.30"] });
    ns.tags = ["cdn-cloudflare", "affiliate"];
    const other = dns("login.example.org", { resolved: ["203.0.113.50"] });
    other.tags = ["affiliate"];
    const g = graphOf([
      front,
      vps,
      port("oob.example.com", 22),
      ns,
      other,
      dns("intra.example.com", { resolved: ["10.0.0.5"] }),
    ]);
    expect(originTargets(g)).toEqual({
      fronted: [{ name: "www.example.com", cdn: "Cloudflare" }],
      candidates: ["203.0.113.40"],
    });
  });

  it("reads SPF, titles, certificates and domains", () => {
    expect(spfAddresses("v=spf1 ip4:192.0.2.10 ip4:198.51.100.0/24 ip6:2001:db8::5 -all")).toEqual([
      "192.0.2.10",
      "2001:db8::5",
    ]);
    expect(spfAddresses("google-site-verification=abc")).toEqual([]);
    expect(titleOf("<html><TITLE>\n Shop &amp; more </TITLE>")).toBe("Shop & more");
    expect(titleOf("<p>none</p>")).toBe("");
    expect(certCovers("DNS:example.com, DNS:*.example.com", "www.example.com")).toBe(true);
    expect(certCovers("DNS:*.example.com", "a.b.example.com")).toBe(false);
    expect(certCovers("DNS:other.example", "www.example.com")).toBe(false);
    expect(apexOf("a.b.example.com")).toBe("example.com");
    expect(apexOf("www.example.co.uk")).toBe("example.co.uk");
  });
});
