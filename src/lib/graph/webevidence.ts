/**
 * What a web scan saw on a site, kept when its pages fold into one node: page titles, status
 * codes and paths. BBOT writes them on its HTTP_RESPONSE events (and httpx on each line),
 * which are bulky and never drawn as nodes, so the few fields wanted are read from the line
 * and the rest is left unparsed.
 *
 * The fact named "Title" is what the host table's login-page check reads; keep that name.
 */
import { marksAsFacts, marksOf, type Marks } from "@/lib/graph/lookalike";
import type { Fact } from "@/lib/graph/types";

/** Most sites that keep evidence, and most things kept per site. */
const MAX_SITES = 20_000;
const MAX_PATHS = 200;
const MAX_TITLES = 20;

export type WebPage = {
  /** The page's address; the path is read from it. */
  url: string;
  title?: string;
  status?: number;
  /** Its certificate, page, favicon and TLS fingerprints (lookalike.ts). */
  marks?: Marks;
};

type Site = {
  /** path → status code (0 when none was said). */
  paths: Map<string, number>;
  /** title → how many pages had it. */
  titles: Map<string, number>;
  /** The title of the site's front page, which stands for the site. */
  front?: string;
  /** Fingerprints: the certificate, favicon and TLS setup from any page, the page hash from the front page. */
  marks: Marks;
};

export function originOfUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch {
    return null;
  }
}

function clip(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export class WebEvidence {
  private sites = new Map<string, Site>();

  add(page: WebPage): void {
    let url: URL;
    try {
      url = new URL(page.url);
    } catch {
      return;
    }
    const origin = originOfUrl(page.url);
    if (!origin) return;
    let site = this.sites.get(origin);
    if (!site) {
      if (this.sites.size >= MAX_SITES) return;
      site = { paths: new Map(), titles: new Map(), marks: {} };
      this.sites.set(origin, site);
    }
    const path = url.pathname || "/";
    const status = page.status && page.status >= 100 && page.status <= 599 ? page.status : 0;
    if (site.paths.has(path)) {
      if (status && !site.paths.get(path)) site.paths.set(path, status);
    } else if (site.paths.size < MAX_PATHS) site.paths.set(path, status);
    const { page: body, ...rest } = page.marks ?? {};
    site.marks = { ...rest, ...site.marks };
    if (body && path === "/" && !site.marks.page) site.marks.page = body;
    const title = page.title ? clip(page.title, 120) : "";
    if (title && (site.titles.has(title) || site.titles.size < MAX_TITLES)) {
      site.titles.set(title, (site.titles.get(title) ?? 0) + 1);
      if (path === "/" && !site.front) site.front = title;
    }
  }

  /** The facts for a site's node: title, other titles, status codes and paths. */
  facts(origin: string): Fact[] {
    const site = this.sites.get(origin);
    if (!site) return [];
    const facts: Fact[] = [];
    const titles = [...site.titles.keys()];
    const main = site.front ?? titles[0];
    if (main) facts.push({ k: "Title", v: main });
    const others = titles.filter((t) => t !== main);
    if (others.length) {
      const shown = others.slice(0, 3).map((t) => clip(t, 60));
      facts.push({
        k: "Other titles",
        v:
          others.length > 3
            ? `${shown.join(" · ")} · and ${others.length - 3} more`
            : shown.join(" · "),
      });
    }
    const codes = new Map<number, number>();
    for (const status of site.paths.values()) {
      if (status) codes.set(status, (codes.get(status) ?? 0) + 1);
    }
    if (codes.size) {
      facts.push({
        k: "Status codes",
        v: [...codes]
          .sort((a, b) => a[0] - b[0])
          .map(([code, n]) => (site.paths.size > 1 ? `${code} (${n})` : String(code)))
          .join(", "),
      });
    }
    facts.push(...marksAsFacts(site.marks));
    const paths = [...site.paths.keys()];
    // Only the front page: the node's own URL already says it.
    if (paths.length > 1 || paths[0] !== "/") {
      const shown = paths.slice(0, 12).map((p) => clip(p, 80));
      facts.push({
        k: "Paths",
        v:
          paths.length > 12
            ? `${shown.join(", ")} and ${paths.length - 12} more`
            : shown.join(", "),
      });
    }
    return facts;
  }
}

/** A value in a JSON line, whether a string or a whole number, read without parsing the line. */
function field(line: string, key: string): string | number | undefined {
  const m = line.match(new RegExp(`(?<!\\\\)"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|\\d+)`));
  if (!m) return undefined;
  if (m[1][0] === '"') {
    try {
      return JSON.parse(m[1]) as string;
    } catch {
      return undefined;
    }
  }
  return Number(m[1]);
}

/**
 * The page an HTTP_RESPONSE line describes, without parsing the line: its body can be
 * megabytes. Only the address, title and status code are looked for.
 */
export function pageOfLine(line: string): WebPage | null {
  const url = field(line, "url");
  if (typeof url !== "string") return null;
  const title = field(line, "title");
  const status = field(line, "status_code");
  // httpx's fingerprints, where it was asked for them: tls.fingerprint_hash.sha1 is the only
  // "sha1" in its records. Lattice's slim line keeps them under its own names.
  const marks = marksOf({
    cert_sha1: field(line, "cert_sha1") ?? field(line, "sha1"),
    body_sha256: field(line, "body_sha256"),
    favicon: field(line, "favicon"),
    jarm: field(line, "jarm") ?? field(line, "jarm_hash"),
  });
  return {
    url,
    ...(typeof title === "string" && title ? { title } : {}),
    ...(typeof status === "number" ? { status } : {}),
    ...(Object.keys(marks).length ? { marks } : {}),
  };
}

/** The small line kept in place of an HTTP_RESPONSE line, or null when it says nothing wanted. */
export function slimResponse(line: string): string | null {
  const page = pageOfLine(line);
  if (!page || (!page.title && !page.status && !page.marks)) return null;
  const m = page.marks ?? {};
  return JSON.stringify({
    type: "HTTP_RESPONSE",
    data: {
      url: page.url,
      title: page.title,
      status_code: page.status,
      cert_sha1: m.cert,
      body_sha256: m.page,
      favicon: m.favicon,
      jarm: m.jarm,
    },
  });
}
