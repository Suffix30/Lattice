/**
 * Lattice's server function checks, in one place.
 *
 * Listing any request middleware here replaces the framework's default cross-site check,
 * so `createCsrfMiddleware` is listed again by name, first. `gate` then checks every server
 * function call (src/lib/auth/gate.server.ts). `sendKey` adds the launch key to every call the
 * page makes and, on the server, applies the LATTICE_SCAN=off switch to the scan functions.
 */
import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";
import { getKey, KEY_HEADER } from "@/lib/auth/key";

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
]);

export const SCAN_OFF = "Scanning was turned off with LATTICE_SCAN=off.";

export const sendKey = createMiddleware({ type: "function" })
  .client(({ next }) => {
    const key = getKey();
    return next(key ? { headers: { [KEY_HEADER]: key } } : undefined);
  })
  .server(({ next, serverFnMeta }) => {
    if (process.env.LATTICE_SCAN === "off" && SCAN_FUNCTIONS.has(serverFnMeta.name)) {
      throw new Error(SCAN_OFF);
    }
    return next();
  });

export const startInstance = createStart(() => ({
  requestMiddleware: [csrf, gate],
  functionMiddleware: [sendKey],
}));
