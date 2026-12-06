import { describe, expect, it } from "vitest";
import { sshArgs } from "@/lib/scan/locations.server";
import type { ScanLocation } from "@/lib/scan/types";

const vm: ScanLocation = {
  id: "vbox:0000-test",
  kind: "vbox",
  name: "test-vm",
  label: "VM · test-vm",
  state: "running",
  ssh: { host: "127.0.0.1", port: 2222 },
};

describe("the VM's SSH connection", () => {
  const args = sshArgs(vm, "kali", "/no/such/key");
  const opts = args.filter((_, i) => args[i - 1] === "-o");

  it("forwards nothing and never prompts", () => {
    expect(args).toEqual(expect.arrayContaining(["-T", "-a", "-x"]));
    expect(opts).toEqual(
      expect.arrayContaining([
        "ForwardAgent=no",
        "ForwardX11=no",
        "ClearAllForwardings=yes",
        "PermitLocalCommand=no",
        "ProxyCommand=none",
        "PasswordAuthentication=no",
        "KbdInteractiveAuthentication=no",
        "BatchMode=yes",
        "StrictHostKeyChecking=accept-new",
      ]),
    );
  });

  it("ends with the login and a -- before the command", () => {
    expect(args.slice(-2)).toEqual(["kali@127.0.0.1", "--"]);
    expect(args).not.toContain("-i");
  });
});
