import type { Fact, GraphLink, GraphNode } from "@/lib/graph/types";
import type { ParseResult } from "@/lib/graph/bbot";
import { isPrivate } from "@/lib/scan/target";

const MAX_NODES = 160;
const MAX_CHARS = 8_000_000;

/** True when the text looks like nmap XML output (-oX). */
export function looksLikeNmap(text: string): boolean {
  const head = text.slice(0, 4000);
  return head.trimStart().startsWith("<") && /<nmaprun[\s>]/.test(head);
}

/**
 * Close a run that was stopped mid-way so the hosts already reported still parse.
 * nmap writes each finished <host> as a whole element.
 */
function repair(xml: string): string {
  if (/<\/nmaprun>\s*$/.test(xml)) return xml;
  const lastHost = xml.lastIndexOf("</host>");
  const open = xml.search(/<nmaprun[\s>]/);
  if (open < 0) return xml;
  const openEnd = xml.indexOf(">", open);
  const cut = lastHost >= 0 ? lastHost + "</host>".length : openEnd + 1;
  return `${xml.slice(0, cut)}\n</nmaprun>`;
}

export function parseNmap(raw: string): ParseResult {
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) return { ok: false, error: "Paste nmap XML output (nmap -oX)." };
  if (text.length > MAX_CHARS) {
    return { ok: false, error: "That file is too large to draw. Scan a smaller range first." };
  }
  if (typeof DOMParser === "undefined")
    return { ok: false, error: "nmap XML can only be read in the browser." };

  const doc = new DOMParser().parseFromString(repair(text), "application/xml");
  if (doc.getElementsByTagName("parsererror").length) {
    return { ok: false, error: "That nmap XML is malformed. Export it again with -oX." };
  }
  const run = doc.documentElement;
  if (!run || run.nodeName !== "nmaprun") {
    return { ok: false, error: "No nmap run in that text. Use the XML output from nmap -oX." };
  }

  const nodes = new Map<string, GraphNode>();
  const links: GraphLink[] = [];
  const seenLinks = new Set<string>();
  const priority = new Map<string, number>();
  const link = (source: string, target: string, label: string) => {
    const key = `${source}|${target}|${label}`;
    if (source === target || seenLinks.has(key)) return;
    seenLinks.add(key);
    links.push({ source, target, label });
  };
  const add = (node: GraphNode, rank: number) => {
    if (!nodes.has(node.id)) {
      nodes.set(node.id, node);
      priority.set(node.id, rank);
    }
    return nodes.get(node.id)!;
  };

  let hostsUp = 0;
  let openPorts = 0;
  const hostEls = children(run, "host");
  hostEls.forEach((host, hostIndex) => {
    const state = attr(child(host, "status"), "state") || "unknown";
    if (state !== "up") return;
    const addresses = children(host, "address");
    const ip =
      attr(
        addresses.find((a) => attr(a, "addrtype") === "ipv4"),
        "addr",
      ) ||
      attr(
        addresses.find((a) => attr(a, "addrtype") === "ipv6"),
        "addr",
      );
    if (!ip) return;
    hostsUp += 1;
    const macEl = addresses.find((a) => attr(a, "addrtype") === "mac");
    const names = children(child(host, "hostnames"), "hostname")
      .map((h) => attr(h, "name"))
      .filter(Boolean);
    const osMatch = children(child(host, "os"), "osmatch")[0];
    const facts: Fact[] = [];
    const tags: string[] = ["up"];
    pushFact(facts, "Address", ip);
    pushFact(facts, "Hostname", names.join(", "));
    pushFact(facts, "MAC", attr(macEl, "addr"));
    pushFact(facts, "Vendor", attr(macEl, "vendor"));
    if (osMatch)
      pushFact(facts, "OS guess", `${attr(osMatch, "name")} (${attr(osMatch, "accuracy")}%)`);
    pushFact(facts, "Reason", attr(child(host, "status"), "reason"));
    for (const script of children(child(host, "hostscript"), "script")) {
      pushFact(facts, scriptLabel(script), clip(attr(script, "output"), 160));
    }
    const vendor = attr(macEl, "vendor");
    if (vendor) tags.push(vendor.toLowerCase());
    if (isPrivate(ip)) tags.push("private");

    const hostId = `ip:${ip.toLowerCase()}`;
    add(
      {
        id: hostId,
        label: clip(names[0] || ip, 42),
        kind: "host",
        zone: zoneOf(ip),
        role: names[0] ? ip : vendor || "Host",
        summary: `${names[0] ? `${names[0]} (${ip})` : ip} was up in this nmap run${vendor ? `, hardware by ${vendor}` : ""}.`,
        facts,
        tags,
      },
      10_000 - hostIndex,
    );

    for (const port of children(child(host, "ports"), "port")) {
      const portState = attr(child(port, "state"), "state");
      if (!portState.startsWith("open")) continue;
      openPorts += 1;
      const proto = attr(port, "protocol") || "tcp";
      const portId = attr(port, "portid");
      const service = child(port, "service");
      const svcName = attr(service, "name");
      const product = attr(service, "product");
      const version = attr(service, "version");
      const tunnel = attr(service, "tunnel");
      const pFacts: Fact[] = [];
      pushFact(pFacts, "State", portState);
      pushFact(pFacts, "Service", svcName + (tunnel ? ` over ${tunnel}` : ""));
      pushFact(pFacts, "Product", product);
      pushFact(pFacts, "Version", version);
      pushFact(pFacts, "Extra", attr(service, "extrainfo"));
      const cpes = children(service, "cpe")
        .map((c) => c.textContent?.trim() || "")
        .filter(Boolean);
      pushFact(pFacts, "CPE", cpes.join(", "));

      const portNodeId = `port:${ip.toLowerCase()}:${portId}/${proto}`;
      const portNode = add(
        {
          id: portNodeId,
          label: `${portId}/${proto}`,
          kind: "port",
          zone: zoneOf(ip),
          role: svcName || "Open port",
          summary: `${portId}/${proto} was ${portState} on ${names[0] || ip}${svcName ? `, serving ${[product || svcName, version].filter(Boolean).join(" ")}` : ""}.`,
          facts: pFacts,
          tags: [svcName, portState].filter(Boolean).map((t) => t.toLowerCase()),
        },
        8_000 - hostIndex,
      );
      link(hostId, portNodeId, "open");

      if (product) {
        const techLabel = [product, version].filter(Boolean).join(" ");
        const techId = `tech:${techLabel.toLowerCase()}`;
        add(
          {
            id: techId,
            label: clip(techLabel, 42),
            kind: "tech",
            zone: "Software",
            role: "Technology",
            summary: `${techLabel} was identified by nmap service detection.`,
            facts: [
              { k: "Product", v: product },
              ...(version ? [{ k: "Version", v: version }] : []),
            ],
            tags: [product.toLowerCase()],
          },
          5_000,
        );
        link(portNodeId, techId, "runs");
      }

      let title = "";
      for (const script of children(port, "script")) {
        const id = attr(script, "id");
        const output = attr(script, "output");
        if (id === "http-title") title = output;
        if (isFindingScript(id, output)) {
          const findingId = `finding:${ip.toLowerCase()}:${portId}/${proto}:${id}`;
          add(
            {
              id: findingId,
              label: clip(id, 42),
              kind: "finding",
              zone: zoneOf(ip),
              role: /VULNERABLE/.test(output) ? "Reported vulnerable" : "Script result",
              summary: clip(output, 280),
              facts: [
                { k: "Script", v: id },
                { k: "Port", v: `${portId}/${proto}` },
                { k: "Source", v: "nmap NSE output, not verified by Lattice" },
              ],
              tags: ["nse", id.toLowerCase()],
            },
            9_000,
          );
          link(portNodeId, findingId, "flags");
        } else {
          pushFact(portNode.facts, scriptLabel(script), clip(output, 160));
        }
      }

      if (/http/i.test(svcName)) {
        const secure = tunnel === "ssl" || svcName.includes("https") || portId === "443";
        const scheme = secure ? "https" : "http";
        const hostPart = names[0] || (ip.includes(":") ? `[${ip}]` : ip);
        const defaultPort =
          (scheme === "https" && portId === "443") || (scheme === "http" && portId === "80");
        const origin = `${scheme}://${hostPart}${defaultPort ? "" : `:${portId}`}`;
        const webId = `web:${origin.toLowerCase()}`;
        add(
          {
            id: webId,
            label: clip(title || origin, 42),
            kind: "web",
            zone: zoneOf(ip),
            role: "Web origin",
            summary: title
              ? `${origin} answered with the page title "${clip(title, 120)}".`
              : `${origin} served HTTP.`,
            facts: [
              { k: "URL", v: origin },
              ...(title ? [{ k: "Title", v: clip(title, 120) }] : []),
            ],
            tags: ["http"],
          },
          6_000,
        );
        link(portNodeId, webId, "serves");
      }
    }
  });

  if (!nodes.size) {
    const total = hostEls.length;
    return {
      ok: false,
      error: total
        ? `nmap reported ${total} hosts but none were up.`
        : "That nmap run has no hosts to draw.",
    };
  }

  // Keep the most important nodes when a large range would crowd the map.
  let truncated = 0;
  if (nodes.size > MAX_NODES) {
    const keep = new Set(
      [...nodes.keys()]
        .sort((a, b) => (priority.get(b) ?? 0) - (priority.get(a) ?? 0))
        .slice(0, MAX_NODES),
    );
    truncated = nodes.size - keep.size;
    for (const id of [...nodes.keys()]) if (!keep.has(id)) nodes.delete(id);
  }
  const keptLinks = links.filter((l) => nodes.has(l.source) && nodes.has(l.target));

  const findings = [...nodes.values()].filter((n) => n.kind === "finding").length;
  const noteParts = [
    `${hostsUp} ${hostsUp === 1 ? "host" : "hosts"} up`,
    `${openPorts} open ${openPorts === 1 ? "port" : "ports"}`,
  ];
  if (findings) noteParts.push(`${findings} script ${findings === 1 ? "finding" : "findings"}`);
  if (!/<\/nmaprun>\s*$/.test(text))
    noteParts.push("run was cut short, showing hosts finished so far");
  if (truncated) noteParts.push(`${truncated} lower-priority nodes did not fit`);

  const version = run.getAttribute("version");
  const started = run.getAttribute("startstr");
  return {
    ok: true,
    note: noteParts.join(" · "),
    graph: {
      title: "nmap map",
      kicker: [`nmap${version ? ` ${version}` : ""}`, started].filter(Boolean).join(" · "),
      nodes: [...nodes.values()],
      links: keptLinks,
    },
  };
}

function children(el: Element | null | undefined, name: string): Element[] {
  if (!el) return [];
  return Array.from(el.children).filter((c) => c.nodeName === name);
}

function child(el: Element | null | undefined, name: string): Element | undefined {
  return children(el, name)[0];
}

function attr(el: Element | null | undefined, name: string): string {
  return el?.getAttribute(name)?.trim() ?? "";
}

function pushFact(facts: Fact[], k: string, v: string | undefined) {
  if (v) facts.push({ k, v });
}

function scriptLabel(script: Element): string {
  return attr(script, "id") || "Script";
}

function isFindingScript(id: string, output: string): boolean {
  return /^vuln|vulners|-vuln-/i.test(id) || /\bVULNERABLE\b/.test(output);
}

function zoneOf(ip: string): string {
  const m = ip.match(/^(\d+)\.(\d+)\.(\d+)\.\d+$/);
  return m ? `${m[1]}.${m[2]}.${m[3]}.0/24` : "IPv6";
}

function clip(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
