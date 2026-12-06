/**
 * An nmap run (-oX) as the inventory's run facts: each host up as an address (and the name
 * it was asked for by, if any), and each open port. Read with the same XML reader the page
 * uses, so the server refuses exactly what the page would.
 */
import { openPorts, readNmapXml, upHosts } from "@/lib/graph/nmap";
import type { RunFacts } from "@/lib/monitor/inventory";
import { cveLine, nseFindingOf } from "@/lib/graph/nsefinding";
import { certDay, certExpiry, readCert } from "@/lib/graph/certs";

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
  const extras: RunFacts["extras"] = new Map();
  let events = 0;
  const startedAt = Number(run.getAttribute("start"));
  const scanTime = Number.isFinite(startedAt) && startedAt > 0 ? startedAt * 1000 : Date.now();
  const clip300 = (text: string) => {
    const flat = text.replace(/\s+/g, " ").trim();
    return flat.length > 300 ? `${flat.slice(0, 299)}…` : flat;
  };
  const finding = (where: string, script: El) => {
    const id = (script.getAttribute("id") ?? "").trim();
    const output = (script.getAttribute("output") ?? "").trim();
    // A certificate that had run out by the time of the scan is a finding of its own.
    const cert = readCert(script);
    if (cert) {
      if (certExpiry(cert, scanTime)?.expired) {
        extras.set(`finding:nse:${where}|ssl-cert-expired`, {
          kind: "finding",
          label: `Expired certificate on ${where}`,
          distance: 0,
          severity: "MEDIUM",
          detail: clip300(`Expired on ${certDay(cert.notAfter)}. Names: ${cert.names.join(", ")}`),
        });
      }
      return;
    }
    const found = id ? nseFindingOf(script) : null;
    if (!found) return;
    const what = [found.title, cveLine(found.cves, 5)].filter(Boolean).join(" · ");
    extras.set(`finding:nse:${where}|${id.toLowerCase()}`, {
      kind: "finding",
      label: `${id} on ${where}`,
      distance: 0,
      severity: found.severity,
      detail: clip300(what ? `${what}. ${output}` : output),
    });
  };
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
    for (const script of childrenOf(firstChild(host, "hostscript"), "script"))
      finding(addr, script);
    for (const { port, portId, proto } of openPorts(host)) {
      const n = Number(portId);
      if (!Number.isInteger(n) || n < 1 || n > 65535) continue;
      events += 1;
      const p = proto === "udp" ? "udp" : "tcp";
      ports.set(`port:${addr}:${n}/${p}`, { label: `${addr}:${n}/${p}`, distance: 0 });
      for (const script of childrenOf(port, "script")) finding(`${addr}:${n}/${p}`, script);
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
      extras,
    },
  };
}

type El = ReturnType<typeof upHosts>[number]["host"];

function firstChild(el: El | undefined, name: string): El | undefined {
  return el?.childNodes.find((c): c is El => c.nodeType === 1 && c.nodeName === name);
}

function childrenOf(el: El | undefined, name: string): El[] {
  return (el?.childNodes ?? []).filter((c): c is El => c.nodeType === 1 && c.nodeName === name);
}

function hostnameEls(host: El): El[] {
  const list = firstChild(host, "hostnames");
  return (list?.childNodes ?? []).filter(
    (c): c is El => c.nodeType === 1 && c.nodeName === "hostname",
  );
}
