/**
 * A program's scope, from the file a bug bounty platform gives you, as scope rules. Read in
 * the page; nothing is sent anywhere. It understands:
 *
 *   - HackerOne's scope CSV (identifier, asset_type, eligible_for_submission, ...)
 *   - HackerOne's API JSON (data[].attributes.asset_identifier, ...)
 *   - program lists shaped like bounty-targets-data: targets.in_scope / targets.out_of_scope,
 *     with HackerOne's fields or Bugcrowd's (target, type), Intigriti's (endpoint) or
 *     YesWeHack's (scope)
 *   - any other CSV or JSON with a column or field for the asset, and a plain list
 *
 * Each asset becomes a rule: a URL becomes its host name, `*.example.com` stays as it is,
 * addresses and IPv4 ranges stay. An out-of-scope asset becomes an exclusion (`!`). Anything
 * that can't be a rule (an app store id, a source repository, `*.example.*`, an IPv6 range) is
 * kept as a comment saying why, so nothing is lost and nothing is widened.
 */
import { parseScopeFile } from "@/lib/scan/scopefile";

export type ImportedScope = {
  /** What the file looked like, for the summary line. */
  format: string;
  /** Rule lines: inclusions first, then exclusions. */
  rules: string[];
  skipped: { value: string; why: string }[];
  counts: { in: number; out: number; skipped: number };
};

/** Most assets read from one file. */
const MAX_ASSETS = 5000;

type Asset = { value: string; type?: string; out: boolean };

const ID_KEYS = [
  "asset_identifier",
  "identifier",
  "target",
  "endpoint",
  "uri",
  "url",
  "scope",
  "asset",
  "domain",
  "host",
  "name",
];
const TYPE_KEYS = ["asset_type", "type", "category", "scope_type", "kind"];
const ELIGIBLE_KEYS = ["eligible_for_submission", "in_scope", "eligible"];

/** Asset types that are never a name or an address, whatever they look like. */
const NOT_HOSTS: Record<string, string> = {
  google_play_app_id: "an Android app",
  apple_store_app_id: "an iOS app",
  windows_app_store_app_id: "a Windows app",
  other_apk: "an Android app",
  other_ipa: "an iOS app",
  testflight: "an iOS app",
  android: "an Android app",
  ios: "an iOS app",
  mobile: "a mobile app",
  "mobile-application": "a mobile app",
  "mobile-application-android": "an Android app",
  "mobile-application-ios": "an iOS app",
  source_code: "source code",
  "source-code": "source code",
  hardware: "hardware",
  downloadable_executables: "a program to download",
  executable: "a program to download",
  smart_contract: "a smart contract",
  ai_model: "an AI model",
};

const falsy = (v: unknown) =>
  v === false || (typeof v === "string" && /^(false|no|0|n)$/i.test(v.trim()));

const lower = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v]));

function assetOf(raw: Record<string, unknown>, out: boolean): Asset | null {
  const o = lower(raw);
  const key = ID_KEYS.find((k) => typeof o[k] === "string" && (o[k] as string).trim());
  if (!key) return null;
  const typeKey = TYPE_KEYS.find((k) => typeof o[k] === "string");
  const eligibleKey = ELIGIBLE_KEYS.find((k) => k in o);
  return {
    value: (o[key] as string).trim(),
    type: typeKey ? (o[typeKey] as string).trim().toLowerCase() : undefined,
    out: out || (eligibleKey ? falsy(o[eligibleKey]) : false),
  };
}

/** Every asset in a JSON value, wherever it sits. */
function fromJson(value: unknown): { format: string; assets: Asset[] } {
  const assets: Asset[] = [];
  let format = "JSON";
  const walk = (v: unknown, out: boolean, depth: number) => {
    if (depth > 8 || assets.length >= MAX_ASSETS || v == null) return;
    if (typeof v === "string") {
      assets.push({ value: v.trim(), out });
      return;
    }
    if (Array.isArray(v)) {
      for (const item of v) walk(item, out, depth + 1);
      return;
    }
    if (typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    // HackerOne's API: the fields sit under "attributes".
    if (o.attributes && typeof o.attributes === "object") {
      format = "HackerOne JSON";
      walk(o.attributes, out, depth + 1);
      return;
    }
    const sections = Object.keys(o).filter((k) =>
      /^(in|out)_?of_?scope$|^(in|out)_scope$/i.test(k),
    );
    if (sections.length) {
      format = "program JSON";
      for (const k of sections) walk(o[k], out || /^out/i.test(k), depth + 1);
      return;
    }
    // An asset is a flat record. One holding lists or records is a program (its name and its
    // page's address are not assets): look inside it instead.
    const nested = Object.values(o).some((c) => c != null && typeof c === "object");
    const asset = nested ? null : assetOf(o, out);
    if (asset) {
      assets.push(asset);
      return;
    }
    for (const k of Object.keys(o)) {
      const child = o[k];
      if (child && typeof child === "object") walk(child, out, depth + 1);
    }
  };
  walk(value, false, 0);
  return { format, assets };
}

/** One CSV line into fields, with quoted fields ("a, b" and "say ""hi"""). */
function csvFields(line: string): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      out.push(field);
      field = "";
    } else field += c;
  }
  out.push(field);
  return out;
}

/** CSV rows, joining lines that a quoted field runs across. */
function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let pending = "";
  for (const line of text.split(/\r?\n/)) {
    pending = pending ? `${pending}\n${line}` : line;
    if ((pending.match(/"/g)?.length ?? 0) % 2 === 1) continue;
    if (pending.trim()) rows.push(csvFields(pending));
    pending = "";
    if (rows.length > MAX_ASSETS) break;
  }
  return rows;
}

function fromCsv(text: string): { format: string; assets: Asset[] } | null {
  const rows = csvRows(text);
  if (rows.length < 2) return null;
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const id = ID_KEYS.map((k) => head.indexOf(k)).find((i) => i >= 0);
  if (id == null) return null;
  const format =
    head.includes("eligible_for_submission") && head.includes("asset_type")
      ? "HackerOne CSV"
      : "CSV";
  const assets = rows.slice(1).flatMap((r) => {
    const raw = Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""]));
    const asset = assetOf(raw, false);
    return asset ? [asset] : [];
  });
  return { format, assets };
}

function fromList(text: string): { format: string; assets: Asset[] } {
  const assets: Asset[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const out = line.startsWith("!") || /\(?\bout of scope\)?/i.test(line);
    const value = line
      .replace(/^!/, "")
      .replace(/\(?\b(out of scope|in scope)\)?/gi, "")
      .trim();
    if (value) assets.push({ value, out });
  }
  return { format: "list", assets };
}

const IPV6 = /^[0-9a-f:]+(?:\/\d{1,3})?$/i;

/** One asset as rule text (without the `!`), or why it can't be one. */
export function ruleFor(value: string): { rule: string } | { why: string } {
  let v = value.trim().toLowerCase();
  v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//, ""); // scheme
  // A range keeps its /prefix: losing it would turn "!192.0.2.0/24" into one address.
  const cidr = v.match(/^(\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2})$/);
  if (cidr) {
    return parseScopeFile(cidr[1]).rules.length
      ? { rule: cidr[1] }
      : { why: "not a name, address or range" };
  }
  v = v.replace(/[/?#].*$/, ""); // path, query
  v = v.replace(/^[^@]*@/, ""); // user@
  if (/^\[[0-9a-f:]+\]/.test(v) || (v.includes(":") && IPV6.test(v)))
    return { why: "IPv6 isn't in scope rules yet" };
  v = v.replace(/:\d+$/, "").replace(/\.$/, ""); // port, trailing dot
  if (v === "*" || !v) return { why: "everything isn't a rule Lattice can keep" };
  // "*example.com" means the names under it too, as "*.example.com" does.
  if (/^\*[a-z0-9]/.test(v)) v = `*.${v.slice(1)}`;
  if (v.slice(1).includes("*"))
    return { why: "a wildcard in the middle or at the end can't be matched" };
  const check = parseScopeFile(v);
  if (!check.rules.length) return { why: "not a name, address or range" };
  return { rule: v };
}

/** A program's scope file (CSV, JSON or a plain list) as scope rules. */
export function importScope(text: string): ImportedScope {
  const trimmed = text.trim();
  let found: { format: string; assets: Asset[] } | null = null;
  if (/^[[{]/.test(trimmed)) {
    try {
      found = fromJson(JSON.parse(trimmed));
    } catch {
      found = null;
    }
  }
  found ??= fromCsv(trimmed) ?? fromList(trimmed);

  const rules = new Map<string, boolean>();
  const skipped: { value: string; why: string }[] = [];
  for (const asset of found.assets.slice(0, MAX_ASSETS)) {
    const notHost = asset.type ? NOT_HOSTS[asset.type] : undefined;
    // One field may hold several assets: "example.com, www.example.com".
    const parts = asset.value.split(/[\s,;]+/).filter(Boolean);
    for (const part of parts) {
      if (notHost) {
        skipped.push({ value: part, why: notHost });
        continue;
      }
      const r = ruleFor(part);
      if ("why" in r) {
        skipped.push({ value: part, why: r.why });
        continue;
      }
      // Out wins: an asset listed both ways is kept out.
      rules.set(r.rule, (rules.get(r.rule) ?? false) || asset.out);
    }
  }
  const inc = [...rules].filter(([, out]) => !out).map(([r]) => r);
  const exc = [...rules].filter(([, out]) => out).map(([r]) => `!${r}`);
  const seen = new Set<string>();
  const uniqueSkipped = skipped.filter((s) => {
    const key = `${s.value}|${s.why}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    format: found.format,
    rules: [...inc, ...exc],
    skipped: uniqueSkipped,
    counts: { in: inc.length, out: exc.length, skipped: uniqueSkipped.length },
  };
}

/** The imported scope as a block to add to the rules: a summary line, the rules, the skipped. */
export function importedBlock(imported: ImportedScope, fileName: string): string {
  const name = fileName.replace(/[\r\n#]/g, " ").slice(0, 80);
  const { counts } = imported;
  const lines = [
    `# From ${name} (${imported.format}): ${counts.in} in, ${counts.out} out, ${counts.skipped} skipped`,
    ...imported.rules,
    ...imported.skipped
      .slice(0, 200)
      .map((s) => `# skipped ${s.value.replace(/[\r\n]/g, " ").slice(0, 120)}: ${s.why}`),
  ];
  if (imported.skipped.length > 200)
    lines.push(`# and ${imported.skipped.length - 200} more skipped`);
  return lines.join("\n");
}
