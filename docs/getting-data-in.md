# Getting data in

[← Back to the README](../README.md)

Lattice opens on an empty map. Fill it in one of three ways:

- **Import**: read a scan file you already have.
- **Follow**: watch a BBOT `output.json` that a scan elsewhere is still writing, and draw it as it grows.
- **Run scan**: start a scan from Lattice.

## Import

![The Import panel](images/import.png)

Click **Import**, then paste the file's contents or choose **Open file**. Lattice works out which format it is; **Formats** at the top of the panel unfolds the list below.

- **BBOT** `output.json`: one JSON event per line, from BBOT's JSON output module. Discovery follows each event's parent. `FINDING` and `VULNERABILITY` events are both findings. Events more than one hop outside the target are left out so the map stays readable; findings are always kept. A web site's page titles, status codes and paths are kept on its node (**Title**, **Other titles**, **Status codes**, **Paths**), read from BBOT's HTTP responses and URLs, and a scan Lattice runs keeps that much of each response in its saved output. The **Title** is what the login-page check in **Worth a look** reads.
- **nmap XML** from `nmap -oX file.xml …`: every host that was up, with its open ports, the services and versions nmap identified, web servers (with page titles from `http-title`), and NSE script results. Scripts that report `VULNERABLE` become findings, with the host they were found on and a severity: from the script's risk factor when it gives one, from the highest CVSS score for `vulners`, otherwise HIGH (MEDIUM for "likely vulnerable"). Where nmap wrote the result as tables (`vulners`, and the scripts that report with nmap's vulnerability library, such as `smb-vuln-ms17-010`), the CVE ids, their CVSS scores, the title and the risk are read from the tables rather than from the text: the finding lists its CVEs with their scores and says if the script lists a public exploit. A script that says `NOT VULNERABLE`, returns `false` or errored is kept as a fact on its port, not drawn as a finding. The **certificates and page titles** profile adds `ssl-cert`: a certificate's name, issuer and expiry go on its port, each name it covers (not wildcards) is drawn as a host linked to the address that presented it, and one that had run out by the time of the scan is a MEDIUM finding. The Changes monitor reads the same findings and severities. Host-wide results (`hostscript`) are drawn on the host. If a login shell on a WSL distro or VM prints something before nmap starts, that text goes to the scan log instead of breaking the result. A run that was cut short still draws the hosts it finished. Up to 6,000 nodes are drawn, as for BBOT; in a bigger run, the open ports that don't fit are listed on their hosts.
- **Shodan / Censys exports** (JSON), or a generic `ip, latitude, longitude, port` CSV: internet-exposed hosts with their own coordinates, their ports, software and reported CVEs. These open straight on the **world map**, since they come with locations.
- **masscan XML** (`masscan -oX`): read with the nmap reader. masscan writes one `<host>` per open port and no status, so repeated addresses are one host; a banner it grabbed is a fact on the port, and a title banner becomes the web site's title.
- **httpx, nuclei and naabu JSON lines** (`httpx -json`, `nuclei -jsonl`, `naabu -json`), one record per line, a JSON array of them, or one record on its own. Each record becomes the BBOT events it describes, so it is drawn and compared like a BBOT run: httpx gives a host (and the addresses it resolved to), the open port, the web site with its title and status code, and its technologies (and, when asked for, its certificate, page, favicon and JARM fingerprints, for [hidden links](bug-bounty.md#hidden-links)), and a failed probe draws nothing; nuclei gives each result as a finding on the host and site it was found on, with its template, matcher and CVE ids, and a severity from `info` to `critical` (`info` and unrecognised ones are INFO); naabu gives the open ports on their addresses, with the name the scan was given for linked to the address.
- **A plain list of names, `host:port` pairs and URLs**, one per line: the default output of subfinder, amass, naabu and httpx. Only the first word of each line is read (so `https://a.example.com [200]` works), `#` lines are skipped, and a text where fewer than four lines in five are one of these is turned away. Each line becomes a host, an open port or a web site, drawn like BBOT events with nothing known about how they relate. A list that is only IP addresses goes to the map below instead.
- **A plain list of IP addresses** (one per line, optionally `ip:port` or `ip, port, name`): placed on the world map to the city, like a scan's hosts (see [Where hosts are placed](world-map.md#where-hosts-are-placed)). No API key. Bring IPs from any source and map them.

**Add to this map.** With something already on the map, **Add a file to this map** (or **Add to this map** under the pasted text) layers another file onto it instead of replacing it: a BBOT subdomain run and an nmap service scan of the same target become one map. The same host, port or finding found by both is one node, keeping what the first file said and adding what the second knows; links are joined, and world-map points are kept one per address with their ports joined. The layout of what was already drawn stays put. Several files on one map are not one run, so the result is not saved for **Changes** or compared with earlier runs.

The map shows hosts, open ports, one node per website origin (paths on the same site fold together), technologies, mail addresses (BBOT) and findings with the severity, confidence and description the tool recorded.

Big BBOT scans, such as a port scan over whole address ranges, are drawn too, up to 6,000 nodes:

- Each open port hangs off its host. When BBOT reports open ports on an address without reporting the address itself, Lattice adds that address so its ports have a home, and links it to the scanned range it falls in.
- When there are too many ports to draw one by one, each host lists its open ports (in its details and on its role line, for example *Address · 3 open ports*) instead of getting a node per port. The note under the map says how many ports were shown this way. Ports listed this way still count everywhere else: in **Changes**, in the report and on the world map.
- Each range or other hub starts in its own patch of the graph, so a scan of several ranges reads as one cluster per range. Zoom in to read the addresses; far out, only the selected or matched nodes are labelled. The **Nodes** list shows the first 200 of each kind; search to find the rest.
- Past 6,000 nodes, the lowest-priority events are left out, and the note counts them.

## Follow a file

For a BBOT scan that runs outside Lattice, in a terminal or a Docker container, open **Import** and unfold **Follow a file** (it stays open while a file is followed). Enter the path to the scan's `output.json` and pick where the file is: **This PC**, or a WSL distro for a Linux path such as `~/scans/my_scan/output.json` or `/home/you/…` (on Windows, a `/` or `~` path picks your WSL distro for you). Click **Follow**.

The **Recent scans** list under the path box shows BBOT's twenty newest scans, newest first, with each one's folder name, size and age. It lists `<scan>/output.json` directly inside BBOT's default scans folder (`~/.bbot/scans`) at the place you picked (this PC, or the WSL distro) and nothing outside it. Pick one to fill in the path. A scan folder that is a link is left out, and the list is empty until BBOT has run there. A scan BBOT wrote somewhere else (a different output folder) is followed by typing its path.

Lattice reads what's already there, then checks the file every two seconds and adds new events to the map as BBOT writes them. Nodes already drawn keep their places, and your zoom and selection stay put. An event that's only half written waits for the rest of its line. If the file is replaced (a new scan into the same folder), Lattice starts over from the top. **Stop following** stops reading and leaves the map as it is; importing or drawing anything else also stops it.

Lattice's own server reads the file, on this computer or inside WSL through `wsl.exe`; nothing is uploaded or sent anywhere. Only `.json`, `.jsonl` and `.ndjson` files can be followed, and only from Lattice's own page on `localhost`, like Run scan. Following only reads the file: it never touches the scan that is writing it.

A file on a network share is never opened, by Follow or by a folder watch. `\\server\share\…`, `//server/share/…` and the `\\?\UNC\…` and `\\.\UNC\…` forms are refused before anything touches them, because Windows signs in to a server the moment a program opens one of its paths, and that would hand your credentials to whoever named the server. A path that only turns out to lead to a share once its links are followed (a symlink, a junction, a mapped drive) is refused the same way. Copy the file to this PC and follow the copy. For a path on this PC, Lattice follows links to the real file and checks that: it must still be a `.json`, `.jsonl` or `.ndjson` file and outside Lattice's own data folder. Windows' own view of a WSL distro (`\\wsl.localhost\…`) is not a share and still works.

---

[← Back to the README](../README.md)
