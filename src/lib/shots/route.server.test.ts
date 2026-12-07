import { describe, expect, it } from "vitest";
import { distroRoutes, hostPort, sameMachine } from "./route.server";

const WSL_LIST =
  "  NAME      STATE           VERSION\n* Ubuntu    Running         2\n  kali-linux Running        2\n  arch      Stopped         2\n";

describe("hostPort", () => {
  it("takes the default port from the scheme", () => {
    expect(hostPort("http://box.example/")).toEqual({ host: "box.example", port: 80 });
    expect(hostPort("https://box.example/")).toEqual({ host: "box.example", port: 443 });
    expect(hostPort("http://[2001:db8::1]:8080/")).toEqual({ host: "2001:db8::1", port: 8080 });
  });
});

describe("distroRoutes", () => {
  const urls = ["http://192.0.2.10/", "http://box.example:8080/", "https://198.51.100.5/"];

  it("does nothing off Windows or when turned off", async () => {
    const here = async () => false;
    expect((await distroRoutes(urls, { platform: "linux", here })).size).toBe(0);
    expect(
      (await distroRoutes(urls, { platform: "win32", env: { LATTICE_SHOTS_VIA: "off" }, here }))
        .size,
    ).toBe(0);
  });

  it("leaves pages Windows reaches alone and asks no distro", async () => {
    const calls: string[][] = [];
    const run = async (_c: string, a: string[]) => {
      calls.push(a);
      return { code: 0, out: WSL_LIST, err: "" };
    };
    const r = await distroRoutes(urls, { platform: "win32", env: {}, run, here: async () => true });
    expect(r.size).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("sends a page through the first running distro that reaches it", async () => {
    const asked: string[] = [];
    const run = async (_c: string, a: string[]) => {
      if (a[0] === "-l") return { code: 0, out: WSL_LIST, err: "" };
      const distro = a[1];
      asked.push(distro);
      // Ubuntu reaches the address; only kali knows the name.
      const out =
        distro === "Ubuntu" ? "yes 192.0.2.10:80\nno box.example:8080\n" : "yes box.example:8080\n";
      return { code: 0, out, err: "" };
    };
    const here = async (host: string) => host === "198.51.100.5";
    const r = await distroRoutes(urls, { platform: "win32", env: {}, run, here });
    expect(r.get("http://192.0.2.10/")).toBe("Ubuntu");
    expect(r.get("http://box.example:8080/")).toBe("kali-linux");
    expect(r.has("https://198.51.100.5/")).toBe(false);
    expect(asked.sort()).toEqual(["Ubuntu", "kali-linux"].sort());
  });

  it("prefers the distro whose /etc/hosts names the page", async () => {
    const run = async (_c: string, a: string[]) => {
      if (a[0] === "-l") return { code: 0, out: WSL_LIST, err: "" };
      // Both reach the address (WSL distros share one network); only kali's hosts file names it.
      const out = a[1] === "kali-linux" ? "known 192.0.2.10:80\n" : "yes 192.0.2.10:80\n";
      return { code: 0, out, err: "" };
    };
    const r = await distroRoutes(["http://192.0.2.10/"], {
      platform: "win32",
      env: {},
      run,
      here: async () => false,
    });
    expect(r.get("http://192.0.2.10/")).toBe("kali-linux");
  });
});

describe("sameMachine", () => {
  it("compares addresses here", async () => {
    expect(await sameMachine("192.0.2.10", "192.0.2.10")).toBe(true);
    expect(await sameMachine("192.0.2.10", "198.51.100.5")).toBe(false);
  });

  it("asks the distro when the pages go through one", async () => {
    const asked: string[][] = [];
    const run = async (_c: string, a: string[]) => {
      asked.push(a);
      return {
        code: 0,
        out: "192.0.2.10 192.0.2.10\nbox.example 192.0.2.10\nfar.example 198.51.100.5\n",
        err: "",
      };
    };
    expect(await sameMachine("192.0.2.10", "box.example", "kali-linux", run)).toBe(true);
    expect(await sameMachine("192.0.2.10", "far.example", "kali-linux", run)).toBe(false);
    expect(asked[0][1]).toBe("kali-linux");
  });

  it("never matches a name that doesn't resolve", async () => {
    const run = async () => ({ code: 0, out: "192.0.2.10 192.0.2.10\nbox.example\n", err: "" });
    expect(await sameMachine("192.0.2.10", "box.example", "kali-linux", run)).toBe(false);
  });
});
