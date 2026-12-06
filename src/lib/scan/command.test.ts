import { describe, expect, it } from "vitest";
import {
  checkSkip,
  parsePorts,
  showCommand,
  skipCoversTarget,
  splitSkip,
} from "@/lib/scan/command";
import { parseTarget } from "@/lib/scan/target";

describe("ports", () => {
  it("takes numbers and ranges, tidied", () => {
    expect(parsePorts(" 22, 80  8000-8100 ")).toEqual({ ok: true, value: "22,80,8000-8100" });
    expect(parsePorts("65535")).toEqual({ ok: true, value: "65535" });
  });

  it.each(["", "0", "65536", "1-", "-5", "9-3", "22;id", "T:80", "http", "1-2-3", "8o"])(
    "refuses %j",
    (text) => {
      expect(parsePorts(text).ok).toBe(false);
    },
  );

  it("refuses a very long list", () => {
    expect(parsePorts(Array.from({ length: 101 }, (_, i) => i + 1).join(",")).ok).toBe(false);
  });
});

describe("the skip list", () => {
  it("splits on commas, spaces and lines, without repeats", () => {
    expect(splitSkip("A.example.com, b.example.com\n a.example.com;")).toEqual([
      "a.example.com",
      "b.example.com",
    ]);
  });

  it("is addresses and ranges for nmap, names for BBOT", () => {
    expect(checkSkip("nmap", "192.0.2.1, 192.0.2.64/26")).toEqual({
      ok: true,
      exclude: ["192.0.2.1", "192.0.2.64/26"],
      blacklist: [],
    });
    expect(checkSkip("bbot", "dev.example.com 192.0.2.0/24")).toEqual({
      ok: true,
      exclude: [],
      blacklist: ["dev.example.com", "192.0.2.0/24"],
    });
    expect(checkSkip("nmap", "dev.example.com").ok).toBe(false);
    expect(checkSkip("nmap", "--script=x").ok).toBe(false);
    expect(checkSkip("bbot", "-b").ok).toBe(false);
  });

  it("notices when it leaves nothing to scan", () => {
    const t = (s: string) => {
      const p = parseTarget(s);
      if (!p.ok) throw new Error(p.error);
      return p.target;
    };
    expect(skipCoversTarget(t("192.0.2.5"), ["192.0.2.0/24"])).toBe(true);
    expect(skipCoversTarget(t("192.0.2.0/25"), ["192.0.2.0/24"])).toBe(true);
    expect(skipCoversTarget(t("192.0.2.0/24"), ["192.0.2.0/25"])).toBe(false);
    expect(skipCoversTarget(t("192.0.2.0/24"), ["192.0.2.9"])).toBe(false);
    expect(skipCoversTarget(t("example.com"), ["192.0.2.0/24"])).toBe(false);
  });
});

describe("showing a command", () => {
  it("quotes what a shell would take apart", () => {
    expect(showCommand("nmap", ["-T4", "--", "192.0.2.1"])).toBe("nmap -T4 -- 192.0.2.1");
    expect(showCommand("bbot", ["-n", "my scan", "it's"])).toBe(
      "bbot -n 'my scan' " + "'it'" + "\\" + "''s'",
    );
  });
});
