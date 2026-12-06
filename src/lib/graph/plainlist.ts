/**
 * Plain-text lists, the default output of subfinder, amass, naabu, httpx and the like: one
 * name, address, `host:port` pair or URL per line. Each line becomes the BBOT event the
 * existing reader already draws, so a list and a BBOT run end up on the map the same way.
 *
 * Only the first word of a line is read, which is what httpx (`https://a.example [200]`) and
 * amass (`a.example (FQDN) --> …`) put first. A line that is not one of these is skipped.
 */

/** The BBOT event fields a list line fills in. */
export type ListEvent = {
  type: "DNS_NAME" | "IP_ADDRESS" | "OPEN_TCP_PORT" | "URL";
  data: string;
  host: string;
  port?: number;
  scope_distance: 0;
  module: "list";
};

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^(?=.*:.*:)[0-9a-f:]{2,39}$/i;
const NAME =
  /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/** Most lines of a list that are read; a bigger one is a different kind of file. */
const MAX_LINES = 200_000;

function portOf(text: string): number | null {
  if (!/^\d{1,5}$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= 65535 ? n : null;
}

/** Is this a host name (not an address): labels of letters, digits, hyphens and underscores. */
export function isDnsName(text: string): boolean {
  return NAME.test(text);
}

export function hostKind(host: string): "ip" | "name" | null {
  if (IPV4.test(host) || IPV6.test(host)) return "ip";
  return NAME.test(host) ? "name" : null;
}

/** One line of a list as a BBOT event, or null when it is not a name, address, pair or URL. */
export function listEvent(line: string): ListEvent | null {
  // The first word, without the comma or semicolon a CSV-ish list leaves on it.
  const word = line
    .trim()
    .split(/\s+/)[0]
    ?.replace(/[,;]+$/, "");
  if (!word || word.startsWith("#")) return null;

  if (/^https?:\/\//i.test(word)) {
    let url: URL;
    try {
      url = new URL(word);
    } catch {
      return null;
    }
    const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!hostKind(host)) return null;
    const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
    return { type: "URL", data: word, host, port, scope_distance: 0, module: "list" };
  }

  const lower = word.toLowerCase();
  // [::1]:443
  const bracket = lower.match(/^\[([0-9a-f:]+)\]:(\d{1,5})$/);
  if (bracket && IPV6.test(bracket[1]) && portOf(bracket[2])) {
    const port = portOf(bracket[2])!;
    return {
      type: "OPEN_TCP_PORT",
      data: `${bracket[1]}:${port}`,
      host: bracket[1],
      port,
      scope_distance: 0,
      module: "list",
    };
  }
  // name:port or 192.0.2.1:443 (exactly one colon)
  const pair = lower.match(/^([^:]+):(\d{1,5})$/);
  if (pair && portOf(pair[2]) && hostKind(pair[1])) {
    const port = portOf(pair[2])!;
    return {
      type: "OPEN_TCP_PORT",
      data: `${pair[1]}:${port}`,
      host: pair[1],
      port,
      scope_distance: 0,
      module: "list",
    };
  }
  // *.example.com is how some tools write "everything under this name"; keep the name.
  const bare = lower.replace(/^\*\./, "").replace(/\.$/, "");
  const kind = hostKind(bare);
  if (kind === "ip") {
    return { type: "IP_ADDRESS", data: bare, host: bare, scope_distance: 0, module: "list" };
  }
  if (kind === "name") {
    return { type: "DNS_NAME", data: bare, host: bare, scope_distance: 0, module: "list" };
  }
  return null;
}

export type ListRead = { events: ListEvent[]; lines: number };

/**
 * Read a list. `lines` is how many non-blank, non-comment lines there were, so a caller can
 * tell a real list (nearly every line read) from some other text that happens to hold a name.
 */
export function readList(text: string): ListRead {
  const events: ListEvent[] = [];
  let lines = 0;
  for (const row of text.split(/\r?\n/, MAX_LINES)) {
    const line = row.trim();
    if (!line || line.startsWith("#")) continue;
    lines += 1;
    const event = listEvent(line);
    if (event) events.push(event);
  }
  return { events, lines };
}

/** Does this text read as a list: something was read, and nearly every line was one? */
export function isList(read: ListRead): boolean {
  return read.events.length > 0 && read.events.length >= read.lines * 0.8;
}
