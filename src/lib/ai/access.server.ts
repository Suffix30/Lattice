/**
 * Who may use Lattice's MCP address (mcp.server.ts): the same as the page's server functions
 * (src/lib/auth/gate.server.ts), for a program rather than a page. The connection comes from
 * this computer, through a localhost address; a browser's request (it sends an Origin) must
 * come from Lattice's own page, so another website can't reach it; and it carries the launch
 * key, as `x-lattice-key` or as `Authorization: Bearer <key>`.
 */
import { launchKey } from "../../../scripts/launch-key.mjs";
import {
  isLoopbackIp,
  LOOPBACK_HOSTS,
  parseHost,
  sameKey,
  type Refusal,
} from "@/lib/auth/gate.server";
import { KEY_HEADER } from "@/lib/auth/key";

/** `LATTICE_AI=off` turns the MCP address off. */
export const aiOff = () => /^(0|off|false|no)$/i.test(process.env.LATTICE_AI?.trim() ?? "");

export function refusalFor(
  request: Request,
  ip: string | undefined | null,
  expectedKey: string = launchKey(),
): Refusal | null {
  if (aiOff()) return { status: 404, message: "Lattice's AI connection is off (LATTICE_AI=off)." };
  if (!isLoopbackIp(ip)) {
    return { status: 403, message: "Lattice only answers requests from this computer." };
  }
  const hostHeader = (request.headers.get("host") ?? "").trim().toLowerCase();
  const host = hostHeader ? parseHost(hostHeader) : null;
  if (!host || !LOOPBACK_HOSTS.has(host.hostname) || host.username || host.pathname !== "/") {
    return { status: 403, message: "Connect through localhost, at the address Lattice printed." };
  }
  // A program sends no Origin. A browser always does: then it must be Lattice's own page.
  const origin = request.headers.get("origin");
  if (origin !== null && origin.toLowerCase() !== `http://${hostHeader}`) {
    return { status: 403, message: "Lattice's AI connection doesn't answer websites." };
  }
  const bearer = (request.headers.get("authorization") ?? "").match(/^Bearer\s+(\S+)$/i)?.[1];
  const key = request.headers.get(KEY_HEADER) ?? bearer;
  if (!key || !sameKey(key, expectedKey)) {
    return {
      status: 401,
      message: "Send Lattice's launch key (x-lattice-key, or Authorization: Bearer <key>).",
    };
  }
  return null;
}
