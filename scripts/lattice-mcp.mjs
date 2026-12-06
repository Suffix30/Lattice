#!/usr/bin/env node
/**
 * Lattice's MCP server over stdio, for AI tools that start a program instead of calling an
 * address. It passes each message, unchanged, to the Lattice running on this computer (its
 * `/mcp` address) and writes back the reply. Lattice must be running.
 *
 *   node scripts/lattice-mcp.mjs
 *
 * It finds Lattice on the port PORT names (8137 when unset), or at LATTICE_URL; it reads the
 * launch key from LATTICE_KEY or the key file in Lattice's data folder (LATTICE_HOME). It reads
 * nothing else and adds nothing: what the tools may do is decided by Lattice.
 *
 * Plain JavaScript with no dependencies, so it runs from the release folder as it is.
 */
import { createInterface } from "node:readline";
import { savedKey } from "./launch-key.mjs";
import { DEFAULT_PORT } from "./listen.mjs";

const url =
  process.env.LATTICE_URL?.trim() ||
  `http://localhost:${process.env.PORT?.trim() || DEFAULT_PORT}/mcp`;

const say = (line) => process.stderr.write(`lattice-mcp: ${line}\n`);
const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);

let key;
try {
  key = savedKey();
} catch (e) {
  say(e instanceof Error ? e.message : String(e));
}
if (!key) {
  say("No launch key: start Lattice once on this computer, or set LATTICE_KEY.");
}

/** Every request gets an answer, even when Lattice can't be reached, so the tool can say why. */
function failAll(msg, message) {
  const list = Array.isArray(msg) ? msg : [msg];
  for (const m of list) {
    if (m && typeof m === "object" && "id" in m && m.id !== null) {
      send({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message } });
    }
  }
}

async function forward(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "That isn't JSON." } });
    return;
  }
  if (!key) {
    failAll(msg, "Lattice's launch key wasn't found. Start Lattice, or set LATTICE_KEY.");
    return;
  }
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "x-lattice-key": key,
      },
      body: line,
    });
  } catch {
    failAll(msg, `Lattice isn't answering at ${url}. Start it (node scripts/start.mjs).`);
    return;
  }
  if (res.status === 202) return;
  const text = await res.text();
  if (!res.ok) {
    failAll(msg, `Lattice said ${res.status}: ${text.slice(0, 300)}`);
    return;
  }
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

// Replies go out in the order the messages came in.
let queue = Promise.resolve();
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  queue = queue.then(() => forward(line));
});
// When the tool closes stdin, the last replies go out and the process ends on its own (an
// exit while a connection is still closing crashes Node on Windows).
rl.on("close", () => {
  void queue.then(() => {
    process.exitCode = 0;
  });
});
