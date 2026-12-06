# Getting data in

[← Back to the README](../README.md)

Lattice opens on an empty map. Fill it in one of three ways:

- **Import**: read a scan file you already have.
- **Follow**: watch a BBOT `output.json` that a scan elsewhere is still writing, and draw it as it grows.
- **Run scan**: start a scan from Lattice.

## Import

![The Import panel](images/import.png)

Click **Import**, then paste the file's contents or choose **Open file**. Lattice works out which format it is. **Formats** at the top of the panel unfolds the list below.

### BBOT `output.json`

One JSON event per line, from BBOT's JSON output module.

- **Discovery:** it follows each event's parent.
- **Findings:** `FINDING` and `VULNERABILITY` events are both findings.
- **Kept and left out:** events more than one hop outside the target are left out so the map stays readable. Findings are always kept.
- **Web sites:** page titles, status codes and paths are kept on the site's node (**Title**, **Other titles**, **Status codes**, **Paths**). They are read from BBOT's HTTP responses and URLs.
- **Scans Lattice runs:** a scan Lattice runs keeps that much of each response in its saved output.
- **Login-page check:** the **Title** is what the login-page check in **Worth a look** reads.

### nmap XML

From `nmap -oX file.xml …`.

- **What is read:** every host that was up, with its open ports, the services and versions nmap identified, web servers (with page titles from `http-title`), and NSE script results.
- **Findings:** scripts that report `VULNERABLE` become findings, with the host they were found on and a severity.
- **Severity:**
  - from the script's risk factor when it gives one;
  - from the highest CVSS score for `vulners`;
  - otherwise HIGH (MEDIUM for "likely vulnerable").
- **Table results:** where nmap wrote the result as tables (`vulners`, and the scripts that report with nmap's vulnerability library, such as `smb-vuln-ms17-010`), the CVE ids, their CVSS scores, the title and the risk are read from the tables rather than from the text.
- **What the finding says:** it lists its CVEs with their scores and says if the script lists a public exploit.
- **Not vulnerable:** a script that says `NOT VULNERABLE`, returns `false` or errored is kept as a fact on its port, not drawn as a finding.
- **Certificates:** the **certificates and page titles** profile adds `ssl-cert`.
  - A certificate's name, issuer and expiry go on its port.
  - Each name it covers (not wildcards) is drawn as a host linked to the address that presented it.
  - A certificate that had run out by the time of the scan is a MEDIUM finding.
- **Changes monitor:** it reads the same findings and severities.
- **Host-wide results:** results from `hostscript` are drawn on the host.
- **Login shells:** if a login shell on a WSL distro or VM prints something before nmap starts, that text goes to the scan log instead of breaking the result.
- **Cut-short runs:** a run that was cut short still draws the hosts it finished.
- **Size limit:** up to 6,000 nodes are drawn, as for BBOT. In a bigger run, the open ports that don't fit are listed on their hosts.

### Shodan / Censys exports

JSON, or a generic `ip, latitude, longitude, port` CSV.

- **What you get:** internet-exposed hosts with their own coordinates, their ports, software and reported CVEs.
- **Where it opens:** straight on the **world map**, since they come with locations.

### masscan XML

From `masscan -oX`. It is read with the nmap reader.

- **One host per address:** masscan writes one `<host>` per open port and no status, so repeated addresses are one host.
- **Banners:** a banner it grabbed is a fact on the port, and a title banner becomes the web site's title.

### httpx, nuclei and naabu JSON lines

From `httpx -json`, `nuclei -jsonl` and `naabu -json`.

- **Accepted shapes:** one record per line, a JSON array of them, or one record on its own.
- **How it is drawn:** each record becomes the BBOT events it describes, so it is drawn and compared like a BBOT run.

| Tool   | What a record gives                                                                                                                                                                                                                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| httpx  | A host (and the addresses it resolved to), the open port, the web site with its title and status code, and its technologies. When asked for, also its certificate, page, favicon and JARM fingerprints, for [hidden links](bug-bounty.md#hidden-links). A failed probe draws nothing. |
| nuclei | Each result as a finding on the host and site it was found on, with its template, matcher and CVE ids, and a severity from `info` to `critical` (`info` and unrecognised ones are INFO).                                                                                              |
| naabu  | The open ports on their addresses, with the name the scan was given for linked to the address.                                                                                                                                                                                        |

### A plain list of names, `host:port` pairs and URLs

One per line. This is the default output of subfinder, amass, naabu and httpx.

- **What is read:** only the first word of each line (so `https://a.example.com [200]` works).
- **Skipped:** `#` lines.
- **Turned away:** a text where fewer than four lines in five are one of these.
- **How it is drawn:** each line becomes a host, an open port or a web site, drawn like BBOT events with nothing known about how they relate.
- **Only IP addresses:** a list that is only IP addresses goes to the map below instead.

### A plain list of IP addresses

One per line, optionally `ip:port` or `ip, port, name`.

- **Where it goes:** placed on the world map to the city, like a scan's hosts (see [Where hosts are placed](world-map.md#where-hosts-are-placed)).
- **Keys:** no API key.
- **Sources:** bring IPs from any source and map them.

### Add to this map

With something already on the map, **Add a file to this map** (or **Add to this map** under the pasted text) layers another file onto it instead of replacing it. For example, a BBOT subdomain run and an nmap service scan of the same target become one map.

- **Same thing found twice:** the same host, port or finding found by both is one node. It keeps what the first file said and adds what the second knows.
- **Links and points:** links are joined. World-map points are kept one per address with their ports joined.
- **Layout:** the layout of what was already drawn stays put.
- **Not one run:** several files on one map are not one run, so the result is not saved for **Changes** or compared with earlier runs.

### What the map shows

The map shows:

- hosts;
- open ports;
- one node per website origin (paths on the same site fold together);
- technologies;
- mail addresses (BBOT);
- findings with the severity, confidence and description the tool recorded.

### Big BBOT scans

Big BBOT scans, such as a port scan over whole address ranges, are drawn too, up to 6,000 nodes.

- **Ports:** each open port hangs off its host.
- **Missing addresses:** when BBOT reports open ports on an address without reporting the address itself, Lattice adds that address so its ports have a home. It links the address to the scanned range it falls in.
- **Too many ports:** when there are too many ports to draw one by one, each host lists its open ports instead of getting a node per port.
  - They appear in its details and on its role line, for example _Address · 3 open ports_.
  - The note under the map says how many ports were shown this way.
  - Ports listed this way still count everywhere else: in **Changes**, in the report and on the world map.
- **Ranges:** each range or other hub starts in its own patch of the graph, so a scan of several ranges reads as one cluster per range.
- **Reading the map:** zoom in to read the addresses. Far out, only the selected or matched nodes are labelled.
- **Nodes list:** it shows the first 200 of each kind. Search to find the rest.
- **Past 6,000 nodes:** the lowest-priority events are left out, and the note counts them.

## Follow a file

For a BBOT scan that runs outside Lattice, in a terminal or a Docker container, open **Import** and unfold **Follow a file**. It stays open while a file is followed.

1. Enter the path to the scan's `output.json`.
2. Pick where the file is: **This PC**, or a WSL distro for a Linux path such as `~/scans/my_scan/output.json` or `/home/you/…`. On Windows, a `/` or `~` path picks your WSL distro for you.
3. Click **Follow**.

### Recent scans

The **Recent scans** list under the path box shows BBOT's twenty newest scans, newest first, with each one's folder name, size and age.

- **What it lists:** `<scan>/output.json` directly inside BBOT's default scans folder (`~/.bbot/scans`) at the place you picked (this PC, or the WSL distro), and nothing outside it.
- **Using it:** pick one to fill in the path.
- **Left out:** a scan folder that is a link.
- **Empty list:** it stays empty until BBOT has run there.
- **Other folders:** a scan BBOT wrote somewhere else (a different output folder) is followed by typing its path.

### How following works

- **First read:** Lattice reads what's already there.
- **Polling:** it then checks the file every two seconds and adds new events to the map as BBOT writes them.
- **Stable map:** nodes already drawn keep their places, and your zoom and selection stay put.
- **Half-written events:** an event that's only half written waits for the rest of its line.
- **Replaced file:** if the file is replaced (a new scan into the same folder), Lattice starts over from the top.
- **Stopping:** **Stop following** stops reading and leaves the map as it is. Importing or drawing anything else also stops it.

### What it can read

- **Who reads it:** Lattice's own server reads the file, on this computer or inside WSL through `wsl.exe`. Nothing is uploaded or sent anywhere.
- **File types:** only `.json`, `.jsonl` and `.ndjson` files can be followed.
- **Where from:** only from Lattice's own page on `localhost`, like Run scan.
- **Read only:** following only reads the file. It never touches the scan that is writing it.

### Network shares

A file on a network share is never opened, by Follow or by a folder watch.

- **Refused paths:** `\\server\share\…`, `//server/share/…` and the `\\?\UNC\…` and `\\.\UNC\…` forms are refused before anything touches them.
- **Why:** Windows signs in to a server the moment a program opens one of its paths, and that would hand your credentials to whoever named the server.
- **Paths that lead to a share:** a path that only turns out to lead to a share once its links are followed (a symlink, a junction, a mapped drive) is refused the same way.
- **What to do:** copy the file to this PC and follow the copy.
- **Paths on this PC:** Lattice follows links to the real file and checks that. It must still be a `.json`, `.jsonl` or `.ndjson` file and outside Lattice's own data folder.
- **WSL:** Windows' own view of a WSL distro (`\\wsl.localhost\…`) is not a share and still works.

---

[← Back to the README](../README.md)
