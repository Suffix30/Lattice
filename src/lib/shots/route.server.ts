/**
 * Screenshots of pages only a WSL distro reaches. On Windows, a lab VPN (Hack The Box,
 * TryHackMe) is often connected inside a distro such as Kali, and Windows itself has no route
 * to the boxes. Then the screenshot browser (still on Windows) loads the page through a small
 * proxy that Lattice runs in that distro for the one batch:
 *
 * - It listens on 127.0.0.1 in the distro, which WSL forwards to Windows' own 127.0.0.1.
 * - It connects only to the machines of the pages asked for: their hosts, or another name for
 *   the same address (a box's address that redirects to `box.htb`). Anything else gets 403.
 * - Names resolve in the distro, so a name in its /etc/hosts (`box.htb`) works.
 * - It asks the far end for small packets, since a VPN in WSL often can't carry full-size ones.
 * - It stops when Lattice closes it (its input ends), and after 15 minutes regardless.
 *
 * It needs python3 in the distro. Off Windows, or with LATTICE_SHOTS_VIA=off, pages load
 * directly as before.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { lookup } from "node:dns/promises";
import { connect } from "node:net";
import { capture } from "@/lib/scan/locations.server";
import { parseWslList } from "@/lib/scan/osparse";

/** A page's host and port, as the proxy and the reach checks see it. */
export function hostPort(url: string): { host: string; port: number } {
  const u = new URL(url);
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const port = Number(u.port) || (u.protocol === "https:" ? 443 : 80);
  return { host, port };
}

const PROXY_PY = `
import os, select, socket, sys, threading, time
port = int(sys.argv[1])
allow = set(a.lower() for a in sys.argv[2].split(",") if a)
def addrs(h):
    try:
        return set(a[4][0] for a in socket.getaddrinfo(h, None))
    except Exception:
        return set()
# A page's own machine under another name (a redirect from the address to box.htb) is allowed.
allow_ips = set()
for h in allow:
    allow_ips |= addrs(h)
srv = socket.socket()
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", port))
srv.listen(64)
print("ready", flush=True)
def stop():
    try:
        sys.stdin.read()
    finally:
        os._exit(0)
threading.Thread(target=stop, daemon=True).start()
threading.Timer(900, lambda: os._exit(0)).start()
def dial(host, p):
    # Ask for small packets: a VPN inside WSL often can't carry full-size ones, and then
    # anything bigger than a page's first few kilobytes stalls.
    err = None
    for af, kind, proto, _, addr in socket.getaddrinfo(host, p, 0, socket.SOCK_STREAM):
        s = socket.socket(af, kind, proto)
        try:
            s.setsockopt(socket.IPPROTO_TCP, socket.TCP_MAXSEG, 1100)
        except OSError:
            pass
        s.settimeout(15)
        try:
            s.connect(addr)
            return s
        except OSError as e:
            err = e
            s.close()
    raise err or OSError("no address")
def relay(a, b):
    socks = [a, b]
    while True:
        r, _, _ = select.select(socks, [], [], 60)
        if not r:
            return
        for s in r:
            d = s.recv(65536)
            if not d:
                return
            (b if s is a else a).sendall(d)
def handle(c):
    up = None
    try:
        head = b""
        while b"\\r\\n\\r\\n" not in head:
            d = c.recv(65536)
            if not d or len(head) > 65536:
                return
            head += d
        head, rest = head.split(b"\\r\\n\\r\\n", 1)
        lines = head.decode("latin-1").split("\\r\\n")
        method, target, version = lines[0].split(" ", 2)
        if method == "CONNECT":
            host, _, p = target.rpartition(":")
            path = None
        else:
            if not target.startswith("http://"):
                return
            hp, _, path = target[7:].partition("/")
            path = "/" + path
            host, _, p = hp.rpartition(":") if ":" in hp.split("]")[-1] else (hp, "", "80")
        host = host.strip("[]").lower()
        p = int(p or 80)
        if host not in allow and not (addrs(host) & allow_ips):
            c.sendall(b"HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\n\\r\\n")
            return
        up = dial(host, p)
        up.settimeout(None)
        if method == "CONNECT":
            c.sendall(b"HTTP/1.1 200 Connection established\\r\\n\\r\\n")
            if rest:
                up.sendall(rest)
        else:
            keep = [l for l in lines[1:] if l.split(":", 1)[0].strip().lower() not in ("connection", "proxy-connection", "keep-alive")]
            out = "\\r\\n".join(["%s %s %s" % (method, path, version)] + keep + ["Connection: close", "", ""])
            up.sendall(out.encode("latin-1") + rest)
        relay(c, up)
    except Exception:
        try:
            c.sendall(b"HTTP/1.1 502 Bad Gateway\\r\\nConnection: close\\r\\n\\r\\n")
        except Exception:
            pass
    finally:
        for s in (c, up):
            try:
                s and s.close()
            except Exception:
                pass
while True:
    c, _ = srv.accept()
    threading.Thread(target=handle, args=(c,), daemon=True).start()
`;

const RESOLVE_PY = `
import socket, sys
for h in sys.argv[1:]:
    try:
        print(h, *sorted(set(a[4][0] for a in socket.getaddrinfo(h, None))))
    except Exception:
        print(h)
`;

/**
 * Whether two names are the same machine: they share an address. Resolved in the distro when
 * the pages go through one (its /etc/hosts may know the name), else here.
 */
export async function sameMachine(
  a: string,
  b: string,
  via?: string,
  run: Run = capture,
): Promise<boolean> {
  const ips = new Map<string, Set<string>>();
  if (via) {
    const res = await run("wsl", pyArgs(via, RESOLVE_PY, [a, b]), 15_000);
    for (const line of res.out.split(/\r?\n/)) {
      const [name, ...found] = line.trim().split(/\s+/);
      if (name) ips.set(name, new Set(found));
    }
  } else {
    for (const name of [a, b]) {
      const found = await lookup(name, { all: true }).catch(() => []);
      ips.set(name, new Set(found.map((f) => f.address)));
    }
  }
  const one = ips.get(a) ?? new Set<string>();
  return [...(ips.get(b) ?? [])].some((ip) => one.has(ip));
}

const REACH_PY = `
import socket, sys
try:
    hosts = open("/etc/hosts").read().split()
except Exception:
    hosts = []
for hp in sys.argv[1:]:
    h, _, p = hp.rpartition(":")
    try:
        socket.create_connection((h.strip("[]"), int(p)), timeout=4).close()
        # "known": this distro's /etc/hosts names the host, so it is where the user works on it.
        print(("known " if h.strip("[]") in hosts else "yes ") + hp)
    except Exception:
        print("no " + hp)
`;

/** Run a python script in a distro: the script goes in as an argument, base64, so no shell. */
const pyArgs = (distro: string, script: string, args: string[]) => [
  "-d",
  distro,
  "--exec",
  "python3",
  "-u",
  "-c",
  "import base64,sys;exec(base64.b64decode(sys.argv.pop(1)))",
  Buffer.from(script).toString("base64"),
  ...args,
];

/** Whether this computer reaches host:port itself, within a few seconds. */
export function reachesHere(host: string, port: number, ms = 4000): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ host, port });
    const done = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(ms, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

type Run = typeof capture;

/**
 * For each page Windows can't reach, the running distro that does, if any. Pages Windows
 * reaches, or that nothing reaches, aren't in the map.
 */
export async function distroRoutes(
  urls: string[],
  opts: {
    platform?: string;
    env?: Record<string, string | undefined>;
    run?: Run;
    here?: typeof reachesHere;
  } = {},
): Promise<Map<string, string>> {
  const {
    platform = process.platform,
    env = process.env,
    run = capture,
    here = reachesHere,
  } = opts;
  const routes = new Map<string, string>();
  if (platform !== "win32" || env.LATTICE_SHOTS_VIA === "off" || !urls.length) return routes;
  const checks = await Promise.all(
    urls.map(async (url) => ({ url, ...hostPort(url), ok: await here(...hpOf(url)) })),
  );
  const left = checks.filter((c) => !c.ok);
  if (!left.length) return routes;
  const list = await run("wsl", ["-l", "-v"], 10_000);
  if (list.code !== 0) return routes;
  const running = parseWslList(list.out).filter((l) => l.state === "running");
  // Every running distro is asked at once. A page goes through one whose /etc/hosts names
  // it (where the user works on that box, so its other names resolve there too), else the
  // first that reaches it.
  const keys = [...new Set(left.map((c) => key(c.host, c.port)))];
  const answers = await Promise.all(
    running.map(async (d) => {
      const res = await run("wsl", pyArgs(d.name, REACH_PY, keys), 30_000);
      const said = new Map<string, "yes" | "known">();
      for (const l of res.out.split(/\r?\n/)) {
        const m = l.trim().match(/^(yes|known) (\S+)$/);
        if (m) said.set(m[2], m[1] as "yes" | "known");
      }
      return { name: d.name, said };
    }),
  );
  for (const c of left) {
    const k = key(c.host, c.port);
    const best =
      answers.find((a) => a.said.get(k) === "known") ?? answers.find((a) => a.said.has(k));
    if (best) routes.set(c.url, best.name);
  }
  return routes;
}

const hpOf = (url: string): [string, number] => {
  const { host, port } = hostPort(url);
  return [host, port];
};
const key = (host: string, port: number) => `${host.includes(":") ? `[${host}]` : host}:${port}`;

export type DistroProxy = { port: number; close: () => void };

/** Start the proxy in a distro for these pages. Throws with a plain reason when it can't. */
export async function startProxy(
  distro: string,
  urls: string[],
  port: number,
): Promise<DistroProxy> {
  const allow = [...new Set(urls.map((u) => hostPort(u).host))].join(",");
  const child: ChildProcess = spawn("wsl", pyArgs(distro, PROXY_PY, [String(port), allow]), {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const close = () => {
    try {
      child.stdin?.end();
    } catch {
      // Already gone.
    }
    setTimeout(() => {
      if (child.exitCode === null) child.kill();
    }, 2000).unref();
  };
  let err = "";
  child.stderr?.on("data", (d: Buffer) => (err += d.toString("utf8")));
  const ready = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 15_000);
    child.stdout?.on("data", (d: Buffer) => {
      if (d.toString("utf8").includes("ready")) {
        clearTimeout(timer);
        resolve(true);
      }
    });
    child.on("close", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
  if (!ready) {
    close();
    const why =
      /python3/.test(err) && /not found|No such file/i.test(err)
        ? `${distro} has no python3, which screenshots through it need.`
        : `Couldn't start the screenshot proxy in ${distro}.`;
    throw new Error(why);
  }
  // WSL forwards the distro's 127.0.0.1 to Windows; make sure it does here.
  // WSL notices a new listening port within a few seconds, not at once.
  let forwarded = false;
  for (let i = 0; i < 16 && !forwarded; i++) {
    forwarded = await reachesHere("127.0.0.1", port, 1000);
    if (!forwarded) await new Promise((r) => setTimeout(r, 500));
  }
  if (!forwarded) {
    close();
    throw new Error(
      `Windows can't reach the screenshot proxy in ${distro}: WSL's localhost forwarding may be off.`,
    );
  }
  return { port, close };
}
