/**
 * What nmap's ssl-cert script says about a certificate: who it was issued to, the names it
 * covers and when it runs out. The names often reveal hosts nothing else does, so the map
 * draws each as a host name linked to the address that presented the certificate.
 *
 * Read from the script's structured tables when they are there, and from its text otherwise.
 */
import { isDnsName } from "@/lib/graph/plainlist";
import { nseData, type NseNode } from "@/lib/graph/nsefinding";
import type { XmlElement } from "@/lib/graph/xml";

export type CertInfo = {
  /** The subject's common name, as written. */
  subject: string;
  issuer: string;
  /** Host names the certificate covers (its common name and DNS alternative names). */
  names: string[];
  /** Names with a wildcard, such as *.example.com: kept as text, never drawn as a host. */
  wildcards: string[];
  notBefore?: string;
  notAfter?: string;
  /** The certificate's SHA-1 fingerprint, lower-case hex: what tells two copies apart. */
  sha1?: string;
};

const MAX_NAMES = 60;

const find = (items: NseNode[] | undefined, key: string): NseNode | undefined =>
  items?.find((n) => n.key === key);

/** The certificate in an ssl-cert script element, or null when it holds none. */
export function readCert(script: XmlElement): CertInfo | null {
  if ((script.getAttribute("id") ?? "").trim() !== "ssl-cert") return null;
  const output = script.getAttribute("output") ?? "";
  const data = nseData(script);

  const subject = find(data, "subject")?.items;
  const issuer = find(data, "issuer")?.items;
  const validity = find(data, "validity")?.items;
  let sans = "";
  for (const ext of find(data, "extensions")?.items ?? []) {
    if (/subject alternative name/i.test(find(ext.items, "name")?.value ?? "")) {
      sans = find(ext.items, "value")?.value ?? "";
    }
  }

  const text = (re: RegExp) => output.match(re)?.[1]?.trim() ?? "";
  const cn = find(subject, "commonName")?.value || text(/Subject:[^\n]*?commonName=([^/\n]+)/);
  const issuerName =
    find(issuer, "commonName")?.value ||
    find(issuer, "organizationName")?.value ||
    text(/Issuer:[^\n]*?commonName=([^/\n]+)/) ||
    text(/Issuer:[^\n]*?organizationName=([^/\n]+)/);
  const sanText = sans || text(/Subject Alternative Name:\s*([^\n]+)/);
  const notBefore = find(validity, "notBefore")?.value || text(/Not valid before:\s*(\S+)/);
  const notAfter = find(validity, "notAfter")?.value || text(/Not valid after:\s*(\S+)/);
  if (!cn && !sanText && !notAfter) return null;
  const sha1 = (find(data, "sha1")?.value || text(/SHA-1:\s*([0-9a-f ]{40,49})/i))
    .replace(/\s/g, "")
    .toLowerCase();

  const names = new Set<string>();
  const wildcards = new Set<string>();
  const take = (raw: string) => {
    const name = raw.trim().toLowerCase().replace(/\.$/, "");
    if (!name) return;
    if (name.startsWith("*.")) wildcards.add(name);
    else if (isDnsName(name)) names.add(name);
  };
  take(cn);
  for (const part of sanText.split(",")) {
    const m = part.trim().match(/^DNS:(.+)$/i);
    if (m) take(m[1]);
  }
  return {
    subject: cn,
    issuer: issuerName,
    names: [...names].slice(0, MAX_NAMES),
    wildcards: [...wildcards].slice(0, MAX_NAMES),
    ...(notBefore ? { notBefore } : {}),
    ...(notAfter ? { notAfter } : {}),
    ...(/^[0-9a-f]{40}$/.test(sha1) ? { sha1 } : {}),
  };
}

/** nmap writes certificate times in UTC without a zone, as 2026-04-01T00:00:00. */
function when(stamp: string | undefined): number | null {
  if (!stamp) return null;
  const t = Date.parse(/Z|[+-]\d\d:?\d\d$/.test(stamp) ? stamp : `${stamp}Z`);
  return Number.isFinite(t) ? t : null;
}

/** The date part of a certificate time, `2026-04-01`. */
export function certDay(stamp: string | undefined): string {
  return stamp?.slice(0, 10) ?? "";
}

/**
 * Whether the certificate had run out at `at` (milliseconds): the time of the scan, so a
 * saved file reads the same whenever it is opened. `days` is how long before (negative) or
 * after the scan its last day fell.
 */
export function certExpiry(cert: CertInfo, at: number): { expired: boolean; days: number } | null {
  const end = when(cert.notAfter);
  if (end == null) return null;
  return { expired: end < at, days: Math.round((end - at) / 86_400_000) };
}
