/**
 * City-level IP geolocation for a single, user-chosen lookup. Uses the free ipwho.is
 * service, so it makes one request to that service with the IP being looked up. Only ever
 * called from an explicit action (the lookup button, "Locate my connection") — never for
 * bulk scan or import data, which is geolocated offline so it stays on your machine.
 */
import { isPublicIp } from "@/lib/scan/target";

export type OnlineLoc = {
  ip: string;
  lat: number;
  lon: number;
  city?: string;
  region?: string;
  country?: string;
  org?: string;
};

export async function geolocateOnline(ip?: string): Promise<OnlineLoc | null> {
  // No IP means "this connection". A private or reserved one is never sent out.
  if (ip !== undefined && !isPublicIp(ip)) return null;
  try {
    const res = await fetch(`https://ipwho.is/${ip ? encodeURIComponent(ip.trim()) : ""}`, {
      signal: AbortSignal.timeout(12_000),
    });
    const d = (await res.json()) as Record<string, unknown>;
    if (
      !d ||
      d.success === false ||
      typeof d.latitude !== "number" ||
      typeof d.longitude !== "number"
    ) {
      return null;
    }
    const conn = (d.connection as Record<string, unknown>) ?? {};
    return {
      ip: String(d.ip ?? ip ?? ""),
      lat: d.latitude,
      lon: d.longitude,
      city: (d.city as string) || undefined,
      region: (d.region as string) || undefined,
      country: (d.country_code as string) || (d.country as string) || undefined,
      org: (conn.isp as string) || (conn.org as string) || undefined,
    };
  } catch {
    return null;
  }
}
