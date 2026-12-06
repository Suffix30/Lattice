import { describe, expect, it } from "vitest";
import { parseBbot, type ParseOk } from "@/lib/graph/bbot";
import { cleanGraph } from "@/lib/graph/clean";
import { combineGraphs } from "@/lib/graph/combine";
import { findingRows, hostRows, mapHosts, undrawnHosts } from "@/lib/graph/hosttable";
import { parseNmap } from "@/lib/graph/nmap";
import { buildReportHtml } from "@/lib/report";
import { snapshotFromGraph } from "@/lib/monitor/snapshot";
import { historyOf, planRun } from "@/lib/monitor/history";
import { dns, finding, ip, port, run } from "@/test/bbot-fixtures";

/** Documentation addresses (RFC 3849) for the nmap run: more than the three IPv4 test ranges hold. */
const v6 = (i: number) => `2001:db8::${i.toString(16)}`;

const ok = (r: ReturnType<typeof parseBbot>): ParseOk => {
  if (!r.ok) throw new Error(r.error);
  return r;
};

/** A BBOT run of `count` example names, 768 reserved addresses, ports and findings on the last ones. */
function bigBbot(count: number, extra: Record<string, unknown>[] = []): string {
  const events: Record<string, unknown>[] = [];
  for (let i = 0; i < count; i++) events.push(dns(`h${i}.example`));
  const nets = ["192.0.2", "198.51.100", "203.0.113"];
  for (const net of nets) {
    for (let i = 0; i < 256; i++) {
      events.push(ip(`${net}.${i}`));
      events.push(port(`${net}.${i}`, 443));
    }
  }
  events.push(port(`h${count - 1}.example`, 8443));
  events.push(
    finding(`h${count - 1}.example`, "Exposed admin page", { vuln: true, severity: "HIGH" }),
  );
  events.push(...extra);
  return run(events);
}

function nmapRun(hosts: number, withFinding = true): string {
  const rows: string[] = [];
  for (let i = 1; i <= hosts; i++) {
    const last = i === hosts;
    const script =
      last && withFinding
        ? `<script id="http-vuln-example" output="State: VULNERABLE&#xa;Example issue"/>`
        : "";
    rows.push(
      `<host><status state="up" reason="user-set" reason_ttl="0"/><address addr="${v6(i)}" addrtype="ipv6"/><hostnames/><ports>` +
        `<port protocol="tcp" portid="22"><state state="open" reason="syn-ack" reason_ttl="0"/><service name="ssh" product="OpenSSH" version="9.6"/></port>` +
        (last
          ? `<port protocol="tcp" portid="443"><state state="open" reason="syn-ack" reason_ttl="0"/><service name="http" product="nginx" tunnel="ssl"/>${script}</port>`
          : "") +
        `</ports></host>`,
    );
  }
  return (
    `<?xml version="1.0"?><nmaprun scanner="nmap" args="nmap -sV -oX - -- 2001:db8::/32" start="1767225600" startstr="Thu Jan  1 00:00:00 2026" version="7.95">` +
    rows.join("") +
    `<runstats><finished time="1767225660" exit="success"/></runstats></nmaprun>`
  );
}

describe("a BBOT run too big to draw keeps every host in a table", () => {
  const N = 6500;
  const res = ok(parseBbot(bigBbot(N)));
  const last = `h${N - 1}.example`;

  it("draws at most the limit and says the rest is in the table", () => {
    expect(res.cut).toBe(true);
    expect(res.graph.nodes.length).toBeLessThanOrEqual(6000);
    const undrawn = undrawnHosts(res.graph);
    expect(undrawn).toBeGreaterThan(0);
    expect(res.note).toContain(
      `${undrawn} hosts did not fit on the map; all are in the table, the report and Changes`,
    );
    expect(res.graph.hosts).toBeDefined();
  });

  it("lists every host, port and finding in the table, the snapshot and the finding rows", () => {
    const rows = hostRows(res.graph);
    expect(rows).toHaveLength(N + 768);
    const addresses = new Set(rows.map((r) => r.address));
    for (let i = 0; i < N; i++) expect(addresses.has(`h${i}.example`)).toBe(true);
    for (const net of ["192.0.2", "198.51.100", "203.0.113"]) {
      for (let i = 0; i < 256; i++) expect(addresses.has(`${net}.${i}`)).toBe(true);
    }
    const lastRow = rows.find((r) => r.address === last)!;
    expect(lastRow.ports).toEqual([8443]);
    expect(lastRow.findings.map((f) => f.severity)).toEqual(["HIGH"]);
    expect(rows.find((r) => r.address === "203.0.113.255")!.ports).toEqual([443]);

    const snap = snapshotFromGraph(res.graph, "t");
    expect(Object.keys(snap.hosts)).toHaveLength(N + 768);
    expect(snap.hosts[last].ports).toEqual([8443]);
    expect(snap.hosts[last].findings).toEqual(["HIGH|Exposed admin page"]);

    const f = findingRows(res.graph);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ host: last, severity: "HIGH" });
    expect(mapHosts(res.graph, [])).toHaveLength(N + 768);
  });

  it("is saved and compared, and a changed second run shows its changes", () => {
    const choice = historyOf(
      { ...res, format: "bbot", scan: { subject: "example", finished: true, run: "a" } },
      undefined,
      false,
      false,
    );
    expect(choice.why).toBeUndefined();
    expect(choice.history).toBeDefined();
    const first = planRun([], res.graph, choice.history!, "k", 1);
    expect(first.snap.hosts[last]).toBeDefined();
    expect(Object.keys(first.snap.hosts)).toHaveLength(N + 768);

    // The same hosts, a new port on one that did not fit on the map, one host gone.
    const second = ok(parseBbot(bigBbot(N - 1, [port("h6400.example", 2222)])));
    const plan = planRun(
      [first.snap],
      second.graph,
      { key: choice.history!.key, run: "b" },
      "k",
      2,
    );
    expect(plan.waiting).toBe(true);
    expect(plan.diff.goneHosts.map((h) => h.address)).toEqual([last]);
    const changed = plan.diff.changedHosts.find((h) => h.address === "h6400.example")!;
    expect(changed.newPorts).toEqual([2222]);
  });

  it("is in the report, which counts the hosts that are not drawn", () => {
    const html = buildReportHtml({
      title: "Big run",
      graph: res.graph,
      geo: [],
      enrichment: {},
      labels: {},
    });
    expect(html).toContain(last);
    expect(html).toContain("Exposed admin page");
    expect(html).toMatch(/\d+ hosts are in this report but did not fit on the map/);
  });

  it("still refuses a cut run that has no table", () => {
    const bare = { ...res.graph, hosts: undefined };
    expect(
      historyOf(
        { ...res, graph: bare, format: "bbot", scan: { subject: "example", finished: true } },
        undefined,
        false,
        false,
      ).why,
    ).toMatch(/Not every host/);
  });

  it("a run that fits has no table beside it", () => {
    const small = ok(parseBbot(run([dns("a.example"), ip("192.0.2.1")])));
    expect(small.graph.hosts).toBeUndefined();
    expect(undrawnHosts(small.graph)).toBe(0);
  });
});

describe("an nmap run too big to draw keeps every host in a table", () => {
  const N = 6300;
  const res = ok(parseNmap(nmapRun(N)));
  const last = v6(N);

  it("cuts the map but not the table", () => {
    expect(res.cut).toBe(true);
    expect(res.graph.nodes.length).toBeLessThanOrEqual(6000);
    expect(hostRows(res.graph)).toHaveLength(N);
    expect(res.note).toMatch(/\d+ hosts did not fit on the map; all are in the table/);
  });

  it("has every host, port and finding in the snapshot and the finding rows", () => {
    const snap = snapshotFromGraph(res.graph, "t");
    expect(Object.keys(snap.hosts)).toHaveLength(N);
    expect(snap.hosts[v6(1)].ports).toEqual([22]);
    expect(snap.hosts[last].ports).toEqual([22, 443]);
    expect(snap.hosts[last].findings).toHaveLength(1);
    const f = findingRows(res.graph);
    expect(f).toHaveLength(1);
    expect(f[0].host).toBe(last);
  });

  it("is saved by historyOf and compared by planRun", () => {
    const choice = historyOf({ ...res, format: "nmap" }, undefined, false, false);
    expect(choice.history).toBeDefined();
    const first = planRun([], res.graph, choice.history!, "k", 1);
    // Five more hosts, all past what fits on the map, and the old last one gains a finding-free 443.
    const next = ok(parseNmap(nmapRun(N + 5, false)));
    const plan = planRun([first.snap], next.graph, { key: choice.history!.key, run: "b" }, "k", 2);
    expect(plan.waiting).toBe(true);
    expect(plan.diff.counts).toMatchObject({ newHosts: 5, goneHosts: 0 });
    expect(plan.diff.newHosts.map((h) => h.address)).toContain(v6(N + 5));
  });
});

describe("layering maps keeps both host tables", () => {
  it("merges a table with a drawn map and another table", () => {
    const a = ok(parseBbot(bigBbot(6200)));
    const b = ok(parseNmap(nmapRun(6100, false)));
    const small = ok(parseBbot(run([dns("extra.example"), port("extra.example", 25)])));
    const { graph } = combineGraphs(combineGraphs(a.graph, b.graph).graph, small.graph);
    const rows = hostRows(graph);
    expect(rows).toHaveLength(6200 + 768 + 6100 + 1);
    expect(rows.find((r) => r.address === "extra.example")!.ports).toEqual([25]);
    expect(rows.find((r) => r.address === "h6199.example")!.findings).toHaveLength(1);
    expect(rows.find((r) => r.address === v6(6100))!.ports).toEqual([22, 443]);
  });

  it("a host drawn in one run and only listed in the other becomes one row", () => {
    const big = ok(parseNmap(nmapRun(6100, false)));
    const one = ok(parseNmap(nmapRun(1, false)));
    const rows = hostRows(combineGraphs(one.graph, big.graph).graph);
    expect(rows.filter((r) => r.address === v6(1))).toHaveLength(1);
    expect(rows).toHaveLength(6100);
  });
});

describe("cleaning a graph cleans its table", () => {
  it("strips control characters from the table's text", () => {
    const res = ok(parseBbot(bigBbot(6100)));
    const rows = res.graph.hosts!.map((r, i) => (i === 0 ? { ...r, label: "a\u202Eb" } : r));
    const clean = cleanGraph({ ...res.graph, hosts: rows });
    expect(clean.hosts![0].label).toBe("a b");
  });
});
