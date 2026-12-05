import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseWatches } from "@/lib/monitor/config";

const started: string[] = [];
const VM = "vbox:00000000-0000-4000-8000-000000000001";
const places: Record<string, { id: string; kind: string; name: string; state: string }> = {
  local: { id: "local", kind: "local", name: "pc", state: "running" },
  "wsl:example-distro": {
    id: "wsl:example-distro",
    kind: "wsl",
    name: "example-distro",
    state: "stopped",
  },
  [VM]: { id: VM, kind: "vbox", name: "example-vm", state: "stopped" },
};

vi.mock("@/lib/scan/locations.server", () => ({
  HOST_OS: "windows",
  findLocation: async (id: string) => {
    const hit = places[id];
    if (!hit) throw new Error("That location is no longer available. Look again.");
    return hit;
  },
  startLocation: async (id: string) => {
    started.push(id);
    places[id].state = "running";
  },
  locationDetail: async () => ({ ok: true, os: "linux", tools: {}, networks: [] }),
}));

const { prepare } = await import("@/lib/monitor/scheduler.server");

const watch = (source: Record<string, unknown>) =>
  parseWatches([
    {
      source: {
        kind: "scan",
        location: "local",
        engine: "nmap",
        targets: ["127.0.0.1"],
        every: "1h",
        ...source,
      },
    },
  ]).scans[0];

beforeEach(() => {
  started.length = 0;
  places["wsl:example-distro"].state = "stopped";
  places[VM].state = "stopped";
});

describe("getting a watch's location ready", () => {
  it("starts a stopped WSL distro", async () => {
    await prepare(watch({ location: "wsl:example-distro" }), undefined);
    expect(started).toEqual(["wsl:example-distro"]);
  });

  it("starts the distro a This PC tool runs through", async () => {
    expect(await prepare(watch({}), "example-distro")).toEqual({ via: "example-distro" });
    expect(started).toEqual(["wsl:example-distro"]);
  });

  it("starts a VM only when the watch says so", async () => {
    await expect(prepare(watch({ location: VM, sshUser: "user" }), undefined)).rejects.toThrow(
      /startVm/,
    );
    expect(started).toEqual([]);
    await prepare(watch({ location: VM, sshUser: "user", startVm: true }), undefined);
    expect(started).toEqual([VM]);
  });
});
