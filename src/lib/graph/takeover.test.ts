import { describe, expect, it } from "vitest";
import { parseBbot } from "@/lib/graph/bbot";
import {
  fingerprintIn,
  serviceFor,
  takeoverEvents,
  takeoverLeads,
  TAKEOVER_MODULE,
} from "@/lib/graph/takeover";
import { readRun } from "@/lib/monitor/inventory";
import { dns, finding, run } from "@/test/bbot-fixtures";

// The CNAME targets are made-up names on the services' real domains: the service is known
// only by its domain. Nothing here is looked up.

describe("serviceFor", () => {
  it("knows the services by where a name points", () => {
    expect(serviceFor("promo-1234.herokuapp.com")?.name).toBe("Heroku");
    expect(serviceFor("Docs-Org.GitHub.io.")?.name).toBe("GitHub Pages");
    expect(serviceFor("files.s3.amazonaws.com")?.name).toBe("Amazon S3");
    expect(serviceFor("site.s3-website-us-west-2.amazonaws.com")?.name).toBe("Amazon S3");
    expect(serviceFor("app-1.azurewebsites.net")?.name).toBe("Microsoft Azure");
  });

  it("leaves out services where a left-behind name can't be taken", () => {
    expect(serviceFor("d1234.cloudfront.net")).toBeNull();
    expect(serviceFor("lb-1.us-west-2.elb.amazonaws.com")).toBeNull();
    expect(serviceFor("github.io.attacker.example")).toBeNull();
    expect(serviceFor("")).toBeNull();
  });

  it("finds the service's own 'no such site' text", () => {
    const pages = serviceFor("x.github.io")!;
    expect(fingerprintIn(pages, "<p>There isn't a GitHub Pages site here.</p>")).toBeTruthy();
    expect(fingerprintIn(pages, "<title>Our docs</title>")).toBeNull();
  });
});

describe("takeoverEvents", () => {
  it("adds a finding for a name pointing at a missing name on a service that gives them away", () => {
    const [f] = takeoverEvents(dns("promo.example.com", { cname: "promo-1234.herokuapp.com" }));
    expect(f).toMatchObject({
      type: "VULNERABILITY",
      id: `${TAKEOVER_MODULE}:promo.example.com`,
      host: "promo.example.com",
      module: TAKEOVER_MODULE,
      data: { severity: "MEDIUM", name: "Possible subdomain takeover (Heroku)" },
    });
  });

  it("adds nothing when the name had an address, or the service needs a page to tell", () => {
    const live = dns("app.example.com", {
      cname: "app-1.herokuapp.com",
      resolved: ["192.0.2.10"],
    });
    expect(takeoverEvents(live)).toEqual([]);
    expect(takeoverEvents(dns("docs.example.com", { cname: "org.github.io" }))).toEqual([]);
    expect(takeoverEvents(dns("lb.example.com", { cname: "d1234.cloudfront.net" }))).toEqual([]);
    expect(takeoverEvents(finding("a.example.com", "x"))).toEqual([]);
  });
});

describe("a scan with a dangling name", () => {
  const scanText = run([
    dns("promo.example.com", { cname: "promo-1234.herokuapp.com" }),
    dns("docs.example.com", { cname: "org.github.io", resolved: ["192.0.2.20"] }),
    dns("www.example.com", { resolved: ["192.0.2.10"] }),
  ]);

  it("draws the finding on the name, and the name's CNAME", () => {
    const result = parseBbot(scanText);
    if (!result.ok) throw new Error("expected ok");
    const found = result.graph.nodes.find((n) => n.kind === "finding");
    expect(found?.kind).toBe("finding");
    expect(found?.label).toBe("Possible subdomain takeover (Heroku)");
    expect(result.graph.links).toContainEqual(
      expect.objectContaining({ source: "dns:promo.example.com", target: found?.id }),
    );
    const promo = result.graph.nodes.find((n) => n.id === "dns:promo.example.com");
    expect(promo?.facts).toContainEqual({ k: "CNAME", v: "promo-1234.herokuapp.com" });
  });

  it("lists the likely name first, then the one to check", () => {
    const result = parseBbot(scanText);
    if (!result.ok) throw new Error("expected ok");
    const leads = takeoverLeads(result.graph);
    expect(leads.map((l) => [l.name, l.level, l.service])).toEqual([
      ["promo.example.com", "likely", "Heroku"],
      ["docs.example.com", "candidate", "GitHub Pages"],
    ]);
  });

  it("counts as a new finding for a watch", () => {
    const facts = readRun(scanText);
    const rec = [...facts.extras.values()].find((r) => r.kind === "finding");
    expect(rec).toMatchObject({ severity: "MEDIUM" });
    expect(rec?.label).toContain("promo.example.com");
  });

  it("takes a scanner's own takeover report as likely", () => {
    const result = parseBbot(
      run([
        dns("shop.example.com", { resolved: ["192.0.2.30"] }),
        finding("shop.example.com", "Possible subdomain takeover detected via baddns", {
          vuln: true,
          severity: "HIGH",
        }),
      ]),
    );
    if (!result.ok) throw new Error("expected ok");
    const [lead] = takeoverLeads(result.graph);
    expect(lead).toMatchObject({ name: "shop.example.com", level: "likely" });
  });

  it("reads where a name points from httpx -cname output", () => {
    const line = JSON.stringify({
      url: "https://shop.example.com",
      host: "192.0.2.50",
      a: ["192.0.2.50"],
      cname: ["example-shop.myshopify.com"],
      status_code: 200,
    });
    const result = parseBbot(`${line}
`);
    if (!result.ok) throw new Error("expected ok");
    expect(takeoverLeads(result.graph)).toEqual([
      expect.objectContaining({ name: "shop.example.com", service: "Shopify", level: "candidate" }),
    ]);
  });
});
