# Using the map

[← Back to the README](../README.md)

![The graph of a scan: hosts, their addresses and open ports](images/graph.png)

The icon bar on the left has six sections. Click one to open its panel; click it again to close it. On a phone the bar sits along the bottom.

- **Run** / **Import**: get data in (see [Getting data in](getting-data-in.md) and [Running scans](running-scans.md)). A dot on **Run** pulses while a scan is going.
- **Nodes**: search, and browse everything on the map grouped by kind. Searching also highlights matches on the map, and you can **save a search** as a chip to re-apply later. Plain words are looked for anywhere; a field looks at one thing (see [Searching](#searching)). **Counts by port and software** lists how many hosts have each open port, service and piece of software, rarest first (or most common first): the one host with an odd port is often the one to open. Click a count to search for it. In a world view (globe or map) you can paste a public IP to **look it up** and drop it on the map, or use **Locate my connection** to place your own public exit (your VPN exit, if one is on).
- **Changes**: what a re-scan of the same target added, dropped or altered, the runs waiting for review, and **Compare the map with** (see [Changes](changes.md)). Below them are the background watches, then one line saying how many there are, whether alerts are on and whether the monitor is running; click it for the **Alerts** settings. The tab is badged with how many runs and watch changes wait for review.
- **Data**: **Projects on disk** and **Saved in this browser**, with backups (see [Keeping your work](#keeping-your-work)).
- **Layout**: the title and counts, a legend, the force sliders (**Repel**, **Links**, **Distance**, **Center**, plus **Reset layout**), **Mouse and keys** (folded), Lattice's version, and **Diagnostics**: a block to paste into a bug report, with counts only (nodes by kind, links, the view, runs waiting, BBOT event types Lattice doesn't know yet) and nothing from your scans. An event type Lattice doesn't know is still drawn, as a host, and the import note says how many there were.

On the map itself:

![A host's details beside the graph](images/details.png)

- Drag a node to move it, drag empty space to pan, scroll or pinch to zoom.
- Click a node to open its details in a column on the right. Facts the heading already says are left out, and the scanner's own fields (event type, module, how it was found) are folded under **What the scanner recorded**. **Name** a host there (for example *Pi5* or *Router*) and the name shows everywhere and sticks across scans. The host a scan ran from is marked **you are here** in gold. Double-click a node to hold it in place; held nodes stay put when you reheat.

![Lattice's right-click menu on a host](images/menu.png)

- **Right-click** a node (or press and hold it on a touch screen) for Lattice's own menu: copy its address, `host:port` or URL, open a web page in a new tab, show its details, **Show it and what it links to** (a `near:` search), set its status, mark a host in or out of scope, and hold or release it. Right-click empty space to fit, reheat or freeze the layout. The arrow keys move through the menu and Esc closes it.
- On the **globe** and **map**, right-click a host (or press and hold it on the map on a touch screen) to copy its address or name, open its web page, show its details, fly to it, mark it in or out of scope, or, for a CDN address, jump to **Find the real servers**. Right-click empty globe or map to show every host, centre the radius filter there, or turn the radius off.
- Host dots on the **globe** keep the same size on screen as you zoom, and the globe stops zooming in at a few hundred kilometres up, where its country outlines run out of detail; switch to the **map** for streets, where the roads are dimmed so the hosts stand out.
- Names, scope marks and scope rules belong to a **set**, chosen at the top of **Nodes** ("Names and marks"). Use one set per network or program, so *Home router* on your own `192.168.1.1` never shows up on a client's `192.168.1.1` or in their report. **New set…** starts an empty one; switching sets swaps every name and mark at once. **Clear** forgets the names and marks in **Default**; **Delete set** removes any other set. Names stored before sets existed are in **Default**.
- For a public host, **Check exposure** in its details asks Shodan's free InternetDB (no API key) what it has seen — known CVEs, software and tags — and links each CVE to its NVD page. Hosts with a known CVE show red on the graph, map, globe and list. It's opt-in: nothing is sent until you click, and only that one IP goes to the service.
- **Scope rules** (in **Nodes**, under the set): paste a program's scope, one rule per line, written like the [scope file](watches.md#scan-watches-lattice-runs-the-scans): `example.com`, `*.example.com` for the names under it, an address, a range such as `192.0.2.0/24`, and `!` in front of any of them to take it out. Every host is then **in**, **out** or **unlisted** (no rule mentions it: check before you touch it), and its details say which rule decided. A host is checked by its own address and by the names and addresses linked to it, so excluding an address also takes out the name that points at it. Out wins over in. A line Lattice can't read is shown and ignored. The line above the box counts how many hosts are in, out and unlisted. **Import a program's scope…** reads a platform's scope file (HackerOne's CSV or JSON, Bugcrowd-style program lists, plain lists), a scan from **Run scan** must stay inside the rules, and two more lines, `@rate` and `@header`, hold the program's rate limit and required header: see [Bug bounty work](bug-bounty.md).
- Mark a host **in** or **out of scope** in its details (or many at once in the table). A mark set by hand wins over the scope rules. Out-of-scope hosts dim on the graph, map and globe, and the **Scope** toggle in the toolbar hides them — handy for staying inside a bug-bounty program. Marks and rules are kept in your browser, in the set in use.

![The table view: hosts worth a look first](images/table.png)

- **Table** (the fourth view, beside graph, globe and map) lists every host loaded, sortable and filterable, in four tabs: **Worth a look**, **Hosts**, **Services** (one row per open port) and **Findings**. Tick rows to mark them in or out of scope, clear their marks, or copy their addresses or `host:port` pairs. Click a host to open its details beside the table (or, for a host only on the world map, to fly to it there). Up to 500 rows are drawn at once; filter to narrow a bigger scan. A scan too big to draw whole still lists every host here: Lattice keeps the full host list beside the drawing, and Changes, the report, **Copy as** and the exports read that list, so nothing found is lost. The table says how many hosts are not drawn on the map.
- **CSV** and **JSON** (in the Services and Findings tabs) save the rows shown, filter included, for a spreadsheet or a ticket. Out-of-scope hosts are left out unless you tick **Include out of scope**. A cell a spreadsheet would run as a formula (one starting with `=`, `+`, `-`, `@` and the like) gets a leading apostrophe, so it is read as text. **Copy as Markdown** on a finding puts its host, severity, place, CVEs and detail on the clipboard, ready for a report; text from the scan is escaped so it can't add links, headings or HTML of its own.
- **Worth a look** ranks the hosts to open first, each with its reasons, from local rules only: high or critical findings, known CVEs from an exposure check you ran, remote access (RDP, VNC, Telnet, WinRM), databases or file sharing open on a public address, management interfaces (Docker, Kubernetes, Webmin and the like), login or admin pages, web servers on unusual ports, hosts new or with new ports since the last run, and a port only one host has open. Nothing is looked up online.
- **Copy as** (top toolbar) puts the hosts on the map on the clipboard as a list for the next tool: names and addresses, IP addresses only, `host:port` pairs, web URLs, or a ready `nmap -sV -Pn -p …` command for those hosts and ports. Hosts marked out of scope are left out unless you tick **Include out of scope**, and the line under the choices says how many were left out. A name with characters that could run something when pasted into a terminal (`$`, `;`, spaces and the like) is never copied, and is counted too.
- **Report** (top toolbar) opens a self-contained HTML report of everything loaded — hosts, ports, services, findings, and any CVEs you checked — ready to read, print to PDF, or save for a writeup. Its menu has **Open the report** and **Save as a file**, which downloads the same report as a `.html` file. The report is inert: it carries a content security policy that allows no script, frame, form, image or connection, so nothing a scan put in a host name can run when you or a client open it. It's built on your machine from data already loaded; nothing is sent. Addresses you looked up by hand and **Locate my connection** are left out, since a scan didn't find them. With the **Scope** toggle on, out-of-scope hosts and their findings are left out too; with it off, they are listed with a Scope column saying *In*, *Out*, or *—* for a host no rule or mark covers.
- **Share** (top toolbar) saves the map as a file for a teammate, who opens it with **Import**. Hosts out of scope (with their ports, pages and findings) and your own connection (the machine the scan ran from, addresses you looked up by hand, **Locate my connection**, and the line saying where the scan ran) are always taken out, as is a name taken out of scope that a kept address was labelled with. Names you gave hosts and scope marks and rules go with it if you choose; statuses and notes only if you tick them. Before you save, it shows what goes and what was left out. A shared map opens with its names, scope and notes in a set of its own (**Shared · …**), so they never mix with yours, and it is not saved or compared as one of your runs. The file is read like any scan: checked, cleaned and refused if it isn't one.
- **Status and notes**: in a node's details, mark a host or finding **To do**, **Interesting**, **Tested** or **False positive**, and write a note (what you tried, what to try next). The status shows as a dot in **Nodes**, with a count per status that searches for it. Like names, statuses and notes stay in your browser, in the set in use, and a host's follow it from scan to scan by its address.
- The toolbar above the map has **Reheat** (`R`), **Freeze** (`F`), **Fit** (`0`) and zoom. Its buttons show their names when the map is wide, and icons only (with the name on hover) beside an open panel.
- Keys: `/` search, `R` reheat, `F` freeze, `0` fit, `Esc` close details. On the selected node, `T` to do, `I` interesting, `D` tested, `X` false positive (the same key again clears it). `]` and `[` step to the next and previous search match, or, with no search, through everything with a status (to do first).

## Keeping your work

- **Saved in this browser** (in **Data**) lists what Lattice keeps in this browser and how much room it takes: each scan history (with **Delete**) and each set of names and marks. **Download a backup** saves all of it in one file: every set with its names, scope marks, rules, statuses and notes, every scan history, the runs waiting for review and saved searches. **Restore a backup** shows what the file holds, then replaces what this browser holds with it. Left out of a backup: the launch key, the file last followed, VM login names and panel sizes.
- **Projects on disk** (in **Data**): a project is a folder in Lattice's data folder (`projects/<id>/`). Create one or open one; while it is open, each scan you import or run is kept in its folder exactly as the scanner wrote it (the same file twice is kept once), and the names, scope marks, rules, statuses, notes and scan history of the set named after the project are saved there a moment after they change. Opening a project on another day (or after clearing the browser) puts its names, marks and history back and lists its scans to **Draw** again. A scan drawn live as it runs (BBOT and the built-in scanner) is kept too: when it finishes, Lattice's server copies its output into the project, as the scanner wrote it. A scan that finished before the project was opened is not added. Nothing in the page can delete a project: delete its folder to remove it.

## Searching

![Searching for port:443 in Nodes highlights the matches on the graph](images/nodes.png)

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

---

[← Back to the README](../README.md)
