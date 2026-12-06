/**
 * The headers every Lattice response carries. The content security policy lets the page run
 * only Lattice's own scripts (and the framework's inline start-up scripts, which carry this
 * response's nonce), and talk only to Lattice itself and the few hosts the README lists. So a
 * scan string that slipped past escaping could not run script or send anything anywhere, and
 * no web site can put Lattice in a frame.
 */

/**
 * Every host the page may reach, and why. Each is opt-in, one at a time (see the README's
 * privacy paragraph). Adding a host here is adding an outbound request: document it there.
 */
export const OUTBOUND_HOSTS = {
  /** Single-IP lookup and "Locate my connection". */
  "https://ipwho.is": "connect",
  /** "Check exposure", one public IP at a time. */
  "https://internetdb.shodan.io": "connect",
  /** Street tiles, glyphs and sprites, once you zoom the flat map in past country level. */
  "https://tiles.openfreemap.org": "connect+img",
} as const;

const hosts = (use: "connect" | "img") =>
  Object.entries(OUTBOUND_HOSTS)
    .filter(([, v]) => v.includes(use))
    .map(([h]) => h);

/** The content security policy for a page served with this nonce. */
export function contentSecurityPolicy(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    // React sets style attributes and the map library writes styles at run time; neither can
    // run script.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${hosts("img").join(" ")}`,
    "font-src 'self' data:",
    `connect-src 'self' ${hosts("connect").join(" ")}`,
    // The map library draws in a worker it makes from a blob.
    "worker-src 'self' blob:",
    "child-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Headers for every response. With a nonce, the content security policy too. */
export function securityHeaders(nonce?: string): Record<string, string> {
  const out: Record<string, string> = {
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), usb=(), payment=()",
  };
  if (nonce) out["Content-Security-Policy"] = contentSecurityPolicy(nonce);
  return out;
}

/** A fresh nonce: 16 random bytes, base64. */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/**
 * The response with the headers set. Some responses (a redirect, one a fetch made) have
 * headers that can't be changed; those are copied first.
 */
export function withSecurityHeaders(res: Response, nonce?: string): Response {
  const add = securityHeaders(nonce);
  // A page that is not HTML runs no script: the policy would only get in the way of
  // downloads, so it goes on HTML responses only.
  const html = (res.headers.get("content-type") ?? "").includes("text/html");
  if (!html) delete add["Content-Security-Policy"];
  try {
    for (const [k, v] of Object.entries(add)) res.headers.set(k, v);
    return res;
  } catch {
    const copy = new Response(res.body, res);
    for (const [k, v] of Object.entries(add)) copy.headers.set(k, v);
    return copy;
  }
}
