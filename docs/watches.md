# Watches

[← Back to the README](../README.md)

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

The empty first screen has **Try a sample**: a made-up target (`northwind.example`, with documentation addresses) and five weekly runs, loaded into your browser's history, so you can see new hosts, changed ports, gone hosts, a name left open to [subdomain takeover](bug-bounty.md#subdomain-takeover), a [possible real server](bug-bounty.md#hidden-links) behind a CDN, a [variant](bug-bounty.md#variant-hunting) of a finding, the rings on the graph and the time slider in seconds, without a scanner. The sample brings made-up places for its addresses so it plays on the globe too. It is separate from the monitor and uses the same browser history as any imported scan.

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
| `rhythm` | Optional, `true`: once the watch has learned when the target usually changes (its [rhythm](#ship-rhythm)), also run just after that, when it comes sooner than the next run would. Never sooner than the shortest interval, and not while the watch is failing |
| `via` | `local` watches on Windows: the WSL distro an nmap or BBOT watch runs through. Left out, Lattice uses the first distro that has the tool and remembers it |
| `sshUser`, `startVm` | VM watches: the login name in the VM, and whether Lattice may start the VM when it is off (it never does otherwise) |
| `rate`, `header` | Optional: a program's most requests a second (`5`) and a header it wants on every request (`"X-Bug-Bounty: yourhandle"`), sent as a hand scan's are; see [the program's rate and header](bug-bounty.md#the-programs-rate-and-header) |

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

### Ship rhythm

Targets ship on a schedule: a team deploys on weekdays after its stand-up, or every Thursday afternoon. Each run that found something new, gone or back (a host, a port, a web origin, technology; not a finding, which is the scanner's) means the target changed some time between the run before it and that run. Lattice spreads each such window over the hours of the week it covered, sets that against how long the runs watched each hour, and says when changes land: "Changes land mostly on Tue–Thu, 14:00–18:00 (67% of them, about 3 changes a week)". Open a watch in **Changes** to see it, for folder watches too. A [connected AI tool](ai.md) reads it with `lattice_rhythm`.

A scan right after a deploy finds a new host while it is new, before anyone else has looked; a scan the next day finds it with everyone else. With `"rhythm": true` a scan watch does that by itself: after each run, the next one comes just after the end of the usual block (half an hour after) on one of its days, if that is sooner than the interval would have it. With it off, the watch only says when that would be.

It needs runs at most 36 hours apart (a window longer than that says nothing about the hour), at least a week of them, and four runs that saw a change; until then it says what it is still waiting for. A rhythm is named only when one 4-hour block holds at least 40% of the changes and they are at least 1.5 times likelier there than on average; otherwise it says changes come at any time. Hours are this computer's. It reads the watch's runs and sends nothing anywhere.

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

---

[← Back to the README](../README.md)
