#!/usr/bin/env node
/**
 * Lattice scan agent. A self-contained copy of Lattice's built-in scanner that runs
 * wherever the scan should come from: this PC, a WSL distro, or a VM over SSH.
 * Lattice pipes this file to `node --input-type=module - '<json>'` on that machine.
 *
 * Input (argv[2]): {"target":{"kind":"ip"|"cidr"|"host","value":"...","base"?,"prefix"?,"private":bool},"skip"?:["192.0.2.1","192.0.2.0/30"]}
 * Output (stdout, one per line): BBOT-shaped JSON events, "@log <text>", "@progress <0..1>".
 * Needs only Node.js 18+ and the system ping command. SIGINT/SIGTERM stop it early.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as dns } from "node:dns";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import { pathToFileURL } from "node:url";
export const COMMON_PORTS = [
  21, 22, 23, 25, 53, 80, 110, 135, 139, 143, 443, 445, 548, 554, 631, 1883, 3000, 3306, 3389, 5000,
  5432, 5900, 7000, 8000, 8008, 8009, 8080, 8443, 8888, 9000, 9100, 32400, 49152, 62078,
];
const WEB_PORTS = new Set([80, 443, 3000, 5000, 7000, 8000, 8008, 8080, 8443, 8888, 9000, 32400]);
const TLS_PORTS = new Set([443, 8443]);
const BANNER_PORTS = new Set([21, 22, 25, 110, 143]);
const SERVICE = {
  21: "ftp",
  22: "ssh",
  23: "telnet",
  25: "smtp",
  53: "dns",
  80: "http",
  110: "pop3",
  135: "msrpc",
  139: "netbios",
  143: "imap",
  443: "https",
  445: "smb",
  548: "afp",
  554: "rtsp",
  631: "ipp",
  1883: "mqtt",
  3306: "mysql",
  3389: "rdp",
  5432: "postgres",
  5900: "vnc",
  8009: "cast / ajp",
  9100: "printer",
  32400: "plex",
  62078: "iphone-sync",
};
/** This machine's own IPv4 addresses, so the scan can mark "you are here". */
function localIPv4() {
  const out = new Set();
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list ?? []) {
      if ((ni.family === "IPv4" || ni.family === 4) && !ni.internal) out.add(ni.address);
    }
  }
  return out;
}
export async function runBuiltin(target, hooks) {
  const { signal, emit, log, progress } = hooks;
  // A program's rules: every ping, probe and page waits its turn, and pages carry its header.
  const pace = pacer(hooks.rate);
  const header = programHeader(hooks.header);
  if (hooks.rate) log(`Keeping to ${hooks.rate} requests a second`);
  const ipEvent = (ip) => `IP_ADDRESS:${ip}`;
  const selfIps = localIPv4();
  const emitted = new Set();
  const once = (event) => {
    if (emitted.has(event.id)) return;
    emitted.add(event.id);
    emit(event);
  };
  // 1. Addresses to look at.
  let addresses = [];
  let rootId;
  if (target.kind === "host") {
    log(`Resolving ${target.value}`);
    const found = await dns.lookup(target.value, { all: true, family: 4 }).catch(() => []);
    addresses = [...new Set(found.map((f) => f.address))];
    if (!addresses.length) throw new Error(`${target.value} did not resolve to an IPv4 address.`);
    rootId = `DNS_NAME:${target.value}`;
    once({
      type: "DNS_NAME",
      id: rootId,
      data: target.value,
      host: target.value,
      resolved_hosts: addresses,
      scope_distance: 0,
      module: "lookup",
      tags: ["target"],
    });
  } else if (target.kind === "ip") {
    addresses = [target.value];
  } else {
    addresses = hostsIn(target.base, target.prefix);
  }
  // Addresses the person asked to leave alone are never contacted.
  const skipped = skipRanges(hooks.skip);
  if (skipped.length) {
    const before = addresses.length;
    addresses = addresses.filter(
      (ip) => !skipped.some((r) => toInt(ip) >= r.first && toInt(ip) <= r.last),
    );
    if (before !== addresses.length)
      log(`Leaving out ${before - addresses.length} addresses you asked to skip`);
    if (!addresses.length) throw new Error("Every address in that target is on the skip list.");
  }
  if (signal.aborted) return;
  // 2. Which addresses are alive. A single address is always checked for ports, but it only
  //    counts as up if it answers ping or on a port.
  const alive = new Set();
  const macs = new Map();
  if (target.kind === "cidr") {
    log(`Pinging ${addresses.length} addresses`);
    let done = 0;
    await pool(addresses, 48, signal, async (ip) => {
      await pace();
      if (await ping(ip)) alive.add(ip);
      done += 1;
      progress((done / addresses.length) * 0.35);
    });
    if (target.private) {
      const inRange = new Set(addresses);
      for (const [ip, mac] of await arpTable()) {
        if (!inRange.has(ip)) continue;
        macs.set(ip, mac);
        alive.add(ip);
      }
    }
    // This machine is always "up" — include it even if it didn't answer its own ping.
    const addrSet = new Set(addresses);
    for (const ip of selfIps) if (addrSet.has(ip)) alive.add(ip);
    log(`${alive.size} addresses answered ping or appear in the ARP table`);
  } else {
    log(`Pinging ${addresses.length === 1 ? addresses[0] : `${addresses.length} addresses`}`);
    await pool(addresses, 8, signal, async (ip) => {
      if (selfIps.has(ip)) alive.add(ip);
      else if ((await pace(), await ping(ip))) alive.add(ip);
    });
  }
  if (signal.aborted) return;
  // 3. Ports. On a range, also try addresses that ignored ping (many PCs block it)
  //    but only on a few ports, so a quiet /24 stays fast.
  const jobs = [];
  for (const ip of addresses) {
    const ports = alive.has(ip) || target.kind !== "cidr" ? COMMON_PORTS : [22, 80, 443, 445, 3389];
    for (const port of ports) jobs.push({ ip, port });
  }
  log(`Checking ${jobs.length} address:port pairs`);
  const open = new Map();
  let checked = 0;
  await pool(jobs, 160, signal, async ({ ip, port }) => {
    await pace();
    const res = await probe(ip, port, BANNER_PORTS.has(port));
    checked += 1;
    if (checked % 50 === 0) progress(0.35 + (checked / jobs.length) * 0.5);
    if (!res.open) return;
    alive.add(ip);
    const list = open.get(ip) ?? [];
    list.push({ port, banner: res.banner });
    open.set(ip, list);
  });
  if (signal.aborted) return;
  progress(0.86);
  // 4. Report hosts, names, ports, banners.
  const hosts = [...alive].sort((a, b) => toNum(a) - toNum(b));
  log(
    `${hosts.length} hosts up · ${[...open.values()].reduce((n, l) => n + l.length, 0)} open ports`,
  );
  if (!hosts.length && target.kind !== "cidr") {
    log("No answer to ping or on any common port, so nothing is marked up.");
  }
  await pool(hosts, 24, signal, async (ip) => {
    const mac = macs.get(ip);
    const isSelf = selfIps.has(ip);
    const ports = open.get(ip) ?? [];
    const context = [
      isSelf ? "This machine — the scan ran from here" : "",
      mac ? `MAC ${mac}` : "",
      ports.length
        ? "Answered on open ports"
        : isSelf
          ? ""
          : mac
            ? "Answered ping or ARP only"
            : "Answered ping only",
    ]
      .filter(Boolean)
      .join(" · ");
    once({
      type: "IP_ADDRESS",
      id: ipEvent(ip),
      data: ip,
      host: ip,
      parent: rootId,
      scope_distance: 0,
      module: target.kind === "cidr" ? "sweep" : "lookup",
      tags: [target.private ? "private" : "public", mac ? "arp" : "", isSelf ? "self" : ""].filter(
        Boolean,
      ),
      discovery_context: context || undefined,
    });
    if (target.kind !== "host") {
      const name = await withTimeout(
        dns.reverse(ip).then((n) => n[0]),
        1500,
      ).catch(() => undefined);
      if (name) {
        once({
          type: "DNS_NAME",
          id: `DNS_NAME:${name}`,
          data: name.toLowerCase(),
          host: name,
          resolved_hosts: [ip],
          parent: ipEvent(ip),
          scope_distance: 0,
          module: "reverse-dns",
          tags: ["ptr"],
        });
      }
    }
    for (const { port, banner } of ports.sort((a, b) => a.port - b.port)) {
      const portId = `OPEN_TCP_PORT:${ip}:${port}`;
      once({
        type: "OPEN_TCP_PORT",
        id: portId,
        data: `${ip}:${port}`,
        host: ip,
        port,
        parent: ipEvent(ip),
        scope_distance: 0,
        module: "connect",
        tags: [SERVICE[port] ?? "tcp"],
      });
      if (banner) {
        once({
          type: "TECHNOLOGY",
          id: `TECH:${ip}:${port}:banner`,
          data_json: { host: ip, technology: banner },
          host: ip,
          port,
          parent: portId,
          scope_distance: 0,
          module: "banner",
          tags: ["banner"],
        });
      }
      for (const f of findingsFor(ip, port, target.private)) {
        once({
          type: "FINDING",
          id: `FINDING:${ip}:${port}:${f.name}`,
          data_json: { host: ip, port, ...f },
          host: ip,
          port,
          parent: portId,
          scope_distance: 0,
          module: "lattice-rules",
          tags: [`severity-${f.severity.toLowerCase()}`],
        });
      }
    }
  });
  if (signal.aborted) return;
  // 5. Web titles and server headers.
  const webJobs = hosts.flatMap((ip) =>
    (open.get(ip) ?? []).filter((p) => WEB_PORTS.has(p.port)).map((p) => ({ ip, port: p.port })),
  );
  if (webJobs.length) log(`Reading ${webJobs.length} web pages`);
  let webDone = 0;
  await pool(webJobs, 12, signal, async ({ ip, port }) => {
    const hostHeader = target.kind === "host" ? target.value : ip;
    const page = await fetchPage(ip, port, hostHeader, header, pace);
    webDone += 1;
    progress(0.86 + (webDone / webJobs.length) * 0.14);
    if (!page) return;
    const portId = `OPEN_TCP_PORT:${ip}:${port}`;
    const defaultPort =
      (page.scheme === "https" && port === 443) || (page.scheme === "http" && port === 80);
    const url = `${page.scheme}://${hostHeader}${defaultPort ? "" : `:${port}`}/`;
    const urlId = `URL:${url}`;
    once({
      type: "URL",
      id: urlId,
      // The certificate and page fingerprints let the map link hosts that share them.
      data: page.cert || page.hash ? { url, cert_sha1: page.cert, body_sha256: page.hash } : url,
      host: hostHeader,
      port,
      parent: portId,
      scope_distance: 0,
      module: "http",
      tags: [`status-${page.status}`],
      discovery_context: page.title ? `Title: ${page.title}` : undefined,
    });
    for (const tech of page.tech) {
      once({
        type: "TECHNOLOGY",
        id: `TECH:${ip}:${port}:${tech}`,
        data_json: { host: hostHeader, technology: tech, url },
        host: hostHeader,
        port,
        parent: urlId,
        scope_distance: 0,
        module: "http",
        tags: ["header"],
      });
    }
  });
  progress(1);
  log("Done");
}
// ---------------------------------------------------------------- probes
async function pool(items, size, signal, work) {
  let next = 0;
  const runners = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (!signal.aborted && next < items.length) {
      const item = items[next++];
      await work(item).catch(() => {});
    }
  });
  await Promise.all(runners);
}
function pingArgs(ip) {
  // Windows: -w is the wait in ms. macOS: -W is also ms, so use -t (whole run, seconds).
  // Linux (iputils and busybox): -W is the wait in seconds.
  if (process.platform === "win32") return ["-n", "1", "-w", "700", ip];
  if (process.platform === "darwin") return ["-c", "1", "-t", "1", ip];
  return ["-c", "1", "-W", "1", ip];
}
function ping(ip) {
  return new Promise((resolve) => {
    let out = "";
    const child = spawn("ping", pingArgs(ip), { windowsHide: true });
    const timer = setTimeout(() => child.kill(), 2500);
    child.stdout.on("data", (d) => (out += d.toString()));
    child.on("error", () => resolve(false));
    child.on("close", (code) => {
      clearTimeout(timer);
      // Windows ping exits 0 on "Destination host unreachable", so look for a real reply.
      resolve(code === 0 && /ttl=/i.test(out));
    });
  });
}
/** Every IPv4 neighbour this machine knows a MAC address for. */
async function arpTable() {
  // Linux always has the kernel table here; the `arp` command (net-tools) is often not installed.
  if (process.platform === "linux") {
    const text = await readFile("/proc/net/arp", "utf8").catch(() => "");
    if (text) return parseProcArp(text);
  }
  return new Promise((resolve) => {
    let out = "";
    const child = spawn("arp", ["-a"], { windowsHide: true });
    const timer = setTimeout(() => child.kill(), 5000);
    child.stdout.on("data", (d) => (out += d.toString()));
    child.on("error", () => resolve([]));
    child.on("close", () => {
      clearTimeout(timer);
      resolve(parseArpA(out));
    });
  });
}
/** /proc/net/arp: "IP address  HW type  Flags  HW address  Mask  Device". Flags 0x0 means unresolved. */
export function parseProcArp(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/).slice(1)) {
    const [ip, , flags, mac] = line.trim().split(/\s+/);
    if (!ip || !mac || flags === "0x0") continue;
    const norm = normalizeMac(mac);
    if (norm && keepNeighbour(ip, norm)) rows.push([ip, norm]);
  }
  return rows;
}
/** `arp -a` on Windows ("192.168.1.1  aa-bb-..") and macOS/BSD ("? (192.168.1.1) at a:bb:.. on en0"). */
export function parseArpA(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const ip = line.match(/(\d{1,3}(?:\.\d{1,3}){3})/)?.[1];
    const mac = line.match(/([0-9a-f]{1,2}(?:[:-][0-9a-f]{1,2}){5})/i)?.[1];
    if (!ip || !mac) continue;
    const norm = normalizeMac(mac);
    if (norm && keepNeighbour(ip, norm)) rows.push([ip, norm]);
  }
  return rows;
}
/** aa:bb:cc:dd:ee:ff, with macOS's dropped leading zeros put back. */
function normalizeMac(mac) {
  const parts = mac.toLowerCase().split(/[:-]/);
  if (parts.length !== 6 || parts.some((p) => !/^[0-9a-f]{1,2}$/.test(p))) return null;
  return parts.map((p) => p.padStart(2, "0")).join(":");
}
function keepNeighbour(ip, mac) {
  return (
    mac !== "ff:ff:ff:ff:ff:ff" &&
    mac !== "00:00:00:00:00:00" &&
    !mac.startsWith("01:00:5e") &&
    !/\.255$/.test(ip)
  );
}
function probe(ip, port, wantBanner) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: ip, port });
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(900, () => done({ open: false }));
    socket.once("error", () => done({ open: false }));
    socket.once("connect", () => {
      if (!wantBanner) return done({ open: true });
      socket.setTimeout(1200, () => done({ open: true }));
      socket.once("data", (d) => {
        const line = d
          .toString("utf8")
          .split(/\r?\n/)[0]
          .replace(/[^\x20-\x7e]/g, "")
          .trim();
        done({ open: true, banner: line ? line.slice(0, 80) : undefined });
      });
    });
  });
}
/** Starts spaced to at most `rate` a second; with no rate, no wait. */
function pacer(rate) {
  const perSecond = Number(rate);
  if (!Number.isInteger(perSecond) || perSecond < 1) return () => Promise.resolve();
  const gap = 1000 / perSecond;
  let next = 0;
  return () => {
    const now = Date.now();
    const at = Math.max(now, next);
    next = at + gap;
    return at > now ? new Promise((r) => setTimeout(r, at - now)) : Promise.resolve();
  };
}
/** The program's header, if it is one that can be sent as it is. */
function programHeader(h) {
  if (!h || typeof h.name !== "string" || typeof h.value !== "string") return null;
  if (!/^[A-Za-z0-9-]{1,64}$/.test(h.name)) return null;
  if (!/^[\x20-\x7e]{1,200}$/.test(h.value) || /['"\\]/.test(h.value)) return null;
  return { name: h.name, value: h.value };
}
function fetchPage(ip, port, hostHeader, extra, pace = () => Promise.resolve()) {
  const headers = {
    Host: hostHeader,
    "User-Agent": "Lattice/1.0 (local network map)",
    Accept: "text/html,*/*",
  };
  if (extra) {
    // A program's User-Agent takes the place of Lattice's own.
    const same = Object.keys(headers).find((k) => k.toLowerCase() === extra.name.toLowerCase());
    if (same) delete headers[same];
    headers[extra.name] = extra.value;
  }
  const attempt = (scheme) =>
    pace().then(
      () =>
        new Promise((resolve) => {
          const lib = scheme === "https" ? https : http;
          const req = lib.request(
            {
              host: ip,
              port,
              path: "/",
              method: "GET",
              headers,
              timeout: 3500,
              // Home devices and lab hosts often use self-signed certificates.
              rejectUnauthorized: false,
              servername: net.isIP(hostHeader) ? undefined : hostHeader,
            },
            (res) => {
              const chunks = [];
              let size = 0;
              let cut = false;
              const cert =
                scheme === "https" ? res.socket.getPeerCertificate?.()?.fingerprint : undefined;
              res.on("data", (chunk) => {
                chunks.push(chunk);
                size += chunk.length;
                if (size > 65_536) {
                  cut = true;
                  res.destroy();
                }
              });
              let done = false;
              const finish = () => {
                if (done) return;
                done = true;
                const raw = Buffer.concat(chunks);
                const body = raw.toString("utf8");
                const title = body
                  .match(/<title[^>]*>([^<]{1,200})/i)?.[1]
                  ?.replace(/\s+/g, " ")
                  .trim();
                const tech = [res.headers.server, res.headers["x-powered-by"]]
                  .flat()
                  .filter((v) => typeof v === "string" && v.length > 0)
                  .map((v) => v.slice(0, 60));
                resolve({
                  scheme,
                  status: res.statusCode ?? 0,
                  title: title ? decodeEntities(title) : undefined,
                  tech: [...new Set(tech)],
                  // SHA-1 as httpx and nmap give it; a page hash only when the whole page came.
                  cert:
                    typeof cert === "string" && cert
                      ? cert.replace(/:/g, "").toLowerCase()
                      : undefined,
                  hash:
                    !cut && raw.length && res.complete
                      ? createHash("sha256").update(raw).digest("hex")
                      : undefined,
                });
              };
              res.on("end", finish);
              res.on("close", finish);
              res.on("error", finish);
            },
          );
          req.on("timeout", () => req.destroy());
          req.on("error", () => resolve(null));
          req.end();
        }),
    );
  const first = TLS_PORTS.has(port) ? "https" : "http";
  return attempt(first).then((r) => r ?? attempt(first === "https" ? "http" : "https"));
}
function findingsFor(ip, port, isPrivateTarget) {
  const out = [];
  if (port === 23) {
    out.push({
      name: "Telnet is open",
      severity: "MEDIUM",
      confidence: "FIRM",
      description: `${ip} accepts Telnet on port 23. Telnet sends logins in clear text.`,
    });
  }
  if (!isPrivateTarget && (port === 3389 || port === 5900)) {
    out.push({
      name: "Remote desktop reachable",
      severity: "MEDIUM",
      confidence: "FIRM",
      description: `${ip} answers on ${port === 3389 ? "RDP (3389)" : "VNC (5900)"} from this PC. Check whether it should be exposed.`,
    });
  }
  if (!isPrivateTarget && (port === 3306 || port === 5432)) {
    out.push({
      name: "Database port reachable",
      severity: "MEDIUM",
      confidence: "FIRM",
      description: `${ip} answers on ${port === 3306 ? "MySQL (3306)" : "PostgreSQL (5432)"} from this PC.`,
    });
  }
  return out;
}
function withTimeout(p, ms) {
  return Promise.race([
    p,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);
}
function decodeEntities(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    // Last, so "&amp;lt;" stays "&lt;" instead of becoming "<".
    .replace(/&amp;/g, "&");
}
function toNum(ip) {
  return ip.split(".").reduce((n, p) => n * 256 + Number(p), 0);
}
function toInt(ip) {
  return ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
}
function fromInt(n) {
  return [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join(".");
}
/** Skip entries (addresses and ranges, IPv4) as first/last numbers. Anything else is ignored. */
function skipRanges(list) {
  const out = [];
  for (const text of Array.isArray(list) ? list : []) {
    const m = String(text).match(/^(\d{1,3}(?:\.\d{1,3}){3})(?:\/(\d{1,2}))?$/);
    if (!m) continue;
    const prefix = m[2] == null ? 32 : Number(m[2]);
    if (prefix > 32) continue;
    const size = 2 ** (32 - prefix);
    const first = Math.floor(toInt(m[1]) / size) * size;
    out.push({ first, last: first + size - 1 });
  }
  return out;
}
/** Usable host addresses in a range (skips network and broadcast for /30 and wider). */
function hostsIn(base, prefix) {
  const start = toInt(base);
  const size = 2 ** (32 - prefix);
  if (size <= 2) return Array.from({ length: size }, (_, i) => fromInt(start + i));
  return Array.from({ length: size - 2 }, (_, i) => fromInt(start + i + 1));
}
// ---------------------------------------------------------------- CLI
async function main() {
  const controller = new AbortController();
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(sig, () => controller.abort());
  }
  const write = (line) => process.stdout.write(line + "\n");
  let input;
  try {
    input = JSON.parse(process.argv[2] ?? "{}");
  } catch {
    write("@error The agent was given invalid input.");
    process.exit(2);
  }
  // Lattice's own time limit, kept here too: if Lattice is gone, the scan still ends.
  const limitMs = Number(input.limitMs);
  if (Number.isFinite(limitMs) && limitMs > 0) {
    setTimeout(() => {
      write("@error The time limit was reached.");
      controller.abort();
      setTimeout(() => process.exit(3), 2000).unref();
    }, limitMs).unref();
  }
  const target = input.target;
  if (
    !target ||
    !["ip", "cidr", "host"].includes(target.kind) ||
    typeof target.value !== "string"
  ) {
    write("@error The agent needs a target.");
    process.exit(2);
  }
  try {
    await runBuiltin(target, {
      signal: controller.signal,
      emit: (event) => write(JSON.stringify(event)),
      log: (text) => write("@log " + text.replace(/\s+/g, " ")),
      progress: (p) => write("@progress " + p.toFixed(3)),
      skip: input.skip,
      rate: input.rate,
      header: input.header,
    });
  } catch (err) {
    write("@error " + (err instanceof Error ? err.message : String(err)));
    process.exitCode = 1;
  }
  // Open sockets from cancelled probes must not keep a stopped agent alive.
  setTimeout(() => process.exit(), 50).unref();
}
/**
 * Run when started as a program: piped to `node -` (how Lattice sends it) or run as this file.
 * Importing it, for example from a test, only loads the functions.
 */
function startedAsProgram() {
  const entry = process.argv[1];
  if (entry === "-") return true;
  try {
    return Boolean(entry) && pathToFileURL(realpathSync(entry)).href === import.meta.url;
  } catch {
    return false;
  }
}
if (startedAsProgram()) void main();
