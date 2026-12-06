/**
 * Placing a list of addresses: city-level places from the server (the city database, then
 * online lookups; see city.server.ts) where it has them, and the bundled country table for the
 * rest, so an address is never left off the map only because the finer sources are missing.
 */
import { geolocate, jitter } from "@/lib/geo/geoip";
import type { Place } from "@/lib/geo/types";

/** Asks the server for city-level places. Absent in tests and where there is no server. */
export type FinePlacer = (ips: string[]) => Promise<Record<string, Place> | null>;

export type Placed = Omit<Place, "source"> & { source: Place["source"] | "country" };

export async function placeAll(ips: string[], fine?: FinePlacer): Promise<Map<string, Placed>> {
  let got: Record<string, Place> = {};
  if (fine && ips.length) {
    try {
      got = (await fine(ips)) ?? {};
    } catch {
      // The server couldn't place them: the country table still can.
    }
  }
  const out = new Map<string, Placed>();
  await Promise.all(
    ips.map(async (ip) => {
      const f = got[ip] ?? got[ip.toLowerCase()];
      if (f) {
        // Hosts in one city fan out a little so each can be picked, without leaving the city.
        out.set(ip, { ...f, lat: jitter(ip, f.lat, 0.04), lon: jitter(`${ip}x`, f.lon, 0.04) });
        return;
      }
      const c = await geolocate(ip);
      if (c) {
        out.set(ip, {
          lat: jitter(ip, c.lat),
          lon: jitter(`${ip}x`, c.lon),
          cc: c.cc,
          source: "country",
        });
      }
    }),
  );
  return out;
}
