#!/usr/bin/env node
/**
 * Run the production build (`npm run build` first). Listens on localhost only,
 * port 8080 unless PORT is set, on Windows, Linux and macOS alike.
 */
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";
import { keyedAddress } from "./launch-key.mjs";

const entry = fileURLToPath(new URL("../.output/server/index.mjs", import.meta.url));
if (!existsSync(entry)) {
  console.error("No build found. Run `npm run build` first, then `npm start`.");
  process.exit(1);
}

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 8080);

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
process.env.NITRO_HOST ??= host;
process.env.PORT = String(port);
process.env.NITRO_PORT ??= String(port);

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
