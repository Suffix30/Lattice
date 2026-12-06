import { describe, expect, it } from "vitest";
import { DEFAULT_PORT, listenAddress, listenPort } from "../../../scripts/listen.mjs";

describe("where Lattice listens", () => {
  it("is the loopback address, and not Burp's port", () => {
    expect(listenAddress({})).toEqual({ host: "127.0.0.1", network: false });
    expect(DEFAULT_PORT).not.toBe(8080);
    expect(listenPort({})).toBe(DEFAULT_PORT);
  });

  it("ignores a HOST that would open it to the network, and says so", () => {
    for (const host of ["0.0.0.0", "::", "192.0.2.5", "lattice.example"]) {
      const a = listenAddress({ HOST: host });
      expect(a.host).toBe("127.0.0.1");
      expect(a.network).toBe(false);
      expect(a.note).toMatch(/LATTICE_ALLOW_NETWORK=1/);
    }
  });

  it("keeps a loopback HOST", () => {
    expect(listenAddress({ HOST: "::1" })).toEqual({ host: "::1", network: false });
    expect(listenAddress({ HOST: "localhost" }).host).toBe("localhost");
  });

  it("listens on the network only when told to, with a warning", () => {
    const open = listenAddress({ LATTICE_ALLOW_NETWORK: "1" });
    expect(open).toMatchObject({ host: "0.0.0.0", network: true });
    expect(open.note).toMatch(/launch key/);
    expect(listenAddress({ LATTICE_ALLOW_NETWORK: "1", HOST: "192.0.2.5" }).host).toBe("192.0.2.5");
  });

  it("is not opened by anything but 1", () => {
    for (const v of ["true", "yes", "0", ""]) {
      expect(listenAddress({ LATTICE_ALLOW_NETWORK: v, HOST: "0.0.0.0" }).network).toBe(false);
    }
  });

  it("takes PORT only when it is a port number", () => {
    expect(listenPort({ PORT: "9001" })).toBe(9001);
    for (const v of ["0", "70000", "80.5", "abc", "-1"]) {
      expect(() => listenPort({ PORT: v })).toThrow(/PORT must be/);
    }
  });
});
