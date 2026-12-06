#!/usr/bin/env node
/**
 * Put together the release folder: the built server and page, the three scripts that start
 * it, the licence, the README and a short RUN.txt. It needs Node and nothing else: no
 * `npm install`. Run after `npm run build`; CI zips the folder and writes its checksums.
 *
 *   node scripts/pack-release.mjs [out-dir]   →  <out-dir>/lattice-<version>/
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const out = resolve(process.argv[2] ?? join(root, "release"));
const name = `lattice-${version}`;
const dir = join(out, name);

if (!existsSync(join(root, ".output", "server", "index.mjs"))) {
  console.error("No build found. Run `npm run build` first.");
  process.exit(1);
}
rmSync(dir, { recursive: true, force: true });
mkdirSync(join(dir, "scripts"), { recursive: true });
cpSync(join(root, ".output"), join(dir, ".output"), { recursive: true });
for (const f of ["start.mjs", "launch-key.mjs", "listen.mjs", "lattice-mcp.mjs"]) {
  cpSync(join(root, "scripts", f), join(dir, "scripts", f));
}
for (const f of ["LICENSE", "README.md"]) cpSync(join(root, f), join(dir, f));
cpSync(join(root, "docs"), join(dir, "docs"), { recursive: true });
writeFileSync(
  join(dir, "package.json"),
  JSON.stringify(
    {
      name: "lattice",
      version,
      private: true,
      type: "module",
      engines: { node: ">=20.19" },
      scripts: { start: "node scripts/start.mjs" },
    },
    null,
    2,
  ) + "\n",
);
writeFileSync(
  join(dir, "RUN.txt"),
  `Lattice ${version}: quick start (Windows, Linux or macOS)

Needs Node.js 22 (or 20.19+) from https://nodejs.org or your package manager.
Nothing else to install: this folder is already built.

1. Open a terminal in this folder.
2. Run:
     node scripts/start.mjs
3. Open the address it prints (it starts with http://localhost:8137/#k=) on this
   same computer.

To use another port: PORT=8090 node scripts/start.mjs
(PowerShell: $env:PORT=8090; node scripts/start.mjs)

Scanners: Built-in needs nothing extra. nmap and BBOT must be installed where
the scan runs (see docs/running-scans.md for install commands per OS).

Only scan networks and systems you own or have permission to test.
On Linux, run Lattice as your normal user, not as root.
To let an AI tool (Claude Code, Codex, Cursor...) read your scans, see docs/ai.md.
See README.md and the docs folder for everything else.
`,
);
console.log(dir);
