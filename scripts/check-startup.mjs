#!/usr/bin/env node
/**
 * Start the built server the way a user does and prove, from outside, what the README says:
 * it listens on the loopback address only (even when HOST asks for more), it sends its
 * security headers, and its server functions refuse a call without the launch key, from
 * another site, or addressed to a name other than localhost. Run after `npm run build`.
 * CI runs it on Windows, macOS and Linux, and on the unpacked release zip.
 *
 *   node scripts/check-startup.mjs [lattice-folder]
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { connect, createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The Lattice folder to start: this checkout, or an unpacked release given as the argument.
const root = process.argv[2]
  ? resolve(process.argv[2])
  : fileURLToPath(new URL("..", import.meta.url));
const KEY = "startup-check-key-0123456789";
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });

/** One HTTP request with headers fetch() won't let us set (Host). */
const send = (port, { method = "GET", path = "/", headers = {}, body } = {}) =>
  new Promise((resolve) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", (e) => resolve({ status: 0, headers: {}, text: e.message }));
    req.setTimeout(10_000, () => req.destroy(new Error("timed out")));
    req.end(body);
  });

/** True if something accepts a TCP connection at this address and port. */
const reachable = (host, port) =>
  new Promise((resolve) => {
    const s = connect({ host, port });
    const done = (v) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(2000, () => done(false));
    s.on("connect", () => done(true));
    s.on("error", () => done(false));
  });

/** A server function id from the built page, to call it the way the page does. */
function serverFnId() {
  const dir = join(root, ".output", "public", "assets");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    const m = readFileSync(join(dir, f), "utf8").match(/\(`([a-f0-9]{40,})`\)/);
    if (m) return m[1];
  }
  return null;
}

const port = await freePort();
const home = mkdtempSync(join(tmpdir(), "lattice-startup-"));
const child = spawn(process.execPath, [join(root, "scripts", "start.mjs")], {
  cwd: root,
  // HOST asks for every address: Lattice must ignore it.
  env: {
    ...process.env,
    PORT: String(port),
    HOST: "0.0.0.0",
    LATTICE_HOME: home,
    LATTICE_KEY: KEY,
    LATTICE_ALLOW_NETWORK: "",
    LATTICE_MONITOR: "off",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
child.stdout.on("data", (d) => (log += d));
child.stderr.on("data", (d) => (log += d));

try {
  let page = { status: 0 };
  for (let i = 0; i < 60 && page.status !== 200; i++) {
    await new Promise((r) => setTimeout(r, 500));
    page = await send(port, { headers: { host: `localhost:${port}` } });
  }
  check(page.status === 200, `the page loads at http://localhost:${port}/`);
  if (page.status !== 200) throw new Error(`the server did not start:\n${log}`);
  check(/HOST=0\.0\.0\.0 was ignored/.test(log), "HOST=0.0.0.0 is ignored, with a line saying so");

  const csp = String(page.headers["content-security-policy"] ?? "");
  check(/script-src 'self' 'nonce-/.test(csp), "the page carries a content security policy");
  check(/frame-ancestors 'none'/.test(csp), "the page can't be put in a frame");
  check(page.headers["x-content-type-options"] === "nosniff", "nosniff is set");

  // Every address this machine has besides loopback: nothing may answer there.
  const others = Object.values(networkInterfaces())
    .flat()
    .filter((a) => a && !a.internal && !a.address.startsWith("fe80"))
    .map((a) => a.address);
  // The probe itself must see the server where it does listen, or "nothing answers" means nothing.
  check(await reachable("127.0.0.1", port), `the probe reaches 127.0.0.1:${port}`);
  if (!others.length) console.log("note no address besides loopback on this machine to try");
  for (const addr of others) {
    check(!(await reachable(addr, port)), `nothing answers on ${addr}:${port}`);
  }

  const id = serverFnId();
  check(Boolean(id), "a server function is found in the build");
  if (id) {
    const call = (headers) =>
      send(port, {
        method: "POST",
        path: `/_serverFn/${id}`,
        headers: { "content-type": "application/json", ...headers },
        body: "{}",
      });
    const own = { host: `localhost:${port}`, origin: `http://localhost:${port}` };
    const noKey = await call(own);
    check(noKey.status === 401, `a call without the launch key is refused (${noKey.status})`);
    const wrongKey = await call({ ...own, "x-lattice-key": "not-the-key-0123456789" });
    check(wrongKey.status === 401, `a call with the wrong key is refused (${wrongKey.status})`);
    const otherSite = await call({ ...own, origin: "http://site.example", "x-lattice-key": KEY });
    check(otherSite.status === 403, `a call from another site is refused (${otherSite.status})`);
    const otherName = await call({
      host: `lattice.example:${port}`,
      origin: `http://lattice.example:${port}`,
      "x-lattice-key": KEY,
    });
    check(otherName.status === 403, `a call to another name is refused (${otherName.status})`);
    const good = await call({ ...own, "x-lattice-key": KEY });
    check(
      ![401, 403, 415].includes(good.status),
      `the page's own call gets through (${good.status})`,
    );
  }

  // The AI connection (docs/ai.md): the same key and the same refusals.
  const mcp = (headers) =>
    send(port, {
      method: "POST",
      path: "/mcp",
      headers: { host: `localhost:${port}`, "content-type": "application/json", ...headers },
      body: '{"jsonrpc":"2.0","id":1,"method":"ping"}',
    });
  const mcpNoKey = await mcp({});
  check(mcpNoKey.status === 401, `/mcp without the key is refused (${mcpNoKey.status})`);
  const mcpSite = await mcp({ origin: "http://site.example", "x-lattice-key": KEY });
  check(mcpSite.status === 403, `/mcp from another site is refused (${mcpSite.status})`);
  const mcpName = await mcp({ host: `lattice.example:${port}`, "x-lattice-key": KEY });
  check(mcpName.status === 403, `/mcp at another name is refused (${mcpName.status})`);
  const mcpOk = await mcp({ authorization: `Bearer ${KEY}` });
  check(
    mcpOk.status === 200 && mcpOk.text.includes('"result":{}'),
    `/mcp with the key answers (${mcpOk.status})`,
  );
} catch (e) {
  check(false, e instanceof Error ? e.message : String(e));
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 300));
  rmSync(home, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`\n${failures.length} start-up check(s) failed.`);
  process.exit(1);
}
console.log("\nStart-up checks passed.");
process.exit(0);
