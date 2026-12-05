/**
 * The page's side of the launch key. `npm start` and `npm run dev` print an address ending in
 * `#k=<key>`. The fragment never reaches the server in the address; the page reads it here,
 * keeps it in this browser, takes it out of the address bar, and sends it with every server
 * function call as the `x-lattice-key` header (see src/start.ts).
 */
import { useSyncExternalStore } from "react";

export const KEY_HEADER = "x-lattice-key";

/** The server's answer when the key is missing or wrong. The page looks for this exact text. */
export const KEY_REFUSAL = "This page doesn't have Lattice's launch key.";

const STORE = "lattice.key";
const PATTERN = /^[A-Za-z0-9_-]{16,256}$/;

const listeners = new Set<() => void>();
let current: string | null | undefined;

function read(): string | null {
  if (current !== undefined) return current;
  try {
    const saved = window.localStorage.getItem(STORE);
    current = saved && PATTERN.test(saved) ? saved : null;
  } catch {
    current = null;
  }
  return current;
}

export function getKey(): string | null {
  if (typeof window === "undefined") return null;
  return read();
}

/**
 * Keep a key: the bare key, or a whole keyed address pasted from the terminal.
 * Returns false when the text holds no key.
 */
export function setKey(text: string): boolean {
  const trimmed = text.trim();
  const key = trimmed.match(/#k=([A-Za-z0-9_-]+)/)?.[1] ?? trimmed;
  if (!PATTERN.test(key)) return false;
  current = key;
  try {
    window.localStorage.setItem(STORE, key);
  } catch {
    /* kept for this visit only */
  }
  for (const fn of listeners) fn();
  return true;
}

export function forgetKey(): void {
  current = null;
  try {
    window.localStorage.removeItem(STORE);
  } catch {
    /* nothing kept */
  }
  for (const fn of listeners) fn();
}

/** Take a key from the address (`#k=…`), keep it, and remove it from the address bar. */
export function captureKeyFromAddress(): void {
  if (typeof window === "undefined") return;
  const hash = window.location.hash;
  const key = hash.match(/(?:^#|&)k=([A-Za-z0-9_-]+)/)?.[1];
  if (!key) return;
  setKey(key);
  const rest = hash.replace(/(^#|&)k=[A-Za-z0-9_-]+/, "$1").replace(/^#&/, "#");
  const clean = window.location.pathname + window.location.search + (rest === "#" ? "" : rest);
  window.history.replaceState(window.history.state, "", clean);
}

/** True when a server function was refused for want of the right key. */
export function isKeyRefusal(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return text.includes(KEY_REFUSAL);
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The kept key, or null; re-renders when it changes. */
export function useLatticeKey(): string | null {
  return useSyncExternalStore(subscribe, getKey, () => null);
}

if (typeof window !== "undefined") captureKeyFromAddress();
