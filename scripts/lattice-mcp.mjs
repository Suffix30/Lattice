#!/usr/bin/env node
/**
 * Lattice's MCP server over stdio, for AI tools that start a program instead of calling an
 * address. It passes each message, unchanged, to the Lattice running on this computer (its
 * `/mcp` address) and writes back the reply.
 *
 *   node scripts/lattice-mcp.mjs
 *
 * It finds Lattice on the port PORT names (8137 when unset), or at LATTICE_URL; it reads the
 * launch key from LATTICE_KEY or the key file in Lattice's data folder (LATTICE_HOME). It reads
 * nothing else and adds nothing: what the tools may do is decided by Lattice.
 *
 * When nothing answers on this computer, it starts Lattice itself, in the background, from the
 * folder it lives in (scripts/start.mjs, which needs a build), with scans from AI tools allowed
 * unless LATTICE_AI_SCAN says otherwise. That Lattice keeps running after the AI tool closes;
 * what it prints goes to lattice.log in the data folder. LATTICE_NO_START=1 turns this off, and
 * it never happens for a LATTICE_URL.
 *
 * Plain JavaScript with no dependencies, so it runs from the release folder as it is.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { dataDir, savedKey } from "./launch-key.mjs";
import { DEFAULT_PORT } from "./listen.mjs";

const url =
  process.env.LATTICE_URL?.trim() ||
  `http://localhost:${process.env.PORT?.trim() || DEFAULT_PORT}/mcp`;
const mayStart =
  !process.env.LATTICE_URL?.trim() &&
  !/^(1|on|true|yes)$/i.test(process.env.LATTICE_NO_START ?? "");
const START_WAIT_MS = 60_000;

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

/** Whether anything answers at Lattice's address. */
async function answers() {
  try {
    await fetch(url, { method: "GET", signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

let starting;

/**
 * Start Lattice in the background when nothing answers, and wait for it. Null when it answers,
 * else why it couldn't be started.
 */
function startLattice() {
  starting ??= (async () => {
    if (await answers()) return null;
    if (!mayStart) return `Lattice isn't running (nothing answers at ${url}).`;
    const script = fileURLToPath(new URL("./start.mjs", import.meta.url));
    const build = fileURLToPath(new URL("../.output/server/index.mjs", import.meta.url));
    if (!existsSync(build)) {
      return `Lattice isn't running and has no build to start. Run npm run build in ${fileURLToPath(new URL("..", import.meta.url))}, then try again.`;
    }
    const log = join(dataDir(), "lattice.log");
    let out = "ignore";
    try {
      mkdirSync(dataDir(), { recursive: true });
      out = openSync(log, "a");
    } catch {
      // Started anyway; only what it prints is lost.
    }
    say("Lattice wasn't running: starting it in the background.");
    const child = spawn(process.execPath, [script], {
      detached: true,
      windowsHide: true,
      stdio: ["ignore", out, out],
      env: { ...process.env, LATTICE_AI_SCAN: process.env.LATTICE_AI_SCAN?.trim() || "on" },
    });
    let ended = false;
    child.on("exit", () => (ended = true));
    child.on("error", () => (ended = true));
    child.unref();
    const until = Date.now() + START_WAIT_MS;
    while (Date.now() < until) {
      if (await answers()) {
        key ??= savedKey();
        return null;
      }
      if (ended) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    return `Lattice didn't start. What it said is in ${log}.`;
  })();
  const now = starting;
  // A later message tries again if this start failed or Lattice stopped since.
  void now.then(() => (starting = undefined));
  return now;
}

const DOWN_TOOL = "lattice_not_running";

/**
 * While Lattice can't be reached, answer the handshake here, with one tool that says so, so the
 * AI tool connects and can tell the person what to do instead of only "failed to start".
 */
function answerDown(msg, why) {
  const list = Array.isArray(msg) ? msg : [msg];
  const unanswered = [];
  for (const m of list) {
    if (!m || typeof m !== "object" || !("id" in m) || m.id === null) continue;
    if (m.method === "initialize") {
      const asked = m.params?.protocolVersion;
      send({
        jsonrpc: "2.0",
        id: m.id,
        result: {
          protocolVersion: typeof asked === "string" ? asked : "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "lattice", version: "0" },
          instructions: why,
        },
      });
    } else if (m.method === "tools/list") {
      send({
        jsonrpc: "2.0",
        id: m.id,
        result: {
          tools: [
            {
              name: DOWN_TOOL,
              description: `Lattice isn't reachable, so its tools aren't here. ${why} Call this to get that message.`,
              inputSchema: { type: "object", properties: {} },
            },
          ],
        },
      });
    } else if (m.method === "tools/call") {
      send({
        jsonrpc: "2.0",
        id: m.id,
        result: { content: [{ type: "text", text: why }], isError: true },
      });
    } else if (m.method === "ping") {
      send({ jsonrpc: "2.0", id: m.id, result: {} });
    } else unanswered.push(m);
  }
  failAll(unanswered, why);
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
  if (!key && mayStart) {
    const why = await startLattice();
    if (why) {
      answerDown(msg, why);
      return;
    }
  }
  if (!key) {
    answerDown(
      msg,
      "Lattice's launch key wasn't found: start Lattice once on this computer (npm start), or set LATTICE_KEY. Then restart this AI tool so it picks up Lattice's tools.",
    );
    return;
  }
  const post = () =>
    fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "x-lattice-key": key,
      },
      body: line,
    }).catch(() => null);
  let res = await post();
  if (!res && mayStart) {
    const why = await startLattice();
    if (why) {
      answerDown(msg, why);
      return;
    }
    res = await post();
  }
  if (!res) {
    answerDown(
      msg,
      `Lattice isn't running (nothing answers at ${url}). Start it in its folder with npm start (with LATTICE_AI_SCAN=on to allow scans), then restart this AI tool so it picks up Lattice's tools.`,
    );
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
