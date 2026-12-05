/**
 * An nmap run (-oX) as the inventory's run facts: each host up as an address (and the name
 * it was asked for by, if any), and each open port. Read with the same XML reader the page
 * uses, so the server refuses exactly what the page would.
 */
import { openPorts, readNmapXml, upHosts } from "@/lib/graph/nmap";
import type { RunFacts } from "@/lib/monitor/inventory";

export type NmapFacts =
  | {
      ok: true;
      facts: RunFacts;
      /** nmap ran to the end and said so. Only a complete run can declare anything gone. */
      complete: boolean;
      /** Why the run is not complete, when it is not. */
      reason?: string;
    }
  | { ok: false; error: string };

export function nmapFacts(xml: string, seeds: string[]): NmapFacts {
  const read = readNmapXml(xml);
  if (!read.ok) return read;
  const { run } = read;
  const hosts: RunFacts["hosts"] = new Map();
  const ports: RunFacts["ports"] = new Map();
  let events = 0;
  for (const { host, ip, names } of upHosts(run)) {
    events += 1;
    const addr = ip.toLowerCase();
    hosts.set(`ip:${addr}`, { kind: "ip", label: addr, distance: 0, ips: [] });
    // The name nmap was asked to scan, not names it looked up for the address.
    for (const h of hostnameEls(host)) {
      const name = (h.getAttribute("name") ?? "").trim().toLowerCase();
      if (!name || h.getAttribute("type") !== "user" || !names.includes(name)) continue;
      const prev = hosts.get(`dns:${name}`);
      if (prev) {
        if (!prev.ips.includes(addr)) prev.ips.push(addr);
      } else hosts.set(`dns:${name}`, { kind: "dns", label: name, distance: 0, ips: [addr] });
    }
    for (const { portId, proto } of openPorts(host)) {
      const n = Number(portId);
      if (!Number.isInteger(n) || n < 1 || n > 65535) continue;
      events += 1;
      const p = proto === "udp" ? "udp" : "tcp";
      ports.set(`port:${addr}:${n}/${p}`, { label: `${addr}:${n}/${p}`, distance: 0 });
    }
  }
  const finished = firstChild(firstChild(run, "runstats"), "finished");
  const time = Number(finished?.getAttribute("time") ?? run.getAttribute("start") ?? NaN);
  const complete = read.closed && !read.failed && finished?.getAttribute("exit") === "success";
  return {
    ok: true,
    complete,
    reason: complete
      ? undefined
      : read.failed
        ? `nmap stopped with an error${read.errormsg ? `: ${read.errormsg}` : "."}`
        : "nmap did not report the scan as finished.",
    facts: {
      scan: {
        seeds,
        status: complete ? "FINISHED" : "ABORTED",
        at: Number.isFinite(time) && time > 0 ? time * 1000 : undefined,
      },
      events,
      hosts,
      ports,
    },
  };
}

type El = ReturnType<typeof upHosts>[number]["host"];

function firstChild(el: El | undefined, name: string): El | undefined {
  return el?.childNodes.find((c): c is El => c.nodeType === 1 && c.nodeName === name);
}

function hostnameEls(host: El): El[] {
  const list = firstChild(host, "hostnames");
  return (list?.childNodes ?? []).filter(
    (c): c is El => c.nodeType === 1 && c.nodeName === "hostname",
  );
}
