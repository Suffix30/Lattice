# Using the map

[← Back to the README](../README.md)

![The graph of a scan: hosts, their addresses and open ports](images/graph.png)

## The icon bar

The icon bar on the left has six sections.

- **Open or close:** click a section to open its panel. Click it again to close it.
- **On a phone:** the bar sits along the bottom.

| Section     | What it holds                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------------- |
| **Run**     | Get data in (see [Running scans](running-scans.md)). A dot on **Run** pulses while a scan is going.             |
| **Import**  | Get data in (see [Getting data in](getting-data-in.md)).                                                        |
| **Nodes**   | Search, and browse everything on the map grouped by kind.                                                       |
| **Changes** | What a re-scan of the same target changed, and the background watches (see [Changes](changes.md)).              |
| **Data**    | **Projects on disk** and **Saved in this browser**, with backups (see [Keeping your work](#keeping-your-work)). |
| **Layout**  | The title and counts, a legend, the force sliders, **Mouse and keys**, the version and **Diagnostics**.         |

### Nodes

- **Search:** searching also highlights matches on the map.
- **Saved searches:** you can **save a search** as a chip to re-apply later.
- **Search words:** plain words are looked for anywhere. A field looks at one thing (see [Searching](#searching)).
- **Counts by port and software:** lists how many hosts have each open port, service and piece of software, rarest first (or most common first).
- **Why it helps:** the one host with an odd port is often the one to open.
- **Using a count:** click it to search for it.
- **In a world view (globe or map):** you can paste a public IP to **look it up** and drop it on the map.
- **Your own connection:** use **Locate my connection** to place your own public exit (your VPN exit, if one is on).

### Changes

- **What it shows:** what a re-scan of the same target added, dropped or altered, the runs waiting for review, and **Compare the map with** (see [Changes](changes.md)).
- **Below that:** the background watches.
- **Status line:** one line says how many watches there are, whether alerts are on and whether the monitor is running. Click it for the **Alerts** settings.
- **Badge:** the tab is badged with how many runs and watch changes wait for review.

### Layout

- **Title and counts**, and a legend.
- **Force sliders:** **Repel**, **Links**, **Distance**, **Center**, plus **Reset layout**.
- **Mouse and keys:** folded.
- **Version:** Lattice's version.
- **Diagnostics:** a block to paste into a bug report.
  - It has counts only: nodes by kind, links, the view, runs waiting, and BBOT event types Lattice doesn't know yet.
  - It has nothing from your scans.
  - An event type Lattice doesn't know is still drawn, as a host. The import note says how many there were.

## On the map itself

### Moving around and node details

![A host's details beside the graph](images/details.png)

- **Move:** drag a node to move it.
- **Pan and zoom:** drag empty space to pan. Scroll or pinch to zoom.
- **Details:** click a node to open its details in a column on the right.
  - Facts the heading already says are left out.
  - The scanner's own fields (event type, module, how it was found) are folded under **What the scanner recorded**.
- **Naming a host:** **Name** a host there (for example _Pi5_ or _Router_). The name shows everywhere and sticks across scans.
- **Where you are:** the host a scan ran from is marked **you are here** in gold.
- **Holding a node:** double-click a node to hold it in place. Held nodes stay put when you reheat.

### Right-click menus

![Lattice's right-click menu on a host](images/menu.png)

- **On the graph:** **right-click** a node (or press and hold it on a touch screen) for Lattice's own menu. It can:
  - copy its address, `host:port` or URL;
  - open a web page in a new tab;
  - show its details;
  - **Show it and what it links to** (a `near:` search);
  - set its status;
  - mark a host in or out of scope;
  - hold or release it.
- **On empty graph space:** right-click to fit, reheat or freeze the layout.
- **In the menu:** the arrow keys move through it. Esc closes it.
- **On the globe and map:** right-click a host (or press and hold it on the map on a touch screen). It can:
  - copy its address or name;
  - open its web page;
  - show its details;
  - fly to it;
  - mark it in or out of scope;
  - for a CDN address, jump to **Find the real servers**.
- **On empty globe or map space:** right-click to show every host, centre the radius filter there, or turn the radius off.

### Globe and map

- **Dot size:** host dots on the **globe** keep the same size on screen as you zoom.
- **Zoom limit:** the globe stops zooming in at a few hundred kilometres up, where its country outlines run out of detail.
- **For streets:** switch to the **map**. The roads are dimmed so the hosts stand out.

### Sets: names and marks

- **What a set is:** names, scope marks and scope rules belong to a **set**. You choose it at the top of **Nodes** ("Names and marks").
- **How to use sets:** use one set per network or program.
- **Why:** _Home router_ on your own `192.168.1.1` never shows up on a client's `192.168.1.1` or in their report.
- **New set…:** starts an empty one.
- **Switching sets:** swaps every name and mark at once.
- **Clear:** forgets the names and marks in **Default**.
- **Delete set:** removes any other set.
- **Older names:** names stored before sets existed are in **Default**.

### Check exposure

- **What it does:** for a public host, **Check exposure** in its details asks Shodan's free InternetDB (no API key) what it has seen: known CVEs, software and tags.
- **Links:** each CVE links to its NVD page.
- **Colour:** hosts with a known CVE show red on the graph, map, globe and list.
- **Opt-in:** nothing is sent until you click.
- **What is sent:** only that one IP goes to the service.

### Scope rules

- **Where:** in **Nodes**, under the set.
- **How to write them:** paste a program's scope, one rule per line, written like the [scope file](watches.md#scan-watches-lattice-runs-the-scans).

  | Rule            | Meaning                       |
  | --------------- | ----------------------------- |
  | `example.com`   | that name                     |
  | `*.example.com` | the names under it            |
  | an address      | that address                  |
  | `192.0.2.0/24`  | a range                       |
  | `!` in front    | takes any of the above out    |
  | `@rate`         | the program's rate limit      |
  | `@header`       | the program's required header |

- **Three states:** every host is then **in**, **out** or **unlisted**. Unlisted means no rule mentions it: check before you touch it.
- **Which rule decided:** the host's details say.
- **How a host is checked:** by its own address and by the names and addresses linked to it. So excluding an address also takes out the name that points at it.
- **Conflicts:** out wins over in.
- **A bad line:** a line Lattice can't read is shown and ignored.
- **Counts:** the line above the box counts how many hosts are in, out and unlisted.
- **Import a program's scope…:** reads a platform's scope file (HackerOne's CSV or JSON, Bugcrowd-style program lists, plain lists).
- **Scans:** a scan from **Run scan** must stay inside the rules.
- **More:** `@rate` and `@header` are the two extra lines. See [Bug bounty work](bug-bounty.md).

### Marking hosts in or out of scope

- **Where:** in a host's details (or many at once in the table).
- **Hand marks win:** a mark set by hand wins over the scope rules.
- **Dimming:** out-of-scope hosts dim on the graph, map and globe.
- **Scope toggle:** the **Scope** toggle in the toolbar hides them. It is handy for staying inside a bug-bounty program.
- **Where they are kept:** marks and rules are kept in your browser, in the set in use.

### Table

![The table view: hosts worth a look first](images/table.png)

- **What it is:** the fourth view, beside graph, globe and map.
- **What it lists:** every host loaded, sortable and filterable.
- **Tabs:**

  | Tab              | Shows                 |
  | ---------------- | --------------------- |
  | **Worth a look** | hosts to open first   |
  | **Hosts**        | every host            |
  | **Services**     | one row per open port |
  | **Findings**     | findings              |

- **Ticking rows:** mark them in or out of scope, clear their marks, copy their addresses or `host:port` pairs, or take [screenshots](bug-bounty.md#screenshots) of their web pages.
- **Clicking a host:** opens its details beside the table (or, for a host only on the world map, flies to it there).
- **Row limit:** up to 500 rows are drawn at once. Filter to narrow a bigger scan.
- **Scans too big to draw:** the table still lists every host.
  - Lattice keeps the full host list beside the drawing.
  - Changes, the report, **Copy as** and the exports read that list, so nothing found is lost.
  - The table says how many hosts are not drawn on the map.

### CSV, JSON and Copy as Markdown

- **CSV and JSON:** in the Services and Findings tabs. They save the rows shown, filter included, for a spreadsheet or a ticket.
- **Out of scope:** out-of-scope hosts are left out unless you tick **Include out of scope**.
- **Formula cells:** a cell a spreadsheet would run as a formula (one starting with `=`, `+`, `-`, `@` and the like) gets a leading apostrophe, so it is read as text.
- **Copy as Markdown:** on a finding, it puts its host, severity, place, CVEs and detail on the clipboard, ready for a report.
- **Safe text:** text from the scan is escaped so it can't add links, headings or HTML of its own.

### Worth a look

- **What it does:** ranks the hosts to open first, each with its reasons.
- **How:** from local rules only. Nothing is looked up online.
- **The rules look for:**
  - high or critical findings;
  - known CVEs from an exposure check you ran;
  - remote access (RDP, VNC, Telnet, WinRM);
  - databases or file sharing open on a public address;
  - management interfaces (Docker, Kubernetes, Webmin and the like);
  - login or admin pages;
  - web servers on unusual ports;
  - hosts new or with new ports since the last run;
  - a port only one host has open.

### Copy as

- **Where:** top toolbar.
- **What it does:** puts the hosts on the map on the clipboard as a list for the next tool.
- **Formats:**
  - names and addresses;
  - IP addresses only;
  - `host:port` pairs;
  - web URLs;
  - a ready `nmap -sV -Pn -p …` command for those hosts and ports.
- **Out of scope:** hosts marked out of scope are left out unless you tick **Include out of scope**. The line under the choices says how many were left out.
- **Unsafe names:** a name with characters that could run something when pasted into a terminal (`$`, `;`, spaces and the like) is never copied. It is counted too.

### Report

- **Where:** top toolbar.
- **What it is:** a self-contained HTML report of everything loaded: hosts, ports, services, findings, and any CVEs you checked. It is ready to read, print to PDF, or save for a writeup.
- **Menu:** **Open the report** and **Save as a file**. The file download is the same report as a `.html` file.
- **Inert:** the report carries a content security policy that allows no script, frame, form, image or connection. Nothing a scan put in a host name can run when you or a client open it.
- **Private:** it's built on your machine from data already loaded. Nothing is sent.
- **Left out:** addresses you looked up by hand and **Locate my connection**, since a scan didn't find them.
- **Scope toggle on:** out-of-scope hosts and their findings are left out too.
- **Scope toggle off:** they are listed with a Scope column saying _In_, _Out_, or _—_ for a host no rule or mark covers.

### Share

- **Where:** top toolbar.
- **What it does:** saves the map as a file for a teammate, who opens it with **Import**.
- **Always taken out:**
  - hosts out of scope (with their ports, pages and findings);
  - your own connection (the machine the scan ran from, addresses you looked up by hand, **Locate my connection**, and the line saying where the scan ran);
  - a name taken out of scope that a kept address was labelled with.
- **Optional:** names you gave hosts and scope marks and rules go with it if you choose. Statuses and notes go only if you tick them.
- **Before you save:** it shows what goes and what was left out.
- **When opened:** a shared map opens with its names, scope and notes in a set of its own (**Shared · …**), so they never mix with yours.
- **Not a run:** it is not saved or compared as one of your runs.
- **Checked:** the file is read like any scan: checked, cleaned and refused if it isn't one.

### Status and notes

- **Statuses:** in a node's details, mark a host or finding **To do**, **Interesting**, **Tested** or **False positive**.
- **Notes:** write a note (what you tried, what to try next).
- **In Nodes:** the status shows as a dot, with a count per status that searches for it.
- **Where they live:** like names, statuses and notes stay in your browser, in the set in use.
- **Across scans:** a host's follow it from scan to scan by its address.

### Toolbar and keys

- **Toolbar:** above the map, it has **Reheat** (`R`), **Freeze** (`F`), **Fit** (`0`) and zoom.
- **Button labels:** they show their names when the map is wide. Beside an open panel they are icons only (with the name on hover).

| Key         | What it does                                                                                                   |
| ----------- | -------------------------------------------------------------------------------------------------------------- |
| `/`         | search                                                                                                         |
| `R`         | reheat                                                                                                         |
| `F`         | freeze                                                                                                         |
| `0`         | fit                                                                                                            |
| `Esc`       | close details                                                                                                  |
| `T`         | on the selected node: to do                                                                                    |
| `I`         | on the selected node: interesting                                                                              |
| `D`         | on the selected node: tested                                                                                   |
| `X`         | on the selected node: false positive (the same key again clears it)                                            |
| `]` and `[` | step to the next and previous search match, or, with no search, through everything with a status (to do first) |

## Keeping your work

### Saved in this browser

- **Where:** in **Data**.
- **What it lists:** what Lattice keeps in this browser and how much room it takes: each scan history (with **Delete**) and each set of names and marks.
- **Download a backup:** saves all of it in one file. That is every set with its names, scope marks, rules, statuses and notes, every scan history, the runs waiting for review and saved searches.
- **Restore a backup:** shows what the file holds, then replaces what this browser holds with it.
- **Left out of a backup:** the launch key, the file last followed, VM login names and panel sizes.

### Projects on disk

- **Where:** in **Data**.
- **What a project is:** a folder in Lattice's data folder (`projects/<id>/`). Create one or open one.
- **While it is open:** each scan you import or run is kept in its folder exactly as the scanner wrote it (the same file twice is kept once).
- **Also saved there:** the names, scope marks, rules, statuses, notes and scan history of the set named after the project. They are saved a moment after they change.
- **Opening it later:** on another day (or after clearing the browser) it puts its names, marks and history back and lists its scans to **Draw** again.
- **Scans drawn live:** a scan drawn live as it runs (BBOT and the built-in scanner) is kept too. When it finishes, Lattice's server copies its output into the project, as the scanner wrote it.
- **Not added:** a scan that finished before the project was opened.
- **Deleting:** nothing in the page can delete a project. Delete its folder to remove it.

## Searching

![Searching for port:443 in Nodes highlights the matches on the graph](images/nodes.png)

- **Plain words:** match anything in a node's text: its label, name, facts, tags and note.
- **A word with a field:** looks at one thing.
- **Leaving out:** `-` in front leaves out what it matches.
- **All must match:** every word must match.

| Field                                     | Matches                                                                                        |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `port:3389` (or `port:80,443`)            | port nodes with that number, and hosts with it open                                            |
| `service:ssh`, `tech:nginx`               | what runs on a port (nmap's service and product), and the software seen on a host or its pages |
| `kind:host`                               | hosts, ports, web pages, findings, software and so on                                          |
| `sev:high`                                | findings of that severity, and the hosts that have them                                        |
| `status:todo`, `status:fp`, `status:none` | the status you gave it, or none                                                                |
| `scope:in`, `scope:out`, `scope:unlisted` | hosts by scope                                                                                 |
| `name:`, `title:`, `tag:`, `note:`        | a host's names, a web page's title, a tag, your note                                           |
| `near:dns:www.example.com`                | that node (by its id) and everything one link away from it                                     |

- **Spaces:** put words with spaces in quotes: `service:"apache httpd"`.
- **Example:** `port:3389 -status:tested` lists the hosts with RDP open that you haven't tested yet.

### Resizing

- **Dividers:** drag the dividers between the panel, the map and the details to resize them. Double-click a divider to reset it.
- **Remembered:** Lattice remembers your open section and panel widths.

---

[← Back to the README](../README.md)
