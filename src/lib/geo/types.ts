/** A host placed on the globe. Location comes from the imported data (GeoIP), not from Lattice. */
export type GeoHost = {
  id: string;
  ip: string;
  /** Latitude / longitude from GeoIP. Approximate: usually the right city, sometimes off. */
  lat: number;
  lon: number;
  label: string;
  city?: string;
  country?: string;
  org?: string;
  ports: number[];
  /** Short notes shown in the tooltip, e.g. "Open RTSP camera". */
  notes?: string[];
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
