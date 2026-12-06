import { describe, expect, it } from "vitest";
import { importScope, importedBlock, ruleFor } from "@/lib/graph/scopeimport";
import { readRules } from "@/lib/graph/scoperules";

describe("ruleFor", () => {
  it("turns URLs into host names and keeps wildcards, addresses and ranges", () => {
    expect(ruleFor("https://App.Example.com:8443/login?x=1")).toEqual({ rule: "app.example.com" });
    expect(ruleFor("*.example.com")).toEqual({ rule: "*.example.com" });
    expect(ruleFor("https://*.example.com/*")).toEqual({ rule: "*.example.com" });
    expect(ruleFor("*example.com")).toEqual({ rule: "*.example.com" });
    expect(ruleFor("192.0.2.7")).toEqual({ rule: "192.0.2.7" });
    expect(ruleFor("198.51.100.0/24")).toEqual({ rule: "198.51.100.0/24" });
    expect(ruleFor("example.com.")).toEqual({ rule: "example.com" });
  });

  it("says why what can't be a rule is left out", () => {
    expect(ruleFor("*.example.*")).toHaveProperty("why");
    expect(ruleFor("api-*.example.com")).toHaveProperty("why");
    expect(ruleFor("2001:db8::/32")).toEqual({ why: "IPv6 isn't in scope rules yet" });
    expect(ruleFor("*")).toHaveProperty("why");
    expect(ruleFor("com.example.app")).toEqual({ rule: "com.example.app" }); // looks like a name
  });
});

describe("importScope", () => {
  it("reads HackerOne's scope CSV, with out-of-scope rows as exclusions", () => {
    const csv = [
      "identifier,asset_type,instruction,eligible_for_bounty,eligible_for_submission,max_severity",
      "*.example.com,WILDCARD,,true,true,critical",
      '"app.example.com, api.example.com",URL,"Main app, ""prod""",true,true,critical',
      "blog.example.com,URL,Hosted by a third party,false,false,none",
      "com.example.android,GOOGLE_PLAY_APP_ID,,true,true,high",
      "192.0.2.0/28,CIDR,,true,true,high",
    ].join("\n");
    const r = importScope(csv);
    expect(r.format).toBe("HackerOne CSV");
    expect(r.rules).toEqual([
      "*.example.com",
      "app.example.com",
      "api.example.com",
      "192.0.2.0/28",
      "!blog.example.com",
    ]);
    expect(r.skipped).toEqual([{ value: "com.example.android", why: "an Android app" }]);
    expect(r.counts).toEqual({ in: 4, out: 1, skipped: 1 });
  });

  it("reads HackerOne's API JSON", () => {
    const json = JSON.stringify({
      data: [
        {
          id: "1",
          type: "structured-scope",
          attributes: {
            asset_identifier: "example.com",
            asset_type: "URL",
            eligible_for_submission: true,
          },
        },
        {
          id: "2",
          type: "structured-scope",
          attributes: {
            asset_identifier: "dev.example.com",
            asset_type: "URL",
            eligible_for_submission: false,
          },
        },
      ],
      links: { self: "https://api.example.net/v1/programs/x/structured_scopes" },
    });
    const r = importScope(json);
    expect(r.format).toBe("HackerOne JSON");
    expect(r.rules).toEqual(["example.com", "!dev.example.com"]);
  });

  it("reads program lists with in_scope and out_of_scope, never the program's own page", () => {
    const json = JSON.stringify([
      {
        name: "Example Corp",
        url: "https://platform.example.net/example-corp",
        targets: {
          in_scope: [
            { type: "website", target: "*.example.org" },
            { type: "api", target: "https://api.example.org/v2" },
            { type: "android", target: "https://play.example.net/store/apps/x" },
          ],
          out_of_scope: [{ type: "website", target: "status.example.org" }],
        },
      },
    ]);
    const r = importScope(json);
    expect(r.rules).toEqual(["*.example.org", "api.example.org", "!status.example.org"]);
    expect(r.rules.join(" ")).not.toContain("platform.example.net");
    expect(r.counts.skipped).toBe(1);
  });

  it("reads a plain list, with ! or 'out of scope' marking exclusions", () => {
    const r = importScope(
      "https://example.com\n*.example.com\nold.example.com (out of scope)\n!test.example.com\n# a note\n",
    );
    expect(r.format).toBe("list");
    expect(r.rules).toEqual([
      "example.com",
      "*.example.com",
      "!old.example.com",
      "!test.example.com",
    ]);
  });

  it("keeps an asset listed both ways out", () => {
    const r = importScope(
      JSON.stringify({ in_scope: ["a.example.com"], out_of_scope: ["a.example.com"] }),
    );
    expect(r.rules).toEqual(["!a.example.com"]);
  });

  it("makes a block the rules editor reads with no problems", () => {
    const r = importScope("example.com\n*.example.*\n198.51.100.7");
    const block = importedBlock(r, "scope.txt");
    expect(block.split("\n")[0]).toBe("# From scope.txt (list): 2 in, 0 out, 1 skipped");
    const read = readRules(block);
    expect(read.problems).toEqual([]);
    expect(read.rules.map((x) => x.text)).toEqual(["example.com", "198.51.100.7"]);
  });
});
