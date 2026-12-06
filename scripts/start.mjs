#!/usr/bin/env node
/**
 * Run the production build (`npm run build` first). Listens on localhost only,
 * port 8137 unless PORT is set (8080 is Burp Suite's), and nowhere else
 * unless LATTICE_ALLOW_NETWORK=1 is set, on Windows, Linux and macOS alike.
 */
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";
import { keyedAddress } from "./launch-key.mjs";
import { listenAddress, listenPort } from "./listen.mjs";

const entry = fileURLToPath(new URL("../.output/server/index.mjs", import.meta.url));
if (!existsSync(entry)) {
  console.error("No build found. Run `npm run build` first, then `npm start`.");
  process.exit(1);
}

const { host, note } = listenAddress(process.env);
let port;
try {
  port = listenPort(process.env);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
if (note) console.warn(note);

// Say so plainly when the port is taken, instead of exiting without a word.
const free = await new Promise((resolve) => {
  const probe = createServer()
    .once("error", () => resolve(false))
    .once("listening", () => probe.close(() => resolve(true)))
    .listen(port, host);
});
if (!free) {
  console.error(
    `Port ${port} is already in use on ${host}. Close the other program (or another copy of Lattice), ` +
      `or pick another port, for example:  PORT=8090 npm start  (PowerShell: $env:PORT=8090; npm start)`,
  );
  process.exit(1);
}

process.env.HOST = host;
// Not ??=: a NITRO_HOST left in the environment must not widen what Lattice listens on.
process.env.NITRO_HOST = host;
process.env.PORT = String(port);
process.env.NITRO_PORT = String(port);

let address;
try {
  address = keyedAddress(port);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
console.log(`Lattice is running. Open it at\n\n  ${address}\n`);
console.log("The part after #k= is the launch key: keep it to yourself. Ctrl+C stops Lattice.");
await import(pathToFileURL(entry).href);
