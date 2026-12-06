/**
 * A program's rules of engagement: the most requests a second it allows, and a header it
 * wants on every request (often `X-Bug-Bounty: <handle>` or a User-Agent naming you). Kept
 * per set with the scope rules, sent with each scan and check, and applied as far as each
 * tool can:
 *
 *   built-in scanner   both: it paces every probe and sends the header with each page it reads
 *   nmap               the rate (--max-rate); a User-Agent header goes to its web scripts, any
 *                      other header can't be sent
 *   BBOT               the header (web.http_headers, or web.user_agent); BBOT has no rate
 *                      setting, so the rate caps how many web probes run at once
 *   Lattice's checks   both (the origin search, and checks added later)
 *
 * What a tool can't do is said under Start, never left to be assumed.
 */

export const MAX_RATE = 1000;

export type ProgramRules = {
  /** Most requests a second, as a whole number. */
  rate?: number;
  /** The header as typed, `Name: value`. */
  header?: string;
};

export type Header = { name: string; value: string };

const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
/**
 * Printable ASCII without quotes or backslashes: the value goes into BBOT's settings and
 * nmap's script arguments inside quotes, and into an HTTP header as it is.
 */
const HEADER_VALUE = /^[\x20-\x7e]{1,200}$/;
const QUOTES = /['"\\]/;
/** Headers a program can't ask for: they would break the request or say where it goes. */
const RESERVED = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "upgrade",
  "te",
  "trailer",
  "proxy-authorization",
  "cookie",
  "authorization",
]);

export type HeaderCheck = { ok: true; header: Header } | { ok: false; error: string };

/** A header as typed: `Name: value`. */
export function parseHeader(text: string): HeaderCheck {
  const at = text.indexOf(":");
  if (at < 0)
    return { ok: false, error: "Write the header as Name: value, like X-Bug-Bounty: you." };
  const name = text.slice(0, at).trim();
  const value = text.slice(at + 1).trim();
  if (!HEADER_NAME.test(name))
    return { ok: false, error: "A header name is letters, digits and dashes, like X-Bug-Bounty." };
  if (RESERVED.has(name.toLowerCase()))
    return { ok: false, error: `${name} can't be set here: Lattice sets it itself.` };
  if (!value) return { ok: false, error: `Give ${name} a value.` };
  if (!HEADER_VALUE.test(value) || QUOTES.test(value))
    return {
      ok: false,
      error:
        "The value can use letters, digits, spaces and punctuation, but no quotes or backslashes.",
    };
  return { ok: true, header: { name, value } };
}

export function rateProblem(rate: number | undefined): string | null {
  if (rate == null) return null;
  if (!Number.isInteger(rate) || rate < 1 || rate > MAX_RATE)
    return `The rate is a whole number of requests a second, from 1 to ${MAX_RATE}.`;
  return null;
}

/** The rules with anything empty left out, or nothing at all. */
export function tidyProgram(p: ProgramRules | undefined): ProgramRules | undefined {
  if (!p) return undefined;
  const out: ProgramRules = {};
  if (p.rate != null && !rateProblem(p.rate)) out.rate = p.rate;
  if (p.header?.trim() && parseHeader(p.header).ok) out.header = p.header.trim();
  return out.rate != null || out.header ? out : undefined;
}

export function headerOf(p: ProgramRules | undefined): Header | null {
  if (!p?.header) return null;
  const parsed = parseHeader(p.header);
  return parsed.ok ? parsed.header : null;
}

const isUserAgent = (h: Header) => h.name.toLowerCase() === "user-agent";

/** nmap's arguments for the rules. Its web scripts only take a User-Agent. */
export function nmapProgramArgs(p: ProgramRules | undefined, runsScripts: boolean): string[] {
  const args: string[] = [];
  if (p?.rate != null) args.push("--max-rate", String(p.rate));
  const header = headerOf(p);
  if (header && isUserAgent(header) && runsScripts)
    args.push("--script-args", `http.useragent="${header.value}"`);
  return args;
}

/** Most web probes BBOT's httpx runs at once by default. */
const BBOT_HTTPX_THREADS = 50;

/** BBOT settings (each one `-c` value) for the rules. */
export function bbotProgramConfig(p: ProgramRules | undefined): string[] {
  const config: string[] = [];
  const header = headerOf(p);
  if (header) {
    config.push(
      isUserAgent(header)
        ? `web.user_agent='${header.value}'`
        : `web.http_headers={${header.name}: '${header.value}'}`,
    );
  }
  if (p?.rate != null) config.push(`modules.httpx.threads=${Math.min(p.rate, BBOT_HTTPX_THREADS)}`);
  return config;
}

/** What a tool can't do of the rules, said plainly under Start. */
export function programNotes(
  engine: "builtin" | "nmap" | "bbot",
  p: ProgramRules | undefined,
  runsScripts = false,
): string[] {
  const notes: string[] = [];
  const header = headerOf(p);
  if (engine === "nmap" && header) {
    if (!isUserAgent(header))
      notes.push(`nmap can't send ${header.name}: its requests go without it.`);
    else if (!runsScripts)
      notes.push("This nmap profile reads no web pages, so no User-Agent is sent.");
  }
  if (engine === "bbot" && p?.rate != null)
    notes.push(
      `BBOT has no requests-a-second setting: Lattice runs at most ${Math.min(p.rate, BBOT_HTTPX_THREADS)} of its web probes at once instead.`,
    );
  return notes;
}

/**
 * Spaces out starts to at most `rate` a second, for Lattice's own requests. Each call waits
 * its turn; with no rate it returns at once.
 */
export function pacer(rate: number | undefined): () => Promise<void> {
  if (!rate) return () => Promise.resolve();
  const gap = 1000 / rate;
  let next = 0;
  return () => {
    const now = Date.now();
    const at = Math.max(now, next);
    next = at + gap;
    return at > now ? new Promise((r) => setTimeout(r, at - now)) : Promise.resolve();
  };
}

/**
 * The program's rules written into the scope rules, one per line, so they go wherever the
 * rules go (sets, projects, backups, shared maps):
 *
 *   @rate 5                    at most 5 requests a second
 *   @header X-Bug-Bounty: me   a header to send with every request
 *
 * `rest` is the text with those lines blanked (not removed, so a rule's line number stays
 * the same), for the scope rules' own reader.
 */
export function programFromRules(text: string): {
  program?: ProgramRules;
  problems: string[];
  rest: string;
} {
  const program: ProgramRules = {};
  const problems: string[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    const m = raw.match(/^\s*@([a-z]+)\b\s*(.*?)\s*$/i);
    if (!m) return;
    lines[i] = "";
    const [, word, rest] = m;
    const where = `Line ${i + 1}`;
    if (word.toLowerCase() === "rate") {
      const n = Number(rest.replace(/\s*(\/\s*s|a second|per second|rps)$/i, ""));
      const problem = rateProblem(n);
      if (!rest || problem) problems.push(`${where}: ${problem ?? "give @rate a number."}`);
      else program.rate = n;
    } else if (word.toLowerCase() === "header") {
      const parsed = parseHeader(rest);
      if (!parsed.ok) problems.push(`${where}: ${parsed.error}`);
      else program.header = `${parsed.header.name}: ${parsed.header.value}`;
    } else {
      problems.push(`${where}: @${word} isn't a program rule. Use @rate or @header.`);
    }
  });
  return { program: tidyProgram(program), problems, rest: lines.join("\n") };
}

/** The program's rules in a few words, for the rules editor. */
export function describeProgram(p: ProgramRules | undefined): string | null {
  if (!p) return null;
  const header = headerOf(p);
  return [
    p.rate != null ? `at most ${p.rate} requests a second` : "",
    header ? `sends ${header.name}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
