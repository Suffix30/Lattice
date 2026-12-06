# Development

[← Back to the README](../README.md)

## Project layout

| Path | What it is |
|---|---|
| `src/components/lattice/` | The app: map, panels, Import and Run scan, the time slider |
| `src/lib/graph/` | BBOT, nmap, httpx/nuclei/naabu and certificate readers (one XML reader for page and server), the host table everything else reads (`hosttable.ts`), adding a file to the map (`combine.ts`), what a node's details list (`facts.ts`), what the right-click menu copies and opens (`nodemenu.ts`), host names and sets, scope marks and rules and reading a platform's scope file (`scopeimport.ts`), subdomain takeover leads and their check (`takeover.ts`, `takeover.server.ts`), hosts that share a fingerprint (`lookalike.ts`), hosts in other programs built like one (`variants.ts`), duplicate risk from public records and its lookups (`freshness.ts`, `freshness.server.ts`), "worth a look", force layout and drawing |
| `src/lib/geo/` | Geolocation (city database, online lookups, bundled country table), CDN marks, finding real servers, IP lookup and list import |
| `src/lib/auth/` | The launch key in the page, the check every server request passes, and the security headers and outbound host list |
| `src/lib/monitor/` | Which history a run is saved in and what it is compared with (`history.ts`), scan snapshots and the diff between runs, with findings and web origins, and the runs waiting for review; the background monitor: data folder, folder and scan watches, the scheduler, inventory and alert rules, ranking and the unread list, webhook and its stored address, the time function behind the slider, a target's ship rhythm (`rhythm.ts`) |
| `src/lib/enrich.ts` | Opt-in exposure lookup (Shodan InternetDB): CVEs, software, tags |
| `src/lib/report.ts` | Builds the self-contained HTML report |
| `src/lib/graph/exports.ts` | CSV and JSON of services and findings (formula-safe), and a finding as Markdown |
| `src/lib/backup.ts` | What the browser holds, and the backup file: making it, reading it back checked, restoring it |
| `src/lib/share.ts` | The shared map: taking out what shouldn't travel, counting it, and reading one back checked |
| `src/lib/ai/` | The AI connection: the MCP messages at `/mcp` (`mcp.server.ts`, routed by `src/routes/mcp.ts`), who may use it (`access.server.ts`) and the read-only tools (`tools.server.ts`) |
| `src/lib/project/` | Projects on disk: the folders on the server and the page's side of an open project |
| `src/lib/storage.ts` | Every read and write of the browser's storage, each value checked before it is used |
| `src/lib/diagnostics.ts` | The version and the counts-only diagnostics block |
| `src/lib/scan/` | Scan runner: locations (this PC, WSL, VirtualBox) and the readers of `wsl -l -v`, VBoxManage and the location probe (`osparse.ts`, tested against recorded outputs in `fixtures/`), jobs, the command a scan runs and the checks on its ports and skip list, the run log, following a file, the scope file, a program's rate and header (`program.ts`), and safety checks |
| `scripts/lattice-agent.mjs` | The built-in scanner as a standalone script that runs on any location |
| `scripts/lattice-mcp.mjs` | The AI connection over stdio, for tools that start a program: passes each message to `/mcp` with the launch key |
| `scripts/start.mjs` | Runs the production build on localhost |
| `scripts/listen.mjs` | Which address and port Lattice listens on (loopback only unless `LATTICE_ALLOW_NETWORK=1`) |
| `scripts/launch-key.mjs` | Makes and reads the launch key |
| `scripts/check-startup.mjs` | Starts the build and proves from outside that it listens on loopback only and refuses calls without the key, from another site or to another name |
| `scripts/check-outbound.mjs` | Checks every outside host named in the built page against the list it may reach |
| `scripts/pack-release.mjs` | Puts together the release folder that needs only Node |
| `scripts/screenshots.mjs` | Remakes the screenshots in `docs/images` from a clean copy of Lattice holding only the sample |

Other scripts: `npm run typecheck`, `npm run lint`, `npm run format`, `npm test` (Vitest), `npm run check:startup` and `npm run check:outbound` (after `npm run build`), and `npm run release` (the release folder, in `release/`). CI runs the type check, lint, tests, build and both checks on Linux, Windows and macOS. The release workflow builds the zip and its checksums for a version tag (`v1.2.3`, matching `package.json`) and attaches them to the GitHub release; run by hand from the Actions tab, it keeps them as a download on the run.

## Screenshots

`npm run screenshots` (after `npm run build`) remakes every picture in `docs/images`. It starts the built Lattice on a spare port with its own empty data folder and the background monitor off, opens it in headless Chrome at 1920x1080, presses **Try a sample** and takes each shot, so only the made-up `northwind.example` hosts are ever on screen. Name shots to remake just those, for example `npm run screenshots -- graph map`. It uses Chrome, Chromium or Edge from the usual place; set `CHROME` to the browser's path if it isn't found. The map shot loads street tiles from OpenFreeMap. After a change to the layout, look at the new pictures before committing them: the script clicks fixed points on the screen.

---

[← Back to the README](../README.md)
