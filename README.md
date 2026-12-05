# Lattice

Lattice turns network scan results into a map you can drag, search and read. It reads **BBOT** and **nmap** output, and it can run scans itself, from your computer, from a WSL distro, or from a VirtualBox VM, while you drive everything from one browser window.

Everything stays on your computer. Lattice listens on `localhost` only and needs no account, and its fonts ship with it. Your scans, imports and host names never leave your machine. The graph and globe are fully offline, and the flat map's world view is too — it fetches OpenFreeMap street tiles only when you **zoom in** for roads and buildings. The only other outbound requests are opt-in, one IP at a time: a single-IP lookup or **Locate my connection** to a geolocation service, and **Check exposure** to Shodan's free InternetDB. Bulk geolocation of a scan or an IP list is offline. Nothing else is sent.

> Only scan networks and systems you own or have written permission to test.

## Quick start

You need [Node.js](https://nodejs.org) 22 (or 20.19 or newer). Windows, Linux and macOS all work.

```
npm install
npm run dev
```

Open **http://localhost:8080** on the same computer.

To run the optimized build instead:

```
npm run build
npm start
```

`npm start` also serves on `http://localhost:8080`. To use another port, set `PORT` (`PORT=8090 npm start`, or in PowerShell `$env:PORT=8090; npm start`).

On Linux, run Lattice as your normal user, not as root.

## Getting data in

Lattice opens on an empty map. Fill it in one of three ways:

- **Import**: read a scan file you already have.
- **Follow**: watch a BBOT `output.json` that a scan elsewhere is still writing, and draw it as it grows.
- **Run scan**: start a scan from Lattice.

### Import

Click **Import**, then paste the file's contents or choose **Open file**. Lattice works out which format it is.

- **BBOT** `output.json`: one JSON event per line, from BBOT's JSON output module. Discovery follows each event's parent. Events more than one hop outside the target are left out so the map stays readable; findings are always kept.
- **nmap XML** from `nmap -oX file.xml …`: every host that was up, with its open ports, the services and versions nmap identified, web servers (with page titles from `http-title`), and NSE script results. Scripts that report `VULNERABLE` become findings. A run that was cut short still draws the hosts it finished.
- **Shodan / Censys exports** (JSON), or a generic `ip, latitude, longitude, port` CSV: internet-exposed hosts with their own coordinates, their ports, software and reported CVEs. These open straight on the **world map**, since they come with locations.
- **A plain list of IP addresses** (one per line, optionally `ip:port` or `ip, port, name`): placed on the world map by the bundled offline database — no API key, nothing sent anywhere. Bring IPs from any source and map them.

The map shows hosts, open ports, one node per website origin (paths on the same site fold together), technologies, mail addresses (BBOT) and findings with the severity, confidence and description the tool recorded.

Big BBOT scans, such as a port scan over whole address ranges, are drawn too, up to 6,000 nodes:

- Each open port hangs off its host. When BBOT reports open ports on an address without reporting the address itself, Lattice adds that address so its ports have a home, and links it to the scanned range it falls in.
- When there are too many ports to draw one by one, each host lists its open ports (in its details and on its role line, for example *Address · 3 open ports*) instead of getting a node per port. The note under the map says how many ports were shown this way.
- Each range or other hub starts in its own patch of the graph, so a scan of several ranges reads as one cluster per range. Zoom in to read the addresses; far out, only the selected or matched nodes are labelled. The **Nodes** list shows the first 200 of each kind; search to find the rest.
- Past 6,000 nodes, the lowest-priority events are left out, and the note counts them.

### Follow a file

For a BBOT scan that runs outside Lattice, in a terminal or a Docker container, open **Import** and use **Follow a file**. Enter the path to the scan's `output.json` and pick where the file is: **This PC**, or a WSL distro for a Linux path such as `~/scans/my_scan/output.json` or `/home/you/…` (on Windows, a `/` or `~` path picks your WSL distro for you). Click **Follow**.

Lattice reads what's already there, then checks the file every two seconds and adds new events to the map as BBOT writes them. Nodes already drawn keep their places, and your zoom and selection stay put. An event that's only half written waits for the rest of its line. If the file is replaced (a new scan into the same folder), Lattice starts over from the top. **Stop following** stops reading and leaves the map as it is; importing or drawing anything else also stops it.

Lattice's own server reads the file, on this computer or inside WSL through `wsl.exe`; nothing is uploaded or sent anywhere. Only `.json`, `.jsonl` and `.ndjson` files can be followed, and only from Lattice's own page on `localhost`, like Run scan. Following only reads the file: it never touches the scan that is writing it.

### Run scan

Click **Run scan**, pick where the scan runs and which scanner to use, enter a target, tick the permission box and click **Start**. A BBOT or built-in scan draws live: new hosts, ports and findings join the map within a couple of seconds of the scanner reporting them, without moving what's already drawn. When the scan finishes, the map updates in place and the run is snapshotted for **Changes**. nmap scans draw when they finish. Importing or following something else while a scan runs takes the map over; **Draw so far** puts the running scan back and keeps drawing it live. **Stop** ends a scan early and keeps what it found.

#### Scanners

| Scanner | Needs | What it does |
|---|---|---|
| **Built-in** | Node.js on the machine it runs on | Pings the range, reads the neighbour (ARP) table, checks 34 common TCP ports, grabs SSH/FTP/mail banners, and reads web page titles and `Server` headers. Ranges up to /24. |
| **nmap** | nmap installed there | Runs nmap with XML output. **Quick** checks the top 100 ports; **Services** checks the top 200 and identifies versions. Ranges up to /16. |
| **BBOT** | BBOT installed there | Runs BBOT with a preset: **Subdomains**, **Web basics**, or both. Subdomain presets query public sources and take several minutes. BBOT's first run installs its module dependencies. |

Installing the scanners:

| | Windows | Linux | macOS |
|---|---|---|---|
| **nmap** | [nmap.org](https://nmap.org) installer, or inside WSL | `sudo apt install nmap` (Debian, Ubuntu, Kali), `sudo pacman -S nmap` (Arch), `sudo dnf install nmap` (Fedora) | `brew install nmap` |
| **BBOT** | Inside WSL only: `pipx install bbot` | `pipx install bbot` | `pipx install bbot` |

Lattice finds tools on the PATH, and also in `~/.local/bin` (where pipx installs), `/usr/local/bin`, `/snap/bin` and Homebrew's folders. Click ↻ to look again after installing something.

nmap and BBOT have no native Windows build. If you pick one on **This PC** running Windows and a WSL distro has it, Lattice runs it through that distro (shown as *via Ubuntu*) and the Start button reads **Start on this PC (via Ubuntu)**. WSL reaches your Windows network over its NAT, so you still scan your own range.

#### Run on: where the scan comes from

The **Run on** row lists every place Lattice can scan from, found automatically:

- **This PC**: the computer running Lattice.
- **WSL distros** (Windows): each distro, such as Ubuntu, Kali or Arch. Picking a stopped distro starts it.
- **VirtualBox VMs**: each VM. A VM that's off gets a **Start** button, which boots it in the background.

Pick one, and Lattice shows what that machine has installed and which networks it's on, including VPNs such as a `tun0` lab VPN. Scans then run **on that machine**, through its network and VPN. Each location runs one scan at a time, and different locations can scan at once. A pulsing dot marks the ones that are scanning.

For the built-in scanner on another machine, Lattice sends it one self-contained script (`scripts/lattice-agent.mjs`) and runs it with that machine's Node.js. nmap and BBOT simply need to be installed there.

**Networks** lists the selected machine's networks, its LAN first, then VPNs. Click one to fill in its range. Container and VM bridges are hidden.

#### VirtualBox VMs

Lattice reaches a VM over SSH, using the route in the VM's own settings: a NAT port-forwarding rule to guest port 22 (for example host `127.0.0.1:2222` → guest `22`), or a host-only or bridged address reported by Guest Additions. The first time:

1. Enter your login name in the VM. Lattice remembers it in this browser.
2. If your usual SSH key already gets you in, you're done. Otherwise Lattice shows one command to paste into a terminal in the VM. It adds Lattice's own key (`~/.ssh/lattice_ed25519` on your computer). Lattice never asks for or handles your password.
3. If SSH is off in the VM, turn it on there once with `sudo systemctl enable --now ssh`.

Lattice keeps VM host keys in its own file, `~/.ssh/lattice_known_hosts`, filed under each VM's VirtualBox ID. VMs that share a forwarded port each keep their own key, a VM whose key changes is refused, and your own `known_hosts` is never touched. VMs that share a forwarded port can't run at the same time; give each its own host port in VirtualBox if you want them up together.

A VM whose disk file is missing shows **can't start**, with the missing path. If you moved a VM, add it again in VirtualBox (**Machine → Add**) and point its disk at the new location.

## Monitoring — what changed

Every scan is snapshotted and kept in your browser, keyed by its target. Re-scan the same target and the **Changes** panel shows what's different since last time: hosts that are new or gone, ports that opened or closed, and services that appeared. On the graph, a new host gets a green ring and a changed host an amber ring; click an entry in the panel to jump to it.

Turn on **Monitor** in the Run tab to re-run the current scan automatically, every 5 to 60 minutes, while Lattice is open. Runs that Monitor starts draw once, when they finish, so the map you're comparing against isn't wiped at the start of each run. When a run turns up something new, a toast pops up and the **Changes** tab is badged, so you notice without watching. History stays on your machine (a capped number of snapshots per target); **Clear history** forgets a target.

## Safety and privacy

- **Permission:** every scan needs the permission box ticked, and Lattice warns you when a target is public.
- **Who can start scans:** only a browser on the computer running Lattice, opened at a `localhost` address, from Lattice's own page. Lattice doesn't listen on your network at all, and requests from other websites are refused.
- **Time limits:** one scan per location at a time. The built-in scanner stops after 20 minutes, nmap after 30 and BBOT after 2 hours.
- **Turning scanning off:** start Lattice with `LATTICE_SCAN=off` to disable Run scan entirely and keep only Import.
- **Your data stays local:** Lattice keeps scan results in memory and in your browser tab; it writes no result files. **Follow** reads a file on your own machine (or in its WSL distros) through Lattice's local server, which refuses anything that isn't a `.json`/`.jsonl`/`.ndjson` file or doesn't come from Lattice's own page. Host names and scan-history snapshots live only in your browser. BBOT keeps its own copy of each run in `~/.bbot/scans` on the machine where it ran. The browser also remembers your last location and VM login names. Pages are marked `noindex`.
- **Reaching out:** the flat map fetches OpenFreeMap street tiles when you **zoom in** (its world view and the globe are offline). Two opt-in features send one IP each: a single-IP lookup or **Locate my connection** to a geolocation service for a city-level fix, and **Check exposure** to Shodan's free InternetDB for known CVEs. Bulk geolocation is offline. Nothing else is sent anywhere.
- **WSL caveat:** on Windows, nmap inside WSL reaches your LAN through Windows, so it can miss devices that ignore pings. The built-in scanner on **This PC** also reads Windows' neighbour table and is better at finding phones and TVs.

## Using the map

The icon bar on the left has five sections. Click one to open its panel; click it again to close it. On a phone the bar sits along the bottom.

- **Run** / **Import**: get data in (see above). A dot on **Run** pulses while a scan is going.
- **Nodes**: search, and browse everything on the map grouped by kind. Searching also highlights matches on the map, and you can **save a search** as a chip to re-apply later. In a world view (globe or map) you can paste a public IP to **look it up** and drop it on the map, or use **Locate my connection** to place your own public exit (your VPN exit, if one is on).
- **Changes**: what a re-scan of the same target added, dropped or altered (see Monitoring). The tab is badged when there's something new.
- **Layout**: the title and counts, a legend, the force sliders (**Repel**, **Links**, **Distance**, **Center**, plus **Reset layout**), and a key-shortcut reminder.

On the map itself:

- Drag a node to move it, drag empty space to pan, scroll or pinch to zoom.
- Click a node to open its details in a column on the right. **Name** a host there (for example *Pi5* or *Router*) and the name shows everywhere and sticks across scans. The host a scan ran from is marked **you are here** in gold. Double-click a node to hold it in place; held nodes stay put when you reheat.
- For a public host, **Check exposure** in its details asks Shodan's free InternetDB (no API key) what it has seen — known CVEs, software and tags — and links each CVE to its NVD page. Hosts with a known CVE show red on the graph, map, globe and list. It's opt-in: nothing is sent until you click, and only that one IP goes to the service.
- Mark a host **in** or **out of scope** in its details. Out-of-scope hosts dim on the graph, map and globe, and the **Scope** toggle in the toolbar hides them — handy for staying inside a bug-bounty program. Scope is kept in your browser.
- **Report** (top toolbar) opens a self-contained HTML report of everything loaded — hosts, ports, services, findings, and any CVEs you checked — ready to read, print to PDF, or save for a writeup. It's built on your machine from data already loaded; nothing is sent.
- The toolbar above the map has **Reheat** (`R`), **Freeze** (`F`), **Fit** (`0`) and zoom.
- Keys: `/` search, `R` reheat, `F` freeze, `0` fit, `Esc` close details.

Drag the dividers between the panel, the map and the details to resize them; double-click a divider to reset it. Lattice remembers your open section and panel widths.

## Troubleshooting

- **"Port 8080 is already in use"**: close the other program, or pick another port with `PORT` (see Quick start).
- **Run scan says scans can't start:** open Lattice at `http://localhost:…` on the same computer, not through your network address.
- **A WSL distro shows only its internal network:** that's how WSL's default networking works. Scan your LAN from **This PC** instead.
- **Follow says there is no file:** a Linux path (`/home/…`, `~/…`) needs the WSL distro picked, not **This PC**. `~` means that distro's default user's home. A file written by a Docker container is followed at the path it has *outside* the container, where the volume is mounted.
- **A big scan stops growing on the map:** Lattice draws up to 6,000 nodes. Past that, open ports are already shown on their hosts, and the lowest-priority events (findings are kept first) are counted under the map, as "lower-priority events did not fit", rather than drawn. Opening a scan that big takes a second or two; after that, the layout keeps cooling on screen.
- **A VM isn't answering on SSH:** it may still be booting (give it a minute), or its SSH service is off. See VirtualBox VMs above.

## Project layout

| Path | What it is |
|---|---|
| `src/components/lattice/` | The app: map, panels, Import and Run scan |
| `src/lib/graph/` | BBOT and nmap readers, host names, scope, force layout and drawing |
| `src/lib/geo/` | Offline geolocation, the globe and world map, IP lookup and list import |
| `src/lib/monitor/` | Scan snapshots and the diff between runs |
| `src/lib/enrich.ts` | Opt-in exposure lookup (Shodan InternetDB): CVEs, software, tags |
| `src/lib/report.ts` | Builds the self-contained HTML report |
| `src/lib/scan/` | Scan runner: locations (this PC, WSL, VirtualBox), jobs, following a file, and safety checks |
| `scripts/lattice-agent.mjs` | The built-in scanner as a standalone script that runs on any location |
| `scripts/start.mjs` | Runs the production build on localhost |

Other scripts: `npm run typecheck`, `npm run lint`, `npm run format`.

## Two views, picked for you

Lattice chooses the view from the data:

- A scan of **your own network** (private addresses like `192.168.x`, `10.x`) opens the **graph** — the network and everything on it.
- A scan or import of **public, internet-facing hosts** opens the **globe / world map**, with each host placed by its approximate location.

Private hosts have no real-world location, so they stay on the graph. You can switch views by hand any time with the icons above the map. To put hosts on the world map without a scan, import a Shodan/Censys export or a list of IPs, look up a public IP in **Nodes**, or use **Locate my connection**.

## Credits

Lattice reads and runs these tools but bundles no part of them — install them yourself to use those integrations:

- **BBOT** by [Black Lantern Security](https://www.blacklanternsecurity.com) — [github.com/blacklanternsecurity/bbot](https://github.com/blacklanternsecurity/bbot). Lattice reads BBOT's JSON output and can run it on a chosen location.
- **Nmap** by the [Nmap Project](https://nmap.org). Lattice reads nmap XML output and can run nmap scans.

Data and imagery:

- The globe and the flat map's world view are drawn from [world-atlas](https://github.com/topojson/world-atlas) country outlines (derived from Natural Earth, public domain), bundled and rendered offline. When you zoom the flat map in, street detail comes from [OpenFreeMap](https://openfreemap.org) and [OpenMapTiles](https://openmaptiles.org), data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.
- Bulk IP geolocation by [DB-IP](https://db-ip.com) (IP-to-Country Lite, CC BY 4.0) — country-level, bundled and run offline.
- City-level lookups for a single IP and **Locate my connection** use [ipwho.is](https://ipwho.is), a free service, for that one address.
- **Check exposure** uses [Shodan InternetDB](https://internetdb.shodan.io), a free, keyless service, for a host's known ports, software and CVEs. CVE links go to the [NVD](https://nvd.nist.gov).
