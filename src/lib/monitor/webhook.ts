/**
 * The one alert channel: a webhook, one message per run. Discord, ntfy or plain JSON.
 * The default message carries counts only; one setting adds the names of new hosts.
 * Anything that came out of a scan is stripped of control and direction-changing
 * characters, shown as code (so it cannot become a link or formatting), and never able
 * to mention anyone.
 */
import { rank } from "@/lib/monitor/importance";
import { emptyTally, type Change, type Tally } from "@/lib/monitor/inventory";

export type WebhookKind = "discord" | "ntfy" | "json";

export type WebhookConfig = {
  url: string;
  kind: WebhookKind;
  /** Add the names of new things (hosts, findings, web origins) to the message. */
  names: boolean;
  /** One message a day for every watch, instead of one per run. */
  digest?: boolean;
};

/** One change in a message, for the setting that names them. */
export type NoteItem = Pick<Change, "type" | "kind" | "label" | "severity">;

/** What one run found, kept until its message has gone out. */
export type RunNote = {
  watch: string;
  subject: string;
  scan: string;
  at: number;
  baseline: boolean;
  hosts: number;
  ports: number;
  tally: Tally;
  /** Names of new hosts, for the setting that includes them. */
  newNames: string[];
  /** The new things in this run, most important first, for the same setting. */
  items?: NoteItem[];
  attempts?: number;
  /** A plain notice about the watch itself (such as repeated failures), sent instead of counts. */
  notice?: string;
};

const MAX_NAMES = 20;

/** Control characters, and the ones that reorder or hide text (bidi marks and overrides). */
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001F\u007F-\u009F\u061C\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF]/g;

/** One line of plain, printable text, cut to `max` characters. */
export function cleanText(value: string, max = 120): string {
  const flat = value.replace(UNSAFE, " ").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** The kind of webhook a URL most likely is, when the settings don't say. */
export function guessKind(url: string): WebhookKind {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (/(^|\.)discord(app)?\.com$/.test(host)) return "discord";
    if (/(^|\.)ntfy\./.test(host) || host === "ntfy.sh") return "ntfy";
  } catch {
    /* fall through */
  }
  return "json";
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The counts of a run as short phrases, most important first, leaving out what is zero. */
export function summaryParts(t: Tally): string[] {
  const parts: string[] = [];
  const n = (v: number | undefined) => v ?? 0;
  if (n(t.newFindings)) {
    const high = n(t.highFindings) ? ` (${t.highFindings} high)` : "";
    parts.push(`${plural(n(t.newFindings), "new finding")}${high}`);
  }
  if (n(t.newWeb)) parts.push(plural(n(t.newWeb), "new web origin"));
  if (t.newHosts) parts.push(plural(t.newHosts, "new host"));
  if (t.newPorts) parts.push(plural(t.newPorts, "new port"));
  if (n(t.newTech)) parts.push(plural(n(t.newTech), "new technology", "new technologies"));
  if (t.backHosts) parts.push(`${t.backHosts} back`);
  if (t.backPorts) parts.push(`${plural(t.backPorts, "port")} back`);
  if (n(t.backFindings)) parts.push(`${plural(n(t.backFindings), "finding")} back`);
  if (n(t.backWeb)) parts.push(`${plural(n(t.backWeb), "web origin")} back`);
  if (n(t.backTech)) parts.push(`${n(t.backTech)} technology back`);
  if (t.goneHosts) parts.push(`${t.goneHosts} gone`);
  if (t.gonePorts) parts.push(`${plural(t.gonePorts, "port")} gone`);
  if (n(t.goneFindings)) parts.push(`${plural(n(t.goneFindings), "finding")} gone`);
  if (n(t.goneWeb)) parts.push(`${plural(n(t.goneWeb), "web origin")} gone`);
  if (n(t.goneTech)) parts.push(`${n(t.goneTech)} technology gone`);
  return parts;
}

/** True when a run has something worth a message. */
export const worthSending = (note: RunNote) =>
  Boolean(note.notice) || note.baseline || summaryParts(note.tally).length > 0;

/** The names a message may carry: the new things, most important first. */
function namesOf(note: RunNote): string[] {
  if (note.items?.length) return note.items.map((i) => i.label);
  return note.newNames;
}

type Text = { title: string; lines: string[]; names: string[] };

function compose(note: RunNote, cfg: WebhookConfig): Text {
  const watch = cleanText(note.watch, 80) || "watch";
  const parts = summaryParts(note.tally);
  const names = cfg.names
    ? namesOf(note)
        .slice(0, MAX_NAMES)
        .map((n) => cleanText(n, 100))
    : [];
  if (note.notice)
    return { title: `Lattice: ${watch}`, lines: [cleanText(note.notice, 300)], names: [] };
  const lines = [
    note.baseline
      ? `Baseline recorded: ${plural(note.hosts, "host")} and ${plural(note.ports, "open port")} in scope.`
      : parts.join(" · "),
    note.baseline
      ? ""
      : `${plural(note.hosts, "host")} and ${plural(note.ports, "open port")} in scope.`,
  ].filter(Boolean);
  return { title: `Lattice: ${watch}`, lines, names };
}

const tick = (value: string) => `\`${value.replace(/`/g, "'")}\``;

export type Request = { headers: Record<string, string>; body: string };

/** The HTTP request for one run's message. */
export function buildRequest(note: RunNote, cfg: WebhookConfig): Request {
  const text = compose(note, cfg);
  const scan = cleanText(note.scan || note.subject, 80);
  const all = namesOf(note);
  const more = cfg.names && all.length > text.names.length;
  const extra = more ? [`and ${all.length - text.names.length} more`] : [];

  if (cfg.kind === "discord") {
    const content = [
      `**Lattice** · ${tick(cleanText(note.watch, 80))}`,
      ...text.lines,
      ...(text.names.length
        ? [text.names.map(tick).join(", ") + (extra.length ? `, ${extra[0]}` : "")]
        : []),
      scan ? `Run ${tick(scan)}` : "",
    ]
      .filter(Boolean)
      .join("\n")
      .slice(0, 1900);
    return {
      headers: { "content-type": "application/json" },
      // No mention of anyone, whatever the scan text says.
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
    };
  }

  if (cfg.kind === "ntfy") {
    const body = [
      ...text.lines,
      ...(text.names.length ? [text.names.join(", ") + (extra.length ? `, ${extra[0]}` : "")] : []),
      scan ? `Run: ${scan}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    return {
      // Header values are plain ASCII.
      headers: {
        title: text.title.replace(/[^\x20-\x7e]/g, "").slice(0, 100) || "Lattice",
        tags: "mag",
        "content-type": "text/plain; charset=utf-8",
      },
      body,
    };
  }

  const payload: Record<string, unknown> = {
    source: "lattice",
    watch: cleanText(note.watch, 80),
    subject: cleanText(note.subject, 200),
    run: scan,
    at: new Date(note.at).toISOString(),
    baseline: note.baseline,
    hosts: note.hosts,
    ports: note.ports,
    counts: note.tally,
  };
  if (note.notice) payload.notice = cleanText(note.notice, 300);
  if (cfg.names) {
    payload.newHosts = note.newNames.slice(0, MAX_NAMES).map((n) => cleanText(n, 100));
    if (note.items?.length) {
      payload.newItems = note.items.slice(0, MAX_NAMES).map((i) => ({
        type: i.type,
        kind: i.kind,
        label: cleanText(i.label, 140),
        ...(i.severity ? { severity: cleanText(i.severity, 20) } : {}),
      }));
    }
  }
  return { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) };
}

/** Send one run's message. Throws a short reason, never the address (it can hold a secret). */
export function sendWebhook(note: RunNote, cfg: WebhookConfig): Promise<void> {
  return post(cfg, buildRequest(note, cfg));
}

async function post(cfg: WebhookConfig, req: Request): Promise<void> {
  let res: Response;
  try {
    res = await fetch(cfg.url, {
      method: "POST",
      headers: req.headers,
      body: req.body,
      // A webhook that redirects somewhere else is not followed.
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    const why = e instanceof Error && e.name === "TimeoutError" ? "timed out" : "could not connect";
    throw new Error(`The webhook ${why}.`);
  }
  await res.body?.cancel().catch(() => undefined);
  if (res.status < 200 || res.status >= 300) throw new Error(`The webhook answered ${res.status}.`);
}

/** A webhook address safe to show: its kind and host, not the path or token. */
export function describeWebhook(cfg: WebhookConfig): string {
  try {
    return `${cfg.kind} at ${new URL(cfg.url).host}`;
  } catch {
    return cfg.kind;
  }
}

// ---------------------------------------------------------------- the daily digest

/** One watch's part of a digest: what its runs since the last digest added up to. */
export type DigestSection = {
  watch: string;
  runs: number;
  /** In scope in its latest run. */
  hosts: number;
  ports: number;
  baseline: boolean;
  tally: Tally;
  items: NoteItem[];
};

const TALLY_KEYS = [
  "newHosts",
  "newPorts",
  "backHosts",
  "backPorts",
  "goneHosts",
  "gonePorts",
  "newFindings",
  "newWeb",
  "newTech",
  "backFindings",
  "backWeb",
  "backTech",
  "goneFindings",
  "goneWeb",
  "goneTech",
  "highFindings",
] as const;

function addTallies(a: Tally, b: Tally): Tally {
  const out = { ...a };
  for (const k of TALLY_KEYS) out[k] = (a[k] ?? 0) + (b[k] ?? 0);
  return out;
}

const MAX_DIGEST_ITEMS = 40;

/** Sum a watch's unsent notes into one section. Notices are never part of a digest. */
export function digestSection(watch: string, notes: RunNote[]): DigestSection | null {
  const runs = notes.filter((n) => !n.notice);
  if (!runs.length) return null;
  const seen = new Set<string>();
  const items: NoteItem[] = [];
  for (const n of runs) {
    const list: NoteItem[] =
      n.items ??
      n.newNames.map((label) => ({ type: "new" as const, kind: "host" as const, label }));
    for (const item of list) {
      const id = `${item.kind}|${item.label}`;
      if (seen.has(id)) continue;
      seen.add(id);
      items.push(item);
    }
  }
  const latest = runs.reduce((a, b) => (b.at >= a.at ? b : a));
  return {
    watch,
    runs: runs.length,
    hosts: latest.hosts,
    ports: latest.ports,
    baseline: runs.every((n) => n.baseline),
    tally: runs.reduce((t, n) => addTallies(t, n.tally), emptyTally()),
    items: rank(items).slice(0, MAX_DIGEST_ITEMS),
  };
}

const sectionLine = (s: DigestSection): string => {
  const parts = summaryParts(s.tally);
  const what = s.baseline
    ? `baseline recorded, ${plural(s.hosts, "host")} and ${plural(s.ports, "open port")}`
    : parts.length
      ? parts.join(" · ")
      : "no changes";
  return `${cleanText(s.watch, 80)}: ${what} (${plural(s.runs, "run")})`;
};

/** The HTTP request for one digest: a line per watch, and names only when the setting is on. */
export function buildDigestRequest(sections: DigestSection[], cfg: WebhookConfig): Request {
  const lines = sections.map(sectionLine);
  const named = (s: DigestSection) =>
    cfg.names ? s.items.slice(0, 5).map((i) => cleanText(i.label, 100)) : [];
  const title = "Lattice: daily digest";

  if (cfg.kind === "discord") {
    const content = [
      "**Lattice** · daily digest",
      ...sections.flatMap((s) => {
        const n = named(s);
        return [sectionLine(s), ...(n.length ? [n.map(tick).join(", ")] : [])];
      }),
    ]
      .join("\n")
      .slice(0, 1900);
    return {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
    };
  }
  if (cfg.kind === "ntfy") {
    const body = sections
      .flatMap((s) => {
        const n = named(s);
        return [sectionLine(s), ...(n.length ? [n.join(", ")] : [])];
      })
      .join("\n");
    return {
      headers: { title, tags: "mag", "content-type": "text/plain; charset=utf-8" },
      body,
    };
  }
  return {
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      source: "lattice",
      digest: true,
      summary: lines,
      watches: sections.map((s) => ({
        watch: cleanText(s.watch, 80),
        runs: s.runs,
        hosts: s.hosts,
        ports: s.ports,
        counts: s.tally,
        ...(cfg.names
          ? {
              newItems: s.items.slice(0, MAX_NAMES).map((i) => ({
                type: i.type,
                kind: i.kind,
                label: cleanText(i.label, 140),
                ...(i.severity ? { severity: cleanText(i.severity, 20) } : {}),
              })),
            }
          : {}),
      })),
    }),
  };
}

export function sendDigest(sections: DigestSection[], cfg: WebhookConfig): Promise<void> {
  return post(cfg, buildDigestRequest(sections, cfg));
}

// ---------------------------------------------------------------- the address

/** Why an address can't be a webhook, or null when it can. */
export function webhookUrlProblem(value: string): string | null {
  const url = value.trim();
  if (!url) return "Enter the webhook address.";
  if (url.length > 2048) return "That address is too long.";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007F-\u009F]/.test(url)) {
    return "The address can't contain spaces or control characters.";
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "That isn't a web address. It should start with https:// (or http://).";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return "A webhook address starts with https:// or http://.";
  }
  if (!parsed.hostname) return "That address has no host name.";
  return null;
}

/**
 * An address safe to show: the scheme and host, then dots in place of the path (which holds
 * the secret for Discord and ntfy), with the last four characters only when the path is long
 * enough for four not to give much away. Never the user name, query or fragment.
 */
export function maskUrl(value: string): string {
  try {
    const u = new URL(value);
    const path = u.pathname.replace(/^\/+/, "");
    const tail = path.length >= 24 ? path.slice(-4) : "";
    const dots = path || u.search ? "••••••••" : "";
    return `${u.protocol}//${u.host}/${dots}${tail}`;
  } catch {
    return "••••••••";
  }
}
