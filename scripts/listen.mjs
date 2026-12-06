/**
 * Where Lattice listens. It is for the computer it runs on, so it binds to the loopback
 * address and nothing else, whatever HOST says, unless LATTICE_ALLOW_NETWORK=1 is set (a
 * container that has to listen on its own address, say). Even then every request must still
 * come from this computer, name localhost and carry the launch key.
 *
 * The default port is not 8080, which Burp Suite's proxy takes on a tester's machine.
 */
export const DEFAULT_PORT = 8137;

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/** The address to bind to, and anything worth telling the person about it. */
export function listenAddress(env) {
  const asked = (env.HOST ?? "").trim();
  const open = env.LATTICE_ALLOW_NETWORK === "1";
  if (open) {
    return {
      host: asked || "0.0.0.0",
      network: true,
      note:
        "LATTICE_ALLOW_NETWORK=1: Lattice is listening beyond this computer's loopback address. " +
        "It still refuses a request that does not come from this computer, name localhost and " +
        "carry the launch key. Do not expose it to a network you do not trust.",
    };
  }
  if (asked && !LOOPBACK.has(asked.toLowerCase())) {
    return {
      host: "127.0.0.1",
      network: false,
      note:
        `HOST=${asked} was ignored: Lattice listens on 127.0.0.1 only. ` +
        "To listen on another address, start it with LATTICE_ALLOW_NETWORK=1.",
    };
  }
  return { host: asked || "127.0.0.1", network: false };
}

/** The port to listen on: PORT if it is a port number, else the default. */
export function listenPort(env) {
  const asked = (env.PORT ?? "").trim();
  if (!asked) return DEFAULT_PORT;
  const port = Number(asked);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be a number from 1 to 65535, not "${asked}".`);
  }
  return port;
}
