/**
 * Lattice's server function checks, in one place.
 *
 * Listing any request middleware here replaces the framework's default cross-site check,
 * so `createCsrfMiddleware` is listed again by name, after `headers`, which only adds
 * response headers. `gate` then checks every server
 * function call (src/lib/auth/gate.server.ts). `sendKey` adds the launch key to every call the
 * page makes and, on the server, applies the LATTICE_SCAN=off switch to the scan functions.
 */
import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";
import { getKey, KEY_HEADER } from "@/lib/auth/key";
import { newNonce, withSecurityHeaders } from "@/lib/auth/headers";
import { SCAN_OFF, scanOff } from "@/lib/scan/switches";

export { SCAN_OFF };

/**
 * Security headers on every response (src/lib/auth/headers.ts). The page's nonce goes to the
 * router through the request context, so the framework's inline scripts carry it. `vite dev`
 * injects scripts of its own, so the content security policy is for the built server only.
 */
export const headers = createMiddleware().server(async ({ next }) => {
  const nonce = import.meta.env.PROD ? newNonce() : undefined;
  const result: unknown = await next({ context: { nonce } });
  // A later step may answer with a Response of its own (a refusal) instead of a result.
  if (result instanceof Response) return withSecurityHeaders(result, nonce);
  const r = result as Awaited<ReturnType<typeof next>> | undefined;
  if (r?.response instanceof Response) {
    return { ...r, response: withSecurityHeaders(r.response, nonce) };
  }
  return r as Awaited<ReturnType<typeof next>>;
});

export const csrf = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
  failureResponse: () =>
    new Response("Lattice only answers its own page.", {
      status: 403,
      headers: { "content-type": "text/plain; charset=utf-8" },
    }),
});

export const gate = createMiddleware().server(async ({ request, handlerType, next }) => {
  if (handlerType !== "serverFn") return next();
  const [{ refusal }, { getRequestIP }] = await Promise.all([
    import("@/lib/auth/gate.server"),
    import("@tanstack/react-start/server"),
  ]);
  const no = refusal(request, getRequestIP());
  if (no) {
    return new Response(no.message, {
      status: no.status,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return next();
});

/** The server functions that scan or read files at a location; LATTICE_SCAN=off stops them. */
export const SCAN_FUNCTIONS = new Set([
  "getRunnerInfo",
  "getLocationDetail",
  "startLocation",
  "getSshKey",
  "startScan",
  "getScan",
  "stopScan",
  "tailFile",
  "listRecent",
  "checkTakeovers",
  "findOrigins",
  "takeShots",
]);

export const sendKey = createMiddleware({ type: "function" })
  .client(({ next }) => {
    const key = getKey();
    return next(key ? { headers: { [KEY_HEADER]: key } } : undefined);
  })
  .server(({ next, serverFnMeta }) => {
    if (scanOff() && SCAN_FUNCTIONS.has(serverFnMeta.name)) {
      throw new Error(SCAN_OFF);
    }
    return next();
  });

export const startInstance = createStart(() => ({
  requestMiddleware: [headers, csrf, gate],
  functionMiddleware: [sendKey],
}));
