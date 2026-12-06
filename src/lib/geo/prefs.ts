/**
 * The person's choices about placing hosts, kept in this browser: whether addresses the city
 * database doesn't know are looked up online, and whether CDN addresses are hidden on the map.
 */
const ONLINE_KEY = "lattice.geoOnline";
const HIDE_CDN_KEY = "lattice.hideCdn";

function read(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v == null ? fallback : v === "1";
  } catch {
    return fallback;
  }
}

function write(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? "1" : "0");
  } catch {
    // Storage is full or blocked: the choice lasts until the page is closed.
  }
}

/** Look up online what the city database can't place. On unless turned off. */
export const geoOnline = () => read(ONLINE_KEY, true);
export const setGeoOnline = (on: boolean) => write(ONLINE_KEY, on);

export const hideCdnSaved = () => read(HIDE_CDN_KEY, false);
export const setHideCdnSaved = (on: boolean) => write(HIDE_CDN_KEY, on);
