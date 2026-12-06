/**
 * What the right-click menu on the globe and map offers for a host: the web address to open,
 * if it serves the web, and what to copy.
 */
import type { GeoHost } from "@/lib/geo/types";

const NAME = /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/** The host's name when its label is one (not an address or a hand-given name). */
export function nameOf(host: Pick<GeoHost, "label" | "ip">): string | null {
  const label = host.label.trim();
  return label !== host.ip && NAME.test(label) ? label.toLowerCase() : null;
}

/** The web page a host serves, from its open ports: https first. Null when it serves none. */
export function geoWebUrl(host: Pick<GeoHost, "label" | "ip" | "ports">): string | null {
  const where = nameOf(host) ?? (host.ip.includes(":") ? `[${host.ip}]` : host.ip);
  const has = (p: number) => host.ports.includes(p);
  if (has(443)) return `https://${where}/`;
  if (has(8443)) return `https://${where}:8443/`;
  if (has(80)) return `http://${where}/`;
  if (has(8080)) return `http://${where}:8080/`;
  return null;
}

/** The things worth copying for a host: its address, and its name when it has one. */
export function geoCopies(host: Pick<GeoHost, "label" | "ip">): { label: string; text: string }[] {
  const out = [{ label: `Copy ${host.ip}`, text: host.ip }];
  const name = nameOf(host);
  if (name) out.push({ label: `Copy ${name}`, text: name });
  return out;
}
