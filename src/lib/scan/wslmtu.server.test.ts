import { describe, expect, it } from "vitest";
import { keepVpnMtu, MTU_SCRIPT, parseLowered } from "@/lib/scan/wslmtu.server";

const LIST =
  "  NAME            STATE           VERSION\n* Ubuntu          Stopped         2\n  kali-linux      Running         2\n";

describe("lowering a VPN's packet size in WSL", () => {
  it("does nothing off Windows, or when turned off", async () => {
    const calls: string[][] = [];
    const run = (async (_c: string, a: string[]) => {
      calls.push(a);
      return { code: 0, out: LIST, err: "" };
    }) as Parameters<typeof keepVpnMtu>[2];
    expect(await keepVpnMtu("linux", {}, run)).toEqual([]);
    expect(await keepVpnMtu("win32", { LATTICE_WSL_MTU: "off" }, run)).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("runs as root through a running distro and reports what it lowered", async () => {
    const calls: string[][] = [];
    const run = (async (_c: string, a: string[]) => {
      calls.push(a);
      return { code: 0, out: a[0] === "-l" ? LIST : "lowered tun0 1500 1230\n", err: "" };
    }) as Parameters<typeof keepVpnMtu>[2];
    expect(await keepVpnMtu("win32", {}, run)).toEqual([{ device: "tun0", from: 1500, to: 1230 }]);
    expect(calls[1]).toEqual(["-d", "kali-linux", "-u", "root", "--exec", "sh", "-c", MTU_SCRIPT]);
  });

  it("reads only the script's own lines", () => {
    expect(parseLowered("noise\nlowered tap1 1500 1180\nlowered x\n")).toEqual([
      { device: "tap1", from: 1500, to: 1180 },
    ]);
  });
});
