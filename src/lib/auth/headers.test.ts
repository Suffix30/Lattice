import { describe, expect, it } from "vitest";
import {
  contentSecurityPolicy,
  newNonce,
  OUTBOUND_HOSTS,
  securityHeaders,
  withSecurityHeaders,
} from "@/lib/auth/headers";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

describe("security headers", () => {
  it("lets scripts run only from Lattice itself or with this response's nonce", () => {
    const csp = contentSecurityPolicy("abc");
    expect(csp).toContain("script-src 'self' 'nonce-abc'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
  });

  it("refuses framing on every response, and puts the policy on pages only", () => {
    const page = withSecurityHeaders(
      new Response("<p>", { headers: { "content-type": "text/html" } }),
      "n",
    );
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(page.headers.get("content-security-policy")).toContain("'nonce-n'");
    const json = withSecurityHeaders(Response.json({}), "n");
    expect(json.headers.get("x-content-type-options")).toBe("nosniff");
    expect(json.headers.get("content-security-policy")).toBeNull();
    expect(securityHeaders()["Content-Security-Policy"]).toBeUndefined();
  });

  it("copies a response whose headers can't change", () => {
    const res = withSecurityHeaders(Response.redirect("http://localhost/", 302));
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.status).toBe(302);
  });

  it("makes a new nonce each time", () => {
    expect(newNonce()).not.toBe(newNonce());
    expect(newNonce()).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  });

  it("allows every host the page fetches, and only those", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(f) && !/\.test\.|\.server\./.test(f)) files.push(p);
      }
    };
    walk("src");
    const fetched = new Set<string>();
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      for (const m of text.matchAll(/(?:fetch\(\s*`|STYLE\s*=\s*")(https:\/\/[a-z0-9.-]+)/g))
        fetched.add(m[1]);
    }
    expect([...fetched].sort()).toEqual(Object.keys(OUTBOUND_HOSTS).sort());
  });
});
