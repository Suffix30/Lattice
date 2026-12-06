import { describe, expect, it } from "vitest";
import { FOLLOWABLE, isNetworkPath } from "@/lib/scan/pathrules";

describe("isNetworkPath", () => {
  it("catches every Windows UNC form", () => {
    for (const p of [
      "\\\\server\\share\\scan.json",
      "\\\\198.51.100.7\\share\\scan.json",
      "//server/share/scan.json",
      "\\/server\\share\\scan.json",
      "/\\server/share/scan.json",
      "\\\\?\\UNC\\server\\share\\scan.json",
      "\\\\.\\UNC\\server\\share\\scan.json",
      "//?/UNC/server/share/scan.json",
      "\\\\?\\unc\\server\\share\\scan.json",
      "\\??\\UNC\\server\\share\\scan.json",
      "\\\\?\\GLOBALROOT\\Device\\Mup\\server\\share\\scan.json",
      "  \\\\server\\share\\scan.json",
    ]) {
      expect(isNetworkPath(p, "win32"), p).toBe(true);
    }
  });

  it("leaves local paths alone", () => {
    for (const p of [
      "C:\\Users\\me\\.bbot\\scans\\x\\output.json",
      "C:/Users/me/output.json",
      "\\\\?\\C:\\Users\\me\\output.json",
      "\\\\.\\C:\\Users\\me\\output.json",
      "relative\\output.json",
      "\\output.json",
      "/home/me/.bbot/scans/x/output.json",
      "~/scans/x/output.json",
      "~\\scans\\x\\output.json",
      "",
    ]) {
      expect(isNetworkPath(p, "win32"), p).toBe(false);
    }
  });

  it("allows Windows' door into a WSL distro, which is on this PC", () => {
    expect(isNetworkPath("\\\\wsl.localhost\\Ubuntu\\home\\me\\output.json", "win32")).toBe(false);
    expect(isNetworkPath("\\\\wsl$\\Ubuntu\\home\\me\\output.json", "win32")).toBe(false);
    expect(isNetworkPath("//wsl.localhost/Ubuntu/home/me/output.json", "win32")).toBe(false);
    // …but not a server that only starts with the same letters.
    expect(isNetworkPath("\\\\wsl.localhost.example\\share\\output.json", "win32")).toBe(true);
  });

  it("reads //x as an ordinary path off Windows, and the backslash forms as network everywhere", () => {
    expect(isNetworkPath("//tmp/output.json", "linux")).toBe(false);
    expect(isNetworkPath("//tmp/output.json", "win32")).toBe(true);
    expect(isNetworkPath("\\\\server\\share\\output.json", "linux")).toBe(true);
  });
});

describe("FOLLOWABLE", () => {
  it("is event files only", () => {
    for (const p of ["a/output.json", "a/x.JSONL", "x.ndjson"])
      expect(FOLLOWABLE.test(p)).toBe(true);
    for (const p of ["a/id_rsa", "a/notes.txt", "a/output.json.bak", "a/json"]) {
      expect(FOLLOWABLE.test(p)).toBe(false);
    }
  });
});
