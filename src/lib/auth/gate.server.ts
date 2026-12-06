/**
 * The check every server function call passes before it runs (wired up in src/start.ts):
 * the connection comes from this computer, the page was opened at a localhost address, the
 * request comes from Lattice's own page as JSON, and it carries the launch key.
 *
 * Any program on this computer can forge headers; only the key tells Lattice's page apart
 * from them. The other checks stop other websites and DNS rebinding before the key is read.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { launchKey } from "../../../scripts/launch-key.mjs";
import { KEY_HEADER, KEY_REFUSAL } from "@/lib/auth/key";

export type Refusal = { status: number; message: string };

export const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function isLoopbackIp(ip: string | undefined | null): boolean {
  const bare = (ip ?? "").replace(/^::ffff:/i, "");
  return bare === "127.0.0.1" || bare === "::1";
}

export function parseHost(value: string): URL | null {
  try {
    return new URL(`http://${value}`);
  } catch {
    return null;
  }
}

export function sameKey(given: string, expected: string): boolean {
  // Hash both so they are the same length; timingSafeEqual then compares without leaking where
  // they differ.
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/** Why this server function request is refused, or null when it may run. */
export function refusal(
  request: Request,
  ip: string | undefined | null,
  expectedKey: string = launchKey(),
): Refusal | null {
  if (!isLoopbackIp(ip)) {
    return { status: 403, message: "Lattice only answers requests from this computer." };
  }
  const hostHeader = (request.headers.get("host") ?? "").trim().toLowerCase();
  const host = hostHeader ? parseHost(hostHeader) : null;
  if (!host || !LOOPBACK_HOSTS.has(host.hostname) || host.username || host.pathname !== "/") {
    return {
      status: 403,
      message: "Open Lattice through localhost, at the address it printed when it started.",
    };
  }
  // Browsers always send Origin with a POST from a page. It must be this very address:
  // another port on localhost is another program.
  const origin = request.headers.get("origin");
  if (!origin || origin.toLowerCase() !== `http://${hostHeader}`) {
    return { status: 403, message: "Lattice only answers its own page." };
  }
  // Server functions send JSON. A form post (urlencoded, multipart, text/plain) is what a
  // cross-site form would send without asking the browser first.
  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (request.method !== "POST" || type !== "application/json") {
    return { status: 415, message: "Lattice only answers its own page." };
  }
  const key = request.headers.get(KEY_HEADER);
  if (!key || !sameKey(key, expectedKey)) return { status: 401, message: KEY_REFUSAL };
  return null;
}
