#!/usr/bin/env node
/**
 * Remake the screenshots in docs/images. Starts a clean copy of the built Lattice (its own
 * data folder), opens it in headless Chrome at 1920x1080, loads the built-in sample (made-up
 * hosts on documentation addresses) and takes each shot. Nothing of yours is on the map. The
 * data folder starts with made-up duplicate-risk answers, two kept screenshots of the sample's
 * shop site and a watch with four weeks of made-up history, so those have something to show.
 * Run `npm run build` first. Needs Chrome, Chromium or Edge; set
 * CHROME to its path if it isn't found. The map shot loads street tiles from OpenFreeMap.
 *
 *   node scripts/screenshots.mjs              every shot
 *   node scripts/screenshots.mjs graph map    only these (the steps before them still run)
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const outDir = join(root, "docs", "images");
const WIDTH = 1920;
const HEIGHT = 1080;
const NAMES = [
  "changes",
  "graph",
  "details",
  "menu",
  "nodes",
  "slider",
  "table",
  "screenshots",
  "globe",
  "map",
  "import",
  "rhythm",
  "freshness",
];
const DAY = 24 * 3600 * 1000;

const only = process.argv.slice(2);
const unknown = only.filter((n) => !NAMES.includes(n));
if (unknown.length) {
  console.error(`Unknown shot: ${unknown.join(", ")}. The shots are: ${NAMES.join(", ")}.`);
  process.exit(1);
}
if (!existsSync(join(root, ".output", "server", "index.mjs"))) {
  console.error("No build found: run `npm run build` first.");
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const pf = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA];
  const candidates = {
    win32: pf
      .filter(Boolean)
      .flatMap((d) => [
        join(d, "Google", "Chrome", "Application", "chrome.exe"),
        join(d, "Microsoft", "Edge", "Application", "msedge.exe"),
      ]),
    darwin: [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ],
    linux: [
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/snap/bin/chromium",
      "/usr/bin/microsoft-edge",
    ],
  }[process.platform];
  return (candidates ?? []).find((p) => existsSync(p));
}

/** Headless Chrome driven over the DevTools protocol; Node's own WebSocket, no packages. */
async function openChrome(chrome, profile) {
  const port = await freePort();
  const proc = spawn(
    chrome,
    [
      "--headless=new",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      `--window-size=${WIDTH},${HEIGHT}`,
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  let page;
  for (let i = 0; i < 75 && !page; i++) {
    await sleep(200);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      page = list.find((t) => t.type === "page");
    } catch {
      // Not up yet.
    }
  }
  if (!page) {
    proc.kill();
    throw new Error("Chrome did not start.");
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.addEventListener("open", r);
    ws.addEventListener("error", j);
  });
  let id = 0;
  const waiting = new Map();
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(e.data);
    if (!msg.id || !waiting.has(msg.id)) return;
    const { resolve, reject } = waiting.get(msg.id);
    waiting.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      waiting.set(n, { resolve, reject });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: WIDTH,
    height: HEIGHT,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const b = {
    async go(url) {
      await send("Page.navigate", { url });
      await sleep(2500);
    },
    async eval(expression) {
      const r = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text ?? "script failed");
      return r.result.value;
    },
    /** Click the first visible control whose text, aria-label or title matches. */
    async click(text, { exact = false } = {}) {
      const ok = await b.eval(`(() => {
        const want = ${JSON.stringify(text)};
        const els = [...document.querySelectorAll('button,a,[role=menuitem],[role=tab],summary,label')];
        const hit = els.find((e) => {
          if (e.offsetParent === null) return false;
          const t = (e.innerText || '').trim();
          const names = [e.getAttribute('aria-label') || '', e.title || ''];
          return ${exact} ? t === want || names.includes(want) : t.includes(want) || names.some((n) => n.includes(want));
        });
        if (!hit) return false;
        hit.scrollIntoView({ block: 'center' });
        hit.click();
        return true;
      })()`);
      if (!ok) throw new Error(`No control named "${text}" on the page.`);
      await sleep(700);
    },
    mouse(type, x, y, extra = {}) {
      return send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        clickCount: 1,
        ...extra,
      });
    },
    async tap(x, y, button = "left") {
      await b.mouse("mouseMoved", x, y, { button: "none" });
      await b.mouse("mousePressed", x, y, { button });
      await b.mouse("mouseReleased", x, y, { button });
      await sleep(600);
    },
    async key(key, code, extra = {}) {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, ...extra });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, ...extra });
    },
    type(text) {
      return send("Input.insertText", { text });
    },
    async wheel(x, y, deltaY, times = 1) {
      for (let i = 0; i < times; i++) {
        await send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY });
        await sleep(120);
      }
      await sleep(800);
    },
    /** The page as a 1280x800 JPEG, the way Lattice keeps a web page screenshot. */
    async jpeg() {
      const { data } = await send("Page.captureScreenshot", {
        format: "jpeg",
        quality: 70,
        clip: { x: 0, y: 0, width: 1280, height: 800, scale: 1 },
      });
      return Buffer.from(data, "base64");
    },
    async shot(name) {
      if (only.length && !only.includes(name)) return;
      const { data } = await send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(outDir, `${name}.png`), Buffer.from(data, "base64"));
      console.log(`saved docs/images/${name}.png`);
    },
    close() {
      try {
        ws.close();
      } catch {
        // Already closed.
      }
      proc.kill();
    },
  };
  return b;
}

/** A made-up home page for the sample's shop site, in two looks. */
const samplePage = (
  headline,
  color,
) => `<!doctype html><html><body style="margin:0;font:18px system-ui,sans-serif;background:#f6f7f9;color:#1d2433">
<header style="background:${color};color:#fff;padding:22px 48px;font-size:26px;font-weight:700">Northwind <span style="font-weight:400;font-size:16px;margin-left:32px">Products · Support · About</span></header>
<main style="padding:72px 48px;max-width:760px"><h1 style="font-size:44px;margin:0 0 18px">${headline}</h1>
<p>Example content for Lattice's screenshots. Northwind is a made-up company.</p>
<a style="display:inline-block;margin-top:24px;padding:14px 28px;background:${color};color:#fff;border-radius:8px;text-decoration:none">Get started</a></main></body></html>`;

/**
 * Screenshots kept for the sample's shop site, as if taken twice: the page changed between.
 * Written straight into the data folder, in the form shots.server.ts keeps them.
 */
async function seedShots(b, home) {
  const url = "https://shop.northwind.example";
  const dir = join(home, "shots", createHash("sha256").update(url).digest("hex").slice(0, 16));
  mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const looks = [
    {
      at: now - 9 * DAY,
      hash: "0".repeat(64),
      html: samplePage("Tea, coffee and more since 1994", "#1d3557"),
    },
    {
      at: now - 2 * DAY,
      hash: "f".repeat(64),
      html: samplePage("Sign in to the new customer portal", "#8a2c4b"),
    },
  ];
  const versions = [];
  for (const l of looks) {
    await b.go(`data:text/html;base64,${Buffer.from(l.html).toString("base64")}`);
    const bytes = await b.jpeg();
    writeFileSync(join(dir, `${l.at}.jpg`), bytes);
    const at = new Date(l.at).toISOString();
    versions.push({ at, hash: l.hash, status: 200, title: "Northwind", bytes: bytes.length });
  }
  const entry = { url, checkedAt: versions.at(-1).at, versions };
  writeFileSync(join(home, "shots", "index.json"), JSON.stringify({ entries: { [url]: entry } }));
}

const FRESH_NAMES = [
  "northwind.example",
  "www.northwind.example",
  "mail.northwind.example",
  "shop.northwind.example",
  "vpn.northwind.example",
  "api.northwind.example",
  "grafana.northwind.example",
  "build.northwind.example",
  "jenkins.northwind.example",
  "staging.northwind.example",
];

/** Made-up duplicate-risk answers for the sample's names: a few fresh, a few picked over. */
function seedFreshness(home) {
  const now = Date.now();
  const s = (firstCert, firstArchived, shodan, listed) => ({
    firstCert,
    firstArchived,
    shodan,
    listed,
  });
  const none = { name: false, address: false, vulns: 0 };
  const signals = {
    "staging.northwind.example": s(now - 12 * DAY, "none", none, "none"),
    "jenkins.northwind.example": s(now - 35 * DAY, "none", { ...none, address: true }, "none"),
    "build.northwind.example": s(now - 70 * DAY, "none", none, "none"),
    "grafana.northwind.example": s(
      now - 200 * DAY,
      now - 150 * DAY,
      { ...none, address: true },
      "none",
    ),
    "api.northwind.example": s(
      now - 500 * DAY,
      now - 400 * DAY,
      { ...none, address: true },
      "wildcard",
    ),
    "vpn.northwind.example": s(
      now - 900 * DAY,
      now - 800 * DAY,
      { ...none, address: true },
      "wildcard",
    ),
    "shop.northwind.example": s(
      now - 1200 * DAY,
      now - 1100 * DAY,
      { name: true, address: true, vulns: 0 },
      "wildcard",
    ),
    "mail.northwind.example": s(
      now - 2000 * DAY,
      now - 1900 * DAY,
      { name: true, address: true, vulns: 0 },
      "name",
    ),
    "www.northwind.example": s(
      now - 3000 * DAY,
      now - 3200 * DAY,
      { name: true, address: true, vulns: 2 },
      "name",
    ),
    "northwind.example": s(
      now - 3000 * DAY,
      now - 3300 * DAY,
      { name: true, address: true, vulns: 2 },
      "name",
    ),
  };
  const checks = Object.fromEntries(
    Object.entries(signals).map(([name, sig]) => [
      name,
      { name, at: now - 3600 * 1000, signals: sig },
    ]),
  );
  writeFileSync(join(home, "freshness.json"), JSON.stringify({ checks }));
}

/**
 * A folder watch (on an empty folder) with four weeks of made-up history in which changes land
 * on Tuesday to Thursday afternoons, so its ship rhythm has something to show.
 */
function seedRhythm(home, folder) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      watches: [
        { name: "northwind.example", source: { kind: "files", location: "local", folder } },
      ],
    }),
  );
  const id = createHash("sha256").update(`local\n${folder}`).digest("hex").slice(0, 16);
  const H = 3600 * 1000;
  const end = Math.floor(Date.now() / (6 * H)) * 6 * H;
  const lines = [];
  let i = 0;
  for (let at = end - 28 * 24 * H; at <= end; at += 6 * H, i++) {
    let changed = false;
    for (let t = at - 6 * H + 1; t <= at && i > 0; t += H / 2) {
      const d = new Date(t);
      if ([2, 3, 4].includes(d.getDay()) && d.getHours() === 15) changed = true;
    }
    const tally = {
      newHosts: changed ? 1 : 0,
      newPorts: changed ? 1 : 0,
      backHosts: 0,
      backPorts: 0,
      goneHosts: 0,
      gonePorts: 0,
    };
    lines.push(
      JSON.stringify({
        key: `demo-${i}`,
        dir: `demo-${i}`,
        scan: `demo-${i}`,
        subject: "northwind.example",
        at,
        events: 10,
        hosts: 12,
        ports: 20,
        baseline: i === 0,
        quiet: false,
        tally,
        changes: [],
        more: 0,
      }),
    );
  }
  mkdirSync(join(home, "runs"), { recursive: true });
  writeFileSync(join(home, "runs", `${id}.jsonl`), `${lines.join("\n")}\n`);
}

/** The shots, in order: each step leaves the page ready for the next. */
async function takeShots(b, url, folder) {
  await b.go(url);
  await sleep(1500);
  await b.click("Try a sample");
  await sleep(5000);
  await b.shot("changes");

  // The graph alone, then a host's details beside it.
  await b.click("Close panel");
  await sleep(4000);
  await b.click("Fit", { exact: true });
  await sleep(1500);
  await b.shot("graph");
  await b.tap(1319, 552);
  await sleep(1500);
  await b.shot("details");

  // Lattice's own right-click menu on the selected host.
  await b.tap(1126, 551, "right");
  await sleep(800);
  await b.shot("menu");
  await b.key("Escape", "Escape");
  await sleep(500);
  await b.key("Escape", "Escape");
  await sleep(800);

  // Nodes: a search, with the counts by port and software open.
  await b.click("Nodes", { exact: true });
  await sleep(800);
  await b.eval(`(() => {
    const s = [...document.querySelectorAll('summary')].find((e) => e.innerText.includes('Counts by port'));
    if (s && !s.parentElement.open) s.click();
  })()`);
  await sleep(800);
  await b.eval(`document.querySelector('input[type=search], input[placeholder^=Search]').focus()`);
  await b.type("port:443");
  await sleep(1500);
  await b.shot("nodes");
  await b.key("a", "KeyA", {
    modifiers: process.platform === "darwin" ? 4 : 2,
    windowsVirtualKeyCode: 65,
  });
  await b.key("Backspace", "Backspace", { windowsVirtualKeyCode: 8 });
  await sleep(800);
  await b.click("Nodes", { exact: true });
  await sleep(500);

  // The time slider at an earlier run, then closed again.
  await b.click("History");
  await sleep(1200);
  await b.eval(`(() => {
    const r = document.querySelector('input[type=range]');
    if (!r) return;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(r, String(Number(r.min) + 2));
    r.dispatchEvent(new Event('input', { bubbles: true }));
    r.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(2500);
  await b.shot("slider");
  await b.tap(1877, 1041);
  await sleep(1000);

  await b.click("Table view");
  await sleep(1500);
  await b.shot("table");

  // The shop site's details, scrolled to its two kept screenshots.
  await b.click("Hosts (");
  await sleep(1000);
  await b.eval(`(() => {
    const host = [...document.querySelectorAll('td button')].find((e) => e.innerText.trim() === 'shop.northwind.example');
    host?.click();
  })()`);
  await sleep(2500);
  await b.eval(`(() => {
    const h = [...document.querySelectorAll('h3')].find((e) => e.textContent.startsWith('Screenshots'));
    h?.scrollIntoView({ block: 'start' });
  })()`);
  await sleep(1500);
  await b.shot("screenshots");
  await b.key("Escape", "Escape");
  await sleep(500);

  // The globe, still, closer in and turned so Europe is in the middle.
  await b.click("Globe view");
  await sleep(5000);
  await b.click("Spinning");
  await sleep(500);
  await b.click("Fit", { exact: true });
  await sleep(2000);
  await b.wheel(990, 540, -300, 3);
  await sleep(1500);
  await b.mouse("mouseMoved", 990, 250, { button: "none" });
  await b.mouse("mousePressed", 990, 250);
  for (let y = 260; y <= 620; y += 20) await b.mouse("mouseMoved", 1000, y);
  await b.mouse("mouseReleased", 1000, 620);
  await sleep(3000);
  await b.shot("globe");

  // The flat map, zoomed in on western Europe where the sample's hosts are.
  await b.click("Map view");
  await sleep(4000);
  await b.wheel(975, 410, -200, 3);
  await sleep(3000);
  await b.shot("map");

  await b.click("Import", { exact: true });
  await sleep(1200);
  await b.shot("import");

  // The watch's ship rhythm, under Changes.
  await b.click("Changes");
  await sleep(1500);
  await b.eval(`(() => {
    const w = [...document.querySelectorAll('button[aria-expanded]')].find((e) => e.innerText.startsWith('northwind.example') && e.innerText.includes('This PC'));
    w?.click();
  })()`);
  await sleep(2500);
  await b.eval(`(() => {
    const r = [...document.querySelectorAll('span,p,div')].find((e) => e.innerText?.trim() === 'Rhythm');
    r?.scrollIntoView({ block: 'center' });
  })()`);
  // The watched folder is a temporary one on this computer: show a plain path in its place.
  await b.eval(`(() => {
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (n.data.includes(${JSON.stringify(folder)})) n.data = n.data.replaceAll(${JSON.stringify(folder)}, "~/scans/northwind");
    }
  })()`);
  await sleep(1000);
  await b.shot("rhythm");

  // Duplicate risk for a pasted list of the sample's names (the sample's own hosts are on
  // documentation addresses, which Lattice never looks up), from the made-up answers.
  await b.click("Import", { exact: true });
  await sleep(1000);
  await b.eval(`(() => {
    const t = document.querySelector('textarea');
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    set.call(t, ${JSON.stringify(FRESH_NAMES.join("\n"))});
    t.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(500);
  await b.click("Map it", { exact: true });
  await sleep(3000);
  await b.click("Nodes", { exact: true });
  await sleep(1000);
  await b.click("Duplicate risk");
  await sleep(2000);
  await b.shot("freshness");
}

const chrome = findChrome();
if (!chrome) {
  console.error("Chrome, Chromium or Edge wasn't found: set CHROME to its path.");
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "lattice-shots-"));
const port = await freePort();
const home = join(work, "home");
mkdirSync(home, { recursive: true });
seedFreshness(home);
const folder = join(work, "watched");
seedRhythm(home, folder);
const key = `shots-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
const server = spawn(process.execPath, [join(root, "scripts", "start.mjs")], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(port),
    LATTICE_HOME: home,
    LATTICE_KEY: key,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
server.stdout.on("data", (d) => (log += d));
server.stderr.on("data", (d) => (log += d));

let b;
let failed = false;
try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await sleep(500);
    up = await fetch(`http://localhost:${port}/`).then(
      (r) => r.ok,
      () => false,
    );
  }
  if (!up) throw new Error(`Lattice did not start:\n${log}`);
  b = await openChrome(chrome, join(work, "profile"));
  await seedShots(b, home);
  await takeShots(b, `http://localhost:${port}/#k=${key}`, folder);
} catch (e) {
  failed = true;
  console.error(e instanceof Error ? e.message : String(e));
} finally {
  b?.close();
  server.kill();
  await sleep(1000);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
