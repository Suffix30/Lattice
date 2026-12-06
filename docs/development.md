# Development

[← Back to the README](../README.md)

## Project layout

| Path                       | What it is                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `src/components/lattice/`  | The app: map, panels, Import and Run scan, the time slider                                                                     |
| `src/lib/geo/`             | Geolocation (city database, online lookups, bundled country table), CDN marks, finding real servers, IP lookup and list import |
| `src/lib/auth/`            | The launch key in the page, the check every server request passes, and the security headers and outbound host list             |
| `src/lib/enrich.ts`        | Opt-in exposure lookup (Shodan InternetDB): CVEs, software, tags                                                               |
| `src/lib/report.ts`        | Builds the self-contained HTML report                                                                                          |
| `src/lib/graph/exports.ts` | CSV and JSON of services and findings (formula-safe), and a finding as Markdown                                                |
| `src/lib/backup.ts`        | What the browser holds, and the backup file: making it, reading it back checked, restoring it                                  |
| `src/lib/share.ts`         | The shared map: taking out what shouldn't travel, counting it, and reading one back checked                                    |
| `src/lib/ai/`              | The AI connection (see below)                                                                                                  |
| `src/lib/shots/`           | Web page screenshots: the headless browser, taking and keeping pages, and the rules both sides share                           |
| `src/lib/project/`         | Projects on disk: the folders on the server and the page's side of an open project                                             |
| `src/lib/storage.ts`       | Every read and write of the browser's storage, each value checked before it is used                                            |
| `src/lib/diagnostics.ts`   | The version and the counts-only diagnostics block                                                                              |
| `src/lib/graph/`           | Graph code (see below)                                                                                                         |
| `src/lib/monitor/`         | History, snapshots and the background monitor (see below)                                                                      |
| `src/lib/scan/`            | Scan runner (see below)                                                                                                        |

### What is in `src/lib/graph/`

- **Readers:** BBOT, nmap, httpx/nuclei/naabu and certificate readers. One XML reader serves the page and the server.
- **Host table:** the host table everything else reads (`hosttable.ts`).
- **Adding a file:** adding a file to the map (`combine.ts`).
- **Node details:** what a node's details list (`facts.ts`).
- **Right-click menu:** what the right-click menu copies and opens (`nodemenu.ts`).
- **Names and scope:** host names and sets, scope marks and rules, and reading a platform's scope file (`scopeimport.ts`).
- **Takeover:** subdomain takeover leads and their check (`takeover.ts`, `takeover.server.ts`).
- **Look-alikes:** hosts that share a fingerprint (`lookalike.ts`).
- **Variants:** hosts in other programs built like one (`variants.ts`).
- **Duplicate risk:** duplicate risk from public records and its lookups (`freshness.ts`, `freshness.server.ts`).
- **Leads and drawing:** "worth a look", force layout and drawing.

### What is in `src/lib/monitor/`

- **History:** which history a run is saved in and what it is compared with (`history.ts`).
- **Snapshots:** scan snapshots and the diff between runs, with findings and web origins.
- **Review:** the runs waiting for review.
- **Background monitor:** data folder, folder and scan watches, the scheduler, inventory and alert rules, ranking and the unread list, webhook and its stored address.
- **The slider:** the time function behind the slider.
- **Ship rhythm:** a target's ship rhythm (`rhythm.ts`).

### What is in `src/lib/ai/`

- **MCP messages:** the messages at `/mcp` (`mcp.server.ts`, routed by `src/routes/mcp.ts`).
- **Access:** who may use it (`access.server.ts`).
- **Tools:** the read-only tools (`tools.server.ts`).

### What is in `src/lib/scan/`

- **Locations:** this PC, WSL and VirtualBox.
- **Readers:** the readers of `wsl -l -v`, VBoxManage and the location probe (`osparse.ts`), tested against recorded outputs in `fixtures/`.
- **Jobs:** jobs, the command a scan runs and the checks on its ports and skip list.
- **Run log:** the run log.
- **Following:** following a file.
- **Scope and program:** the scope file, and a program's rate and header (`program.ts`).
- **Safety:** safety checks.

### Scripts in `scripts/`

| Path                         | What it is                                                                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/lattice-agent.mjs`  | The built-in scanner as a standalone script that runs on any location                                                                             |
| `scripts/lattice-mcp.mjs`    | The AI connection over stdio, for tools that start a program: passes each message to `/mcp` with the launch key                                   |
| `scripts/start.mjs`          | Runs the production build on localhost                                                                                                            |
| `scripts/listen.mjs`         | Which address and port Lattice listens on (loopback only unless `LATTICE_ALLOW_NETWORK=1`)                                                        |
| `scripts/launch-key.mjs`     | Makes and reads the launch key                                                                                                                    |
| `scripts/check-startup.mjs`  | Starts the build and proves from outside that it listens on loopback only and refuses calls without the key, from another site or to another name |
| `scripts/check-outbound.mjs` | Checks every outside host named in the built page against the list it may reach                                                                   |
| `scripts/pack-release.mjs`   | Puts together the release folder that needs only Node                                                                                             |
| `scripts/screenshots.mjs`    | Remakes the screenshots in `docs/images` from a clean copy of Lattice holding only the sample                                                     |

## Other scripts

| Command                  | What it does                                |
| ------------------------ | ------------------------------------------- |
| `npm run typecheck`      | Type check                                  |
| `npm run lint`           | Lint                                        |
| `npm run format`         | Format                                      |
| `npm test`               | Vitest                                      |
| `npm run check:startup`  | Startup check (after `npm run build`)       |
| `npm run check:outbound` | Outbound host check (after `npm run build`) |
| `npm run release`        | The release folder, in `release/`           |

### CI and releases

- **CI:** it runs the type check, lint, tests, build and both checks on Linux, Windows and macOS.
- **Release workflow:** it builds the zip and its checksums for a version tag (`v1.2.3`, matching `package.json`) and attaches them to the GitHub release.
- **Run by hand:** from the Actions tab, it keeps them as a download on the run.

## Screenshots

`npm run screenshots` (after `npm run build`) remakes every picture in `docs/images`.

### What it does

1. It starts the built Lattice on a spare port with its own data folder. That folder starts with made-up duplicate-risk answers, two screenshots of a made-up page and a watch with four weeks of made-up history.
2. It opens it in headless Chrome at 1920x1080.
3. It presses **Try a sample** and takes each shot.

Only the made-up `northwind.example` hosts are ever on screen.

### Good to know

- **Remake just some:** name the shots, for example `npm run screenshots -- graph map`.
- **Browser:** it uses Chrome, Chromium or Edge from the usual place. Set `CHROME` to the browser's path if it isn't found.
- **Street tiles:** the map shot loads them from OpenFreeMap.
- **After a layout change:** look at the new pictures before committing them. The script clicks fixed points on the screen.

---

[← Back to the README](../README.md)
