/**
 * Where an address is, to the city: first from a city database kept in Lattice's data folder
 * (DB-IP IP to City Lite, CC BY 4.0, https://db-ip.com), downloaded once and then read on this
 * machine; for addresses it doesn't place, from ip-api.com's batch service, if allowed.
 *
 * What leaves the machine: the database download (nothing of yours is sent), and, for online
 * lookups, the public addresses being placed. Private and reserved addresses are never sent.
 */
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { Reader, type CityResponse } from "mmdb-lib";
import { dataDir } from "@/lib/monitor/disk.server";
import { isPublicIp } from "@/lib/scan/target";
import type { Place } from "@/lib/geo/types";

export type { Place };

export type CityDbStatus = {
  present: boolean;
  /** The month of the data, e.g. "2026-12". */
  month: string | null;
  bytes: number;
  /** 0–1 while downloading. */
  progress: number | null;
  error: string | null;
};

const dir = () => join(dataDir(), "geo");
const dbPath = () => join(dir(), "dbip-city-lite.mmdb");
const monthPath = () => join(dir(), "dbip-city-lite.month");

let reader: Reader<CityResponse> | null = null;
let readerFor = "";
let progress: number | null = null;
let lastError: string | null = null;
let downloading: Promise<void> | null = null;

export async function cityDbStatus(): Promise<CityDbStatus> {
  try {
    const s = await stat(dbPath());
    const month = (await readFile(monthPath(), "utf8").catch(() => "")).trim() || null;
    return { present: true, month, bytes: s.size, progress, error: lastError };
  } catch {
    return { present: false, month: null, bytes: 0, progress, error: lastError };
  }
}

const monthOf = (d: Date) =>
  `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;

/**
 * Download this month's database (or last month's, early in a month before it is out), unpack
 * it to a temp file and move it into place. One download at a time; a second call joins it.
 */
export function downloadCityDb(): Promise<void> {
  if (downloading) return downloading;
  downloading = (async () => {
    progress = 0;
    lastError = null;
    const now = new Date();
    const months = [
      monthOf(now),
      monthOf(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))),
    ];
    await mkdir(dir(), { recursive: true });
    const tmp = `${dbPath()}.part`;
    try {
      let res: Response | null = null;
      let month = "";
      for (const m of months) {
        const r = await fetch(`https://download.db-ip.com/free/dbip-city-lite-${m}.mmdb.gz`, {
          signal: AbortSignal.timeout(10 * 60_000),
        });
        if (r.ok && r.body) {
          res = r;
          month = m;
          break;
        }
      }
      if (!res?.body) throw new Error("db-ip.com has no city database to download right now.");
      const total = Number(res.headers.get("content-length")) || 0;
      let got = 0;
      const body = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);
      body.on("data", (chunk: Buffer) => {
        got += chunk.length;
        if (total) progress = Math.min(0.99, got / total);
      });
      await pipeline(body, createGunzip(), createWriteStream(tmp));
      // A whole file reads back: check it opens before it replaces the old one.
      new Reader<CityResponse>(await readFile(tmp));
      await rename(tmp, dbPath());
      await writeFile(monthPath(), month);
      reader = null;
      progress = null;
    } catch (e) {
      progress = null;
      lastError = e instanceof Error ? e.message : "The download failed.";
      await rm(tmp, { force: true });
      throw e;
    } finally {
      downloading = null;
    }
  })();
  return downloading;
}

async function openReader(): Promise<Reader<CityResponse> | null> {
  try {
    const s = await stat(dbPath());
    const key = `${s.size}:${s.mtimeMs}`;
    if (reader && readerFor === key) return reader;
    reader = new Reader<CityResponse>(await readFile(dbPath()));
    readerFor = key;
    return reader;
  } catch {
    return null;
  }
}

/** Places from the city database, for the addresses it has. */
export async function placesFromDb(ips: string[]): Promise<Map<string, Place>> {
  const out = new Map<string, Place>();
  const db = await openReader();
  if (!db) return out;
  for (const ip of ips) {
    try {
      const r = db.get(ip);
      const loc = r?.location;
      if (!loc || typeof loc.latitude !== "number" || typeof loc.longitude !== "number") continue;
      out.set(ip, {
        lat: loc.latitude,
        lon: loc.longitude,
        cc: r.country?.iso_code,
        city: r.city?.names?.en,
        region: r.subdivisions?.[0]?.names?.en,
        source: "city",
      });
    } catch {
      // Not an address the database can read: leave it to the next source.
    }
  }
  return out;
}

/** ip-api.com's free batch service: 100 addresses a request, 15 requests a minute. */
const BATCH = 100;
const MAX_BATCHES = 15;

/**
 * Answers already had from ip-api.com, so a live scan that is placed again and again asks for
 * each address once. An address it couldn't place is kept as null for an hour.
 */
const asked = new Map<string, { at: number; place: Place | null }>();
const ASKED_MAX = 50_000;

/** Places from ip-api.com, for public addresses only. */
export async function placesOnline(ips: string[]): Promise<Map<string, Place>> {
  const out = new Map<string, Place>();
  const now = Date.now();
  const list: string[] = [];
  for (const ip of new Set(ips.filter((a) => isPublicIp(a)))) {
    const had = asked.get(ip);
    if (had && (had.place || now - had.at < 3_600_000)) {
      if (had.place) out.set(ip, had.place);
    } else list.push(ip);
  }
  for (let i = 0; i < list.length && i / BATCH < MAX_BATCHES; i += BATCH) {
    const chunk = list.slice(i, i + BATCH);
    try {
      const res = await fetch(
        "http://ip-api.com/batch?fields=status,query,lat,lon,city,regionName,countryCode,isp,org",
        { method: "POST", body: JSON.stringify(chunk), signal: AbortSignal.timeout(15_000) },
      );
      if (!res.ok) break;
      const rows = (await res.json()) as Record<string, unknown>[];
      if (asked.size > ASKED_MAX) asked.clear();
      for (const ip of chunk) asked.set(ip, { at: now, place: null });
      for (const d of rows) {
        if (d.status !== "success" || typeof d.lat !== "number" || typeof d.lon !== "number") {
          continue;
        }
        const place: Place = {
          lat: d.lat,
          lon: d.lon,
          cc: (d.countryCode as string) || undefined,
          city: (d.city as string) || undefined,
          region: (d.regionName as string) || undefined,
          org: (d.org as string) || (d.isp as string) || undefined,
          source: "online",
        };
        out.set(String(d.query), place);
        asked.set(String(d.query), { at: now, place });
      }
    } catch {
      break;
    }
  }
  return out;
}

/**
 * Places for a list of addresses: the city database first, then (if allowed) online for the
 * rest. With no database yet, the first call starts its download and waits for it a little
 * while (it is usually done in seconds); a slow one carries on in the background.
 */
export async function placeAddresses(
  ips: string[],
  online: boolean,
): Promise<{ places: Record<string, Place>; db: CityDbStatus }> {
  const wanted = [...new Set(ips.map((ip) => ip.trim().toLowerCase()))].filter(isPublicIp);
  let db = await cityDbStatus();
  if (!db.present && !lastError) {
    const fetching = downloadCityDb().catch(() => {});
    await Promise.race([fetching, new Promise((r) => setTimeout(r, 20_000))]);
    db = await cityDbStatus();
  }
  const found = await placesFromDb(wanted);
  const rest = wanted.filter((ip) => !found.has(ip));
  if (online && rest.length) for (const [ip, p] of await placesOnline(rest)) found.set(ip, p);
  return { places: Object.fromEntries(found), db };
}
