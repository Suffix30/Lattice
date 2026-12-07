# Lattice

Lattice turns network scan results into a map you can drag, search and read. It reads **BBOT**, **nmap**, masscan, httpx, nuclei and naabu output, and it can run scans itself, from your computer, from a WSL distro, or from a VirtualBox VM, while you drive everything from one browser window. Run the same scan again and it shows what changed.

[![The graph of a scan: hosts, their addresses and open ports](docs/images/graph.png)](docs/using-lattice.md)

| | |
|---|---|
| [![Hosts placed on the globe](docs/images/globe.png)](docs/world-map.md) | [![What changed since the last scan](docs/images/changes.png)](docs/changes.md) |
| [![A host's details](docs/images/details.png)](docs/using-lattice.md) | [![The table: hosts worth a look first](docs/images/table.png)](docs/using-lattice.md) |
| [![A web page's screenshots, with the newer one that looks different](docs/images/screenshots.png)](docs/bug-bounty.md#screenshots) | [![Duplicate risk: how picked over each name is](docs/images/freshness.png)](docs/bug-bounty.md#duplicate-risk) |

*Screenshots show the built-in sample (`northwind.example`, made-up hosts on documentation addresses). Click one to read about it.*

> Only scan networks and systems you own or have written permission to test.

## Quick start

You need [Node.js](https://nodejs.org) 22 (or 20.19 or newer). Windows, Linux and macOS all work.

```
npm install
npm run dev
```

Open the address it prints, on the same computer. It looks like `http://localhost:8137/#k=…`: the part after `#k=` is Lattice's **launch key** (see [the launch key](docs/security.md#the-launch-key)).

To run the optimized build instead:

```
npm run build
npm start
```

- **Address:** `npm start` also serves on `http://localhost:8137` and prints the same kind of address.
- **Background monitor:** the built server starts the [background monitor](docs/watches.md#watching-a-folder-the-background-monitor) at boot, so a watch keeps working with no page open.
- **Another port:** set `PORT` (`PORT=8090 npm start`, or in PowerShell `$env:PORT=8090; npm start`). The default is not 8080 because Burp Suite's proxy listens there.
- **Local only:** Lattice listens on `127.0.0.1` only. A `HOST` that names any other address is ignored, with a line saying so.
- **Containers:** only `LATTICE_ALLOW_NETWORK=1` lets it listen beyond the loopback address (for a container that must bind its own address), and then it says so at start-up. Its own checks still refuse any request that does not come from this computer, name `localhost` and carry the launch key.

**Or download a release.** Each release on GitHub has a zip that is already built. It needs Node.js and nothing else (no `npm install`).

1. Check the zip against `SHA256SUMS.txt` from the same release (`sha256sum -c SHA256SUMS.txt`, or in PowerShell `Get-FileHash lattice-*.zip` and compare).
2. Unzip it and open a terminal in the folder.
3. Run `node scripts/start.mjs`.

Before a release is published, CI unpacks the zip and starts it with Node alone, through the same start-up checks as below.

On Linux, run Lattice as your normal user, not as root.

Lattice opens on an empty map. **Import** a scan file you already have, **Follow** a BBOT scan still running elsewhere, or **Run scan** to start one; or press **Try a sample** to look around first.

The address Lattice prints carries its **launch key** (after `#k=`): every request that starts or reads a scan needs it, so another website or program can't drive Lattice. See [the launch key](docs/security.md#the-launch-key).

## What leaves your machine

Everything stays on your computer. Lattice listens on `localhost` only and needs no account, and its fonts ship with it. Your scans, imports and host names never leave your machine. The only outside requests are these, and each is said where it happens:

- **Street tiles** from OpenFreeMap, only once you **zoom in** on the flat map past country level yourself. The graph, the globe and the map's world view are drawn offline.
- **Placing hosts to the city:** Lattice's server downloads DB-IP's free city database once (from download.db-ip.com, about 130 MB, into its data folder) and reads it on your machine. Public addresses it doesn't place are looked up on ip-api.com, which sees those addresses; turn this off under **Data → Locations**.
- **On a button press, one IP at a time:** a single-IP lookup or **Locate my connection** asks ipwho.is, and **Check exposure** asks Shodan's free InternetDB.
- **Find the real servers** and the **takeover check** send requests to the target's own names and addresses, like a scan, only after you tick that you have permission; where no DNS server can be asked directly, they ask Cloudflare's DNS over HTTPS (cloudflare-dns.com) for the names' records.
- **Duplicate risk**, on a button press: each name goes to crt.sh (or Cert Spotter, api.certspotter.com, when crt.sh is down) and the Internet Archive (web.archive.org), its public addresses to Shodan's InternetDB, and the public bounty program lists are downloaded from GitHub (raw.githubusercontent.com). Nothing goes to the target. See [Duplicate risk](docs/bug-bounty.md#duplicate-risk).
- **Screenshots**, only of the web pages you pick (or a scan watch lists) after you tick that you have permission: a browser on your computer opens each page, and the page may load only from its own host. On Windows, a page only a WSL distro reaches (a lab VPN in Kali) loads through that distro. See [Screenshots](docs/bug-bounty.md#screenshots).
- **The webhook**, if you set one up, gets a short message about each finished watch run (or one digest a day).
- **An AI tool you connect** (see [Connecting an AI tool](docs/ai.md)) reads your scans through Lattice and sends what it reads to its own model's provider, unless that model runs on your computer. Lattice itself sends nothing to any AI service. Only if you start Lattice with `LATTICE_AI_SCAN=on` can the tool start scans (of what you ask for, and for a project only what its scope rules cover), run the page's lookups and change settings such as projects, scope rules, watches and the webhook.

Nothing else is sent. The details are in [Security and privacy](docs/security.md).

## Documentation

| Page | What it covers |
|---|---|
| [Getting data in](docs/getting-data-in.md) | Import (BBOT, nmap, masscan, httpx, nuclei, naabu, Shodan/Censys, plain lists), adding a file to a map, following a running scan |
| [Running scans](docs/running-scans.md) | Run scan, the built-in scanner, nmap and BBOT, installing them, scanning from WSL or a VirtualBox VM |
| [Using the map](docs/using-lattice.md) | The panels, details, the right-click menu, scope, the table, search, report, share, Copy as, keeping your work |
| [The globe and the world map](docs/world-map.md) | How hosts are placed, how sure that is, CDN addresses and finding the real servers behind them |
| [Bug bounty work](docs/bug-bounty.md) | A program's scope rules and importing them from the platform, scans that stay inside them, the program's rate and header, subdomain takeover, hosts that share a certificate or page, variant hunting across your programs, duplicate risk, web page screenshots |
| [Connecting an AI tool](docs/ai.md) | Lattice as an MCP server: what Claude Code, Codex, Cursor or a local model can read, letting it scan and change settings, connecting one, from WSL too |
| [Changes and the time slider](docs/changes.md) | What a re-scan changed, runs to review, comparing runs, playing back a history |
| [Watches](docs/watches.md) | The background monitor: folder watches, scan watches on a timer, a target's ship rhythm and scanning just after it, screenshots of changed pages, webhooks, running on a VPS, the data folder |
| [Security and privacy](docs/security.md) | The launch key, who can start scans, the content security policy, what is sent and when |
| [Reporting a vulnerability](SECURITY.md) | How to report a security problem in Lattice privately |
| [Troubleshooting](docs/troubleshooting.md) | Common problems and what to do |
| [Development](docs/development.md) | Project layout, scripts, tests and CI, releases, remaking the screenshots |

## Credits

Lattice reads and runs these tools but bundles no part of them — install them yourself to use those integrations:

- **BBOT** by [Black Lantern Security](https://www.blacklanternsecurity.com) — [github.com/blacklanternsecurity/bbot](https://github.com/blacklanternsecurity/bbot). Lattice reads BBOT's JSON output and can run it on a chosen location.
- **Nmap** by the [Nmap Project](https://nmap.org). Lattice reads nmap XML output and can run nmap scans.

Data and imagery:

- The globe and the flat map's world view are drawn from [world-atlas](https://github.com/topojson/world-atlas) country outlines (derived from Natural Earth, public domain), bundled and rendered offline. When you zoom the flat map in, street detail comes from [OpenFreeMap](https://openfreemap.org) and [OpenMapTiles](https://openmaptiles.org), data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.
- IP geolocation by [DB-IP](https://db-ip.com): IP to City Lite (CC BY 4.0), downloaded once and read on your machine, and IP-to-Country Lite (CC BY 4.0), bundled as the fallback.
- Addresses the city database doesn't place are looked up with [ip-api.com](https://ip-api.com)'s free batch service, if allowed.
- City-level lookups for a single IP and **Locate my connection** use [ipwho.is](https://ipwho.is), a free service, for that one address.
- **Check exposure** uses [Shodan InternetDB](https://internetdb.shodan.io), a free, keyless service, for a host's known ports, software and CVEs. CVE links go to the [NVD](https://nvd.nist.gov).

