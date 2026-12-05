import { describe, expect, it } from "vitest";
import {
  applyRun,
  emptyInventory,
  isDomainWatch,
  isFinished,
  readRun,
  RunReader,
  tally,
  type Change,
  type Inventory,
} from "@/lib/monitor/inventory";
import { dns, ip, port, run } from "@/test/bbot-fixtures";

const names = (...list: string[]) => list.map((n) => dns(n));
const rec = (inv: Inventory, key: string) => inv.records[key];

/** Fold a list of runs in order and return what each one raised. */
function replay(runs: string[], inv = emptyInventory()): { inv: Inventory; raised: Change[][] } {
  const raised = runs.map((r, i) => applyRun(inv, readRun(r), { at: (i + 1) * 1000 }).changes);
  return { inv, raised };
}

describe("reading a run", () => {
  it("takes hosts, ports and the closing status from the events", () => {
    const facts = readRun(
      run([dns("www.example.com", { resolved: ["192.0.2.1"] }), port("www.example.com", 443)], {
        id: "SCAN:abc",
      }),
    );
    expect(isFinished(facts.scan)).toBe(true);
    expect(facts.scan).toMatchObject({ id: "SCAN:abc", seeds: ["example.com"] });
    expect(facts.hosts.get("dns:www.example.com")?.ips).toEqual(["192.0.2.1"]);
    expect(facts.ports.has("port:www.example.com:443/tcp")).toBe(true);
  });

  it("does not call a run finished until its closing event says so", () => {
    expect(isFinished(readRun(run(names("a.example.com"), { status: null })).scan)).toBe(false);
    expect(isFinished(readRun(run(names("a.example.com"), { status: "ABORTED" })).scan)).toBe(
      false,
    );
  });

  it("adds a host for an address that only appears as the host of open ports", () => {
    const facts = readRun(run([port("192.0.2.9", 22)]));
    expect(facts.hosts.has("ip:192.0.2.9")).toBe(true);
  });

  it("reads the same whether fed whole or a few bytes at a time", () => {
    const body = run([...names("a.example.com", "b.example.com"), port("a.example.com", 80)]);
    const whole = readRun(body);
    const reader = new RunReader();
    for (let i = 0; i < body.length; i += 7) reader.push(body.slice(i, i + 7));
    const pieces = reader.finish();
    expect([...pieces.hosts.keys()]).toEqual([...whole.hosts.keys()]);
    expect([...pieces.ports.keys()]).toEqual([...whole.ports.keys()]);
  });
});

describe("alert rules", () => {
  it("raises new only for a name never seen before", () => {
    const { raised, inv } = replay([
      run(names("a.example.com", "b.example.com")),
      run(names("a.example.com", "b.example.com", "c.example.com")),
    ]);
    expect(raised[1]).toEqual([
      { type: "new", kind: "host", key: "dns:c.example.com", label: "c.example.com" },
    ]);
    expect(rec(inv, "dns:c.example.com")).toMatchObject({ first: 2000, last: 2000, misses: 0 });
  });

  it("raises nothing for a name that vanishes for one run and returns", () => {
    const { raised, inv } = replay([
      run(names("a.example.com", "flicker.example.com")),
      run(names("a.example.com")),
      run(names("a.example.com", "flicker.example.com")),
    ]);
    expect(raised[1]).toEqual([]);
    expect(raised[2]).toEqual([]);
    expect(rec(inv, "dns:flicker.example.com")).toMatchObject({ misses: 0, gone: false });
  });

  it("declares a name gone after two complete runs without it", () => {
    const { raised } = replay([
      run(names("a.example.com", "old.example.com")),
      run(names("a.example.com")),
      run(names("a.example.com")),
      run(names("a.example.com")),
    ]);
    expect(raised[1]).toEqual([]);
    expect(raised[2].map((c) => [c.type, c.key])).toEqual([["gone", "dns:old.example.com"]]);
    expect(raised[3]).toEqual([]);
  });

  it("labels a name that returns after being gone as back, not new", () => {
    const { raised } = replay([
      run(names("a.example.com", "old.example.com")),
      run(names("a.example.com")),
      run(names("a.example.com")),
      run(names("a.example.com", "old.example.com")),
      run(names("a.example.com", "old.example.com")),
    ]);
    expect(raised[3].map((c) => c.type)).toEqual(["back"]);
    expect(raised[4]).toEqual([]);
  });

  it("raises new for a port on a host that was already known", () => {
    const { raised } = replay([
      run([dns("a.example.com"), port("a.example.com", 80)]),
      run([dns("a.example.com"), port("a.example.com", 80), port("a.example.com", 8443)]),
    ]);
    expect(raised[1]).toEqual([
      {
        type: "new",
        kind: "port",
        key: "port:a.example.com:8443/tcp",
        label: "a.example.com:8443/tcp",
      },
    ]);
  });

  it("alerts only on in-scope keys, and a neighbour that joins the scope is new", () => {
    const { raised } = replay([
      run([dns("a.example.com"), dns("cdn.example.net", { distance: 1 })]),
      run([
        dns("a.example.com"),
        dns("cdn.example.net", { distance: 1 }),
        dns("z.example.net", { distance: 1 }),
      ]),
      run([dns("a.example.com"), dns("cdn.example.net", { distance: 0 })]),
    ]);
    expect(raised[0].map((c) => c.key)).toEqual(["dns:a.example.com"]);
    expect(raised[1]).toEqual([]);
    expect(raised[2].map((c) => c.key)).toEqual(["dns:cdn.example.net"]);
  });

  it("leaves out events two hops from the target", () => {
    const facts = readRun(run([dns("far.example.net", { distance: 2 })]));
    expect(facts.hosts.size).toBe(0);
  });

  it("in a domain watch, alerts on names and not on the addresses they resolve to", () => {
    const first = run([dns("a.example.com", { resolved: ["192.0.2.1"] }), ip("192.0.2.1")]);
    const second = run([
      dns("a.example.com", { resolved: ["192.0.2.55"] }),
      ip("192.0.2.55"),
      dns("b.example.com", { resolved: ["192.0.2.56"] }),
      ip("192.0.2.56"),
    ]);
    const { raised, inv } = replay([first, second]);
    expect(raised[1].map((c) => c.key)).toEqual(["dns:b.example.com"]);
    expect(rec(inv, "ip:192.0.2.55")).toBeDefined();
    expect(rec(inv, "dns:a.example.com")?.ips).toEqual(["192.0.2.55"]);
  });

  it("in an address watch, alerts on new addresses", () => {
    const base = { seeds: ["192.0.2.0/24"] };
    const { raised } = replay([
      run([ip("192.0.2.1")], base),
      run([ip("192.0.2.1"), ip("192.0.2.2")], base),
    ]);
    expect(raised[1].map((c) => c.key)).toEqual(["ip:192.0.2.2"]);
  });

  it("records a quiet run without alerts, so a baseline or a backfill is silent", () => {
    const inv = emptyInventory();
    const first = applyRun(inv, readRun(run(names("a.example.com"))), { at: 1, quiet: true });
    expect(first.changes).toEqual([]);
    const next = applyRun(inv, readRun(run(names("a.example.com", "b.example.com"))), { at: 2 });
    expect(next.changes.map((c) => c.key)).toEqual(["dns:b.example.com"]);
  });

  it("counts in-scope hosts and ports in the run", () => {
    const inv = emptyInventory();
    const done = applyRun(
      inv,
      readRun(
        run([
          dns("a.example.com"),
          dns("n.example.net", { distance: 1 }),
          port("a.example.com", 80),
        ]),
      ),
      { at: 1 },
    );
    expect(done).toMatchObject({ hosts: 1, ports: 1 });
  });
});

describe("tally", () => {
  it("counts changes by kind", () => {
    const c = (type: Change["type"], kind: Change["kind"]): Change => ({
      type,
      kind,
      key: "k",
      label: "l",
    });
    expect(
      tally([c("new", "host"), c("new", "host"), c("gone", "port"), c("back", "host")]),
    ).toEqual({
      newHosts: 2,
      newPorts: 0,
      backHosts: 1,
      backPorts: 0,
      goneHosts: 0,
      gonePorts: 1,
    });
  });
});

describe("isDomainWatch", () => {
  it("tells domains from addresses, ranges and ASNs", () => {
    expect(isDomainWatch(["example.com"])).toBe(true);
    expect(isDomainWatch(["https://app.example.com/login"])).toBe(true);
    expect(isDomainWatch(["192.0.2.0/24"])).toBe(false);
    expect(isDomainWatch(["example.com", "192.0.2.1"])).toBe(false);
    expect(isDomainWatch(["AS64500"])).toBe(false);
    expect(isDomainWatch([])).toBe(false);
  });
});

describe("a very large run", () => {
  it("compares all 60,000 events, with no cut-off", () => {
    const big = (n: number, extra: string[] = []) => {
      const events = Array.from({ length: n }, (_, i) => dns(`h${i}.example.com`));
      return run([...events, ...extra.map((e) => dns(e))]);
    };
    const inv = emptyInventory();
    const base = readRun(big(59_998));
    expect(base.events).toBe(59_998 + 2);
    applyRun(inv, base, { at: 1, quiet: true });
    expect(Object.keys(inv.records)).toHaveLength(59_998);
    const next = readRun(big(59_998, ["fresh.example.com", "other-new.example.com"]));
    expect(next.events).toBe(60_000 + 2);
    const out = applyRun(inv, next, { at: 2 });
    expect(out.changes.map((c) => c.key).sort()).toEqual([
      "dns:fresh.example.com",
      "dns:other-new.example.com",
    ]);
    expect(Object.keys(inv.records)).toHaveLength(60_000);
  });
});
