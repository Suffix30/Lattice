import { describe, expect, it } from "vitest";
import { keepWslLink, LINK_SCRIPT, WSL_LINK } from "@/lib/scan/wsllink.server";

const LIST =
  "  NAME            STATE           VERSION\n* Ubuntu          Running         2\n  kali-linux      Stopped         2\n";

function fake(answers: Record<string, string>) {
  const calls: string[][] = [];
  const run = async (_cmd: string, args: string[]) => {
    calls.push(args);
    return { code: 0, out: args[0] === "-l" ? LIST : (answers.link ?? ""), err: "" };
  };
  return { calls, run: run as Parameters<typeof keepWslLink>[2] };
}

describe("keeping WSL's link to Windows programs", () => {
  it("does nothing off Windows, or when turned off", async () => {
    const f = fake({});
    expect(await keepWslLink("linux", {}, f.run)).toBe("skipped");
    expect(await keepWslLink("win32", { LATTICE_WSL_LINK: "off" }, f.run)).toBe("skipped");
    expect(f.calls).toEqual([]);
  });

  it("checks through a running distro as root, and says when it put the link back", async () => {
    const f = fake({ link: "restored\n" });
    expect(await keepWslLink("win32", {}, f.run)).toBe("restored");
    expect(f.calls[1]).toEqual(["-d", "Ubuntu", "-u", "root", "--", "sh", "-c", LINK_SCRIPT]);
    expect(LINK_SCRIPT).toContain(WSL_LINK);
    expect(await keepWslLink("win32", {}, fake({ link: "ok" }).run)).toBe("ok");
  });

  it("starts no distro: with none running it only lists them", async () => {
    const calls: string[][] = [];
    const run = (async (_c: string, args: string[]) => {
      calls.push(args);
      return { code: 0, out: LIST.replace("Running", "Stopped"), err: "" };
    }) as Parameters<typeof keepWslLink>[2];
    expect(await keepWslLink("win32", {}, run)).toBe("skipped");
    expect(calls).toEqual([["-l", "-v"]]);
  });
});
