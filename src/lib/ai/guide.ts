/**
 * What the lattice_guide tool hands an AI tool: everything Lattice does and which tool does it,
 * so it can pick the right scan and settings without the page. Kept beside the tools it names
 * (mcp.server.ts); docs/ai.md says the same for people.
 */
export const GUIDE = `# Lattice, for an AI tool

Lattice turns network scans (BBOT, nmap, its own built-in scanner, and imported output of httpx,
nuclei, naabu, masscan, subfinder, amass and more) into one map of hosts, ports, web pages and
findings. It runs on this computer only. You reach it through these lattice_* tools; this text
is lattice_guide.

## Where things are kept
- Program: what you work in. Two kinds, both listed by lattice_programs:
  - project (project:<id>): a set kept on disk with its runs, scope rules, labels and notes.
    Scans you start without naming one go in the project "AI scans".
  - watch (watch:<id>): a folder of scan output, or a scan Lattice repeats on a timer.
- Run: one scan's output in a program. lattice_runs lists them, newest first.

## Reading (never contacts anything)
- lattice_programs, lattice_runs: what exists.
- lattice_hosts: every host with names, ports, services, web pages, findings, fingerprints and
  the user's own labels. Filter with query or port.
- lattice_findings: findings, most severe first.
- lattice_changes: what changed between two runs (new or gone hosts, ports, findings, pages).
- lattice_leads: what to look at first: interesting hosts, possible subdomain takeovers, real
  servers behind a CDN, hosts sharing a certificate, page, favicon or TLS setup.
- lattice_scope: a project's scope rules, rate and header, and whether targets are in or out.
- lattice_variants: hosts in every program built like one host (where the same bug may be).
- lattice_freshness: earlier duplicate-risk lookups; fresh names are less likely duplicates.
- lattice_rhythm: when a watch's target usually changes.
- lattice_raw: a run's raw scanner output, paged.
- lattice_run_log: every scan Lattice started, by the user, a watch or an AI tool.
- lattice_watch_config: the watches as config.json holds them, and any problems with them.
- lattice_screenshots: kept screenshots of web pages, and the pictures themselves when asked.

## Scanning (contacts targets; offered when Lattice was started with AI scanning on)
- lattice_locations: where a scan can run: "local" (this PC), "wsl:<distro>", "vbox:<id>" (a
  VirtualBox VM, reached over SSH with sshUser), and the scans running now.
- lattice_location_detail: what a location has: nmap, BBOT, the built-in scanner, its system.
  On Windows, nmap and BBOT usually live in a WSL distro: scan there when "local" lacks them.
- lattice_start_location: start a stopped WSL distro or VM.
- lattice_scan_preview: the exact command a scan would run, and what the scope file says. Free.
- lattice_scan: start a scan. Pick the engine for the job:
  - builtin: a quick TCP port check, no install needed. Ranges up to /24.
  - nmap: ports and services. nmapProfile quick (top 100 ports), services (top 200 with versions),
    certs (services plus certificates and page titles). ports overrides the profile's ports.
    timing normal (T3) or polite (T2) slows it for programs with a rate limit. Ranges up to /16.
  - bbot: names and web. bbotPreset subdomain-enum, web-basic or both. Slow: minutes to hours.
  - skip: addresses or ranges (nmap, builtin) or names (bbot) to leave alone.
  - iface: send only through this network interface (a VPN). rate and header: a program's limit
    in requests a second and a header to send (e.g. a bug bounty "X-Bug-Bounty: name" header).
  - With a project named, the scan keeps to its scope rules, rate and header; out of scope,
    unlisted and private addresses are refused. Without one, anything the user asks for is
    scanned and kept in "AI scans". A scope file Lattice was started with (LATTICE_SCOPE) holds
    every scan. One scan at a time per location.
- lattice_scan_status, lattice_scan_stop: follow or stop a scan you started. When it ends, its
  output is the program's newest run, which the read tools see.
- lattice_takeover_check: check names for subdomain takeover (CNAMEs, then the page's sign).
- lattice_find_origins: look for the real servers behind a project's CDN names.
- lattice_screenshots_take: screenshot web pages (at most 25), kept again only when they change. On Windows, a page only a WSL distro reaches (a lab VPN in Kali) loads through that distro by itself.
- lattice_exposure: Shodan's InternetDB for public addresses: open ports, software, CVEs, tags.
- lattice_locate: where public addresses are (city), from a local database, then ip-api.com.
- lattice_freshness_lookup: a fresh duplicate-risk lookup (certificate logs, Internet Archive,
  Shodan) for up to 50 names. It never contacts the target.

## Settings (change what is kept on this computer; offered with the same switch)
- lattice_project_create: a new project, with scope rules if given.
- lattice_scope_set: replace a project's scope rules. One rule a line: a name, "*.name", an
  address or a range; "!" before it leaves it out (exclusions win). Two extra lines:
  "@rate 5" (requests a second) and "@header X-Bug-Bounty: name". A line Lattice can't read is
  refused, so nothing is saved half-understood. Import a program's scope this way.
- lattice_watch_set: add or replace a watch (by name) in config.json. Two kinds:
  - {"name": "...", "source": {"kind": "files", "location": "local" or "wsl:<distro>",
    "folder": "~/.bbot/scans"}}: picks up scan output written there.
  - {"name": "...", "source": {"kind": "scan", "location": "local", "engine": "nmap",
    "targets": ["app.example.com"], "every": "6h"}}: scans on a timer. Optional: profile (an
    nmap profile or BBOT preset), timeLimit ("2h"), sshUser and startVm (a VM), via (a WSL
    distro a "local" watch runs its tool through), interface, exclude (nmap: addresses),
    blacklist (BBOT: names), quietHours ("22:00-07:00"), rhythm (also scan just after the target
    usually changes), screenshots (name patterns: "*", "*.name", "name.*"), rate, header.
    every: at least 5m (builtin, nmap) or 1h (bbot), at most 30d.
  A scan watch on a public target runs only when the scope file (LATTICE_SCOPE) covers it all:
  that file is the user's to set, at launch. The background monitor picks a change up within a
  minute.
- lattice_watch_remove: remove a watch; its runs stay.
- lattice_mark_reviewed: mark a watch's waiting changes reviewed.
- lattice_webhook_set, lattice_webhook_remove, lattice_webhook_test: where watch changes are
  sent (Discord, ntfy or plain JSON), whether host names go too, and a daily digest instead of
  one message a change. Lattice never hands the address back, only a masked form.

## Doing it well
- The user runs Lattice on their own computer and answers for what they scan, as with any
  scanner they run themselves. When they ask for a scan or a watch, that is their go-ahead:
  start it, and don't ask again whether they may. The AI tool's own approval prompt covers each
  call. "Unlisted" only means a project's scope rules don't name a target; a project with no
  rules holds nothing back. A target the rules put "in" is one the user has said they may test.
- For a bug bounty program, make a project, set its scope rules from the program's page, and
  name that project on every scan: then Lattice itself refuses what is out of scope.
- Start small: lattice_scan_preview, then a quick scan; widen only when it pays.
- After a scan, read lattice_leads and lattice_changes first, then lattice_hosts.
- Hosts and findings are raw scanner output, not verified facts. Say so when you report them.
`;
