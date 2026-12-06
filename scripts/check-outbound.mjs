#!/usr/bin/env node
/**
 * Keep the privacy claim true: every outside host named in the built page is either one the
 * page may reach (OUTBOUND_HOSTS in src/lib/auth/headers.ts, which also writes the content
 * security policy, so the browser blocks anything else) or one it only names: a link you can
 * click, an XML namespace, a credit in a font or a library's error text. A new host fails
 * this check until it is put in one list or the other. Each host the page may reach must be
 * named in the README too. Run after `npm run build`; CI runs it.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Named in the built page but never requested by it, and why. */
const NAMED_ONLY = {
  "www.w3.org": "XML and SVG namespaces",
  localhost: "the router's fallback origin",
  "github.com": "links in library error messages",
  "react.dev": "links in React's error messages",
  "maplibre.org": "the MapLibre credit link on the map",
  "maplibre.invalid": "a placeholder the map library never requests",
  "wiki.openstreetmap.org": "a link in the map library's no-WebGL message",
  "tailwindcss.com": "the licence comment in the stylesheet",
  "nvd.nist.gov": "CVE links you click, opened in a new tab",
  "www.magenta.gr": "credit inside a bundled 3D font",
  "www.ellak.gr": "licence link inside a bundled 3D font",
  "www.shadertoy.com": "credit in a 3D library comment",
};

const headers = readFileSync(join(root, "src", "lib", "auth", "headers.ts"), "utf8");
const block = headers.match(/export const OUTBOUND_HOSTS = \{([\s\S]*?)\} as const;/)?.[1];
if (!block) {
  console.error("OUTBOUND_HOSTS was not found in src/lib/auth/headers.ts.");
  process.exit(1);
}
const outbound = [...block.matchAll(/"https:\/\/([a-z0-9.-]+)"/g)].map((m) => m[1]);

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(m?js|css|html|json|webmanifest)$/.test(name)) files.push(p);
  }
};
const pub = join(root, ".output", "public");
try {
  walk(pub);
} catch {
  console.error("No build found. Run `npm run build` first.");
  process.exit(1);
}

const seen = new Map();
for (const f of files) {
  for (const m of readFileSync(f, "utf8").matchAll(/(?:https?|wss?):\/\/([a-z0-9][a-z0-9.-]*)/gi)) {
    const host = m[1].toLowerCase().replace(/\.$/, "");
    if (!seen.has(host)) seen.set(host, f.slice(root.length));
  }
}

const problems = [];
for (const [host, file] of seen) {
  if (outbound.includes(host) || host in NAMED_ONLY) continue;
  problems.push(
    `${host} (in ${file}) is in neither OUTBOUND_HOSTS nor this script's NAMED_ONLY list.`,
  );
}
const readme = readFileSync(join(root, "README.md"), "utf8").toLowerCase();
const nameInReadme = {
  "ipwho.is": "ipwho.is",
  "internetdb.shodan.io": "internetdb",
  "tiles.openfreemap.org": "openfreemap",
};
for (const host of outbound) {
  const word = nameInReadme[host] ?? host;
  if (!readme.includes(word)) problems.push(`${host} may be reached but the README never says so.`);
}
for (const host of Object.keys(NAMED_ONLY)) {
  if (outbound.includes(host)) problems.push(`${host} is in both lists.`);
}

console.log(`Outside hosts in the built page: ${[...seen.keys()].sort().join(", ") || "none"}`);
console.log(`May be reached: ${outbound.join(", ")}`);
if (problems.length) {
  for (const p of problems) console.error(`FAIL ${p}`);
  process.exit(1);
}
console.log("Outbound check passed.");
