/**
 * Taking web page screenshots (shots.ts) with a local headless browser (browser.server.ts),
 * and keeping them in the data folder.
 *
 * - Only pages someone picked: hosts ticked in the table or a host's details, or the pages a
 *   scan watch names. Nothing is taken by default.
 * - Each page must pass the same scope checks as a scan: the scope file when Lattice has one
 *   (always, for a watch), and the set's scope rules when the page sends them.
 * - The page may only load from its own host. Every request to any other host (a CDN, an
 *   analytics script, a redirect elsewhere) is held back and listed, never sent.
 * - Requests keep to the program's pace and carry its header.
 * - A page is kept again only when it looks different from the last image kept, and the
 *   folder has a size cap (`LATTICE_SHOTS_MB`, 500 by default): the oldest go first.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { dataDir, readJson, writeJson } from "@/lib/monitor/disk.server";
import { headerOf, pacer, programFromRules, type ProgramRules } from "@/lib/scan/program";
import { checkScope, parseScopeFile, type ScopeFile } from "@/lib/scan/scopefile";
import { loadScope, scopePath } from "@/lib/scan/scopefile.server";
import { parseTarget } from "@/lib/scan/target";
import { freePort, openBrowser, VIEW, type Browser } from "./browser.server";
import { distroRoutes, sameMachine, startProxy, type DistroProxy } from "./route.server";
import {
  looksDifferent,
  MAX_SHOT_URLS,
  shotUrl,
  type ShotEntry,
  type ShotReport,
  type ShotResult,
  type ShotVersion,
} from "./shots";

/** How long one page may take to load before it is taken as it is. */
const PAGE_MS = 20_000;
/** After load, how long to wait at most for the page to finish drawing itself. */
const SETTLE_MS = 10_000;
/** The network counts as quiet after this long with nothing loading. */
const QUIET_MS = 800;
/** A batch stops starting pages after this long. */
const DEADLINE_MS = 5 * 60_000;
const DEFAULT_CAP_MB = 500;

export type ShotAsk = {
  urls: string[];
  program?: ProgramRules;
  /** The set's scope rules from the page, for pages picked by hand. */
  pageRules?: string;
  /** Who asked: a person on the page, or a scan watch (which needs the scope file). */
  by: "you" | "watch";
};

type Index = { entries: Record<string, ShotEntry> };

const shotsDir = () => join(dataDir(), "shots");
const indexPath = () => join(shotsDir(), "index.json");
/** A page's folder name: made from its address by hashing, so it is always safe. */
const folderOf = (url: string) => createHash("sha256").update(url).digest("hex").slice(0, 16);
const fileOf = (url: string, at: string) =>
  join(shotsDir(), folderOf(url), `${new Date(at).getTime()}.jpg`);

async function readIndex(): Promise<Index> {
  const r = await readJson<Index>(indexPath());
  if (r.state === "unreadable") throw new Error(`The screenshot list can't be read (${r.error}).`);
  if (r.state === "missing" || !r.value?.entries) return { entries: Object.create(null) };
  return { entries: Object.assign(Object.create(null), r.value.entries) };
}

/** What is kept for these pages. */
export async function shotsFor(urls: string[]): Promise<ShotEntry[]> {
  const index = await readIndex();
  return urls.flatMap((u) => {
    const url = shotUrl(u);
    const e = url ? index.entries[url] : undefined;
    return e ? [e] : [];
  });
}

/** One kept image, as a data address for an <img>. Null when there is no such image. */
export async function shotImage(url: string, at: string): Promise<string | null> {
  const tidy = shotUrl(url);
  if (!tidy) return null;
  const index = await readIndex();
  // Only a version the list names: the file name is never built from the request alone.
  const v = index.entries[tidy]?.versions.find((x) => x.at === at);
  if (!v) return null;
  try {
    const bytes = await readFile(fileOf(tidy, v.at));
    return `data:image/jpeg;base64,${bytes.toString("base64")}`;
  } catch {
    return null;
  }
}

/** Why a page may not be loaded, or null when it may. */
function refusal(url: string, ask: ShotAsk, file: ScopeFile | null): string | null {
  const host = new URL(url).hostname;
  const t = parseTarget(host);
  if (!t.ok) return t.error;
  if (ask.by === "watch" || scopePath()) {
    const v = checkScope(t.target, "builtin", file, ask.by === "watch" ? "watch" : "scan");
    if (!v.ok) return v.reason;
  }
  if (ask.pageRules?.trim()) {
    const lines = programFromRules(ask.pageRules);
    const own = parseScopeFile(lines.rest);
    if (own.rules.length || own.problems.length || lines.problems.length) {
      const rules = { rules: own.rules, problems: [...own.problems, ...lines.problems] };
      const v = checkScope(t.target, "builtin", rules, "scan", "rules");
      if (!v.ok) return v.reason;
    }
  }
  return null;
}

type Taken =
  | {
      ok: true;
      jpeg: Buffer;
      hash: string;
      status?: number;
      title?: string;
      held: string[];
      /** Another name for the same machine that the page redirected to. */
      followed?: string;
    }
  | { ok: false; note: string };

const NET_ERRORS: Record<string, string> = {
  "net::ERR_NAME_NOT_RESOLVED": "The name doesn't resolve.",
  "net::ERR_CONNECTION_REFUSED": "Nothing answered on that port.",
  "net::ERR_CONNECTION_TIMED_OUT": "The connection timed out.",
  "net::ERR_TIMED_OUT": "The connection timed out.",
  "net::ERR_ADDRESS_UNREACHABLE": "The address can't be reached.",
};

const HASH_SCRIPT = (b64: string) => `(async () => {
  const img = new Image();
  img.src = "data:image/jpeg;base64,${b64}";
  await img.decode();
  const c = document.createElement("canvas");
  c.width = 16; c.height = 16;
  const x = c.getContext("2d");
  x.drawImage(img, 0, 0, 16, 16);
  const d = x.getImageData(0, 0, 16, 16).data;
  const g = [];
  for (let i = 0; i < d.length; i += 4) g.push(d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114);
  const avg = g.reduce((a, b) => a + b, 0) / g.length;
  let hex = "";
  for (let i = 0; i < 256; i += 4) {
    let n = 0;
    for (let j = 0; j < 4; j++) n = (n << 1) | (g[i + j] > avg ? 1 : 0);
    hex += n.toString(16);
  }
  return hex;
})()`;

/**
 * Load one page, its own host only, and take it. `follow` says whether the page may go on to
 * another name it redirects to (the same machine, and allowed by scope).
 */
async function capture(
  b: Browser,
  url: string,
  pace: () => Promise<void>,
  follow: (to: string) => Promise<boolean> = async () => false,
): Promise<Taken> {
  const host = new URL(url).hostname;
  // The page's own host, and a name it redirects to on the same machine (box.htb).
  const own = new Set([host]);
  let followed: string | undefined;
  const held = new Set<string>();
  let heldPage: string | undefined;
  let status: number | undefined;
  let loaded!: () => void;
  const load = new Promise<void>((r) => (loaded = r));
  // An app that draws itself with scripts (most of them now) is blank at "load": it is taken
  // once the network has been quiet for a moment, or after SETTLE_MS more.
  const inFlight = new Set<string>();
  let lastNet = Date.now();
  const offs = [
    b.on("Fetch.requestPaused", (p) => {
      const requestId = p.requestId as string;
      const req = p.request as { url: string };
      let to: string | null = null;
      try {
        const u = new URL(req.url);
        if (u.protocol === "http:" || u.protocol === "https:") to = u.hostname.toLowerCase();
        else if (u.protocol === "data:" || u.protocol === "blob:") to = host;
      } catch {
        // Not an address: held back.
      }
      const go = () =>
        void pace().then(() => b.send("Fetch.continueRequest", { requestId }).catch(() => {}));
      const stop = () => {
        if (to) held.add(to);
        if (p.resourceType === "Document" && to && !heldPage) heldPage = to;
        void b
          .send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" })
          .catch(() => {});
      };
      if (to && own.has(to)) return go();
      if (to && p.resourceType === "Document" && !followed && p.frameId === mainFrame) {
        const name = to;
        void follow(name)
          .catch(() => false)
          .then((yes) => {
            if (!yes) return stop();
            own.add(name);
            followed = name;
            go();
          });
        return;
      }
      stop();
    }),
    b.on("Network.responseReceived", (p) => {
      const r = p.response as { url: string; status: number };
      if (p.type === "Document") {
        try {
          if (own.has(new URL(r.url).hostname.toLowerCase())) status = r.status;
        } catch {
          // Ignore.
        }
      }
    }),
    b.on("Page.loadEventFired", () => loaded()),
    b.on("Network.requestWillBeSent", (p) => {
      inFlight.add(p.requestId as string);
      lastNet = Date.now();
    }),
    b.on("Network.loadingFinished", (p) => {
      inFlight.delete(p.requestId as string);
      lastNet = Date.now();
    }),
    b.on("Network.loadingFailed", (p) => {
      inFlight.delete(p.requestId as string);
      lastNet = Date.now();
    }),
  ];
  const mainFrame = await b
    .send<{ frameTree: { frame: { id: string } } }>("Page.getFrameTree")
    .then((t) => t.frameTree.frame.id)
    .catch(() => undefined);
  try {
    const nav = await b.send<{ errorText?: string }>("Page.navigate", { url });
    if (nav.errorText) {
      if (nav.errorText === "net::ERR_BLOCKED_BY_CLIENT" && heldPage)
        return {
          ok: false,
          note: `It sends visitors to ${heldPage}, which Lattice didn't follow: it isn't the same machine, or scope leaves it out.`,
        };
      return { ok: false, note: NET_ERRORS[nav.errorText] ?? `It didn't load (${nav.errorText}).` };
    }
    await Promise.race([load, new Promise((r) => setTimeout(r, PAGE_MS))]);
    const settleBy = Date.now() + SETTLE_MS;
    do await new Promise((r) => setTimeout(r, 250));
    while (Date.now() < settleBy && (inFlight.size > 0 || Date.now() - lastNet < QUIET_MS));
    await new Promise((r) => setTimeout(r, 300));
    const title = await b
      .send<{ result: { value?: unknown } }>("Runtime.evaluate", {
        expression: "document.title",
        returnByValue: true,
      })
      .then((r) => (typeof r.result.value === "string" ? r.result.value.trim().slice(0, 200) : ""))
      .catch(() => "");
    const shot = await b.send<{ data: string }>("Page.captureScreenshot", {
      format: "jpeg",
      quality: 70,
    });
    // Leave the page before anything else, so it sends nothing more.
    await b.send("Page.navigate", { url: "about:blank" }).catch(() => {});
    const h = await b.send<{ result: { value?: unknown }; exceptionDetails?: unknown }>(
      "Runtime.evaluate",
      { expression: HASH_SCRIPT(shot.data), awaitPromise: true, returnByValue: true },
    );
    const hash = typeof h.result.value === "string" ? h.result.value : "";
    if (!/^[0-9a-f]{64}$/.test(hash)) return { ok: false, note: "The image couldn't be read." };
    return {
      ok: true,
      jpeg: Buffer.from(shot.data, "base64"),
      hash,
      status,
      title: title || undefined,
      held: [...held].sort(),
      followed,
    };
  } finally {
    for (const off of offs) off();
  }
}

async function saveImage(path: string, bytes: Buffer): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  const temp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(temp, bytes);
  await rename(temp, path);
}

/** Keep the folder under its cap: older images of a page first, then the oldest pages. */
async function prune(index: Index): Promise<void> {
  const mb = Number(process.env.LATTICE_SHOTS_MB);
  const cap = (Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_CAP_MB) * 1024 * 1024;
  const all = Object.values(index.entries).flatMap((e) =>
    e.versions.map((v, i) => ({ e, v, newest: i === e.versions.length - 1 })),
  );
  let total = all.reduce((n, x) => n + x.v.bytes, 0);
  if (total <= cap) return;
  all.sort((a, b) => Number(a.newest) - Number(b.newest) || a.v.at.localeCompare(b.v.at));
  for (const x of all) {
    if (total <= cap) break;
    await rm(fileOf(x.e.url, x.v.at), { force: true });
    x.e.versions = x.e.versions.filter((v) => v !== x.v);
    total -= x.v.bytes;
  }
}

let busy = false;

/** Take the pages asked for. One batch at a time. */
export async function takeShots(ask: ShotAsk): Promise<ShotReport> {
  if (busy) throw new Error("Screenshots are already being taken. Try again when they finish.");
  busy = true;
  try {
    return await run(ask);
  } finally {
    busy = false;
  }
}

async function run(ask: ShotAsk): Promise<ShotReport> {
  const urls = [...new Set(ask.urls.map(shotUrl).filter((u): u is string => !!u))].slice(
    0,
    MAX_SHOT_URLS,
  );
  const file = ask.by === "watch" || scopePath() ? await loadScope() : null;
  const results: ShotResult[] = [];
  const go: string[] = [];
  for (const url of urls) {
    const why = refusal(url, ask, file);
    if (why) results.push({ url, state: "refused", note: why });
    else go.push(url);
  }
  let notReached = 0;
  if (!go.length) return { results, notReached };

  // Pages Windows can't reach but a running WSL distro can (a lab VPN in Kali) go through it.
  const routes = await distroRoutes(go);
  const groups = new Map<string | undefined, string[]>();
  for (const url of go) {
    const via = routes.get(url);
    groups.set(via, [...(groups.get(via) ?? []), url]);
  }
  const index = await readIndex();
  const stopAt = Date.now() + DEADLINE_MS;
  try {
    for (const [via, urls] of groups) {
      notReached += await batch(urls, via, ask, file, index, stopAt, results);
    }
  } finally {
    await prune(index);
    await writeJson(indexPath(), index);
  }
  return { results, notReached };
}

/** Take some pages with one browser, through a distro when `via` names one. */
async function batch(
  urls: string[],
  via: string | undefined,
  ask: ShotAsk,
  file: ScopeFile | null,
  index: Index,
  stopAt: number,
  results: ShotResult[],
): Promise<number> {
  let notReached = 0;
  let proxy: DistroProxy | undefined;
  let b: Browser;
  try {
    if (via) proxy = await startProxy(via, urls, await freePort());
    b = await openBrowser(proxy?.port);
  } catch (e) {
    proxy?.close();
    const note = e instanceof Error ? e.message : String(e);
    for (const url of urls) results.push({ url, state: "failed", note });
    return notReached;
  }
  const through = via ? `Loaded through ${via}: Windows can't reach it.` : undefined;
  const join2 = (...notes: (string | undefined)[]) => notes.filter(Boolean).join(" ") || undefined;
  try {
    await b.send("Page.enable");
    await b.send("Network.enable");
    await b.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
    await b.send("Security.setIgnoreCertificateErrors", { ignore: true });
    await b.send("Emulation.setDeviceMetricsOverride", {
      ...VIEW,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const header = headerOf(ask.program);
    if (header?.name.toLowerCase() === "user-agent")
      await b.send("Network.setUserAgentOverride", { userAgent: header.value });
    else if (header)
      await b.send("Network.setExtraHTTPHeaders", { headers: { [header.name]: header.value } });
    const pace = pacer(ask.program?.rate);

    for (const url of urls) {
      if (Date.now() > stopAt) {
        notReached += 1;
        continue;
      }
      const at = new Date().toISOString();
      const before = index.entries[url];
      let taken: Taken;
      try {
        // A redirect to another name is followed only to the same machine, inside scope.
        const from = new URL(url);
        const follow = async (to: string) => {
          const next = new URL(url);
          next.hostname = to;
          if (refusal(next.toString(), ask, file)) return false;
          return sameMachine(from.hostname.replace(/^\[|\]$/g, ""), to, via);
        };
        taken = await capture(b, url, pace, follow);
      } catch (e) {
        taken = { ok: false, note: e instanceof Error ? e.message : String(e) };
      }
      const entry: ShotEntry = before ?? { url, checkedAt: at, versions: [] };
      entry.checkedAt = at;
      if (!taken.ok) {
        entry.problem = taken.note;
        index.entries[url] = entry;
        results.push({ url, state: "failed", note: join2(taken.note, through) });
        continue;
      }
      delete entry.problem;
      const last = entry.versions.at(-1);
      const followNote = taken.followed
        ? `Followed its redirect to ${taken.followed}, the same machine.`
        : undefined;
      const heldNote = taken.held.length
        ? `Held back requests to ${taken.held.length} other ${taken.held.length === 1 ? "host" : "hosts"} (${taken.held.slice(0, 3).join(", ")}${taken.held.length > 3 ? ", …" : ""}).`
        : undefined;
      if (!looksDifferent(last?.hash, taken.hash)) {
        index.entries[url] = entry;
        results.push({ url, state: "same", note: join2(followNote, heldNote, through) });
        continue;
      }
      const v: ShotVersion = {
        at,
        hash: taken.hash,
        status: taken.status,
        title: taken.title,
        bytes: taken.jpeg.length,
      };
      await saveImage(fileOf(url, at), taken.jpeg);
      entry.versions.push(v);
      index.entries[url] = entry;
      results.push({
        url,
        state: last ? "changed" : "new",
        note: join2(followNote, heldNote, through),
      });
    }
  } finally {
    await b.close();
    proxy?.close();
  }
  return notReached;
}
