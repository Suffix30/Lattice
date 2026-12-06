import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { tidyProgram } from "@/lib/scan/program";
import { programSchema } from "@/lib/scan/schema";
import type { CityDbStatus } from "@/lib/geo/city.server";
import { MAX_CANDIDATES, MAX_FRONTED, type OriginReport } from "@/lib/geo/origin";
import type { Place } from "@/lib/geo/types";
import { MAX_FRESH_NAMES, type FreshCheck, type FreshReport } from "@/lib/graph/freshness";

// Placing addresses to the city (see city.server.ts). Who may call these is checked once, in
// src/start.ts. Each handler imports lazily so node:fs never reaches the browser bundle.

const ip = z.string().trim().min(2).max(45);

export const locateAddresses = createServerFn({ method: "POST" })
  .validator(z.object({ ips: z.array(ip).max(5000), online: z.boolean() }))
  .handler(async ({ data }): Promise<{ places: Record<string, Place>; db: CityDbStatus }> => {
    const { placeAddresses } = await import("@/lib/geo/city.server");
    return placeAddresses(data.ips, data.online);
  });

export const getCityDb = createServerFn({ method: "POST" })
  .validator(z.object({}))
  .handler(async (): Promise<CityDbStatus> => {
    const { cityDbStatus } = await import("@/lib/geo/city.server");
    return cityDbStatus();
  });

/** Download (or update) the city database; returns at once, see getCityDb for progress. */
export const fetchCityDb = createServerFn({ method: "POST" })
  .validator(z.object({}))
  .handler(async (): Promise<CityDbStatus> => {
    const { cityDbStatus, downloadCityDb } = await import("@/lib/geo/city.server");
    void downloadCityDb().catch(() => {});
    return cityDbStatus();
  });

const hostName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);

/**
 * Look for the real servers behind CDN names (see origin.server.ts). It sends requests to the
 * target's addresses, so it needs the same yes as a scan.
 */
export const findOrigins = createServerFn({ method: "POST" })
  .validator(
    z.object({
      names: z.array(hostName).min(1).max(MAX_FRONTED),
      candidates: z.array(ip).max(MAX_CANDIDATES),
      authorized: z.literal(true),
      program: programSchema.optional(),
    }),
  )
  .handler(async ({ data }): Promise<OriginReport> => {
    const { findOrigins: run } = await import("@/lib/geo/origin.server");
    return run(data.names, data.candidates, tidyProgram(data.program));
  });

/**
 * Duplicate risk (see freshness.server.ts). It sends the names to crt.sh and the Internet
 * Archive and the addresses to Shodan, never to the target, so it needs no scan permission.
 */
export const checkFreshness = createServerFn({ method: "POST" })
  .validator(
    z.object({
      items: z
        .array(z.object({ name: hostName, ips: z.array(ip).max(8) }))
        .min(1)
        .max(MAX_FRESH_NAMES),
    }),
  )
  .handler(async ({ data }): Promise<FreshReport> => {
    const { checkFreshness: run } = await import("@/lib/graph/freshness.server");
    return run(data.items);
  });

/** What earlier duplicate-risk checks found for these names. Asks no one. */
export const getFreshness = createServerFn({ method: "POST" })
  .validator(z.object({ names: z.array(z.string().max(253)).max(20_000) }))
  .handler(async ({ data }): Promise<FreshCheck[]> => {
    const { keptFreshness } = await import("@/lib/graph/freshness.server");
    return keptFreshness(data.names.map((n) => n.trim().toLowerCase()));
  });
