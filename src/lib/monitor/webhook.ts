/**
 * The one alert channel: a webhook, one message per run. Discord, ntfy or plain JSON.
 * The default message carries counts only; one setting adds the names of new hosts.
 * Anything that came out of a scan is stripped of control and direction-changing
 * characters, shown as code (so it cannot become a link or formatting), and never able
 * to mention anyone.
 */
import type { Tally } from "@/lib/monitor/inventory";

export type WebhookKind = "discord" | "ntfy" | "json";

export type WebhookConfig = {
  url: string;
  kind: WebhookKind;
  /** Add the names of new hosts to the message. */
  names: boolean;
};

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

/** The counts of a run as short phrases, leaving out what is zero. */
export function summaryParts(t: Tally): string[] {
  const parts: string[] = [];
  if (t.newHosts) parts.push(`${plural(t.newHosts, "new host")}`);
  if (t.newPorts) parts.push(`${plural(t.newPorts, "new port")}`);
  if (t.backHosts) parts.push(`${t.backHosts} back`);
  if (t.backPorts) parts.push(`${plural(t.backPorts, "port")} back`);
  if (t.goneHosts) parts.push(`${t.goneHosts} gone`);
  if (t.gonePorts) parts.push(`${plural(t.gonePorts, "port")} gone`);
  return parts;
}

/** True when a run has something worth a message. */
export const worthSending = (note: RunNote) =>
  Boolean(note.notice) || note.baseline || summaryParts(note.tally).length > 0;

type Text = { title: string; lines: string[]; names: string[] };

function compose(note: RunNote, cfg: WebhookConfig): Text {
  const watch = cleanText(note.watch, 80) || "watch";
  const parts = summaryParts(note.tally);
  const names = cfg.names ? note.newNames.slice(0, MAX_NAMES).map((n) => cleanText(n, 100)) : [];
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
  const more = cfg.names && note.newNames.length > text.names.length;
  const extra = more ? [`and ${note.newNames.length - text.names.length} more`] : [];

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
  if (cfg.names) payload.newHosts = text.names;
  return { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) };
}

/** Send one run's message. Throws a short reason, never the address (it can hold a secret). */
export async function sendWebhook(note: RunNote, cfg: WebhookConfig): Promise<void> {
  const req = buildRequest(note, cfg);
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
