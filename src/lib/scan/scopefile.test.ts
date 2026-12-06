import { describe, expect, it } from "vitest";
import { checkScope, parseScopeFile } from "@/lib/scan/scopefile";
import { parseTarget, type Target } from "@/lib/scan/target";
import type { Engine } from "@/lib/scan/types";

const FILE = `
# Example programme
example.com
*.example.com
!dev.example.com
!*.internal.example.com
shop.example.org        # one host only
198.51.100.0/24
!198.51.100.128/25
203.0.113.9
`;

const scope = parseScopeFile(FILE);

function t(value: string): Target {
  const parsed = parseTarget(value);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.target;
}

const check = (value: string, engine: Engine = "nmap") => checkScope(t(value), engine, scope);

describe("scope file", () => {
  it("reads every kind of line", () => {
    expect(scope.problems).toEqual([]);
    expect(scope.rules).toHaveLength(8);
    expect(scope.rules.filter((r) => r.exclude)).toHaveLength(3);
  });

  it("allows names, addresses and ranges inside it", () => {
    expect(check("example.com").ok).toBe(true);
    expect(check("www.example.com").ok).toBe(true);
    expect(check("shop.example.org").ok).toBe(true);
    expect(check("203.0.113.9").ok).toBe(true);
    expect(check("198.51.100.7").ok).toBe(true);
    expect(check("198.51.100.0/26").ok).toBe(true);
  });

  it("refuses what is outside, quoting why", () => {
    expect(check("example.net")).toMatchObject({ ok: false });
    expect(check("www.example.org")).toMatchObject({ ok: false });
    expect(check("203.0.113.10")).toMatchObject({ ok: false });
    const dev = check("dev.example.com");
    expect(dev).toMatchObject({ ok: false });
    expect(!dev.ok && dev.reason).toContain('line 5 of the scope file, "!dev.example.com"');
    expect(check("a.internal.example.com")).toMatchObject({ ok: false });
  });

  it("refuses a range only partly inside", () => {
    const half = check("198.51.100.0/24");
    expect(half.ok).toBe(false);
    expect(!half.ok && half.reason).toContain("198.51.100.128/25");
    expect(check("198.51.0.0/16").ok).toBe(false);
    expect(check("198.51.100.200").ok).toBe(false);
  });

  it("needs the names under a name for a BBOT watch, and passes exclusions as a blacklist", () => {
    const bbot = check("example.com", "bbot");
    expect(bbot.ok).toBe(true);
    expect(bbot.blacklist).toEqual(["dev.example.com", "internal.example.com"]);
    const one = check("shop.example.org", "bbot");
    expect(one.ok).toBe(false);
    expect(!one.ok && one.reason).toContain('Add "*.shop.example.org"');
  });

  it("never needs the file for private and loopback targets", () => {
    expect(checkScope(t("127.0.0.1"), "nmap", null).ok).toBe(true);
    expect(checkScope(t("192.168.1.0/24"), "builtin", null).ok).toBe(true);
    expect(checkScope(t("10.0.0.5"), "bbot", parseScopeFile("")).ok).toBe(true);
  });

  it("refuses every public target when there is no file", () => {
    const none = checkScope(t("example.com"), "nmap", null);
    expect(none.ok).toBe(false);
    expect(!none.ok && none.reason).toContain("LATTICE_SCOPE");
  });

  it("is not used at all when a line can't be read", () => {
    const broken = parseScopeFile("example.com\n!dev.example.con/x\n");
    expect(broken.problems).toHaveLength(1);
    expect(checkScope(t("example.com"), "nmap", broken)).toMatchObject({ ok: false });
  });
});

describe("checkScope with the page's scope rules", () => {
  const rules = parseScopeFile("*.example.com\nexample.com\n!dev.example.com");
  const host = (v: string) => {
    const p = parseTarget(v);
    if (!p.ok) throw new Error(p.error);
    return p.target;
  };

  it("names your scope rules, not the scope file", () => {
    const out = checkScope(host("dev.example.com"), "nmap", rules, "scan", "rules");
    expect(out).toEqual({
      ok: false,
      reason: 'dev.example.com is excluded by line 3 of your scope rules, "!dev.example.com".',
    });
    const none = checkScope(host("example.org"), "nmap", rules, "scan", "rules");
    expect(none).toEqual({ ok: false, reason: "No rule in your scope rules covers example.org." });
  });

  it("passes exclusions under a BBOT target on as its blacklist", () => {
    const ok = checkScope(host("example.com"), "bbot", rules, "scan", "rules");
    expect(ok).toMatchObject({ ok: true, blacklist: ["dev.example.com"] });
  });
});
