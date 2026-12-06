/**
 * Checking names that may be open to takeover (takeover.ts). For each name Lattice follows
 * its CNAME chain, then looks at where it ends: a name that doesn't exist on a service that
 * gives missing names away, or a page with the service's "no such site" text, is likely open.
 * It only looks: it never creates anything on the service.
 *
 * It asks DNS about the names and sends one or two web requests to each, keeping to the
 * program's pace and header, so it runs only when the person says they may test these hosts.
 * A name that resolves to a private address is not fetched.
 */
import http from "node:http";
import https from "node:https";
import {
  fingerprintIn,
  serviceFor,
  type TakeoverCheck,
  type TakeoverReport,
  type TakeoverService,
} from "@/lib/graph/takeover";
import {
  addressesOf,
  inTurn,
  mannersOf,
  newTrouble,
  records,
  type Manners,
  type Trouble,
} from "@/lib/scan/lookup.server";
import type { ProgramRules } from "@/lib/scan/program";
import { isPublicIp } from "@/lib/scan/target";

const TIMEOUT_MS = 6000;
const MAX_BODY = 256 * 1024;
const MAX_HOPS = 8;
const PARALLEL = 8;
/** A check stops starting names after this long, and says how many it didn't get to. */
const DEADLINE_MS = 60_000;

type Page = { status: number; body: string };

/** Where pages are asked for; tests point it at a local server. */
export type Net = { httpPort: number; httpsPort: number; mayFetch: (ip: string) => boolean };
const NET: Net = { httpPort: 80, httpsPort: 443, mayFetch: isPublicIp };

/** One GET for `/` on `name`, sent to `ip`. Null when nothing answers. */
async function fetchPage(
  ip: string,
  name: string,
  secure: boolean,
  m: Manners,
  net: Net,
): Promise<Page | null> {
  await m.pace();
  return new Promise((resolve) => {
    const lib = secure ? https : http;
    const req = lib.request(
      {
        host: ip,
        port: secure ? net.httpsPort : net.httpPort,
        path: "/",
        method: "GET",
        servername: secure ? name : undefined,
        rejectUnauthorized: false,
        headers: { Host: name, ...m.headers },
        timeout: TIMEOUT_MS,
        agent: false,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
          if (body.length > MAX_BODY) res.destroy();
        });
        const done = () => resolve({ status: res.statusCode ?? 0, body });
        res.on("end", done);
        res.on("close", done);
        res.on("error", done);
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
    req.end();
  });
}

/** The name and the names its CNAMEs lead to, in order. */
async function chainOf(name: string, trouble: Trouble): Promise<string[]> {
  const chain = [name];
  let at = name;
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    const [next] = await records(at, "CNAME", trouble);
    const clean = next?.trim().toLowerCase().replace(/\.$/, "");
    if (!clean || chain.includes(clean)) break;
    chain.push(clean);
    at = clean;
  }
  return chain;
}

const titleOf = (body: string) =>
  body
    .match(/<title[^>]*>([^<]{0,200})/i)?.[1]
    ?.replace(/\s+/g, " ")
    .trim() ?? "";

async function checkOne(
  name: string,
  trouble: Trouble,
  m: Manners,
  net: Net,
): Promise<TakeoverCheck> {
  const chain = await chainOf(name, trouble);
  const result = (
    verdict: TakeoverCheck["verdict"],
    evidence: string,
    service?: TakeoverService,
  ): TakeoverCheck => ({
    name,
    verdict,
    chain,
    evidence,
    ...(service ? { service: service.name, ...(service.edge ? { edge: true } : {}) } : {}),
  });
  if (trouble.dns) return result("unknown", "DNS couldn't be asked, so nothing is known.");
  const end = chain[chain.length - 1];
  const service = chain
    .slice(1)
    .map(serviceFor)
    .find((s): s is TakeoverService => Boolean(s));
  if (chain.length === 1) {
    return result(
      "gone",
      trouble.missing.has(name)
        ? `${name} no longer exists.`
        : `${name} no longer points (CNAME) anywhere.`,
    );
  }
  if (!service) {
    return result("gone", `Points at ${end}, which isn't on a service Lattice knows to check.`);
  }
  const addresses = await addressesOf(end, trouble);
  if (trouble.dns) return result("unknown", "DNS stopped answering partway.", service);
  if (!addresses.length) {
    const missing = trouble.missing.has(end);
    if (service.nxdomain) {
      return result(
        "likely",
        `Points at ${end} on ${service.name}, which ${missing ? "doesn't exist (NXDOMAIN)" : "has no address"}. Whoever creates it on ${service.name} may serve pages on ${name}.`,
        service,
      );
    }
    return result(
      "unknown",
      `Points at ${end} on ${service.name}, which ${missing ? "doesn't exist" : "has no address"}; ${service.name} may not let anyone create it. Worth a look by hand.`,
      service,
    );
  }
  if (!service.fingerprints.length) {
    return result("fine", `${end} exists on ${service.name}, so the name is in use.`, service);
  }
  const ip = addresses.find((a) => !a.includes(":")) ?? addresses[0];
  if (!net.mayFetch(ip)) {
    return result(
      "unknown",
      `${end} is at a private address (${ip}), so it wasn't fetched.`,
      service,
    );
  }
  let answered: Page | null = null;
  for (const secure of [true, false]) {
    const page = await fetchPage(ip, name, secure, m, net);
    if (!page) continue;
    answered ??= page;
    const found = fingerprintIn(service, page.body);
    if (found) {
      return result(
        "likely",
        `${secure ? "HTTPS" : "HTTP"} for ${name} gets ${service.name}'s page for a site nobody has: "${found}".`,
        service,
      );
    }
  }
  if (!answered) {
    return result("unknown", `Nothing answered at ${ip} on port 443 or 80.`, service);
  }
  const title = titleOf(answered.body);
  return result(
    "fine",
    `${service.name} serves a site for it (status ${answered.status}${title ? `, "${title.slice(0, 80)}"` : ""}).`,
    service,
  );
}

export async function checkTakeovers(
  names: string[],
  program?: ProgramRules,
  net: Net = NET,
): Promise<TakeoverReport> {
  const stopAt = Date.now() + DEADLINE_MS;
  const m = mannersOf(program, "Mozilla/5.0 (Lattice takeover check)");
  const trouble = newTrouble();
  const checked: TakeoverCheck[] = [];
  let notReached = 0;
  await inTurn([...new Set(names)], PARALLEL, async (name) => {
    if (Date.now() > stopAt) {
      notReached += 1;
      return;
    }
    checked.push(await checkOne(name, trouble, m, net));
  });
  const order = { likely: 0, unknown: 1, fine: 2, gone: 3 };
  checked.sort((a, b) => order[a.verdict] - order[b.verdict] || a.name.localeCompare(b.name));
  return { checked, notReached, dnsTrouble: trouble.dns };
}
