/**
 * Subdomain takeover: a name that points (CNAME) at a hosting service where the thing it
 * points at no longer exists. Whoever creates that thing on the service may then serve pages
 * on the name. Lattice notices these in scans it already has (the free pass, no requests) and
 * can check them on request (takeover.server.ts). It never claims anything.
 *
 * The services are a short list from public research on which platforms let anyone take a
 * name that was left behind, with the page each one shows for a name nobody has. It is never
 * complete, and platforms change: a match is a lead to check by hand, not a finding.
 */
import type { GraphData, GraphNode } from "@/lib/graph/types";

export type TakeoverService = {
  name: string;
  /** The names it hosts, matched against where a CNAME points. */
  match: RegExp;
  /** Text its "no such site" page shows. */
  fingerprints: string[];
  /**
   * The service gives the missing name to whoever asks for it, so a CNAME pointing at a name
   * that doesn't exist is enough on its own.
   */
  nxdomain?: boolean;
  /** Takeover works only sometimes (the service checks ownership, or needs a paid plan). */
  edge?: boolean;
};

export const SERVICES: TakeoverService[] = [
  {
    name: "Amazon S3",
    match: /(^|\.)s3[.-]([a-z0-9-]+\.)*amazonaws\.com$/,
    fingerprints: ["NoSuchBucket", "The specified bucket does not exist"],
  },
  {
    name: "Google Cloud Storage",
    match: /(^|\.)(c\.)?storage\.googleapis\.com$/,
    fingerprints: ["NoSuchBucket", "The specified bucket does not exist"],
  },
  {
    name: "GitHub Pages",
    match: /\.github\.io$/,
    fingerprints: ["There isn't a GitHub Pages site here"],
  },
  {
    name: "Heroku",
    match: /\.(herokuapp|herokudns|herokussl)\.com$/,
    fingerprints: ["No such app", "no-such-app.html"],
    nxdomain: true,
  },
  {
    name: "Microsoft Azure",
    match:
      /\.(cloudapp\.net|cloudapp\.azure\.com|azurewebsites\.net|blob\.core\.windows\.net|azure-api\.net|azurehdinsight\.net|azureedge\.net|azurecontainer\.io|database\.windows\.net|azuredatalakestore\.net|search\.windows\.net|azurecr\.io|redis\.cache\.windows\.net|servicebus\.windows\.net|trafficmanager\.net|azurestaticapps\.net|azurefd\.net)$/,
    fingerprints: [],
    nxdomain: true,
  },
  {
    name: "AWS Elastic Beanstalk",
    match: /\.elasticbeanstalk\.com$/,
    fingerprints: [],
    nxdomain: true,
  },
  {
    name: "Shopify",
    match: /\.myshopify\.com$/,
    fingerprints: ["Sorry, this shop is currently unavailable"],
    edge: true,
  },
  {
    name: "Fastly",
    match: /\.fastly\.net$/,
    fingerprints: ["Fastly error: unknown domain"],
    edge: true,
  },
  {
    name: "Pantheon",
    match: /\.pantheonsite\.io$/,
    fingerprints: ["The gods are wise, but do not know of the site which you seek"],
  },
  {
    name: "Tumblr",
    match: /^domains\.tumblr\.com$/,
    fingerprints: ["Whatever you were looking for doesn't currently exist at this address"],
  },
  { name: "WordPress.com", match: /\.wordpress\.com$/, fingerprints: ["Do you want to register"] },
  {
    name: "Ghost",
    match: /\.ghost\.io$/,
    fingerprints: ["Failed to resolve DNS path for this host"],
  },
  { name: "Surge", match: /\.surge\.sh$/, fingerprints: ["project not found"] },
  { name: "Bitbucket", match: /\.bitbucket\.io$/, fingerprints: ["Repository not found"] },
  {
    name: "Netlify",
    match: /\.netlify\.(app|com)$/,
    fingerprints: ["Not Found - Request ID"],
    edge: true,
  },
  {
    name: "Vercel",
    match: /\.(vercel\.app|now\.sh)$|^cname\.vercel-dns\.com$/,
    fingerprints: ["DEPLOYMENT_NOT_FOUND", "The deployment could not be found"],
    edge: true,
  },
  { name: "Zendesk", match: /\.zendesk\.com$/, fingerprints: ["Help Center Closed"] },
  { name: "ReadMe", match: /\.readme\.io$/, fingerprints: ["Project doesnt exist... yet!"] },
  {
    name: "Help Scout",
    match: /\.helpscoutdocs\.com$/,
    fingerprints: ["No settings were found for this company:"],
  },
  {
    name: "Strikingly",
    match: /\.strikinglydns\.com$/,
    fingerprints: ["But if you're looking to build your own website"],
  },
  {
    name: "Uberflip",
    match: /\.uberflip\.com$/,
    fingerprints: ["The URL you've accessed does not provide a hub"],
  },
  {
    name: "Agile CRM",
    match: /\.agilecrm\.com$/,
    fingerprints: ["Sorry, this page is no longer available"],
  },
  {
    name: "ngrok",
    match: /\.ngrok\.(io|app)$|\.ngrok-free\.app$/,
    fingerprints: ["ERR_NGROK_3200"],
  },
  {
    name: "Canny",
    match: /\.canny\.io$/,
    fingerprints: ["Company Not Found", "There is no such company"],
  },
  {
    name: "Pingdom",
    match: /^stats\.pingdom\.com$/,
    fingerprints: ["Sorry, couldn't find the status page"],
  },
  {
    name: "Webflow",
    match: /^proxy(-ssl)?\.webflow\.com$/,
    fingerprints: ["The page you are looking for doesn't exist or has been moved"],
    edge: true,
  },
  {
    name: "Unbounce",
    match: /\.unbouncepages\.com$/,
    fingerprints: ["The requested URL was not found on this server"],
    edge: true,
  },
  {
    name: "LaunchRock",
    match: /\.launchrock\.com$/,
    fingerprints: ["It looks like you may have taken a wrong turn somewhere"],
  },
  { name: "Hatena Blog", match: /\.hatenablog\.com$/, fingerprints: ["404 Blog is not found"] },
  {
    name: "JetBrains YouTrack",
    match: /\.myjetbrains\.com$/,
    fingerprints: ["is not a registered InCloud YouTrack"],
  },
  {
    name: "Helpjuice",
    match: /\.helpjuice\.com$/,
    fingerprints: ["We could not find what you're looking for"],
  },
  {
    name: "Feedpress",
    match: /\.redirect\.feedpress\.me$/,
    fingerprints: ["The feed has not been found"],
  },
  {
    name: "Campaign Monitor",
    match: /^cname\.createsend\.com$/,
    fingerprints: ["Trying to access your account?"],
  },
];

const cleanName = (name: string) => name.trim().toLowerCase().replace(/\.$/, "");

/** The service a CNAME target belongs to, if it is one on the list. */
export function serviceFor(target: string): TakeoverService | null {
  const name = cleanName(target);
  if (!name) return null;
  return SERVICES.find((s) => s.match.test(name)) ?? null;
}

/** The service's "no such site" text found in a page, if any. */
export function fingerprintIn(service: TakeoverService, body: string): string | null {
  return service.fingerprints.find((f) => body.includes(f)) ?? null;
}

/** Lattice's own module name, on the findings it adds for dangling names. */
export const TAKEOVER_MODULE = "lattice-takeover";

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
const isIp = (v: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(v) || /^[0-9a-f:]+:[0-9a-f:]*$/i.test(v);

/** The names a DNS_NAME event points at (BBOT's `dns_children.CNAME`). */
export function cnamesOf(event: Rec): string[] {
  const children = rec(event.dns_children);
  return [...new Set(strings(children?.CNAME).map(cleanName).filter(Boolean))].slice(0, 4);
}

/** The finding's title, the same every run, so Changes knows it again. */
export const takeoverTitle = (service: string) => `Possible subdomain takeover (${service})`;

/**
 * The finding Lattice adds for a DNS_NAME event that points at a service on the list which
 * gives missing names to whoever asks, when the name had no address in that scan: the thing
 * it points at is gone. Nothing for any other event.
 */
export function takeoverEvents(event: Rec): Rec[] {
  if (event.type !== "DNS_NAME" || typeof event.data !== "string") return [];
  const name = cleanName(event.data);
  if (!name) return [];
  const children = rec(event.dns_children);
  const hasAddress =
    strings(children?.A).length > 0 ||
    strings(children?.AAAA).length > 0 ||
    strings(event.resolved_hosts).some((h) => isIp(h.trim()));
  if (hasAddress) return [];
  for (const target of cnamesOf(event)) {
    const service = serviceFor(target);
    if (!service?.nxdomain) continue;
    return [
      {
        type: "VULNERABILITY",
        id: `${TAKEOVER_MODULE}:${name}`,
        data: {
          host: name,
          severity: "MEDIUM",
          name: takeoverTitle(service.name),
          description: `${name} points (CNAME) at ${target} on ${service.name}, which had no address in this scan. If that name is free on ${service.name}, whoever creates it there may serve pages on ${name}. Lattice hasn't checked: confirm it by hand before reporting.`,
        },
        host: name,
        parent: typeof event.id === "string" ? event.id : undefined,
        tags: ["takeover"],
        module: TAKEOVER_MODULE,
        scope_distance: event.scope_distance,
      },
    ];
  }
  return [];
}

/** How sure Lattice is. */
export type TakeoverLevel = "candidate" | "likely";

/** A name on the map that may be open to takeover, from what the scans already say. */
export type TakeoverLead = {
  name: string;
  /** The host node it is drawn as. */
  nodeId: string;
  target?: string;
  service?: string;
  edge?: boolean;
  level: TakeoverLevel;
  /** Why it is listed, in a sentence. */
  why: string;
};

/** A finding that is about a takeover, from Lattice, BBOT's baddns or a nuclei template. */
function aboutTakeover(n: GraphNode): boolean {
  if (n.kind !== "finding") return false;
  if (n.facts.some((f) => f.k === "Module" && /^(lattice-takeover|baddns)/i.test(f.v))) return true;
  const text = `${n.label} ${n.summary} ${n.facts.map((f) => f.v).join(" ")}`;
  return /takeover|dangling/i.test(text);
}

const fact = (n: GraphNode, k: string) => n.facts.find((f) => f.k === k)?.v ?? "";

/** Most leads listed: past this they are the noise of a huge scan. */
const MAX_LEADS = 500;

/**
 * Names on the map that may be open to takeover: a CNAME at a service on the list
 * (candidate), made likely when the name had no address and the service gives missing names
 * away, or when a scanner reported a takeover on it. Likely first.
 */
export function takeoverLeads(graph: GraphData): TakeoverLead[] {
  const byName = new Map<string, TakeoverLead>();
  const nodeOf = new Map<string, GraphNode>();
  for (const n of graph.nodes) {
    if (n.id.startsWith("dns:")) nodeOf.set(n.id.slice(4), n);
  }
  for (const [name, n] of nodeOf) {
    const cnames = fact(n, "CNAME").split(", ").filter(Boolean);
    for (const target of cnames) {
      const service = serviceFor(target);
      if (!service) continue;
      const dangling = !fact(n, "Addresses");
      const likely = dangling && Boolean(service.nxdomain);
      byName.set(name, {
        name,
        nodeId: n.id,
        target,
        service: service.name,
        edge: service.edge,
        level: likely ? "likely" : "candidate",
        why: likely
          ? `Points at ${target} on ${service.name} and had no address.`
          : dangling
            ? `Points at ${target} on ${service.name} and had no address; ${service.name} may still answer for it.`
            : `Points at ${target} on ${service.name}, which is open to takeover when the site there is deleted.`,
      });
      break;
    }
  }
  for (const n of graph.nodes) {
    if (!aboutTakeover(n)) continue;
    const name = cleanName(fact(n, "Host"));
    const host = nodeOf.get(name);
    if (!name || !host) continue;
    const have = byName.get(name);
    const module = fact(n, "Module");
    if (have?.level === "likely") continue;
    byName.set(name, {
      ...(have ?? { name, nodeId: host.id }),
      level: "likely",
      why:
        module === TAKEOVER_MODULE && have
          ? have.why
          : `${module || "A scanner"} reported a possible takeover: ${n.label}.`,
    });
  }
  return [...byName.values()]
    .sort((a, b) =>
      a.level === b.level ? a.name.localeCompare(b.name) : a.level === "likely" ? -1 : 1,
    )
    .slice(0, MAX_LEADS);
}

/** What a check found for one name. */
export type TakeoverVerdict = "likely" | "fine" | "gone" | "unknown";

export type TakeoverCheck = {
  name: string;
  verdict: TakeoverVerdict;
  /** The CNAME chain, from the name to where it ends. */
  chain: string[];
  service?: string;
  edge?: boolean;
  /** What was seen, in a sentence. */
  evidence: string;
};

export type TakeoverReport = {
  checked: TakeoverCheck[];
  /** Names not checked because the time ran out. */
  notReached: number;
  /** DNS couldn't be asked at all, so "unknown" answers say nothing. */
  dnsTrouble: boolean;
};

/** Most names checked in one go. */
export const MAX_TAKEOVER_NAMES = 200;

const VERDICT: Record<TakeoverVerdict, string> = {
  likely: "likely open",
  unknown: "couldn't tell",
  fine: "in use",
  gone: "no longer a lead",
};

/** What to show for a name: the check's answer when there is one, else the scan's. */
export function takeoverState(lead: TakeoverLead | undefined, check: TakeoverCheck | undefined) {
  if (check) {
    return {
      label: VERDICT[check.verdict],
      hot: check.verdict === "likely",
      text: check.evidence,
      // What the check saw, not what the scan said: the name may point elsewhere now.
      service: check.service,
      edge: check.edge,
      checked: true,
    };
  }
  if (!lead) return null;
  return {
    label: lead.level === "likely" ? "likely open" : "to check",
    hot: lead.level === "likely",
    text: lead.why,
    service: lead.service,
    edge: lead.edge,
    checked: false,
  };
}
