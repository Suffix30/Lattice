/** Where an address is, from the city database or an online lookup (see city.server.ts). */
export type Place = {
  lat: number;
  lon: number;
  cc?: string;
  city?: string;
  region?: string;
  org?: string;
  source: "city" | "online";
};

/** A host placed on the globe. Location comes from the imported data (GeoIP), not from Lattice. */
export type GeoHost = {
  id: string;
  ip: string;
  /** Latitude / longitude from GeoIP. Approximate: usually the right city, sometimes off. */
  lat: number;
  lon: number;
  label: string;
  city?: string;
  region?: string;
  country?: string;
  org?: string;
  /** How finely it is placed: to the city, or only to its country (the bundled table). */
  precision?: "city" | "country";
  /**
   * The CDN or proxy the address belongs to (Cloudflare, Akamai…): its place is the provider's
   * edge, not where the site runs.
   */
  cdn?: string;
  /** For an address found as a CDN site's real server: the names it serves. */
  originOf?: string[];
  ports: number[];
  /** Short notes shown in the tooltip, e.g. "Open RTSP camera". */
  notes?: string[];
  /** An at-a-glance status that overrides the port colour: a known CVE, or a scan delta. */
  flag?: "vuln" | "new" | "changed";
  /** Out of scope: greyed out on the map and globe. */
  dim?: boolean;
  /**
   * Placed by hand (a single-IP lookup or "Locate my connection"), not found by a scan. Shown
   * on the map, never put in a report.
   */
  lookup?: boolean;
};

/** How exposed a host looks, from its open ports. Drives the dot colour on the globe. */
export type Exposure = "info" | "notable" | "risky";

const RISKY = new Set([23, 2323, 554, 3389, 5900, 445, 3306, 5432, 6379, 9200, 27017, 11211, 1433]);
const NOTABLE = new Set([21, 25, 53, 139, 135, 1883, 5000, 8009, 9100, 32400, 8291, 7547]);

export function exposureOf(ports: number[]): Exposure {
  if (ports.some((p) => RISKY.has(p))) return "risky";
  if (ports.some((p) => NOTABLE.has(p))) return "notable";
  return "info";
}

export function exposureColor(e: Exposure): string {
  return e === "risky" ? "#ff5a6a" : e === "notable" ? "#ffb703" : "#35d0c4";
}

/**
 * How far from its dot a host may really be, in kilometres. An address only tells the city
 * (and the dot is nudged a few km so hosts in one city don't stack); with only the country,
 * it could be anywhere across a wide area.
 */
export function placeAreaKm(host: Pick<GeoHost, "precision">): number {
  return host.precision === "country" ? 300 : 25;
}

/** The text that says how far to trust a host's place. */
export function placeNote(host: Pick<GeoHost, "precision" | "city">): string {
  if (host.precision === "country")
    return "Placed only to its country: download the city database under Data for the city.";
  const where = host.city ? `around ${host.city}` : "in the same city";
  return `Placed to the city, not the building: it is somewhere ${where}, within about ${placeAreaKm(host)} km of the dot. The shaded circle on the zoomed-in map shows that area.`;
}

/** A map/globe point's colour: a known CVE (red), new (green) or changed (amber) win over ports. */
export function hostColor(host: GeoHost): string {
  if (host.dim) return "#44555a";
  if (host.flag === "vuln") return "#ff5a6a";
  if (host.flag === "new") return "#5ee6a0";
  if (host.flag === "changed") return "#ffb703";
  return exposureColor(exposureOf(host.ports));
}
