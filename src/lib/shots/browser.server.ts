/**
 * A headless Chrome (or Chromium, or Edge) for screenshots, driven over the DevTools protocol
 * with Node's own WebSocket: no packages. It runs with a throwaway profile and its background
 * services off, so it doesn't call home; the page it loads may only reach its own host (see
 * shots.server.ts).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const VIEW = { width: 1280, height: 800 };

/** Where a Chromium-family browser is, or null. `CHROME` names one by hand. */
export function findBrowser(): string | null {
  const set = process.env.CHROME?.trim();
  if (set) return existsSync(set) ? set : null;
  const dirs = [
    process.env.PROGRAMFILES,
    process.env["PROGRAMFILES(X86)"],
    process.env.LOCALAPPDATA,
  ];
  const candidates: Record<string, string[]> = {
    win32: dirs
      .filter((d): d is string => !!d)
      .flatMap((d) => [
        join(d, "Google", "Chrome", "Application", "chrome.exe"),
        join(d, "Chromium", "Application", "chrome.exe"),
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
  };
  return (candidates[process.platform] ?? []).find((p) => existsSync(p)) ?? null;
}

export const NO_BROWSER =
  "Screenshots need Chrome, Chromium or Edge on the computer running Lattice. Install one, or set CHROME to its path.";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const a = s.address();
      const port = typeof a === "object" && a ? a.port : 0;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
type Listener = (params: Record<string, unknown>) => void;

export type Browser = {
  send: <T = Record<string, unknown>>(method: string, params?: object) => Promise<T>;
  on: (event: string, fn: Listener) => () => void;
  close: () => Promise<void>;
};

/**
 * Start the browser on a blank page. Throws when it can't be found or doesn't start.
 * `proxyPort` sends its pages through a local proxy (route.server.ts).
 */
export async function openBrowser(proxyPort?: number): Promise<Browser> {
  const exe = findBrowser();
  if (!exe) throw new Error(NO_BROWSER);
  const port = await freePort();
  const profile = await mkdtemp(join(tmpdir(), "lattice-shots-"));
  const proc: ChildProcess = spawn(
    exe,
    [
      "--headless=new",
      `--remote-debugging-port=${port}`,
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${profile}`,
      `--window-size=${VIEW.width},${VIEW.height}`,
      "--hide-scrollbars",
      "--mute-audio",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-default-apps",
      "--disable-extensions",
      "--disable-sync",
      "--disable-client-side-phishing-detection",
      "--disable-domain-reliability",
      "--safebrowsing-disable-auto-update",
      "--no-pings",
      "--metrics-recording-only",
      "--dns-prefetch-disable",
      "--disable-features=Translate,OptimizationHints,MediaRouter,AutofillServerCommunication,InterestFeedContentSuggestions",
      ...(proxyPort ? [`--proxy-server=http://127.0.0.1:${proxyPort}`] : []),
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const gone = async () => {
    if (proc.exitCode === null && !proc.killed) proc.kill();
    // Chrome keeps its profile open for a moment after it is told to stop.
    for (let i = 0; i < 10; i++) {
      try {
        await rm(profile, { recursive: true, force: true });
        return;
      } catch {
        await sleep(300);
      }
    }
  };

  let wsUrl: string | undefined;
  for (let i = 0; i < 75 && !wsUrl; i++) {
    await sleep(200);
    if (proc.exitCode !== null) break;
    try {
      const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {
        type: string;
        webSocketDebuggerUrl: string;
      }[];
      wsUrl = list.find((t) => t.type === "page")?.webSocketDebuggerUrl;
    } catch {
      // Not up yet.
    }
  }
  if (!wsUrl) {
    await gone();
    throw new Error("The browser for screenshots didn't start.");
  }
  const ws = new WebSocket(wsUrl);
  try {
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve);
      ws.addEventListener("error", () => reject(new Error("Couldn't reach the browser.")));
    });
  } catch (e) {
    await gone();
    throw e;
  }

  let id = 0;
  const waiting = new Map<number, Pending>();
  const listeners = new Map<string, Set<Listener>>();
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(String(e.data)) as {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
      error?: { message: string };
    };
    if (msg.id && waiting.has(msg.id)) {
      const p = waiting.get(msg.id)!;
      waiting.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method) for (const fn of listeners.get(msg.method) ?? []) fn(msg.params ?? {});
  });
  ws.addEventListener("close", () => {
    for (const p of waiting.values()) p.reject(new Error("The browser closed."));
    waiting.clear();
  });

  return {
    send: <T>(method: string, params: object = {}) =>
      new Promise<T>((resolve, reject) => {
        const n = ++id;
        waiting.set(n, { resolve: resolve as (v: unknown) => void, reject });
        ws.send(JSON.stringify({ id: n, method, params }));
      }),
    on: (event, fn) => {
      const set = listeners.get(event) ?? new Set();
      set.add(fn);
      listeners.set(event, set);
      return () => set.delete(fn);
    },
    close: async () => {
      try {
        ws.close();
      } catch {
        // Already closed.
      }
      await gone();
    },
  };
}
