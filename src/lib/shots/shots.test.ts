import { describe, expect, it } from "vitest";
import {
  hashDistance,
  looksDifferent,
  matchesPattern,
  pickUrls,
  reportText,
  shotUrl,
} from "@/lib/shots/shots";

describe("shotUrl", () => {
  it("keeps http and https origins, tidied", () => {
    expect(shotUrl("HTTPS://WWW.Example.com/")).toBe("https://www.example.com");
    expect(shotUrl("http://192.0.2.10:8080")).toBe("http://192.0.2.10:8080");
    expect(shotUrl("https://app.example.com/login")).toBe("https://app.example.com/login");
  });
  it("refuses anything else", () => {
    expect(shotUrl("file:///etc/passwd")).toBeNull();
    expect(shotUrl("javascript:alert(1)")).toBeNull();
    expect(shotUrl("https://user:pw@www.example.com")).toBeNull();
    expect(shotUrl("not a url")).toBeNull();
    expect(shotUrl("http://localhost")).toBeNull();
  });
});

describe("matchesPattern", () => {
  it("reads *, *.name, name.* and whole names", () => {
    expect(matchesPattern("a.b.example", "*")).toBe(true);
    expect(matchesPattern("x.app.example", "*.app.example")).toBe(true);
    expect(matchesPattern("app.example", "*.app.example")).toBe(false);
    expect(matchesPattern("admin.northwind.example", "admin.*")).toBe(true);
    expect(matchesPattern("www.admin.example", "admin.*")).toBe(false);
    expect(matchesPattern("WWW.Example.com", "www.example.com")).toBe(true);
    expect(matchesPattern("www.example.com", "")).toBe(false);
  });
});

describe("pickUrls", () => {
  const web = [
    "https://www.northwind.example",
    "https://www.northwind.example/",
    "http://admin.northwind.example:8080",
    "ftp://files.northwind.example",
  ];
  it("tidies and drops repeats", () => {
    expect(pickUrls(web)).toEqual([
      "https://www.northwind.example",
      "http://admin.northwind.example:8080",
    ]);
  });
  it("keeps only what a pattern matches", () => {
    expect(pickUrls(web, ["admin.*"])).toEqual(["http://admin.northwind.example:8080"]);
    expect(pickUrls(web, ["*.other.example"])).toEqual([]);
  });
});

describe("look hashes", () => {
  const a = "0".repeat(64);
  it("counts differing bits", () => {
    expect(hashDistance(a, a)).toBe(0);
    expect(hashDistance(a, "f" + "0".repeat(63))).toBe(4);
    expect(hashDistance(a, "0")).toBe(Infinity);
  });
  it("keeps a page again only when it looks different", () => {
    expect(looksDifferent(undefined, a)).toBe(true);
    expect(looksDifferent(a, "ff" + "0".repeat(62))).toBe(false);
    expect(looksDifferent(a, "fffff" + "0".repeat(59))).toBe(true);
  });
});

describe("reportText", () => {
  it("says what happened", () => {
    expect(
      reportText({
        results: [
          { url: "a", state: "new" },
          { url: "b", state: "changed" },
          { url: "c", state: "same" },
          { url: "d", state: "refused" },
        ],
        notReached: 1,
      }),
    ).toBe(
      "Screenshots: 1 new, 1 looks different, 1 unchanged, 1 not taken, 1 not reached in time.",
    );
    expect(reportText({ results: [], notReached: 0 })).toBe("No screenshots taken.");
  });
});
