#!/usr/bin/env node
/**
 * Remake the screenshots in docs/images. Starts a clean copy of the built Lattice (its own
 * data folder, the background monitor off), opens it in headless Chrome at 1920x1080, loads
 * the built-in sample (made-up hosts on documentation addresses) and takes each shot. Nothing
 * of yours is on the map. Run `npm run build` first. Needs Chrome, Chromium or Edge; set
 * CHROME to its path if it isn't found. The map shot loads street tiles from OpenFreeMap.
 *
 *   node scripts/screenshots.mjs              every shot
 *   node scripts/screenshots.mjs graph map    only these (the steps before them still run)
 */
import { spawn } from "node:child_process";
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
  "globe",
  "map",
  "import",
];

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

/** The shots, in order: each step leaves the page ready for the next. */
async function takeShots(b, url) {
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
}

const chrome = findChrome();
if (!chrome) {
  console.error("Chrome, Chromium or Edge wasn't found: set CHROME to its path.");
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "lattice-shots-"));
const port = await freePort();
const key = `shots-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
const server = spawn(process.execPath, [join(root, "scripts", "start.mjs")], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(port),
    LATTICE_HOME: join(work, "home"),
    LATTICE_KEY: key,
    LATTICE_MONITOR: "off",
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
  await takeShots(b, `http://localhost:${port}/#k=${key}`);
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
