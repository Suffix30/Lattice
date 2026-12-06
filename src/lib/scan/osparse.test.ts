import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  diskPaths,
  guestAddress,
  natSshRoute,
  parseMachineReadable,
  parseProbe,
  parseRunningIds,
  parseVmList,
  parseWslList,
  userHintFor,
} from "@/lib/scan/osparse";
import { parseArpA, parseProcArp } from "../../../scripts/lattice-agent.mjs";

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const text = (name: string) => readFileSync(join(dir, name), "utf8");
/** Git keeps text fixtures with LF; the tools print CRLF on Windows. */
const crlf = (s: string) => s.replace(/\r?\n/g, "\r\n");

/** `wsl -l -v` prints UTF-16LE; capture() reads it as UTF-8 and drops the NUL bytes. */
function captured(name: string): string {
  return readFileSync(join(dir, name)).toString("utf8").replace(/\0/g, "");
}

describe("wsl -l -v", () => {
  const sample = captured("wsl-list-verbose.utf16le.txt");

  it("is UTF-16LE with CRLF line ends, so the fixture really is that", () => {
    const raw = readFileSync(join(dir, "wsl-list-verbose.utf16le.txt"));
    expect(raw.includes(0)).toBe(true);
    expect(raw.toString("utf16le")).toContain("Ubuntu-Lab");
    expect(sample).toContain("\r\n");
  });

  it("lists the distros, with state, and skips docker-desktop", () => {
    expect(parseWslList(sample)).toEqual([
      {
        id: "wsl:Ubuntu-Lab",
        kind: "wsl",
        name: "Ubuntu-Lab",
        label: "WSL · Ubuntu-Lab",
        state: "running",
      },
      {
        id: "wsl:kali-lab",
        kind: "wsl",
        name: "kali-lab",
        label: "WSL · kali-lab",
        state: "stopped",
      },
      { id: "wsl:Debian", kind: "wsl", name: "Debian", label: "WSL · Debian", state: "running" },
    ]);
  });

  it("reads the default (*) row the same as the others", () => {
    expect(parseWslList(sample)[0].name).toBe("Ubuntu-Lab");
  });

  it("gives nothing for empty output, a header alone or garbage", () => {
    expect(parseWslList("")).toEqual([]);
    expect(parseWslList("  NAME   STATE   VERSION\r\n")).toEqual([]);
    expect(parseWslList("header\nnot a table\n\u0000\u0001 ??? !!!\n12 34\n")).toEqual([]);
  });

  it("skips a row without a version number", () => {
    expect(
      parseWslList("h\n  Broken   Running\n  Fine   Stopped   2\n").map((l) => l.name),
    ).toEqual(["Fine"]);
  });
});

describe("VBoxManage list", () => {
  it("lists VMs with names that have spaces and drops <inaccessible>", () => {
    expect(parseVmList(text("vbox-list-vms.txt"))).toEqual([
      { name: "Kali Lab", uuid: "5f1d2c3a-0b4e-4c6d-9a7f-1a2b3c4d5e01" },
      { name: "ubuntu-server", uuid: "7c9e6679-7425-40de-944b-e07fc1f90ae7" },
      { name: "win11 test", uuid: "a3bb189e-8bf9-3888-9912-ace4e6543002" },
    ]);
  });

  it("reads CRLF output", () => {
    expect(parseVmList(crlf(text("vbox-list-vms.txt")))).toHaveLength(3);
  });

  it("collects the running IDs", () => {
    expect([...parseRunningIds(text("vbox-list-runningvms.txt"))]).toEqual([
      "5f1d2c3a-0b4e-4c6d-9a7f-1a2b3c4d5e01",
      "7c9e6679-7425-40de-944b-e07fc1f90ae7",
    ]);
  });

  it("copes with empty output and garbage", () => {
    expect(parseVmList("")).toEqual([]);
    expect(parseVmList("VBoxManage: error: Failed to create the VirtualBox object!\n")).toEqual([]);
    expect(parseRunningIds("").size).toBe(0);
  });
});

describe("VBoxManage showvminfo --machinereadable", () => {
  const natVm = parseMachineReadable(text("vbox-showvminfo-nat-ssh.txt"));
  const hostOnlyVm = parseMachineReadable(text("vbox-showvminfo-no-forward.txt"));

  it("reads quoted and bare values", () => {
    expect(natVm.get("name")).toBe("Kali Lab");
    expect(natVm.get("memory")).toBe("4096");
    expect(natVm.get("ostype")).toBe("Debian (64-bit)");
    expect(natVm.get("Forwarding(1)")).toBe("ssh,tcp,,2222,,22");
    expect(parseMachineReadable(crlf(text("vbox-showvminfo-nat-ssh.txt"))).get("name")).toBe(
      "Kali Lab",
    );
  });

  it("finds the NAT rule that forwards to guest port 22", () => {
    expect(natSshRoute(natVm)).toEqual({ host: "127.0.0.1", port: 2222 });
  });

  it("finds no SSH route in a VM whose rules are for other ports and protocols", () => {
    expect(natSshRoute(hostOnlyVm)).toBeNull();
  });

  it("treats a 0.0.0.0 host IP as loopback, and keeps a specific one", () => {
    expect(natSshRoute(new Map([["Forwarding(0)", "ssh,tcp,0.0.0.0,2200,,22"]]))).toEqual({
      host: "127.0.0.1",
      port: 2200,
    });
    expect(
      natSshRoute(new Map([["Forwarding(0)", "ssh,tcp,192.0.2.5,2201,10.0.2.15,22"]])),
    ).toEqual({ host: "192.0.2.5", port: 2201 });
  });

  it("ignores UDP, other guest ports and rules with no host port", () => {
    expect(natSshRoute(new Map([["Forwarding(0)", "ssh,udp,,2222,,22"]]))).toBeNull();
    expect(natSshRoute(new Map([["Forwarding(0)", "web,tcp,,2222,,80"]]))).toBeNull();
    expect(natSshRoute(new Map([["Forwarding(0)", "ssh,tcp,,,,22"]]))).toBeNull();
    expect(natSshRoute(new Map([["Other", "ssh,tcp,,2222,,22"]]))).toBeNull();
  });

  it("lists disk files, with doubled backslashes made single, and not empty drives", () => {
    expect(diskPaths(natVm)).toEqual(["C:\\Lab\\VMs\\Kali Lab\\Kali Lab.vdi"]);
    expect(diskPaths(hostOnlyVm)).toEqual(["C:\\Lab\\VMs\\ubuntu-server\\ubuntu-server.vmdk"]);
    expect(
      diskPaths(
        new Map([
          ["SATA-0-1", "/vm/disk.VHDX"],
          ["SATA-0-2", "/vm/readme.txt"],
        ]),
      ),
    ).toEqual(["/vm/disk.VHDX"]);
  });

  it("gives empty results for empty output and garbage", () => {
    expect(parseMachineReadable("").size).toBe(0);
    const junk = parseMachineReadable("VBoxManage: error: Could not find a registered machine\n");
    expect(natSshRoute(junk)).toBeNull();
    expect(diskPaths(junk)).toEqual([]);
  });

  it("suggests a login name from the VM's name or type", () => {
    expect(userHintFor("Kali Lab", "Debian_64")).toBe("kali");
    expect(userHintFor("lab", "Parrot")).toBe("user");
    expect(userHintFor("ubuntu-server", "Ubuntu_64")).toBeUndefined();
    expect(userHintFor("lab", undefined)).toBeUndefined();
  });
});

describe("VBoxManage guestproperty get", () => {
  it("reads the guest's address", () => {
    expect(guestAddress(text("vbox-guestproperty-ip.txt"))).toBe("192.0.2.57");
    expect(guestAddress(crlf(text("vbox-guestproperty-ip.txt")))).toBe("192.0.2.57");
  });

  it("skips VirtualBox's own NAT range, an unset property and empty output", () => {
    expect(guestAddress(text("vbox-guestproperty-nat-ip.txt"))).toBeNull();
    expect(guestAddress(text("vbox-guestproperty-none.txt"))).toBeNull();
    expect(guestAddress("")).toBeNull();
    expect(guestAddress("Value: not-an-address")).toBeNull();
  });
});

describe("the Linux probe", () => {
  const detail = parseProbe(text("probe-output.txt"));

  it("reads tools and versions", () => {
    expect(detail.ok).toBe(true);
    if (!detail.ok) return;
    expect(detail.tools.builtin).toEqual({ available: true, version: "Node v20.11.1" });
    expect(detail.tools.nmap).toEqual({ available: true, version: "7.94SVN" });
    expect(detail.tools.bbot.available).toBe(false);
  });

  it("keeps private LAN, VPN and virtual networks in that order, and drops loopback and addresses that are not private", () => {
    if (!detail.ok) throw new Error("not ok");
    expect(detail.networks.map((n) => [n.name, n.cidr, n.kind])).toEqual([
      ["ens4", "10.77.0.0/24", "lan"],
      ["tun0", "198.51.100.0/24", "vpn"],
      ["docker0", "172.17.0.0/24", "virtual"],
    ]);
  });

  it("says Node is missing or too old, and that nothing else is there, on empty output", () => {
    const none = parseProbe("");
    if (!none.ok) throw new Error("not ok");
    expect(none.networks).toEqual([]);
    expect(none.tools.builtin.available).toBe(false);
    expect(none.tools.nmap.available).toBe(false);
    const old = parseProbe("node=/usr/bin/node\nnodever=v16.20.0\n");
    if (!old.ok) throw new Error("not ok");
    expect(old.tools.builtin.available).toBe(false);
    expect(old.tools.builtin).toMatchObject({ missing: expect.stringContaining("too old") });
  });

  it("ignores lines it does not know", () => {
    const d = parseProbe("garbage\n=\nif=\nif=eth0\n\u0000\n");
    if (!d.ok) throw new Error("not ok");
    expect(d.networks).toEqual([]);
  });
});

describe("the agent's ARP readers", () => {
  it("reads /proc/net/arp, skipping unresolved, broadcast and .255 rows", () => {
    expect(parseProcArp(text("proc-net-arp.txt"))).toEqual([
      ["192.0.2.1", "52:54:00:aa:bb:01"],
      ["192.0.2.20", "52:54:00:aa:bb:14"],
      ["198.51.100.9", "52:54:00:cc:dd:09"],
    ]);
  });

  it("reads Windows arp -a, skipping multicast and broadcast", () => {
    const want = [
      ["192.0.2.1", "52:54:00:aa:bb:01"],
      ["192.0.2.20", "52:54:00:aa:bb:14"],
      ["198.51.100.1", "52:54:00:cc:dd:01"],
    ];
    expect(parseArpA(text("arp-a-windows.txt"))).toEqual(want);
    expect(parseArpA(crlf(text("arp-a-windows.txt")))).toEqual(want);
  });

  it("reads macOS arp -a, restoring dropped leading zeros and skipping incomplete rows", () => {
    expect(parseArpA(text("arp-a-macos.txt"))).toEqual([
      ["192.0.2.1", "52:54:00:aa:bb:01"],
      ["192.0.2.20", "52:54:00:aa:bb:14"],
      ["198.51.100.1", "52:54:00:cc:dd:01"],
    ]);
  });

  it("gives nothing for empty output or garbage", () => {
    expect(parseProcArp("")).toEqual([]);
    expect(parseProcArp("IP address HW type\n")).toEqual([]);
    expect(parseProcArp("header\nnot an arp row\n192.0.2.1\n")).toEqual([]);
    expect(parseArpA("")).toEqual([]);
    expect(parseArpA("arp: command not found\n? (999.1) at zz:zz on en0\n")).toEqual([]);
  });
});
