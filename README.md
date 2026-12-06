# Lattice

Lattice turns network scan results into a map you can drag, search and read. It reads **BBOT**, **nmap**, masscan, httpx, nuclei and naabu output, and it can run scans itself, from your computer, from a WSL distro, or from a VirtualBox VM, while you drive everything from one browser window.

Everything stays on your computer. Lattice listens on `localhost` only and needs no account, and its fonts ship with it. Your scans, imports and host names never leave your machine. The graph and globe are fully offline, and the flat map's world view is too — it asks OpenFreeMap for street tiles only once you **zoom in** past country level yourself, for roads and buildings. To place hosts to the city, Lattice's server downloads DB-IP's free city database once (from download.db-ip.com, about 130 MB, into its data folder) and reads it on your machine; public addresses that database doesn't place are looked up on ip-api.com, which sees those addresses (turn this off under **Data → Locations**). Other outbound requests are opt-in, one IP at a time: a single-IP lookup or **Locate my connection** to a geolocation service, and **Check exposure** to Shodan's free InternetDB. **Find the real servers** sends requests to the target's own addresses, like a scan, and only after you tick that you have permission. If you set up the background monitor's **webhook** (below), Lattice also posts a short message about each finished run (or one digest a day, if you ask for that) to the address you gave it. Nothing else is sent.

> Only scan networks and systems you own or have written permission to test.

## Quick start

You need [Node.js](https://nodejs.org) 22 (or 20.19 or newer). Windows, Linux and macOS all work.

```
npm install
npm run dev
```

Open the address it prints, on the same computer. It looks like `http://localhost:8137/#k=…`: the part after `#k=` is Lattice's **launch key** (see below).

To run the optimized build instead:

```
npm run build
npm start
```

`npm start` also serves on `http://localhost:8137` and prints the same kind of address. The built server also starts the [background monitor](#watching-a-folder-the-background-monitor) at boot, so a watch keeps working with no page open. To use another port, set `PORT` (`PORT=8090 npm start`, or in PowerShell `$env:PORT=8090; npm start`). The default is not 8080 because Burp Suite's proxy listens there. Lattice listens on `127.0.0.1` only: a `HOST` that names any other address is ignored, with a line saying so. Only `LATTICE_ALLOW_NETWORK=1` lets it listen beyond the loopback address (for a container that must bind its own address), and then it says so at start-up; its own checks still refuse any request that does not come from this computer, name `localhost` and carry the launch key.

**Or download a release.** Each release on GitHub has a zip that is already built: it needs Node.js and nothing else (no `npm install`). Unzip it, open a terminal in the folder and run `node scripts/start.mjs`. Check the zip first against `SHA256SUMS.txt` from the same release (`sha256sum -c SHA256SUMS.txt`, or in PowerShell `Get-FileHash lattice-*.zip` and compare). Before it is published, CI unpacks the zip and starts it with Node alone, through the same start-up checks as below.

On Linux, run Lattice as your normal user, not as root.

### The launch key

Everything that starts, stops or reads a scan, and everything that reads the background monitor, needs Lattice's launch key. The key is made the first time Lattice starts (32 random bytes), kept in `launch.key` in Lattice's data folder, readable only by you, and reused after restarts. To use your own, set `LATTICE_KEY` (16 to 256 letters, digits, `-` or `_`).

Open the address Lattice prints and the page keeps the key in this browser and takes it out of the address bar. Without it, the page still works as a viewer: Import, the sample and the map all work, and **Run scan**, **Follow** and the watches say how to open the keyed address, with a box to paste the key (or the whole address) instead. A browser that loses the key (cleared site data, another browser) needs it again the same way.

Every request to Lattice's server must come from this computer (`localhost`, `127.0.0.1` or `[::1]`), from Lattice's own page, carry the key, and send JSON. Anything else is refused, so another website, or another program on your network, can't start a scan even if it can reach the port.

## Getting data in

Lattice opens on an empty map. Fill it in one of three ways:

- **Import**: read a scan file you already have.
- **Follow**: watch a BBOT `output.json` that a scan elsewhere is still writing, and draw it as it grows.
- **Run scan**: start a scan from Lattice.

### Import

Click **Import**, then paste the file's contents or choose **Open file**. Lattice works out which format it is; **Formats** at the top of the panel unfolds the list below.

- **BBOT** `output.json`: one JSON event per line, from BBOT's JSON output module. Discovery follows each event's parent. `FINDING` and `VULNERABILITY` events are both findings. Events more than one hop outside the target are left out so the map stays readable; findings are always kept. A web site's page titles, status codes and paths are kept on its node (**Title**, **Other titles**, **Status codes**, **Paths**), read from BBOT's HTTP responses and URLs, and a scan Lattice runs keeps that much of each response in its saved output. The **Title** is what the login-page check in **Worth a look** reads.
- **nmap XML** from `nmap -oX file.xml …`: every host that was up, with its open ports, the services and versions nmap identified, web servers (with page titles from `http-title`), and NSE script results. Scripts that report `VULNERABLE` become findings, with the host they were found on and a severity: from the script's risk factor when it gives one, from the highest CVSS score for `vulners`, otherwise HIGH (MEDIUM for "likely vulnerable"). Where nmap wrote the result as tables (`vulners`, and the scripts that report with nmap's vulnerability library, such as `smb-vuln-ms17-010`), the CVE ids, their CVSS scores, the title and the risk are read from the tables rather than from the text: the finding lists its CVEs with their scores and says if the script lists a public exploit. A script that says `NOT VULNERABLE`, returns `false` or errored is kept as a fact on its port, not drawn as a finding. The **certificates and page titles** profile adds `ssl-cert`: a certificate's name, issuer and expiry go on its port, each name it covers (not wildcards) is drawn as a host linked to the address that presented it, and one that had run out by the time of the scan is a MEDIUM finding. The Changes monitor reads the same findings and severities. Host-wide results (`hostscript`) are drawn on the host. If a login shell on a WSL distro or VM prints something before nmap starts, that text goes to the scan log instead of breaking the result. A run that was cut short still draws the hosts it finished. Up to 6,000 nodes are drawn, as for BBOT; in a bigger run, the open ports that don't fit are listed on their hosts.
- **Shodan / Censys exports** (JSON), or a generic `ip, latitude, longitude, port` CSV: internet-exposed hosts with their own coordinates, their ports, software and reported CVEs. These open straight on the **world map**, since they come with locations.
- **masscan XML** (`masscan -oX`): read with the nmap reader. masscan writes one `<host>` per open port and no status, so repeated addresses are one host; a banner it grabbed is a fact on the port, and a title banner becomes the web site's title.
- **httpx, nuclei and naabu JSON lines** (`httpx -json`, `nuclei -jsonl`, `naabu -json`), one record per line, a JSON array of them, or one record on its own. Each record becomes the BBOT events it describes, so it is drawn and compared like a BBOT run: httpx gives a host (and the addresses it resolved to), the open port, the web site with its title and status code, and its technologies, and a failed probe draws nothing; nuclei gives each result as a finding on the host and site it was found on, with its template, matcher and CVE ids, and a severity from `info` to `critical` (`info` and unrecognised ones are INFO); naabu gives the open ports on their addresses, with the name the scan was given for linked to the address.
- **A plain list of names, `host:port` pairs and URLs**, one per line: the default output of subfinder, amass, naabu and httpx. Only the first word of each line is read (so `https://a.example.com [200]` works), `#` lines are skipped, and a text where fewer than four lines in five are one of these is turned away. Each line becomes a host, an open port or a web site, drawn like BBOT events with nothing known about how they relate. A list that is only IP addresses goes to the map below instead.
- **A plain list of IP addresses** (one per line, optionally `ip:port` or `ip, port, name`): placed on the world map to the city, like a scan's hosts (see **Where hosts are placed** below). No API key. Bring IPs from any source and map them.

**Add to this map.** With something already on the map, **Add a file to this map** (or **Add to this map** under the pasted text) layers another file onto it instead of replacing it: a BBOT subdomain run and an nmap service scan of the same target become one map. The same host, port or finding found by both is one node, keeping what the first file said and adding what the second knows; links are joined, and world-map points are kept one per address with their ports joined. The layout of what was already drawn stays put. Several files on one map are not one run, so the result is not saved for **Changes** or compared with earlier runs.

The map shows hosts, open ports, one node per website origin (paths on the same site fold together), technologies, mail addresses (BBOT) and findings with the severity, confidence and description the tool recorded.

Big BBOT scans, such as a port scan over whole address ranges, are drawn too, up to 6,000 nodes:

- Each open port hangs off its host. When BBOT reports open ports on an address without reporting the address itself, Lattice adds that address so its ports have a home, and links it to the scanned range it falls in.
- When there are too many ports to draw one by one, each host lists its open ports (in its details and on its role line, for example *Address · 3 open ports*) instead of getting a node per port. The note under the map says how many ports were shown this way. Ports listed this way still count everywhere else: in **Changes**, in the report and on the world map.
- Each range or other hub starts in its own patch of the graph, so a scan of several ranges reads as one cluster per range. Zoom in to read the addresses; far out, only the selected or matched nodes are labelled. The **Nodes** list shows the first 200 of each kind; search to find the rest.
- Past 6,000 nodes, the lowest-priority events are left out, and the note counts them.

### Follow a file

For a BBOT scan that runs outside Lattice, in a terminal or a Docker container, open **Import** and unfold **Follow a file** (it stays open while a file is followed). Enter the path to the scan's `output.json` and pick where the file is: **This PC**, or a WSL distro for a Linux path such as `~/scans/my_scan/output.json` or `/home/you/…` (on Windows, a `/` or `~` path picks your WSL distro for you). Click **Follow**.

The **Recent scans** list under the path box shows BBOT's twenty newest scans, newest first, with each one's folder name, size and age. It lists `<scan>/output.json` directly inside BBOT's default scans folder (`~/.bbot/scans`) at the place you picked (this PC, or the WSL distro) and nothing outside it. Pick one to fill in the path. A scan folder that is a link is left out, and the list is empty until BBOT has run there. A scan BBOT wrote somewhere else (a different output folder) is followed by typing its path.

Lattice reads what's already there, then checks the file every two seconds and adds new events to the map as BBOT writes them. Nodes already drawn keep their places, and your zoom and selection stay put. An event that's only half written waits for the rest of its line. If the file is replaced (a new scan into the same folder), Lattice starts over from the top. **Stop following** stops reading and leaves the map as it is; importing or drawing anything else also stops it.

Lattice's own server reads the file, on this computer or inside WSL through `wsl.exe`; nothing is uploaded or sent anywhere. Only `.json`, `.jsonl` and `.ndjson` files can be followed, and only from Lattice's own page on `localhost`, like Run scan. Following only reads the file: it never touches the scan that is writing it.

A file on a network share is never opened, by Follow or by a folder watch. `\\server\share\…`, `//server/share/…` and the `\\?\UNC\…` and `\\.\UNC\…` forms are refused before anything touches them, because Windows signs in to a server the moment a program opens one of its paths, and that would hand your credentials to whoever named the server. A path that only turns out to lead to a share once its links are followed (a symlink, a junction, a mapped drive) is refused the same way. Copy the file to this PC and follow the copy. For a path on this PC, Lattice follows links to the real file and checks that: it must still be a `.json`, `.jsonl` or `.ndjson` file and outside Lattice's own data folder. Windows' own view of a WSL distro (`\\wsl.localhost\…`) is not a share and still works.

### Run scan

Click **Run scan**, pick where the scan runs and which scanner to use, enter a target, tick the permission box and click **Start**. The tick is for that one target from that place: change the target and it needs ticking again (unless a scope file covers it, below). A BBOT or built-in scan draws live: new hosts, ports and findings join the map within a couple of seconds of the scanner reporting them, without moving what's already drawn. When the scan finishes, the map updates in place and the run is saved for **Changes**. nmap scans draw when they finish. Importing or following something else while a scan runs takes the map over; **Draw so far** puts the running scan back and keeps drawing it live. **Stop** ends a scan early and keeps what it found on the map; a scan that was stopped, timed out or failed is not saved for **Changes**.

Under the target are the same safeguards a scan watch has. **Skip**, **Ports**, **Speed**, **Only through** and **Monitor** sit under **More options**, which stays open, and says what is set, while any of them is in use:

- **Skip** leaves things alone. For nmap and the built-in scanner it takes addresses and ranges (`192.0.2.1, 192.0.2.64/26`; nmap gets `--exclude`, the built-in scanner never contacts them); for BBOT it takes names, addresses or ranges and is passed as BBOT's blacklist (`-b`). The server checks every entry, and refuses a skip list that covers the whole target.
- **Ports** and **Speed** (nmap only) replace the profile's port list (`-p 22,80,8000-8100`) and its `-T4` with a slower `-T3` or `-T2`, for programs with a rate limit. Ports are numbers and ranges from 1 to 65535, checked on the server.
- **Only through** pins the scan to one network interface, usually a VPN. nmap is told to send from it (`-e`). The server won't start the scan while the interface is down, and stops it if the interface goes down mid-scan, so it never carries on over your ordinary connection. BBOT and the built-in scanner can't be bound to one network, so for them the pin only guards the scan.
- **Will run:** under Start shows the exact command and where it runs, as the server will run it (nothing goes through a shell). If the scan can't start, the same line says why.
- The **run log** (below the scan log) lists every scan Lattice has started, newest first: when, who started it (you, the Monitor timer in the page, or a scan watch), how it ended, where it ran, the networks it could leave from, and the command. It is kept in the data folder (`runlog.jsonl`, about a quarter of a megabyte, one older copy) and holds no scan results, so "was that you, at 02:14?" has an answer. A scan that Lattice never saw end (it was stopped or crashed) shows as *cut off*.
- **A scope file locks hand scans too.** When Lattice was started with `LATTICE_SCOPE=<file>` (see [scan watches](#scan-watches-lattice-runs-the-scans)), a scan started by hand must be inside it: the server refuses a target outside the file and quotes the rule, whatever the page says. A public target the file covers needs no permission box, since the file is the permission, and the Run panel shows which rule covers it. A private or local target is always allowed by the file, but still needs the box. Without a scope file nothing changes: a public target needs the box.

A finished scan stays available for half an hour. After a page reload, opening **Run scan** puts the last one back on an empty map; if you have loaded something else since, it leaves your map alone, and **Show this scan on the map** brings the scan back when you want it.

#### Scanners

| Scanner | Needs | What it does |
|---|---|---|
| **Built-in** | Node.js on the machine it runs on | Pings the range, reads the neighbour (ARP) table, checks 34 common TCP ports, grabs SSH/FTP/mail banners, and reads web page titles and `Server` headers. Ranges up to /24. A host counts as up only if it answers ping or on a port, a single address included. |
| **nmap** | nmap installed there | Runs nmap with XML output. **Quick** checks the top 100 ports; **Services** checks the top 200 and identifies versions. **Certificates and page titles** is Services plus the `ssl-cert` and `http-title` scripts, for the names certificates reveal and the titles the login-page check reads. Ranges up to /16. |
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

The SSH connection to a VM is sealed: no agent, X11, port or tunnel forwarding, no shared connections, no proxy or local command from your own SSH settings, and never a password or keyboard prompt, so a VM can't reach back into your computer through it. When Lattice's own key exists, only that key is offered. What a VM sends back is read as scan output and nothing else. Lattice keeps VM host keys in its own file, `~/.ssh/lattice_known_hosts`, filed under each VM's VirtualBox ID. VMs that share a forwarded port each keep their own key, a VM whose key changes is refused, and your own `known_hosts` is never touched. VMs that share a forwarded port can't run at the same time; give each its own host port in VirtualBox if you want them up together.

A VM whose disk file is missing shows **can't start**, with the missing path. If you moved a VM, add it again in VirtualBox (**Machine → Add**) and point its disk at the new location.

## Monitoring — what changed

Every scan that runs to the end is saved in your browser. Scan the same target again, with the same scanner and profile from the same place, and the **Changes** panel shows what's different since last time: new findings (high and critical first), hosts that are new or gone, ports that opened or closed, new web origins, and services that appeared. Each group is ordered by what matters: a host with a new high finding, then any new finding, then a new host you marked in scope, then a new remote-access, database, file-sharing or management port, then the rest; out-of-scope hosts sink to the bottom. The toast and the summary line say it the same way, for example "+1 high finding · +2 hosts · +3 ports". Runs saved by earlier versions didn't keep findings or web origins, so the first comparison with one of them reports only hosts and ports. On the graph, a new host gets a green ring and a changed host an amber ring; click an entry in the panel to jump to it.

Runs are only compared like with like:

- A different scanner, profile or location has its own history, so an nmap run is never read as changes to a built-in run.
- An imported file is compared with earlier imports of the same thing: for BBOT, the same scan targets and preset; for nmap, the same command (without its output-file options). A file that doesn't say what was scanned is drawn but not compared.
- A run that isn't the whole picture is drawn but not saved: a scan that was stopped, timed out or failed; an nmap file that is cut short or ends with an nmap error; a BBOT file without BBOT's closing event saying the scan finished; or a map too big to show every host. Otherwise the hosts it never reached would show up as gone, and as new again next time. The **Changes** panel says so when this happens.
- Drawing the same run twice, after a reload or by importing the same file again (even an older one), counts once: it keeps its place in the history and is compared with the run before it.
- A scan that finished while Lattice wasn't open is saved when you next open **Run scan**, even if it isn't drawn because you have something else on the map.

Turn on **Monitor** in the Run tab to re-run the current scan automatically, every 5 to 60 minutes, while Lattice is open. Monitor remembers the scan it was turned on with (place, scanner, target and settings), so editing the form afterwards doesn't change what it runs; the line beside it says what it re-runs. A run waits while that place is still busy. Runs that Monitor starts draw once, when they finish, so the map you're comparing against isn't wiped at the start of each run. When a run turns up something new, a toast pops up and the **Changes** tab is badged, so you notice without watching. Monitor keeps running while the Run panel is closed. History stays on your machine (up to 30 runs per history; when the browser's storage fills up, the oldest runs are dropped first); **Clear history** forgets the one on screen.

**Changes wait for you.** Every run that changed something is listed at the top of **Changes** under **runs to review**, newest first, whether it was drawn or not, and the **Changes** icon counts them. An overnight Monitor that scans again at 03:00 doesn't push the 02:00 run off the screen: click a run to see its changes, and mark it reviewed (or **Mark all reviewed**) when you have looked. Reviewing changes nothing on the map or in the history. The 50 newest waiting runs are kept, in the browser.

**Compare with.** Under the changes, **Compare the map with** compares the map on screen with any earlier run of the same history (pick it by time) or with **a scan file** you choose, BBOT or nmap. The panel then says what it was compared with. Nothing is saved by comparing.

## Watching a folder: the background monitor

Lattice can watch the folder where your own BBOT runs write their results, and tell you through a webhook when something new shows up, with the browser closed. A folder watch does **not** start scans: you keep running BBOT the way you already do (from cron, a Docker container, a terminal), and Lattice reads what lands in the folder. To have Lattice run the scans itself, on a timer, use a [scan watch](#scan-watches-lattice-runs-the-scans).

A watch names a place and a folder laid out the way BBOT writes scans:

```
<folder>/<scan name>/output.json
```

The place is `local` (this computer) or `wsl:<distro>` (inside a WSL distro, read the same way **Follow** reads a file). Every 30 seconds the server lists the folder and picks up any run that is **new** and whose closing `SCAN` event says `FINISHED`. A run that is still being written, was aborted or failed is never used.

### Setting it up

Watches are **not editable in the web app**: no part of the page can add or change one, so a page (or a program that can reach it) can't point Lattice at a folder to read or a target to scan. They come from an environment variable or a file you edit by hand, `config.json` in Lattice's data folder (`~/.lattice`, or the folder named by `LATTICE_HOME`). The webhook address can also be set from the page: see [The webhook](#the-webhook).

```json
{
  "watches": [
    { "name": "example.com", "source": { "kind": "files", "location": "local", "folder": "~/.bbot/scans" } },
    { "name": "lab", "source": { "kind": "files", "location": "wsl:lab-distro", "folder": "~/.bbot/scans" } }
  ],
  "webhook": {
    "url": "https://ntfy.sh/your-private-topic",
    "kind": "ntfy",
    "names": false,
    "digest": false
  }
}
```

Each watch has a `source`: `files` for a folder watch, `scan` for a [scan watch](#scan-watches-lattice-runs-the-scans). A folder watch written the older way, with `location` and `folder` at the top and no `source`, still works. The whole list is checked on every read; a watch that doesn't pass is left out and named at the top of the watches list, and never runs.

The file is read on every tick, so edits apply within 30 seconds. Lattice keeps `config.json.bak` beside it; if the file ever can't be read, the backup is used and the file is left alone. The same settings can be given as environment variables, which win over the file: `LATTICE_WATCHES` (the `watches` list as JSON), `LATTICE_WEBHOOK_URL`, `LATTICE_WEBHOOK_KIND` (`discord`, `ntfy` or `json`; guessed from the address if left out), `LATTICE_WEBHOOK_NAMES=1` and `LATTICE_WEBHOOK_DIGEST=1`. `LATTICE_MONITOR=off` stops the monitor altogether.

The monitor starts with the built server (`npm start`). In `npm run dev` it starts with the first page you open.

### What it tells you

Each watch keeps an **inventory** built straight from the scan's events (not from the drawn map, so the 6,000-node limit doesn't apply and a 60,000-event scan is compared in full). It holds one record per:

- **host** (a name, or an address);
- **open port**;
- **finding**: BBOT `FINDING` and `VULNERABILITY` events (nuclei results arrive as these), and nmap script results (and expired certificates) that report a problem (a script that says `NOT VULNERABLE`, or that errored, is not a finding). The same finding is the same finding when its severity or wording changes later;
- **web origin**: a BBOT `URL` event folded to `scheme://host[:port]`, and an open port 80 or 443 (as `http://` or `https://`);
- **technology**: BBOT `TECHNOLOGY` events, one per host and product.

Each record has when it was first seen, when it was last seen, how many runs in a row it has been missing, when it was declared gone and when it came back, and whether it is in scope (BBOT's `scope_distance` 0). Alerts follow three rules, the same for every kind of record:

- **New:** a key never seen before (or a neighbour outside the scope that has now joined it).
- **Back:** a key that had been declared gone and has returned.
- **Gone:** a key missing from two complete runs in a row.

A name, finding or web origin that drops out of one run and returns in the next raises **nothing**: BBOT's passive sources vary from run to run, and re-alerting known names is the fastest way to get a monitor muted. For a watch on domains, alerts are about in-scope **names**; the addresses they resolve to are a detail of the name. A new open port is always an alert, and so are findings, web origins and technology. Only in-scope records raise alerts.

An inventory kept by an earlier version has hosts and ports but no findings, web origins or technology. The first run after the upgrade records those quietly, so nothing already there is announced as new; from the run after that, new ones alert.

**Ranked by importance.** Alerts are listed most important first: a new finding (high and critical before the rest), then a new web origin or host, then a new port, then new technology, then a name or port that came **back**, then anything **gone**. A run keeps its changes in that order, and the order is also the one the webhook and the digest use.

Scans already in the folder when a watch begins are history, not news: they are read in order and raise nothing. The first run a watch sees with no history becomes its **baseline** (one message saying so). To give a watch something to compare with from the start, open **Changes**, expand the watch and pick **Use as starting point** with the path to an existing `output.json`.

### The webhook

One message per run, and none when nothing changed. Discord, ntfy or generic JSON. By default a message carries **counts only** (for example "1 new finding (1 high) · 2 new hosts · 1 new port"); turning on **names** (the checkbox, `"names": true`, or `LATTICE_WEBHOOK_NAMES=1`) adds the names of the new things, most important first, up to 20. Anything that came from a scan is stripped of control and direction-changing characters, shown as code in Discord so it can't become a link, and Discord messages are sent with `allowed_mentions: {"parse": []}` so nothing in a scan can ping anyone. A message that can't be delivered is kept and retried every 30 seconds, up to 8 times. A webhook that redirects is not followed.

**Daily digest.** Off by default. With it on (the checkbox, `"digest": true` or `LATTICE_WEBHOOK_DIGEST=1`), runs are held back and sent as **one message a day** for every watch, a line per watch, instead of one message per run: "example.com: 1 new finding (1 high) · 2 new hosts (3 runs)". The first one goes a day after the oldest held run, then a day after each one sent (`LATTICE_DIGEST_MINUTES` changes the day, to try it out). Nothing is dropped until the message has been accepted, turning the digest off sends what is held at once, and a notice about a watch itself (such as repeated failures) is never held for the digest.

**Setting it from the app.** In **Changes**, click the line under the watches (it says whether alerts are on); under **Alerts** you can set the address, choose its kind, turn names and the digest on or off, **Send a test**, and **Clear** what you set. The address is a secret (a Discord webhook URL is the key to the channel), so:

- it is stored by the server in its own file, `webhook.json` in the data folder, written readable by its owner only (mode 0600 where the OS has modes; on Windows the folder inherits your profile's rights), and in no other file, log or history;
- the page only ever gets it back **masked** (the scheme and host, then dots, for example `https://discord.com/••••••••6789`; nothing of a short path), and the field is empty after you save;
- the page says what is in charge. Each setting is taken from the first of: an environment variable (`LATTICE_WEBHOOK_URL` and the others above), what was set in the app, then `config.json`. If an environment variable is set, **Alerts** says which, and that it wins over what you save there; what you saved is kept for the settings the environment leaves alone. **Clear** removes only what the app stored;
- like every function the page calls, these go through the launch key and the cross-site check, so a program without the key can't change where alerts go;
- the address is checked (`http` or `https`, no spaces) before it is saved.

Lattice's own data folder is never read as a scan: **Follow**, folder watches and the starting-point picker all refuse anything inside it (after resolving links and `..`, and, for a WSL distro, through the `/mnt/c/...` path the distro sees it under), because it holds the webhook address, the launch key and every watch's history.

To try it without a chat service, point it at a local listener and drop a finished `output.json` into the folder.

### In the app

The **Changes** panel lists each watch with a heartbeat line, such as "Last complete run 03:12, 412 hosts, no changes", so silence never looks like breakage; a folder that can't be read is said plainly. Each watch shows how many changes are **to review**, and so does the **Changes** icon in the side bar. Expand a watch for what is waiting for you, most important first (see ranking above), each with a button to **mark it reviewed**, and **Mark all reviewed**; reviewed ones move to a list you can open and put back as unread. Reviewing changes nothing on the map or in the history; it keeps what happened at 02:00 on screen until you have looked at it, and the counts and what is reviewed survive a restart. Below that are the watch's runs, newest first; clicking a run draws it on the map, lists what it changed in the Changes panel and opens the time slider. Only the 2,000 newest unread changes and the 300 newest reviewed ones are kept for each watch.

The empty first screen has **Try a sample**: a made-up target (`northwind.example`, with documentation addresses) and five weekly runs, loaded into your browser's history, so you can see new hosts, changed ports, gone hosts, the rings on the graph and the time slider in seconds, without a scanner. The sample brings made-up places for its addresses so it plays on the globe too. It is separate from the monitor and uses the same browser history as any imported scan.

### The time slider

When a watch (or the sample) is on the map, a **History** button under the map says which run is shown; click it for a slider over its runs, with a play button (the arrow beside the cross folds it back). It works on the graph, the globe and the flat map. Moving it shows the target as it was at that run:

- Hosts and open ports **not seen yet** are hidden: not drawn, not clickable and not found by search or listed in Nodes.
- Ones **declared gone** by then (missing from two complete runs in a row) are drawn faded, with a dashed ring, and greyed on the globe and map. A name that was missing for one run and came back was never gone, so it is never faded; one that went and later returned is faded exactly for the runs it was gone, and carries the "new" ring in the run it came back.
- Ones **new in that run** carry the green "new" ring. The first run of a history is its baseline, so nothing in it is ringed.
- The bar says which run it is, its date, and a count line: hosts and open ports present, how many are new, and how many are gone. A port that appeared or went with its host is counted with that host. For a watch on domains, the addresses names resolve to are not counted.

**Play** steps through the runs so a month of history takes about ten seconds, whatever the number of runs (a history of only a few runs plays at most one run every 1.5 seconds). It pauses when you press it again or move the slider, and plays again from the start when it is at the end. The slider is a native range control, so the arrow keys, Home and End move it, and Space plays or pauses. The layout is made once, for every host the history ever had, and only what is shown changes, so nothing moves while you slide. Closing the bar (the cross) shows everything again. The Changes panel keeps listing the run you opened.

The slider reads the first-seen and gone times the inventory keeps. Watches that were being kept before the slider existed have no record of a name that went and came back earlier, so such a name is shown as present throughout; names still gone are faded from the second run after the last one that had them. The slider covers a watch's latest 366 runs, and draws at most the 6,000 nodes the map always does.

## Scan watches: Lattice runs the scans

A scan watch has Lattice start a scan on a timer, with no page and no terminal open, and compare each complete run with everything before it, exactly like a folder watch: the same inventory, the same alert rules, the same webhook messages, the same history in **Changes** and the same time slider. It goes in the same `watches` list in `config.json`:

```json
{
  "watches": [
    {
      "name": "lab gateway",
      "source": { "kind": "scan", "location": "local", "engine": "nmap", "targets": ["127.0.0.1"], "every": "30m" }
    },
    {
      "name": "example.com",
      "source": {
        "kind": "scan",
        "location": "wsl:lab-distro",
        "engine": "bbot",
        "profile": "subdomain-enum",
        "targets": ["example.com"],
        "blacklist": ["dev.example.com"],
        "every": "1d",
        "timeLimit": "3h"
      }
    }
  ]
}
```

| Field | What it is |
|---|---|
| `location` | Where the scan runs: `local` (this computer), `wsl:<distro>`, or `vbox:<VM id>` as the Run panel shows them |
| `engine` | `builtin`, `nmap` or `bbot` |
| `targets` | One or more addresses, ranges or names (up to 32; the built-in scanner takes one). The same limits as Run scan: ranges up to /24 for the built-in scanner, /16 for nmap |
| `profile` | nmap: `quick`, `services` or `certs`. BBOT: `subdomain-enum`, `web-basic` or `both` |
| `every` | How often: `"30m"`, `"6h"`, `"1d"`. At least 5 minutes (60 for BBOT), at most a month |
| `timeLimit` | Optional. The run is stopped after this long. Default 20 minutes (built-in), 30 (nmap), 2 hours (BBOT); at most 24 hours |
| `blacklist` | BBOT only: names BBOT must leave alone |
| `interface` | Optional: a network interface (such as `tun0`) that must be up at the location when the run starts. nmap sends from it (`-e`). If it is down, the run doesn't start (it is skipped, with one message, and the watch tries again at its next time, with no backing off). Lattice also looks at it every 15 seconds while the scan runs, and stops the scan if it has been gone for two looks in a row, so a scan meant for a VPN never carries on over the ordinary connection. The run is recorded as interrupted, with the reason |
| `exclude` | nmap only: addresses and ranges (not names) nmap leaves out of the scan (`--exclude`) |
| `quietHours` | Optional, like `"22:00-07:00"` (this computer's time; it may run past midnight). No scan of this watch starts inside the window: one that falls due waits until it ends. A scan already running is left to finish |
| `via` | `local` watches on Windows: the WSL distro an nmap or BBOT watch runs through. Left out, Lattice uses the first distro that has the tool and remembers it |
| `sshUser`, `startVm` | VM watches: the login name in the VM, and whether Lattice may start the VM when it is off (it never does otherwise) |

The next run is timed from the end of the last one, plus a little random jitter (up to a tenth of the interval, at most 10 minutes). After the computer sleeps, a watch runs once when it wakes, not once for every run it missed. Each location runs one scan at a time; a watch whose location is busy waits its turn. A stopped WSL distro is started for a watch. On Windows, the distro a **This PC** nmap or BBOT watch runs through is started too.

**How a run ends.** Each run is recorded as one of:

- **complete**, or **complete, nothing found**: the scanner said it finished (nmap's closing `exit="success"`, BBOT's `FINISHED`). Only these are compared and can declare anything gone.
- **timed out**: it hit its time limit.
- **interrupted**: Lattice stopped while it was running. It runs again as soon as it can.
- **stopped for a scan started by hand**: you started a scan on that location from **Run scan**, which always comes first. The watch run stops and runs again once the location is free.
- **failed**: the scanner failed, or its output didn't say it finished. Three failures in a row double the interval (up to a day) and send one webhook message; the first run that succeeds goes back to the normal interval.
- **skipped**: a name in `targets` now resolves to an address it didn't resolve to when the watch was accepted (its first run), so Lattice didn't scan it. You get one message. If the change is expected, delete `resolved` from the watch's file in `scanstate/` in the data folder to accept it.

**In the app.** **Changes** lists scan watches above the folder watches, each with its state (scanning, waiting for its location, or when it runs next), how its last run ended and why, and where and how often it runs. Expand one for its complete runs; clicking one draws it. **Show the run log** lists every scan the watch has ended, newest first (when, how it ended, how long, what it found, and the reason when it didn't complete). The log keeps about the last few days: the file is moved aside once it passes half a megabyte. While a watch is scanning a location, the Run panel says so when you pick that location, and never draws, saves or restores the watch's run as your own.

**Public targets need a scope file.** A watch on a private or local address (`127.0.0.1`, `192.168.x`, `10.x` and the like) runs as it is. A watch on anything public runs only if every target is wholly inside a scope file you name when you start Lattice: `LATTICE_SCOPE=/path/to/scope.txt`. The page can't set or change it. One rule per line:

```
# The program's scope
example.com
*.example.com
198.51.100.0/24
192.0.2.7
!dev.example.com
```

`example.com` covers that name only, `*.example.com` covers the names under it (not `example.com` itself), an address or a CIDR range covers those addresses, and a line starting with `!` takes a name, address or range out. A range target must lie wholly inside one rule, with no exclusion overlapping it. A BBOT watch on a domain needs both the name and `*.name`, since BBOT finds names under it; exclusions under it are passed to BBOT as its blacklist. The file is read again before every run, so a target taken out of scope stops at its next run, and a watch refused at load is named at the top of the watches list with the rule that refused it. If the file can't be read, no public target runs.

**When Lattice stops.** On Ctrl+C or a stop request, Lattice stops its running scans and records watch runs as interrupted before it exits. Each scan also carries its time limit at the location itself (`timeout`), so it can't run on for long if Lattice is killed. Before a scan starts, Lattice writes down where it runs, and the scanner's process id once known; the next time Lattice starts, before anything else, it stops any scanner left behind, found by a random tag it gave that run.

### Running on a VPS

Watches matter most on a machine that is always on. Lattice only listens on `127.0.0.1`, so on a server you reach its page through an SSH tunnel and never open its port to the internet.

1. Install Node 20.19 or newer, clone the repository, then `npm ci` and `npm run build`.
2. Put your watches in `~/.lattice/config.json` (see [Scan watches](#scan-watches-lattice-runs-the-scans)), and set `LATTICE_SCOPE` if a watch targets a public name.
3. Keep it running as a systemd user service. Save this as `~/.config/systemd/user/lattice.service`, with the path changed to your clone:

   ```ini
   [Unit]
   Description=Lattice monitor

   [Service]
   WorkingDirectory=%h/lattice
   ExecStart=/usr/bin/node scripts/start.mjs
   Restart=on-failure

   [Install]
   WantedBy=default.target
   ```

   Then `systemctl --user daemon-reload`, `systemctl --user enable --now lattice`, and `loginctl enable-linger "$USER"` so it keeps running after you log out and starts at boot. `journalctl --user -u lattice` has its output, including the address to open.
4. From your own computer, open the tunnel and then the address Lattice printed, with the launch key after `#k=` (it is also in `~/.lattice/launch.key` on the server):

   ```
   ssh -N -L 8137:127.0.0.1:8137 you@your-server
   ```

   Then browse to `http://localhost:8137/#k=<the key>`. Open it as `localhost` (or `127.0.0.1`), as above: Lattice refuses requests addressed to any other name, so a reverse proxy or a public address won't work.

Alerts reach you through the [webhook](#the-webhook), so nothing needs the page open. On a computer you switch on and off, the equivalent is a Task Scheduler task (Windows) or a launchd agent (macOS) that runs `npm start` in the clone at log-in. There is no installer, on purpose.

### The data folder

`~/.lattice` (or `LATTICE_HOME`) holds `config.json`, `launch.key`, `webhook.json` (the address set from the app, owner-only), `digest.json` (when the last digest went out), `projects/<id>/` (one folder per project: `project.json` with its name, `state.json` with its names, marks, notes and history, and `runs/` with each scan as the scanner wrote it, listed in `runs.jsonl`), one `inventory/<id>.json` per watch (the inventory, which runs were used, the changes waiting for review, and messages waiting to be sent), `runs/<id>.jsonl` (each run's changes, append-only) and `log.jsonl` and `runlog.jsonl` (every scan Lattice started, by hand or by a watch: when, who, the command, how it ended). Scan watches also keep `scanstate/<id>.json` (when the watch runs next, how its last run ended, the run in progress), `attempts/<id>.jsonl` (every run started and how it ended; the run log) and `output/<id>/`, the newest 30 runs' raw output. Files are written one at a time to a temporary file that is flushed and then renamed over the real one, with retries because Windows refuses a rename while another program has the file open; a file that can't be read is never overwritten; and a half-written last line of a log is ignored. File names are built only from ids Lattice made, never from text in a scan. It holds host names and open ports from your scans, so keep it as private as the scans themselves. Delete a watch's `inventory` file to make it start over. Keep `launch.key` as private as a password.

### Limits

- Put one target's scans in one watch folder: Lattice compares every run with everything before it, so scans of different targets in one folder would show each other as gone.
- A folder watch reads BBOT output only. A scan watch can run nmap, BBOT or the built-in scanner.
- A watch on a WSL distro starts the distro when it reads it or scans from it.
- Don't run two copies of Lattice on the same data folder.
- The browser's own history (`lattice.snapshots.v2`), the Run panel's **Monitor** and hand-run scans work exactly as before; watches are an addition to them.

## Safety and privacy

- **Permission:** every scan needs the permission box ticked for its exact target, and Lattice warns you when a target is public.
- **Who can start scans:** you, from a page on the computer running Lattice that has the [launch key](#the-launch-key); and Lattice itself, for the scan watches you wrote into `config.json`. Lattice doesn't listen on your network (unless you set `LATTICE_ALLOW_NETWORK=1`), and a request without the key, from another website, or to anything but `localhost` is refused. A scan watch on a public target also needs the [scope file](#scan-watches-lattice-runs-the-scans), and when Lattice was started with one, a scan you start by hand has to be inside it too.
- **Checked again at every run:** a scan watch's target, location, scanner and profile go through the same checks as a scan you start by hand, again each time it runs, so an edited or damaged `config.json` can't slip anything through (a target that starts with `-` never reaches a scanner).
- **Time limits:** one scan per location at a time. The built-in scanner stops after 20 minutes, nmap after 30 and BBOT after 2 hours, unless a watch sets its own limit. The limit is also enforced at the location.
- **Turning scanning off:** start Lattice with `LATTICE_SCAN=off` to disable Run scan and scan watches entirely (and Follow's file reads and its **Recent scans** list) and keep only Import. `LATTICE_MONITOR=off` stops the background monitor, folder and scan watches alike.
- **Your data stays local:** Lattice keeps scan results in memory and in your browser tab. It writes files only for its launch key, the background monitor and the projects you create, in its data folder (see above). A backup and a shared map are files your browser saves when you ask; they are made on your machine and sent nowhere. Text from a scan or an imported file is always shown as text, never run as part of the page. **Follow** reads a file on your own machine (or in its WSL distros) through Lattice's local server, which refuses anything that isn't a `.json`/`.jsonl`/`.ndjson` file, anything inside Lattice's own data folder, or doesn't come from Lattice's own page. Host names, statuses, notes and scan-history snapshots live in your browser, and in a project's folder while that project is open. Text that comes out of a scan (host names, page titles, banners, finding descriptions) has control characters and text-direction overrides (the ones that can make a name read backwards or hide text) replaced by spaces as it is read, so what is drawn, searched, copied, put in a report, kept by the monitor or sent in an alert is plain text. A host called `__proto__` or `constructor` is an ordinary host. BBOT keeps its own copy of each run in `~/.bbot/scans` on the machine where it ran. The browser also remembers your last location and VM login names. Pages are marked `noindex`.
- **The page locks itself down:** the built server sends a content security policy with every page. The browser runs only Lattice's own scripts and the framework's start-up scripts that carry that page's one-time nonce, and the page can connect only to Lattice and the three hosts below (`src/lib/auth/headers.ts` lists them; a test fails if the code fetches any other). So even text from a scan that somehow got past escaping could not run as script or send anything anywhere. No website can put Lattice in a frame (`frame-ancestors 'none'`, `X-Frame-Options: DENY`), and pages also carry `nosniff`, `no-referrer` and a policy that turns off camera, microphone and location. `npm run dev` leaves the policy out, since Vite injects scripts of its own.
- **Reaching out:** the flat map asks OpenFreeMap for street tiles only after you **zoom in** past country level yourself (wheel, pinch, double-click, the **+** button, or opening a cluster). Until then it makes no outside request: the world view, like the globe, is drawn from bundled outlines, and picking a host centres on it without zooming in past country level. Once streets are on, the tile server sees which part of the world you are looking at, never your scan data. Two opt-in features send one IP each: a single-IP lookup or **Locate my connection** to a geolocation service for a city-level fix, and **Check exposure** to Shodan's free InternetDB for known CVEs. Both are only ever offered for public addresses and only run on a button press: a private, loopback, documentation or other reserved address is never sent, and pressing Enter in the search box only picks a host already loaded. Placing a scan's hosts uses the city database on your machine (downloaded once from download.db-ip.com; the download sends nothing of yours) and, for public addresses it doesn't place, ip-api.com's batch service, which sees those addresses; untick **Look up the rest online** under **Data → Locations** to keep them on your machine. These requests come from Lattice's server, not the page. **Find the real servers** sends requests to the target's own addresses (only after you tick that you have permission) and, where no DNS server can be asked directly, asks Cloudflare's DNS over HTTPS (cloudflare-dns.com) for the target domain's records. The background monitor's webhook posts a short message per finished run (or a daily digest) to the address you set in the app, in an environment variable or in its settings file (nothing is sent unless you set one). Nothing else is sent anywhere. The page's content security policy is built from the same short list of hosts, and CI checks every outside address in the built page against it, so a new one cannot slip in unnoticed.
- **WSL caveat:** on Windows, nmap inside WSL reaches your LAN through Windows, so it can miss devices that ignore pings. The built-in scanner on **This PC** also reads Windows' neighbour table and is better at finding phones and TVs.

## Using the map

The icon bar on the left has six sections. Click one to open its panel; click it again to close it. On a phone the bar sits along the bottom.

- **Run** / **Import**: get data in (see above). A dot on **Run** pulses while a scan is going.
- **Nodes**: search, and browse everything on the map grouped by kind. Searching also highlights matches on the map, and you can **save a search** as a chip to re-apply later. Plain words are looked for anywhere; a field looks at one thing (see [Searching](#searching)). **Counts by port and software** lists how many hosts have each open port, service and piece of software, rarest first (or most common first): the one host with an odd port is often the one to open. Click a count to search for it. In a world view (globe or map) you can paste a public IP to **look it up** and drop it on the map, or use **Locate my connection** to place your own public exit (your VPN exit, if one is on).
- **Changes**: what a re-scan of the same target added, dropped or altered, the runs waiting for review, and **Compare the map with** (see Monitoring). Below them are the background watches, then one line saying how many there are, whether alerts are on and whether the monitor is running; click it for the **Alerts** settings. The tab is badged with how many runs and watch changes wait for review.
- **Data**: **Projects on disk** and **Saved in this browser**, with backups (see [Keeping your work](#keeping-your-work)).
- **Layout**: the title and counts, a legend, the force sliders (**Repel**, **Links**, **Distance**, **Center**, plus **Reset layout**), **Mouse and keys** (folded), Lattice's version, and **Diagnostics**: a block to paste into a bug report, with counts only (nodes by kind, links, the view, runs waiting, BBOT event types Lattice doesn't know yet) and nothing from your scans. An event type Lattice doesn't know is still drawn, as a host, and the import note says how many there were.

On the map itself:

- Drag a node to move it, drag empty space to pan, scroll or pinch to zoom.
- Click a node to open its details in a column on the right. Facts the heading already says are left out, and the scanner's own fields (event type, module, how it was found) are folded under **What the scanner recorded**. **Name** a host there (for example *Pi5* or *Router*) and the name shows everywhere and sticks across scans. The host a scan ran from is marked **you are here** in gold. Double-click a node to hold it in place; held nodes stay put when you reheat.
- **Right-click** a node (or press and hold it on a touch screen) for Lattice's own menu: copy its address, `host:port` or URL, open a web page in a new tab, show its details, **Show it and what it links to** (a `near:` search), set its status, mark a host in or out of scope, and hold or release it. Right-click empty space to fit, reheat or freeze the layout. The arrow keys move through the menu and Esc closes it.
- On the **globe** and **map**, right-click a host (or press and hold it on the map on a touch screen) to copy its address or name, open its web page, show its details, fly to it, mark it in or out of scope, or, for a CDN address, jump to **Find the real servers**. Right-click empty globe or map to show every host, centre the radius filter there, or turn the radius off.
- Host dots on the **globe** keep the same size on screen as you zoom, and the globe stops zooming in at a few hundred kilometres up, where its country outlines run out of detail; switch to the **map** for streets, where the roads are dimmed so the hosts stand out.
- Names, scope marks and scope rules belong to a **set**, chosen at the top of **Nodes** ("Names and marks"). Use one set per network or program, so *Home router* on your own `192.168.1.1` never shows up on a client's `192.168.1.1` or in their report. **New set…** starts an empty one; switching sets swaps every name and mark at once. **Clear** forgets the names and marks in **Default**; **Delete set** removes any other set. Names stored before sets existed are in **Default**.
- For a public host, **Check exposure** in its details asks Shodan's free InternetDB (no API key) what it has seen — known CVEs, software and tags — and links each CVE to its NVD page. Hosts with a known CVE show red on the graph, map, globe and list. It's opt-in: nothing is sent until you click, and only that one IP goes to the service.
- **Scope rules** (in **Nodes**, under the set): paste a program's scope, one rule per line, written like the [scope file](#scan-watches-lattice-runs-the-scans): `example.com`, `*.example.com` for the names under it, an address, a range such as `192.0.2.0/24`, and `!` in front of any of them to take it out. Every host is then **in**, **out** or **unlisted** (no rule mentions it: check before you touch it), and its details say which rule decided. A host is checked by its own address and by the names and addresses linked to it, so excluding an address also takes out the name that points at it. Out wins over in. A line Lattice can't read is shown and ignored. The line above the box counts how many hosts are in, out and unlisted.
- Mark a host **in** or **out of scope** in its details (or many at once in the table). A mark set by hand wins over the scope rules. Out-of-scope hosts dim on the graph, map and globe, and the **Scope** toggle in the toolbar hides them — handy for staying inside a bug-bounty program. Marks and rules are kept in your browser, in the set in use.
- **Table** (the fourth view, beside graph, globe and map) lists every host loaded, sortable and filterable, in four tabs: **Worth a look**, **Hosts**, **Services** (one row per open port) and **Findings**. Tick rows to mark them in or out of scope, clear their marks, or copy their addresses or `host:port` pairs. Click a host to open its details beside the table (or, for a host only on the world map, to fly to it there). Up to 500 rows are drawn at once; filter to narrow a bigger scan. A scan too big to draw whole still lists every host here: Lattice keeps the full host list beside the drawing, and Changes, the report, **Copy as** and the exports read that list, so nothing found is lost. The table says how many hosts are not drawn on the map.
- **CSV** and **JSON** (in the Services and Findings tabs) save the rows shown, filter included, for a spreadsheet or a ticket. Out-of-scope hosts are left out unless you tick **Include out of scope**. A cell a spreadsheet would run as a formula (one starting with `=`, `+`, `-`, `@` and the like) gets a leading apostrophe, so it is read as text. **Copy as Markdown** on a finding puts its host, severity, place, CVEs and detail on the clipboard, ready for a report; text from the scan is escaped so it can't add links, headings or HTML of its own.
- **Worth a look** ranks the hosts to open first, each with its reasons, from local rules only: high or critical findings, known CVEs from an exposure check you ran, remote access (RDP, VNC, Telnet, WinRM), databases or file sharing open on a public address, management interfaces (Docker, Kubernetes, Webmin and the like), login or admin pages, web servers on unusual ports, hosts new or with new ports since the last run, and a port only one host has open. Nothing is looked up online.
- **Copy as** (top toolbar) puts the hosts on the map on the clipboard as a list for the next tool: names and addresses, IP addresses only, `host:port` pairs, web URLs, or a ready `nmap -sV -Pn -p …` command for those hosts and ports. Hosts marked out of scope are left out unless you tick **Include out of scope**, and the line under the choices says how many were left out. A name with characters that could run something when pasted into a terminal (`$`, `;`, spaces and the like) is never copied, and is counted too.
- **Report** (top toolbar) opens a self-contained HTML report of everything loaded — hosts, ports, services, findings, and any CVEs you checked — ready to read, print to PDF, or save for a writeup. Its menu has **Open the report** and **Save as a file**, which downloads the same report as a `.html` file. The report is inert: it carries a content security policy that allows no script, frame, form, image or connection, so nothing a scan put in a host name can run when you or a client open it. It's built on your machine from data already loaded; nothing is sent. Addresses you looked up by hand and **Locate my connection** are left out, since a scan didn't find them. With the **Scope** toggle on, out-of-scope hosts and their findings are left out too; with it off, they are listed with a Scope column saying *In*, *Out*, or *—* for a host no rule or mark covers.
- **Share** (top toolbar) saves the map as a file for a teammate, who opens it with **Import**. Hosts out of scope (with their ports, pages and findings) and your own connection (the machine the scan ran from, addresses you looked up by hand, **Locate my connection**, and the line saying where the scan ran) are always taken out, as is a name taken out of scope that a kept address was labelled with. Names you gave hosts and scope marks and rules go with it if you choose; statuses and notes only if you tick them. Before you save, it shows what goes and what was left out. A shared map opens with its names, scope and notes in a set of its own (**Shared · …**), so they never mix with yours, and it is not saved or compared as one of your runs. The file is read like any scan: checked, cleaned and refused if it isn't one.
- **Status and notes**: in a node's details, mark a host or finding **To do**, **Interesting**, **Tested** or **False positive**, and write a note (what you tried, what to try next). The status shows as a dot in **Nodes**, with a count per status that searches for it. Like names, statuses and notes stay in your browser, in the set in use, and a host's follow it from scan to scan by its address.
- The toolbar above the map has **Reheat** (`R`), **Freeze** (`F`), **Fit** (`0`) and zoom. Its buttons show their names when the map is wide, and icons only (with the name on hover) beside an open panel.
- Keys: `/` search, `R` reheat, `F` freeze, `0` fit, `Esc` close details. On the selected node, `T` to do, `I` interesting, `D` tested, `X` false positive (the same key again clears it). `]` and `[` step to the next and previous search match, or, with no search, through everything with a status (to do first).

### Keeping your work

- **Saved in this browser** (in **Data**) lists what Lattice keeps in this browser and how much room it takes: each scan history (with **Delete**) and each set of names and marks. **Download a backup** saves all of it in one file: every set with its names, scope marks, rules, statuses and notes, every scan history, the runs waiting for review and saved searches. **Restore a backup** shows what the file holds, then replaces what this browser holds with it. Left out of a backup: the launch key, the file last followed, VM login names and panel sizes.
- **Projects on disk** (in **Data**): a project is a folder in Lattice's data folder (`projects/<id>/`). Create one or open one; while it is open, each scan you import or run is kept in its folder exactly as the scanner wrote it (the same file twice is kept once), and the names, scope marks, rules, statuses, notes and scan history of the set named after the project are saved there a moment after they change. Opening a project on another day (or after clearing the browser) puts its names, marks and history back and lists its scans to **Draw** again. A scan drawn live as it runs (BBOT and the built-in scanner) is kept too: when it finishes, Lattice's server copies its output into the project, as the scanner wrote it. A scan that finished before the project was opened is not added. Nothing in the page can delete a project: delete its folder to remove it.

### Searching

Plain words match anything in a node's text: its label, name, facts, tags and note. A word with a field looks at one thing, and `-` in front leaves out what it matches. Every word must match.

| Field | Matches |
| --- | --- |
| `port:3389` (or `port:80,443`) | port nodes with that number, and hosts with it open |
| `service:ssh`, `tech:nginx` | what runs on a port (nmap's service and product), and the software seen on a host or its pages |
| `kind:host` | hosts, ports, web pages, findings, software and so on |
| `sev:high` | findings of that severity, and the hosts that have them |
| `status:todo`, `status:fp`, `status:none` | the status you gave it, or none |
| `scope:in`, `scope:out`, `scope:unlisted` | hosts by scope |
| `name:`, `title:`, `tag:`, `note:` | a host's names, a web page's title, a tag, your note |
| `near:dns:www.example.com` | that node (by its id) and everything one link away from it |

Put words with spaces in quotes: `service:"apache httpd"`. For example, `port:3389 -status:tested` lists the hosts with RDP open that you haven't tested yet.

Drag the dividers between the panel, the map and the details to resize them; double-click a divider to reset it. Lattice remembers your open section and panel widths.

## Troubleshooting

- **"Port 8137 is already in use"**: close the other program, or pick another port with `PORT` (see Quick start).
- **Run scan says scans can't start:** open Lattice at `http://localhost:…` on the same computer, not through your network address.
- **"This page doesn't have Lattice's launch key":** open the address Lattice printed when it started (the one with `#k=`), or paste the key from `launch.key` in the data folder into the box.
- **A scan watch is missing from the list:** it didn't pass the checks; the reason is at the top of the watches list (a public target outside the scope file, a range too wide, an interval too short). **Skipped** means a name now resolves somewhere new; see Scan watches.
- **A WSL distro shows only its internal network:** that's how WSL's default networking works. Scan your LAN from **This PC** instead.
- **Follow says there is no file:** a Linux path (`/home/…`, `~/…`) needs the WSL distro picked, not **This PC**. `~` means that distro's default user's home. A file written by a Docker container is followed at the path it has *outside* the container, where the volume is mounted.
- **A big scan stops growing on the map:** Lattice draws up to 6,000 nodes, for BBOT and nmap alike. Past that, open ports are already shown on their hosts, and the lowest-priority items (BBOT keeps findings first; nmap keeps hosts, then findings) are counted under the map, as lower-priority events or nodes that "did not fit", rather than drawn. If whole hosts had to be left out, that run isn't saved for **Changes**. Opening a scan that big takes a second or two; after that, the layout keeps cooling on screen.
- **Changes shows nothing after a scan:** only scans that ran to the end are saved and compared, and only against earlier runs of the same target with the same scanner, profile and location. The panel says when a run was left out and why. Histories saved by earlier versions of Lattice were keyed by target alone and are not carried over.
- **A watch says it can't read its folder:** the folder must exist at that location (a Linux path needs a `wsl:<distro>` location, not `local`), and each scan must be in its own subfolder holding an `output.json`.
- **A watch shows no new run:** only a finished run is used, and only once. Check that BBOT's `output.json` ends with a `SCAN` event whose status is `FINISHED`, and that its scan id (or folder) hasn't been used before.
- **No webhook message arrived:** the heartbeat line shows messages waiting to send, and the Changes panel says when the last one failed; use **Send a test** under **Alerts** to check the address. Nothing is sent for a run with no changes, and with the daily digest on nothing is sent until it is due.
- **The flat map shows no streets:** street detail needs a connection to OpenFreeMap, and loads the first time you zoom in past country level. Without one, the country outlines and your hosts still draw.
- **A VM isn't answering on SSH:** it may still be booting (give it a minute), or its SSH service is off. See VirtualBox VMs above.

## Project layout

| Path | What it is |
|---|---|
| `src/components/lattice/` | The app: map, panels, Import and Run scan, the time slider |
| `src/lib/graph/` | BBOT, nmap, httpx/nuclei/naabu and certificate readers (one XML reader for page and server), the host table everything else reads (`hosttable.ts`), adding a file to the map (`combine.ts`), what a node's details list (`facts.ts`), what the right-click menu copies and opens (`nodemenu.ts`), host names and sets, scope marks and rules, "worth a look", force layout and drawing |
| `src/lib/geo/` | Geolocation (city database, online lookups, bundled country table), CDN marks, finding real servers, IP lookup and list import |
| `src/lib/auth/` | The launch key in the page, the check every server request passes, and the security headers and outbound host list |
| `src/lib/monitor/` | Which history a run is saved in and what it is compared with (`history.ts`), scan snapshots and the diff between runs, with findings and web origins, and the runs waiting for review; the background monitor: data folder, folder and scan watches, the scheduler, inventory and alert rules, ranking and the unread list, webhook and its stored address, the time function behind the slider |
| `src/lib/enrich.ts` | Opt-in exposure lookup (Shodan InternetDB): CVEs, software, tags |
| `src/lib/report.ts` | Builds the self-contained HTML report |
| `src/lib/graph/exports.ts` | CSV and JSON of services and findings (formula-safe), and a finding as Markdown |
| `src/lib/backup.ts` | What the browser holds, and the backup file: making it, reading it back checked, restoring it |
| `src/lib/share.ts` | The shared map: taking out what shouldn't travel, counting it, and reading one back checked |
| `src/lib/project/` | Projects on disk: the folders on the server and the page's side of an open project |
| `src/lib/storage.ts` | Every read and write of the browser's storage, each value checked before it is used |
| `src/lib/diagnostics.ts` | The version and the counts-only diagnostics block |
| `src/lib/scan/` | Scan runner: locations (this PC, WSL, VirtualBox) and the readers of `wsl -l -v`, VBoxManage and the location probe (`osparse.ts`, tested against recorded outputs in `fixtures/`), jobs, the command a scan runs and the checks on its ports and skip list, the run log, following a file, the scope file, and safety checks |
| `scripts/lattice-agent.mjs` | The built-in scanner as a standalone script that runs on any location |
| `scripts/start.mjs` | Runs the production build on localhost |
| `scripts/listen.mjs` | Which address and port Lattice listens on (loopback only unless `LATTICE_ALLOW_NETWORK=1`) |
| `scripts/launch-key.mjs` | Makes and reads the launch key |

| `scripts/check-startup.mjs` | Starts the build and proves from outside that it listens on loopback only and refuses calls without the key, from another site or to another name |
| `scripts/check-outbound.mjs` | Checks every outside host named in the built page against the list it may reach |
| `scripts/pack-release.mjs` | Puts together the release folder that needs only Node |

Other scripts: `npm run typecheck`, `npm run lint`, `npm run format`, `npm test` (Vitest), `npm run check:startup` and `npm run check:outbound` (after `npm run build`), and `npm run release` (the release folder, in `release/`). CI runs the type check, lint, tests, build and both checks on Linux, Windows and macOS. The release workflow builds the zip and its checksums for a version tag (`v1.2.3`, matching `package.json`) and attaches them to the GitHub release; run by hand from the Actions tab, it keeps them as a download on the run.

## Two views, picked for you

Lattice chooses the view from the data:

- A scan of **your own network** (private addresses like `192.168.x`, `10.x`) opens the **graph** — the network and everything on it.
- A scan or import of **public, internet-facing hosts** opens the **globe / world map**, with each host placed by its approximate location.

A name is placed at the public addresses it resolved to (up to 16 per name), even when BBOT reported those addresses only on the name itself, as it usually does; the addresses are listed as **Addresses** in the name's details, and searching an address finds the names on it. Private hosts have no real-world location, so they stay on the graph.

### Where hosts are placed

Each public address is placed to its city: first from DB-IP's free city database, which Lattice's server downloads into its data folder the first time it is needed (about 130 MB; **Data → Locations** shows its month and updates it), then, for addresses it doesn't know, from ip-api.com (on by default; untick **Look up the rest online** to keep addresses on your machine). Only if neither places an address does it fall back to the bundled country table, and its details say so. The city, region and, from online lookups, the organisation show in the host's details. An address only tells the city, never the building: each dot is also nudged a few kilometres so hosts in one city don't stack. Zoom the map in past city level and each host gets a shaded circle reaching about 25 km from its dot (300 km when only the country is known), the area it may really be in, so a dot that lands on a building is never read as that building.

An address on a CDN or proxy (Cloudflare, Fastly, Akamai, CloudFront and others) is the provider's edge, not where the site runs, so Lattice marks it: from the providers' published ranges, BBOT's tags (`cdn-*`, `waf-*`), or the organisation an online lookup names. Some providers sell plain servers as well as a CDN (BBOT tags a Gcore VPS `cdn-gcore`), so a tag counts only for a provider that runs nothing but edges, and a host with ports an edge never answers on (SSH, mail, DNS and the like) is always treated as a server. The host's details say which CDN, and the **CDN** button above the map hides them all.

To find the **real servers** behind those names, open a CDN address and use **Find the real servers**. One press checks every in-scope name behind a CDN, 25 at a time (**Check the next** finishes a bigger scan). Lattice gathers addresses that might be one (the scan's own addresses in the same domains that are not a CDN's, the domain's MX hosts and SPF addresses, and names that often skip the CDN, like `origin.` or `direct.`; where the network won't let it ask a DNS server for MX and TXT records directly, it asks Cloudflare's DNS over HTTPS), asks each for the site directly (HTTPS with the name in SNI and the Host header), and reports an address whose certificate covers the name or that serves the same page as the CDN, as **likely**, or **confirmed** when both hold. Found servers are placed on the map, each saying which names it serves. This sends requests to the target, so it asks for your permission first, like a scan. You can switch views by hand any time with the icons above the map; the fourth icon is the table. To put hosts on the world map without a scan, import a Shodan/Censys export or a list of IPs, look up a public IP in **Nodes**, or use **Locate my connection**.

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
