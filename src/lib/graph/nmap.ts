import type { Fact, GraphData, GraphLink, GraphNode } from "@/lib/graph/types";
import { isPortNumber, type ParseResult } from "@/lib/graph/bbot";
import { hostRows, undrawnHosts } from "@/lib/graph/hosttable";
import { isPrivate } from "@/lib/scan/target";
import { parseXml, XmlElement, type XmlDocument } from "@/lib/graph/xml";
import { cveLine, nseFindingOf, type NseFinding } from "@/lib/graph/nsefinding";
import { certDay, certExpiry, readCert } from "@/lib/graph/certs";
import { LOOKS } from "@/lib/graph/lookalike";

/**
 * Most nodes drawn, the same as for BBOT. Past this, the open ports that don't fit are
 * listed on their hosts instead of drawn, and whatever hung off them hangs off the host.
 */
const MAX_NODES = 6000;
/** What is kept first when a run is too big to draw whole. */
const TIER = { host: 5, finding: 4, port: 3, tech: 2, web: 1 } as const;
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

/** An nmap run read from its XML, or why it could not be read. The same in browser and server. */
export type NmapRun =
  | {
      ok: true;
      run: XmlElement;
      /** The XML ends with </nmaprun>: nmap was not cut off. */
      closed: boolean;
      /** nmap itself ended the run on an error (`exit="error"`). */
      failed: boolean;
      /** nmap's error message, when it gave one. */
      errormsg?: string;
    }
  | { ok: false; error: string };

/**
 * Read nmap XML (-oX). A run cut off mid-way is closed after its last whole host, so the
 * hosts already reported still count; anything else that is not well formed is refused.
 */
export function readNmapXml(raw: string): NmapRun {
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) return { ok: false, error: "Paste nmap XML output (nmap -oX)." };
  if (text.length > MAX_CHARS) {
    return { ok: false, error: "That file is too large to draw. Scan a smaller range first." };
  }
  let doc: XmlDocument;
  try {
    doc = parseXml(repair(text));
  } catch (e) {
    const where = e instanceof Error ? ` (${e.message})` : "";
    return { ok: false, error: `That nmap XML is malformed${where}. Export it again with -oX.` };
  }
  const run = doc.documentElement;
  if (run.nodeName !== "nmaprun") {
    return { ok: false, error: "No nmap run in that text. Use the XML output from nmap -oX." };
  }
  const finished = child(child(run, "runstats"), "finished");
  const failed = attr(finished, "exit") === "error";
  return {
    ok: true,
    run,
    closed: /<\/nmaprun>\s*$/.test(text),
    failed,
    errormsg: attr(finished, "errormsg") || undefined,
  };
}

/** The hosts nmap reported up, each with its address (IPv4 first) and names. */
export function upHosts(run: XmlElement): { host: XmlElement; ip: string; names: string[] }[] {
  const out: { host: XmlElement; ip: string; names: string[] }[] = [];
  for (const host of children(run, "host")) {
    // masscan writes hosts it saw answer and no <status>; nmap always says up or down.
    const status = child(host, "status");
    if ((status ? attr(status, "state") || "unknown" : "up") !== "up") continue;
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
    if (!ip) continue;
    const names = children(child(host, "hostnames"), "hostname")
      .map((h) => attr(h, "name"))
      .filter(Boolean);
    out.push({ host, ip, names });
  }
  return out;
}

/** A host's open ports: number, protocol and state. */
export function openPorts(
  host: XmlElement,
): { port: XmlElement; portId: string; proto: string; state: string }[] {
  const out: { port: XmlElement; portId: string; proto: string; state: string }[] = [];
  for (const port of children(child(host, "ports"), "port")) {
    const state = attr(child(port, "state"), "state");
    if (!state.startsWith("open")) continue;
    out.push({ port, portId: attr(port, "portid"), proto: attr(port, "protocol") || "tcp", state });
  }
  return out;
}

export function parseNmap(raw: string): ParseResult {
  const read = readNmapXml(raw);
  if (!read.ok) return read;
  const { run } = read;

  const nodes = new Map<string, GraphNode>();
  const links: GraphLink[] = [];
  const seenLinks = new Set<string>();
  const tier = new Map<string, number>();
  /** Which host each port node belongs to. */
  const portHost = new Map<string, string>();
  const link = (source: string, target: string, label: string) => {
    const key = `${source}|${target}|${label}`;
    if (source === target || seenLinks.has(key)) return;
    seenLinks.add(key);
    links.push({ source, target, label });
  };
  const add = (node: GraphNode, rank: number) => {
    if (!nodes.has(node.id)) {
      nodes.set(node.id, node);
      tier.set(node.id, rank);
    }
    return nodes.get(node.id)!;
  };

  const upAddresses = new Set<string>();
  const openPortIds = new Set<string>();
  // masscan reports a page title as a service of its own, in a separate <host> element.
  const bannerTitles = new Map<string, string>();
  for (const { host, ip } of upHosts(run)) {
    for (const { port, portId, proto } of openPorts(host)) {
      const service = child(port, "service");
      if (attr(service, "name") === "title" && attr(service, "banner")) {
        bannerTitles.set(`${ip.toLowerCase()}:${portId}/${proto}`, attr(service, "banner"));
      }
    }
  }
  // When the scan ran, to say whether a certificate had run out by then.
  const startedAt = Number(run.getAttribute("start"));
  const scanTime = Number.isFinite(startedAt) && startedAt > 0 ? startedAt * 1000 : Date.now();
  const scanner = run.getAttribute("scanner") === "masscan" ? "masscan" : "nmap";
  const hostEls = children(run, "host");
  upHosts(run).forEach(({ host, ip, names }) => {
    upAddresses.add(ip.toLowerCase());
    const macEl = children(host, "address").find((a) => attr(a, "addrtype") === "mac");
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
    const hostFindings: { id: string; output: string; found: NseFinding }[] = [];
    for (const script of children(child(host, "hostscript"), "script")) {
      const id = attr(script, "id");
      const output = attr(script, "output");
      const found = nseFindingOf(script);
      if (found) hostFindings.push({ id, output, found });
      else pushFact(facts, scriptLabel(script), clip(output, 160));
    }
    // A finding says which host it is on and how serious it is, for the report.
    const findingNode = (
      nodeId: string,
      id: string,
      output: string,
      found: NseFinding,
      where?: string,
      label = id,
    ): GraphNode => ({
      id: nodeId,
      label: clip(label, 42),
      kind: "finding",
      zone: zoneOf(ip),
      role: found.role,
      summary: clip(found.title ? `${found.title}. ${output}` : output, 280),
      facts: [
        { k: "Host", v: names[0] ? `${names[0]} (${ip})` : ip },
        { k: "Severity", v: found.severity },
        { k: "Script", v: id },
        ...(where ? [{ k: "Port", v: where }] : []),
        ...(found.cves?.length ? [{ k: "CVEs", v: cveLine(found.cves) }] : []),
        ...(found.score !== undefined ? [{ k: "Highest score", v: String(found.score) }] : []),
        ...(found.exploit ? [{ k: "Public exploit", v: "listed by the script" }] : []),
        { k: "Source", v: "nmap NSE output, not verified by Lattice" },
      ],
      tags: ["nse", id.toLowerCase(), found.severity.toLowerCase()],
    });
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
      TIER.host,
    );
    for (const { id, output, found } of hostFindings) {
      const findingId = `finding:${ip.toLowerCase()}:host:${id}`;
      add(findingNode(findingId, id, output, found), TIER.finding);
      link(hostId, findingId, "flags");
    }

    for (const { port, portId, proto, state: portState } of openPorts(host)) {
      openPortIds.add(`${ip.toLowerCase()}:${portId}/${proto}`);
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
      // masscan's banner grab, when it was asked for one.
      const banner = attr(service, "banner");
      if (banner && svcName !== "title") pushFact(pFacts, "Banner", clip(banner, 120));

      const portNodeId = `port:${ip.toLowerCase()}:${portId}/${proto}`;
      const techLabel = [product, version].filter(Boolean).join(" ");
      const portNumber = Number(portId);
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
          // What runs here, the same text as its software node, which may not fit the map.
          ...(product && isPortNumber(portNumber)
            ? { services: { [portNumber]: clip(techLabel, 42) } }
            : {}),
        },
        TIER.port,
      );
      portHost.set(portNodeId, hostId);
      link(hostId, portNodeId, "open");

      if (product) {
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
          TIER.tech,
        );
        link(portNodeId, techId, "runs");
      }

      let title = bannerTitles.get(`${ip.toLowerCase()}:${portId}/${proto}`) ?? "";
      for (const script of children(port, "script")) {
        const id = attr(script, "id");
        const output = attr(script, "output");
        if (id === "http-title") title = output;
        const cert = readCert(script);
        if (cert) {
          const expiry = certExpiry(cert, scanTime);
          pushFact(
            portNode.facts,
            "Certificate",
            clip(
              [cert.subject, cert.issuer && `issued by ${cert.issuer}`].filter(Boolean).join(" · "),
              160,
            ),
          );
          pushFact(
            portNode.facts,
            "Names",
            clip([...cert.names, ...cert.wildcards].join(", "), 200),
          );
          // Another host with the same certificate gets a dashed link (lookalike.ts).
          if (cert.sha1) pushFact(portNode.facts, LOOKS.cert.fact, cert.sha1);
          if (cert.notAfter) {
            const left = expiry
              ? expiry.expired
                ? ` · expired ${-expiry.days} days before this scan`
                : ` · ${expiry.days} days left at the scan`
              : "";
            pushFact(portNode.facts, "Valid until", `${certDay(cert.notAfter)}${left}`);
          }
          const hostLabel = names[0] ? `${names[0]} (${ip})` : ip;
          for (const name of cert.names) {
            const dnsId = `dns:${name}`;
            add(
              {
                id: dnsId,
                label: clip(name, 42),
                kind: "host",
                zone: zoneOf(ip),
                role: "Name in a certificate",
                summary: `${name} is named in the certificate ${hostLabel} presented on ${portId}/${proto}. Lattice did not check that it resolves there.`,
                facts: [{ k: "Source", v: "nmap ssl-cert output" }],
                tags: ["certificate"],
              },
              TIER.host,
            );
            link(dnsId, hostId, "resolves");
          }
          if (expiry?.expired) {
            const findingId = `finding:${ip.toLowerCase()}:${portId}/${proto}:ssl-cert-expired`;
            add(
              findingNode(
                findingId,
                "ssl-cert",
                `The certificate on ${hostLabel} ${portId}/${proto} expired on ${certDay(cert.notAfter)}, ${-expiry.days} days before this scan.`,
                { severity: "MEDIUM", role: "Expired certificate" },
                `${portId}/${proto}`,
                "Expired certificate",
              ),
              TIER.finding,
            );
            link(portNodeId, findingId, "flags");
          }
          continue;
        }
        const found = nseFindingOf(script);
        if (found) {
          const findingId = `finding:${ip.toLowerCase()}:${portId}/${proto}:${id}`;
          add(findingNode(findingId, id, output, found, `${portId}/${proto}`), TIER.finding);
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
          TIER.web,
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

  // Too big to draw whole: keep hosts first, then findings, ports, web pages and software,
  // each in the order nmap reported them. A port that doesn't fit is listed on its host.
  let truncated = 0;
  let folded = 0;
  const movedTo = new Map<string, string>();
  let hostsCut = false;
  // Everything the run found, as the host table, before anything is left off the map.
  let fullTable: ReturnType<typeof hostRows> | undefined;
  if (nodes.size > MAX_NODES) {
    fullTable = hostRows({ title: "", kicker: "", nodes: [...nodes.values()], links });
    const order = new Map([...nodes.keys()].map((id, i) => [id, i]));
    const keep = new Set(
      [...nodes.keys()]
        .sort((a, b) => tier.get(b)! - tier.get(a)! || order.get(a)! - order.get(b)!)
        .slice(0, MAX_NODES),
    );
    const listed = new Map<string, GraphNode[]>();
    for (const [id, node] of [...nodes]) {
      if (keep.has(id)) continue;
      nodes.delete(id);
      const hostId = portHost.get(id);
      if (hostId && keep.has(hostId)) {
        movedTo.set(id, hostId);
        (listed.get(hostId) ?? listed.set(hostId, []).get(hostId)!).push(node);
        folded += 1;
      } else {
        truncated += 1;
        if (node.kind === "host") hostsCut = true;
      }
    }
    // Some of a host's ports may still be drawn; say when the listed ones are only the rest.
    const partlyDrawn = new Set<string>();
    for (const [port, owner] of portHost) if (nodes.has(port)) partlyDrawn.add(owner);
    for (const [hostId, ports] of listed) {
      const host = nodes.get(hostId)!;
      const named = ports.map((p) => (p.role === "Open port" ? p.label : `${p.label} ${p.role}`));
      host.facts.push({
        k: "Open ports",
        v: named.length > 40 ? `${named.slice(0, 40).join(", ")} …` : named.join(", "),
      });
      host.ports = [...new Set(ports.map((p) => parseInt(p.label, 10)).filter(isPortNumber))].sort(
        (a, b) => a - b,
      );
      // Keep what each listed port runs, so Changes still sees its service.
      const services = (host.services ??= {});
      for (const p of ports) if (p.services) Object.assign(services, p.services);
      const more = partlyDrawn.has(hostId) ? "more " : "";
      host.role = `${host.role} · ${ports.length} ${more}open ${ports.length === 1 ? "port" : "ports"}`;
    }
  }
  // Whatever hung off a listed port (a finding, a web page) hangs off its host instead.
  const keptLinks: GraphLink[] = [];
  const keptSeen = new Set<string>();
  for (const l of links) {
    const source = movedTo.get(l.source) ?? l.source;
    const target = movedTo.get(l.target) ?? l.target;
    const key = `${source}|${target}|${l.label}`;
    if (source === target || keptSeen.has(key) || !nodes.has(source) || !nodes.has(target))
      continue;
    keptSeen.add(key);
    keptLinks.push({ source, target, label: l.label });
  }

  const hostsUp = upAddresses.size;
  const portsOpen = openPortIds.size;
  const findings = [...nodes.values()].filter((n) => n.kind === "finding").length;
  const noteParts = [
    `${hostsUp} ${hostsUp === 1 ? "host" : "hosts"} up`,
    `${portsOpen} open ${portsOpen === 1 ? "port" : "ports"}`,
  ];
  if (findings) noteParts.push(`${findings} script ${findings === 1 ? "finding" : "findings"}`);
  // A run nmap ended on a fatal error still closes its XML; its last line says so.
  const failed = read.failed;
  const complete = read.closed && !failed;
  if (failed) noteParts.push("nmap stopped with an error, showing hosts finished so far");
  else if (!complete) noteParts.push("run was cut short, showing hosts finished so far");
  if (folded) noteParts.push(`${folded} open ports shown on their hosts`);
  if (truncated) noteParts.push(`${truncated} lower-priority nodes did not fit`);

  // Kept beside the drawn map only when something found did not fit on it.
  const hosts = fullTable && truncated > 0 ? fullTable : undefined;
  const drawnGraph: GraphData = {
    title: "",
    kicker: "",
    nodes: [...nodes.values()],
    links: keptLinks,
    ...(hosts ? { hosts } : {}),
  };
  const undrawn = undrawnHosts(drawnGraph);
  if (hostsCut && undrawn > 0) {
    noteParts.push(
      `${undrawn} ${undrawn === 1 ? "host" : "hosts"} did not fit on the map; all are in the table, the report and Changes`,
    );
  }

  const version = run.getAttribute("version");
  const started = run.getAttribute("startstr");
  const subject = subjectOf(run.getAttribute("args") ?? "");
  return {
    ok: true,
    note: noteParts.join(" · "),
    cut: hostsCut,
    scan: subject
      ? {
          subject,
          run: `${run.getAttribute("start") ?? started ?? ""} ${subject}`.trim(),
          finished: complete,
        }
      : undefined,
    graph: {
      title: `${scanner} map`,
      kicker: [`${scanner}${version ? ` ${version}` : ""}`, started].filter(Boolean).join(" · "),
      nodes: drawnGraph.nodes,
      links: keptLinks,
      ...(hosts ? { hosts } : {}),
    },
  };
}

/**
 * The command a run was started with, as nmap records it, without the program's folder or
 * the output-file options: what was scanned and how, to compare like with like.
 */
function subjectOf(args: string): string {
  const words = splitArgs(args);
  if (!words.length) return "";
  // The program: one quoted word, or, unquoted, every word up to the one ending in nmap
  // (a Windows install folder such as Program Files has spaces in it).
  let i = 1;
  const programEnd = words.slice(0, 8).findIndex((w) => /(^|[\\/])nmap(\.exe)?$/i.test(w));
  if (programEnd > 0 && !words.slice(1, programEnd + 1).some((w) => w.startsWith("-"))) {
    i = programEnd + 1;
  }
  const out = ["nmap"];
  for (; i < words.length; i++) {
    const w = words[i];
    if (/^-o[XNGSA]$/.test(w)) i = afterOutputPath(words, i + 1, w === "-oA");
    else if (!/^-o[XNGSA]./.test(w)) out.push(w);
  }
  return out.join(" ");
}

/** nmap's recorded command line, split into words; double quotes keep a word together. */
function splitArgs(args: string): string[] {
  const words: string[] = [];
  for (const m of args.matchAll(/"((?:\\.|[^"\\])*)"|(\S+)/g)) {
    words.push(m[1] != null ? m[1].replace(/\\(.)/g, "$1") : m[2]);
  }
  return words;
}

/**
 * Where an output file name given as separate words ends. An unquoted path with spaces is
 * split over several words: take them up to the one with the file's extension, if that
 * comes before the next option. Otherwise (or for -oA, which takes a base name) one word.
 */
function afterOutputPath(words: string[], start: number, base: boolean): number {
  if (base) return start;
  for (let j = start; j < words.length && j < start + 12; j++) {
    if (j > start && words[j].startsWith("-")) break;
    if (words[j] === "-" || /\.(xml|nmap|gnmap|txt|out|log)$/i.test(words[j])) return j;
  }
  return start;
}

/** The element children of `el` with this name, read from childNodes. */
function children(el: XmlElement | null | undefined, name: string): XmlElement[] {
  if (!el) return [];
  const out: XmlElement[] = [];
  for (const c of el.childNodes) if (c instanceof XmlElement && c.nodeName === name) out.push(c);
  return out;
}

function child(el: XmlElement | null | undefined, name: string): XmlElement | undefined {
  if (!el) return undefined;
  for (const c of el.childNodes) if (c instanceof XmlElement && c.nodeName === name) return c;
  return undefined;
}

function attr(el: XmlElement | null | undefined, name: string): string {
  return el?.getAttribute(name)?.trim() ?? "";
}

function pushFact(facts: Fact[], k: string, v: string | undefined) {
  if (v) facts.push({ k, v });
}

function scriptLabel(script: XmlElement): string {
  return attr(script, "id") || "Script";
}

function zoneOf(ip: string): string {
  const m = ip.match(/^(\d+)\.(\d+)\.(\d+)\.\d+$/);
  return m ? `${m[1]}.${m[2]}.${m[3]}.0/24` : "IPv6";
}

function clip(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
