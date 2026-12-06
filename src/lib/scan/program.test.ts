import { describe, expect, it } from "vitest";
import { bbotArgs, nmapArgs } from "@/lib/scan/command";
import {
  bbotProgramConfig,
  nmapProgramArgs,
  pacer,
  programFromRules,
  parseHeader,
  programNotes,
  tidyProgram,
} from "@/lib/scan/program";
import { parseTarget, type Target } from "@/lib/scan/target";
import { readRules } from "@/lib/graph/scoperules";
import { programSchema } from "@/lib/scan/schema";

const target = (t: string): Target => {
  const p = parseTarget(t);
  if (!p.ok) throw new Error(p.error);
  return p.target;
};

describe("parseHeader", () => {
  it("reads Name: value", () => {
    expect(parseHeader("X-Bug-Bounty: someone")).toEqual({
      ok: true,
      header: { name: "X-Bug-Bounty", value: "someone" },
    });
    expect(parseHeader("User-Agent: Mozilla/5.0 (research; @someone: a, b)")).toMatchObject({
      ok: true,
    });
  });

  it("refuses what can't be sent safely", () => {
    expect(parseHeader("no colon").ok).toBe(false);
    expect(parseHeader("Bad Name: x").ok).toBe(false);
    expect(parseHeader("Host: example.com").ok).toBe(false);
    expect(parseHeader("Cookie: a=b").ok).toBe(false);
    expect(parseHeader("X-A: it's").ok).toBe(false);
    expect(parseHeader('X-A: say "hi"').ok).toBe(false);
    expect(parseHeader("X-A: back\\slash").ok).toBe(false);
    expect(parseHeader("X-A: line\nbreak").ok).toBe(false);
    expect(parseHeader("X-A:").ok).toBe(false);
  });

  it("is what the request schema accepts", () => {
    expect(programSchema.safeParse({ rate: 5, header: "X-A: b" }).success).toBe(true);
    expect(programSchema.safeParse({ header: "Host: x" }).success).toBe(false);
    expect(programSchema.safeParse({ rate: 0 }).success).toBe(false);
    expect(programSchema.safeParse({ rate: 2.5 }).success).toBe(false);
  });
});

describe("tidyProgram", () => {
  it("drops what's empty or wrong", () => {
    expect(tidyProgram({ rate: undefined, header: "  " })).toBeUndefined();
    expect(tidyProgram({ rate: 10, header: " X-A: b " })).toEqual({ rate: 10, header: "X-A: b" });
  });
});

describe("nmap", () => {
  it("gets --max-rate, and a User-Agent only for its web scripts", () => {
    expect(nmapProgramArgs({ rate: 20, header: "X-Bug-Bounty: me" }, true)).toEqual([
      "--max-rate",
      "20",
    ]);
    expect(nmapProgramArgs({ header: "User-Agent: research by me" }, true)).toEqual([
      "--script-args",
      'http.useragent="research by me"',
    ]);
    expect(nmapProgramArgs({ header: "User-Agent: me" }, false)).toEqual([]);
  });

  it("puts them before the targets", () => {
    const args = nmapArgs({
      profile: "certs",
      targets: [target("192.0.2.7")],
      exclusions: [],
      program: { rate: 5, header: "User-Agent: me" },
    });
    expect(args.slice(args.indexOf("--"))).toEqual(["--", "192.0.2.7"]);
    expect(args).toContain("--max-rate");
    expect(args).toContain('http.useragent="me"');
  });

  it("says when a header can't be sent", () => {
    expect(programNotes("nmap", { header: "X-Bug-Bounty: me" }, true)[0]).toMatch(
      /can't send X-Bug-Bounty/,
    );
    expect(programNotes("nmap", { header: "User-Agent: me" }, false)[0]).toMatch(/reads no web/);
    expect(programNotes("builtin", { rate: 5, header: "X-A: b" })).toEqual([]);
  });
});

describe("BBOT", () => {
  it("gets the header as a setting, and the rate as fewer web probes at once", () => {
    expect(bbotProgramConfig({ rate: 5, header: "X-Bug-Bounty: @me: a, b" })).toEqual([
      "web.http_headers={X-Bug-Bounty: '@me: a, b'}",
      "modules.httpx.threads=5",
    ]);
    expect(bbotProgramConfig({ rate: 500, header: "User-Agent: me" })).toEqual([
      "web.user_agent='me'",
      "modules.httpx.threads=50",
    ]);
    expect(programNotes("bbot", { rate: 5 })[0]).toMatch(/no requests-a-second setting/);
  });

  it("adds them after the blacklist", () => {
    const args = bbotArgs({
      targets: [target("example.com")],
      preset: "subdomain-enum",
      blacklist: ["dev.example.com"],
      scanName: "t",
      program: { header: "X-A: b" },
    });
    expect(args.slice(-4)).toEqual(["-b", "dev.example.com", "-c", "web.http_headers={X-A: 'b'}"]);
  });
});

describe("pacer", () => {
  it("spaces starts to the rate", async () => {
    const pace = pacer(20); // one every 50 ms
    const start = Date.now();
    await Promise.all([pace(), pace(), pace(), pace()]);
    expect(Date.now() - start).toBeGreaterThanOrEqual(140);
  });

  it("doesn't wait with no rate", async () => {
    const start = Date.now();
    await pacer(undefined)();
    expect(Date.now() - start).toBeLessThan(20);
  });
});

describe("programFromRules", () => {
  it("reads @rate and @header, and blanks their lines for the scope rules", () => {
    const text =
      "*.example.com\n@rate 5/s\n@header X-Bug-Bounty: me # not a comment\n!dev.example.com";
    const r = programFromRules(text);
    expect(r.program).toEqual({ rate: 5, header: "X-Bug-Bounty: me # not a comment" });
    expect(r.problems).toEqual([]);
    expect(r.rest.split("\n")).toEqual(["*.example.com", "", "", "!dev.example.com"]);
  });

  it("says what's wrong with a line, by its number", () => {
    const r = programFromRules("@rate fast\n@header Host: x\n@speed 3");
    expect(r.program).toBeUndefined();
    expect(r.problems).toEqual([
      "Line 1: The rate is a whole number of requests a second, from 1 to 1000.",
      "Line 2: Host can't be set here: Lattice sets it itself.",
      "Line 3: @speed isn't a program rule. Use @rate or @header.",
    ]);
  });

  it("leaves the scope rules' own line numbers alone", () => {
    const read = readRules("@rate 2\nnot a rule here\nexample.com");
    expect(read.program).toEqual({ rate: 2 });
    expect(read.rules.map((x) => x.line)).toEqual([3]);
    expect(read.problems[0]).toMatch(/^Line 2 /);
  });
});
