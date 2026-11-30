# Lattice

Lattice turns network scan results into a map you can drag, search and read. It reads **BBOT** and **nmap** output, and it can run scans itself, from your computer, from a WSL distro, or from a VirtualBox VM, while you drive everything from one browser window.

Everything stays on your computer. Lattice listens on `localhost` only, sends nothing to any outside service, and needs no account. Its fonts ship with it, so it works fully offline.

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

Lattice opens on an empty map. Fill it in one of two ways:

- **Import**: read a scan file you already have.
- **Run scan**: start a scan from Lattice.

### Import

Click **Import**, then paste the file's contents or choose **Open file**. Lattice works out which format it is.

- **BBOT** `output.json`: one JSON event per line, from BBOT's JSON output module. Discovery follows each event's parent. Events more than one hop outside the target are left out so the map stays readable; findings are always kept.
- **nmap XML** from `nmap -oX file.xml …`: every host that was up, with its open ports, the services and versions nmap identified, web servers (with page titles from `http-title`), and NSE script results. Scripts that report `VULNERABLE` become findings. A run that was cut short still draws the hosts it finished.
- **Shodan / Censys exports** (JSON), or a generic `ip, latitude, longitude, port` CSV: internet-exposed hosts with their own coordinates, their ports, software and reported CVEs. These open straight on the **world map**, since they come with locations.

The map shows hosts, open ports, one node per website origin (paths on the same site fold together), technologies, mail addresses (BBOT) and findings with the severity, confidence and description the tool recorded.

### Run scan

Click **Run scan**, pick where the scan runs and which scanner to use, enter a target, tick the permission box and click **Start**. The map draws itself when the scan finishes. **Draw so far** shows partial results, and **Stop** ends a scan early and keeps what it found.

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

## Safety and privacy

- **Permission:** every scan needs the permission box ticked, and Lattice warns you when a target is public.
- **Who can start scans:** only a browser on the computer running Lattice, opened at a `localhost` address, from Lattice's own page. Lattice doesn't listen on your network at all, and requests from other websites are refused.
- **Time limits:** one scan per location at a time. The built-in scanner stops after 20 minutes, nmap after 30 and BBOT after 2 hours.
- **Turning scanning off:** start Lattice with `LATTICE_SCAN=off` to disable Run scan entirely and keep only Import.
- **Your data stays local:** Lattice keeps scan results in memory and in your browser tab; it writes no result files. BBOT keeps its own copy of each run in `~/.bbot/scans` on the machine where it ran. The browser remembers only your last location and VM login names. Pages are marked `noindex`.
- **WSL caveat:** on Windows, nmap inside WSL reaches your LAN through Windows, so it can miss devices that ignore pings. The built-in scanner on **This PC** also reads Windows' neighbour table and is better at finding phones and TVs.

## Using the map

The icon bar on the left has four sections. Click one to open its panel; click it again to close it. On a phone the bar sits along the bottom.

- **Run** / **Import**: get data in (see above). A dot on **Run** pulses while a scan is going.
- **Nodes**: search, and browse everything on the map grouped by kind. Searching also highlights matches on the map.
- **Map**: the title and counts, a legend, the **Layout** force sliders (**Repel**, **Links**, **Distance**, **Center**, plus **Reset layout**), and a key-shortcut reminder.

On the map itself:

- Drag a node to move it, drag empty space to pan, scroll or pinch to zoom.
- Click a node to open its details in a column on the right. Double-click to hold it in place; held nodes stay put when you reheat.
- The toolbar above the map has **Reheat** (`R`), **Freeze** (`F`), **Fit** (`0`) and zoom.
- Keys: `/` search, `R` reheat, `F` freeze, `0` fit, `Esc` close details.

Drag the dividers between the panel, the map and the details to resize them; double-click a divider to reset it. Lattice remembers your open section and panel widths.

## Troubleshooting

- **"Port 8080 is already in use"**: close the other program, or pick another port with `PORT` (see Quick start).
- **Run scan says scans can't start:** open Lattice at `http://localhost:…` on the same computer, not through your network address.
- **A WSL distro shows only its internal network:** that's how WSL's default networking works. Scan your LAN from **This PC** instead.
- **A VM isn't answering on SSH:** it may still be booting (give it a minute), or its SSH service is off. See VirtualBox VMs above.

## Project layout

| Path | What it is |
|---|---|
| `src/components/lattice/` | The app: map, panels, Import and Run scan |
| `src/lib/graph/` | BBOT and nmap readers, force layout and drawing |
| `src/lib/scan/` | Scan runner: locations (this PC, WSL, VirtualBox), jobs and safety checks |
| `scripts/lattice-agent.mjs` | The built-in scanner as a standalone script that runs on any location |
| `scripts/start.mjs` | Runs the production build on localhost |

Other scripts: `npm run typecheck`, `npm run lint`, `npm run format`.

## Two views, picked for you

Lattice chooses the view from the data:

- A scan of **your own network** (private addresses like `192.168.x`, `10.x`) opens the **graph** — the network and everything on it.
- A scan or import of **public, internet-facing hosts** opens the **globe / world map**, with each host placed by its approximate location.

Private hosts have no real-world location, so they stay on the graph. You can switch views by hand any time with the icons above the map.

## Credits

Lattice reads and runs these tools but bundles no part of them — install them yourself to use those integrations:

- **BBOT** by [Black Lantern Security](https://www.blacklanternsecurity.com) — [github.com/blacklanternsecurity/bbot](https://github.com/blacklanternsecurity/bbot). Lattice reads BBOT's JSON output and can run it on a chosen location.
- **Nmap** by the [Nmap Project](https://nmap.org). Lattice reads nmap XML output and can run nmap scans.

Data and imagery:

- Map imagery: [OpenFreeMap](https://openfreemap.org) and [OpenMapTiles](https://openmaptiles.org), data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. The world map view fetches tiles from OpenFreeMap; the graph and globe are fully offline.
- IP geolocation by [DB-IP](https://db-ip.com) (IP-to-Country Lite, CC BY 4.0). Country-level and bundled offline.
- Country outlines from [world-atlas](https://github.com/topojson/world-atlas).
