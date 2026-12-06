import { beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "test-key-0123456789abcdefghijklmnop";
process.env.LATTICE_KEY = KEY;

let ip = "127.0.0.1";
vi.mock("@tanstack/react-start/server", () => ({ getRequestIP: () => ip }));

const { csrf, gate, headers, sendKey, startInstance, SCAN_OFF } = await import("@/start");
const { KEY_REFUSAL } = await import("@/lib/auth/key");

const PASSED = Symbol("passed");

type Mw = { options: { server?: (ctx: any) => unknown } };

/** Run a request through the request middleware the app registers, as the server would. */
async function run(
  headers: Record<string, string>,
  opts: { method?: string; socket?: string; handlerType?: "serverFn" | "router" } = {},
): Promise<{ passed: true } | { passed: false; status: number; text: string }> {
  ip = opts.socket ?? "127.0.0.1";
  const request = new Request("http://localhost:8080/_serverFn/abc", {
    method: opts.method ?? "POST",
    headers,
    body: (opts.method ?? "POST") === "POST" ? "{}" : undefined,
  });
  const options = await startInstance.getOptions();
  const chain = (options.requestMiddleware ?? []) as unknown as Mw[];
  const step = async (i: number): Promise<unknown> => {
    const mw = chain[i];
    if (!mw) return PASSED;
    return mw.options.server!({
      request,
      handlerType: opts.handlerType ?? "serverFn",
      context: {},
      pathname: "/_serverFn/abc",
      next: () => step(i + 1),
    });
  };
  const out = await step(0);
  if (out === PASSED) return { passed: true };
  const res = out as Response;
  return { passed: false, status: res.status, text: await res.text() };
}

const good = {
  host: "localhost:8080",
  origin: "http://localhost:8080",
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
  "x-lattice-key": KEY,
};
const without = (...names: (keyof typeof good)[]) => {
  const copy: Record<string, string> = { ...good };
  for (const name of names) delete copy[name];
  return copy;
};

const cases: [
  string,
  Record<string, string>,
  { socket?: string; method?: string } | null,
  boolean,
][] = [
  ["the page itself, with the key", good, null, true],
  [
    "the page at 127.0.0.1",
    { ...good, host: "127.0.0.1:8080", origin: "http://127.0.0.1:8080" },
    null,
    true,
  ],
  [
    "the page at [::1]",
    { ...good, host: "[::1]:8080", origin: "http://[::1]:8080" },
    { socket: "::1" },
    true,
  ],
  ["no key", without("x-lattice-key"), null, false],
  ["an empty key", { ...good, "x-lattice-key": "" }, null, false],
  ["a wrong key", { ...good, "x-lattice-key": "wrong-key-0123456789abcdefghijk" }, null, false],
  [
    "the key with one character changed",
    { ...good, "x-lattice-key": KEY.slice(0, -1) + "q" },
    null,
    false,
  ],
  ["the key plus more", { ...good, "x-lattice-key": KEY + "x" }, null, false],
  [
    "a forged Origin with no key",
    { ...without("x-lattice-key"), "sec-fetch-site": "same-origin" },
    null,
    false,
  ],
  [
    "another site's page",
    { ...good, origin: "https://attacker.example", "sec-fetch-site": "cross-site" },
    null,
    false,
  ],
  [
    "another site claiming same-origin",
    { ...good, origin: "https://attacker.example" },
    null,
    false,
  ],
  [
    "another port on localhost",
    { ...good, origin: "http://localhost:3000", "sec-fetch-site": "same-site" },
    null,
    false,
  ],
  [
    "another port, Sec-Fetch-Site forged",
    { ...good, origin: "http://localhost:3000" },
    null,
    false,
  ],
  ["missing Origin", without("origin"), null, false],
  ["missing Origin and Sec-Fetch-Site", without("origin", "sec-fetch-site"), null, false],
  [
    "a rebinding Host",
    { ...good, host: "rebind.example:8080", origin: "http://rebind.example:8080" },
    null,
    false,
  ],
  ["a rebinding Host with the key", { ...good, host: "rebind.example:8080" }, null, false],
  ["Host with a user part", { ...good, host: "localhost:8080@rebind.example" }, null, false],
  ["a form post", { ...good, "content-type": "application/x-www-form-urlencoded" }, null, false],
  ["a multipart form", { ...good, "content-type": "multipart/form-data; boundary=x" }, null, false],
  ["a text/plain post", { ...good, "content-type": "text/plain" }, null, false],
  ["no content type", without("content-type"), null, false],
  ["a GET", without("content-type"), { method: "GET" }, false],
  ["from another computer", good, { socket: "192.0.2.10" }, false],
  ["from another computer, IPv4-mapped", good, { socket: "::ffff:192.0.2.10" }, false],
  ["IPv4-mapped loopback", good, { socket: "::ffff:127.0.0.1" }, true],
];

describe("server function gate", () => {
  beforeEach(() => {
    ip = "127.0.0.1";
  });

  it.each(cases)("%s", async (_name, headers, opts, allowed) => {
    const out = await run(headers, opts ?? {});
    expect(out.passed).toBe(allowed);
  });

  it("says why when the key is missing, so the page can ask for it", async () => {
    const out = await run(without("x-lattice-key"));
    expect(out).toMatchObject({ passed: false, status: 401, text: KEY_REFUSAL });
  });

  it("leaves page loads alone", async () => {
    const out = await run({ host: "localhost:8080" }, { method: "GET", handlerType: "router" });
    expect(out.passed).toBe(true);
  });
});

describe("the cross-site check", () => {
  it("is still registered by name, right after the headers", async () => {
    const options = await startInstance.getOptions();
    const chain = options.requestMiddleware as unknown as object[];
    expect(chain[0]).toBe(headers);
    expect(chain[1]).toBe(csrf);
    expect(Symbol.for("tanstack-start:csrf-middleware") in chain[1]).toBe(true);
    expect(chain).toContain(gate);
  });

  it("refuses a cross-site request on its own, before the key is read", async () => {
    const res = (await (csrf as unknown as Mw).options.server!({
      request: new Request("http://localhost:8080/_serverFn/abc", {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site", "x-lattice-key": KEY },
      }),
      handlerType: "serverFn",
      context: {},
      next: () => PASSED,
    })) as Response;
    expect(res).not.toBe(PASSED);
    expect(res.status).toBe(403);
  });
});

describe("the scan switch", () => {
  type FnMw = { options: { server?: (ctx: any) => unknown } };
  const call = (name: string) =>
    (sendKey as unknown as FnMw).options.server!({
      serverFnMeta: { name, filename: "src/lib/scan/api.ts", id: "x" },
      next: () => PASSED,
      context: {},
      data: {},
    });

  it("stops scan functions when LATTICE_SCAN=off, and nothing else", () => {
    process.env.LATTICE_SCAN = "off";
    try {
      expect(() => call("startScan")).toThrow(SCAN_OFF);
      expect(() => call("tailFile")).toThrow(SCAN_OFF);
      expect(() => call("listRecent")).toThrow(SCAN_OFF);
      expect(call("getMonitor")).toBe(PASSED);
    } finally {
      delete process.env.LATTICE_SCAN;
    }
    expect(call("startScan")).toBe(PASSED);
  });
});
