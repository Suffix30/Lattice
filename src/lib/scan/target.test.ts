import { afterEach, describe, expect, it, vi } from "vitest";
import { enrichIp } from "@/lib/enrich";
import { geolocateOnline } from "@/lib/geo/online";
import { isPublicIp } from "@/lib/scan/target";

describe("which addresses an online lookup may see", () => {
  it("refuses private, reserved and documentation addresses", () => {
    for (const ip of [
      "10.0.0.5",
      "172.16.1.1",
      "192.168.1.10",
      "127.0.0.1",
      "169.254.3.4",
      "100.64.0.1",
      "0.0.0.0",
      "192.0.2.10",
      "198.51.100.7",
      "203.0.113.9",
      "198.18.0.1",
      "224.0.0.251",
      "255.255.255.255",
      "::1",
      "fe80::1",
      "fd00::1",
      "2001:db8::1",
      "ff02::1",
      "::ffff:192.168.1.1",
      "not-an-ip",
    ]) {
      expect(isPublicIp(ip), ip).toBe(false);
    }
  });

  it("allows public addresses", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) {
      expect(isPublicIp(ip), ip).toBe(true);
    }
  });
});

describe("the online lookups", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("never send a private address out", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await enrichIp("192.168.1.10")).toBeNull();
    expect(await geolocateOnline("10.0.0.5")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
