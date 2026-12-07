# Watches

[← Back to the README](../README.md)

## Watching a folder: the background monitor

Lattice can watch the folder where your own BBOT runs write their results. It tells you through a webhook when something new shows up, with the browser closed.

- **No scans started:** a folder watch does **not** start scans. You keep running BBOT the way you already do (from cron, a Docker container, a terminal), and Lattice reads what lands in the folder.
- **Want Lattice to run the scans?** Use a [scan watch](#scan-watches-lattice-runs-the-scans) instead. It runs them on a timer.

A watch names a place and a folder laid out the way BBOT writes scans:

```
<folder>/<scan name>/output.json
```

- **The place:** `local` (this computer) or `wsl:<distro>` (inside a WSL distro, read the same way **Follow** reads a file).
- **How often:** every 30 seconds the server lists the folder.
- **What it picks up:** any run that is **new** and whose closing `SCAN` event says `FINISHED`.
- **What it ignores:** a run that is still being written, was aborted or failed is never used.

### Setting it up

Watches are **not editable in the web app**. No part of the page can add or change one, so a page (or a program that can reach it) can't point Lattice at a folder to read or a target to scan.

- **Where they come from:** an environment variable, or a file you edit by hand: `config.json` in Lattice's data folder (`~/.lattice`, or the folder named by `LATTICE_HOME`).
- **The webhook address:** this can also be set from the page. See [The webhook](#the-webhook).

```json
{
  "watches": [
    {
      "name": "example.com",
      "source": { "kind": "files", "location": "local", "folder": "~/.bbot/scans" }
    },
    {
      "name": "lab",
      "source": { "kind": "files", "location": "wsl:lab-distro", "folder": "~/.bbot/scans" }
    }
  ],
  "webhook": {
    "url": "https://ntfy.sh/your-private-topic",
    "kind": "ntfy",
    "names": false,
    "digest": false
  }
}
```

- **The `source`:** `files` for a folder watch, `scan` for a [scan watch](#scan-watches-lattice-runs-the-scans).
- **Older folder watches:** one written the older way, with `location` and `folder` at the top and no `source`, still works.
- **Checking:** the whole list is checked on every read. A watch that doesn't pass is left out and named at the top of the watches list, and never runs.
- **Edits:** the file is read on every tick, so edits apply within 30 seconds.
- **Backup:** Lattice keeps `config.json.bak` beside it. If the file ever can't be read, the backup is used and the file is left alone.
- **Monitor start:** the monitor starts with the built server (`npm start`). In `npm run dev` it starts with the first page you open.

The same settings can be given as environment variables, which win over the file:

| Variable                   | What it sets                                                      |
| -------------------------- | ----------------------------------------------------------------- |
| `LATTICE_WATCHES`          | The `watches` list as JSON                                        |
| `LATTICE_WEBHOOK_URL`      | The webhook address                                               |
| `LATTICE_WEBHOOK_KIND`     | `discord`, `ntfy` or `json`; guessed from the address if left out |
| `LATTICE_WEBHOOK_NAMES=1`  | Names in webhook messages                                         |
| `LATTICE_WEBHOOK_DIGEST=1` | The daily digest                                                  |
| `LATTICE_MONITOR=off`      | Stops the monitor altogether                                      |

### What it tells you

Each watch keeps an **inventory** built straight from the scan's events.

- **Not the drawn map:** so the 6,000-node limit doesn't apply, and a 60,000-event scan is compared in full.

It holds one record per:

- **host** (a name, or an address);
- **open port**;
- **finding:** BBOT `FINDING` and `VULNERABILITY` events (nuclei results arrive as these), and nmap script results (and expired certificates) that report a problem.
  - A script that says `NOT VULNERABLE`, or that errored, is not a finding.
  - The same finding is the same finding when its severity or wording changes later.
- **web origin:** a BBOT `URL` event folded to `scheme://host[:port]`, and an open port 80 or 443 (as `http://` or `https://`);
- **technology:** BBOT `TECHNOLOGY` events, one per host and product.

Each record keeps:

- when it was first seen;
- when it was last seen;
- how many runs in a row it has been missing;
- when it was declared gone and when it came back;
- whether it is in scope (BBOT's `scope_distance` 0).

Alerts follow three rules, the same for every kind of record:

- **New:** a key never seen before (or a neighbour outside the scope that has now joined it).
- **Back:** a key that had been declared gone and has returned.
- **Gone:** a key missing from two complete runs in a row.

Some things raise no alert, or always do:

- **Drops out for one run:** a name, finding or web origin that drops out of one run and returns in the next raises **nothing**. BBOT's passive sources vary from run to run, and re-alerting known names is the fastest way to get a monitor muted.
- **Watches on domains:** alerts are about in-scope **names**. The addresses they resolve to are a detail of the name.
- **Always an alert:** a new open port, and so are findings, web origins and technology.
- **Only in scope:** only in-scope records raise alerts.

**After an upgrade.** An inventory kept by an earlier version has hosts and ports but no findings, web origins or technology.

- **First run after the upgrade:** it records those quietly, so nothing already there is announced as new.
- **From the run after that:** new ones alert.

**Ranked by importance.** Alerts are listed most important first:

1. a new finding (high and critical before the rest);
2. a new web origin or host;
3. a new port;
4. new technology;
5. a name or port that came **back**;
6. anything **gone**.

A run keeps its changes in that order. The webhook and the digest use the same order.

**Starting history.**

- **Scans already in the folder:** when a watch begins, they are history, not news. They are read in order and raise nothing.
- **Baseline:** the first run a watch sees with no history becomes its **baseline** (one message saying so).
- **Give it something to compare with:** open **Changes**, expand the watch and pick **Use as starting point** with the path to an existing `output.json`.

### The webhook

One message per run, and none when nothing changed. It can be Discord, ntfy or generic JSON.

- **Counts only, by default:** for example "1 new finding (1 high) · 2 new hosts · 1 new port".
- **Names:** turn them on (the checkbox, `"names": true`, or `LATTICE_WEBHOOK_NAMES=1`) to add the names of the new things, most important first, up to 20.
- **Text from a scan is made safe:**
  - It is stripped of control and direction-changing characters.
  - It is shown as code in Discord so it can't become a link.
  - Discord messages are sent with `allowed_mentions: {"parse": []}` so nothing in a scan can ping anyone.
- **Delivery:** a message that can't be delivered is kept and retried every 30 seconds, up to 8 times.
- **Redirects:** a webhook that redirects is not followed.

**Daily digest.** Off by default. With it on (the checkbox, `"digest": true` or `LATTICE_WEBHOOK_DIGEST=1`):

- **What it sends:** runs are held back and sent as **one message a day** for every watch, a line per watch, instead of one message per run: "example.com: 1 new finding (1 high) · 2 new hosts (3 runs)".
- **When:** the first one goes a day after the oldest held run, then a day after each one sent. `LATTICE_DIGEST_MINUTES` changes the day, to try it out.
- **Nothing is dropped** until the message has been accepted.
- **Turning it off** sends what is held at once.
- **Watch notices:** a notice about a watch itself (such as repeated failures) is never held for the digest.

**Setting it from the app.** In **Changes**, click the line under the watches (it says whether alerts are on). Under **Alerts** you can:

- set the address;
- choose its kind;
- turn names and the digest on or off;
- **Send a test**;
- **Clear** what you set.

The address is a secret (a Discord webhook URL is the key to the channel), so:

- **Where it is stored:** by the server in its own file, `webhook.json` in the data folder, and in no other file, log or history.
  - It is written readable by its owner only (mode 0600 where the OS has modes).
  - On Windows the folder inherits your profile's rights.
- **What the page gets back:** the address only ever **masked** (the scheme and host, then dots, for example `https://discord.com/••••••••6789`; nothing of a short path). The field is empty after you save.
- **What is in charge:** the page says. Each setting is taken from the first of these:
  1. an environment variable (`LATTICE_WEBHOOK_URL` and the others above);
  2. what was set in the app;
  3. `config.json`.
- **If an environment variable is set:** **Alerts** says which, and that it wins over what you save there. What you saved is kept for the settings the environment leaves alone.
- **Clear:** removes only what the app stored.
- **Who can change it:** like every function the page calls, these go through the launch key and the cross-site check, so a program without the key can't change where alerts go.
- **Checked before saving:** the address must be `http` or `https`, with no spaces.

**Never read as a scan.** Lattice's own data folder is never read as a scan.

- **Who refuses it:** **Follow**, folder watches and the starting-point picker all refuse anything inside it.
- **How it is checked:** after resolving links and `..`, and, for a WSL distro, through the `/mnt/c/...` path the distro sees it under.
- **Why:** it holds the webhook address, the launch key and every watch's history.

To try it without a chat service, point it at a local listener and drop a finished `output.json` into the folder.

### In the app

**The Changes panel.** It lists each watch with a heartbeat line, such as "Last complete run 03:12, 412 hosts, no changes", so silence never looks like breakage. A folder that can't be read is said plainly.

- **To review:** each watch shows how many changes are **to review**, and so does the **Changes** icon in the side bar.
- **Expand a watch:** you see what is waiting for you, most important first (see ranking above).
  - Each has a button to **mark it reviewed**, and there is **Mark all reviewed**.
  - Reviewed ones move to a list you can open and put back as unread.
- **What reviewing does:** it changes nothing on the map or in the history. It keeps what happened at 02:00 on screen until you have looked at it.
- **What survives a restart:** the counts, and what is reviewed.
- **Runs:** below that are the watch's runs, newest first. Clicking a run draws it on the map, lists what it changed in the Changes panel and opens the time slider.
- **What is kept:** only the 2,000 newest unread changes and the 300 newest reviewed ones, for each watch.

**Try a sample.** The empty first screen has **Try a sample**: a made-up target (`northwind.example`, with documentation addresses) and five weekly runs, loaded into your browser's history.

- **What you can see in seconds, without a scanner:**
  - new hosts, changed ports and gone hosts;
  - a name left open to [subdomain takeover](bug-bounty.md#subdomain-takeover);
  - a [possible real server](bug-bounty.md#hidden-links) behind a CDN;
  - a [variant](bug-bounty.md#variant-hunting) of a finding;
  - the rings on the graph and the time slider.
- **The globe:** the sample brings made-up places for its addresses, so it plays on the globe too.
- **Separate from the monitor:** it uses the same browser history as any imported scan.

## Scan watches: Lattice runs the scans

A scan watch has Lattice start a scan on a timer, with no page and no terminal open. It compares each complete run with everything before it, exactly like a folder watch:

- the same inventory;
- the same alert rules;
- the same webhook messages;
- the same history in **Changes**;
- the same time slider.

It goes in the same `watches` list in `config.json`:

```json
{
  "watches": [
    {
      "name": "lab gateway",
      "source": {
        "kind": "scan",
        "location": "local",
        "engine": "nmap",
        "targets": ["127.0.0.1"],
        "every": "30m"
      }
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

### The fields

| Field                | What it is                                                                                                                                                                                                                                                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `location`           | Where the scan runs: `local` (this computer), `wsl:<distro>`, or `vbox:<VM id>` as the Run panel shows them                                                                                                                                                                                                                        |
| `engine`             | `builtin`, `nmap` or `bbot`                                                                                                                                                                                                                                                                                                        |
| `targets`            | One or more addresses, ranges or names (up to 32; the built-in scanner takes one). The same limits as Run scan: ranges up to /24 for the built-in scanner, /16 for nmap                                                                                                                                                            |
| `profile`            | nmap: `quick`, `services` or `certs`. BBOT: `subdomain-enum`, `web-basic` or `both`                                                                                                                                                                                                                                                |
| `every`              | How often: `"30m"`, `"6h"`, `"1d"`. At least 5 minutes (60 for BBOT), at most a month                                                                                                                                                                                                                                              |
| `timeLimit`          | Optional. The run is stopped after this long. Default 20 minutes (built-in), 30 (nmap), 2 hours (BBOT); at most 24 hours                                                                                                                                                                                                           |
| `blacklist`          | BBOT only: names BBOT must leave alone                                                                                                                                                                                                                                                                                             |
| `interface`          | Optional: a network interface (such as `tun0`) that must be up at the location when the run starts. nmap sends from it (`-e`). See [The `interface` field](#the-interface-field) below                                                                                                                                             |
| `exclude`            | nmap only: addresses and ranges (not names) nmap leaves out of the scan (`--exclude`)                                                                                                                                                                                                                                              |
| `quietHours`         | Optional, like `"22:00-07:00"` (this computer's time; it may run past midnight). No scan of this watch starts inside the window: one that falls due waits until it ends. A scan already running is left to finish                                                                                                                  |
| `rhythm`             | Optional, `true`: once the watch has learned when the target usually changes (its [rhythm](#ship-rhythm)), also run just after that, when it comes sooner than the next run would. Never sooner than the shortest interval, and not while the watch is failing                                                                     |
| `screenshots`        | Optional: which web pages a run found get a [screenshot](bug-bounty.md#screenshots) after it, as a list: `"*"` (all), `"*.example.com"` (names under it), `"admin.*"` (names starting with it) or a whole name. Without it, none. A page is kept again only when it looks different, and the webhook names those. At most 25 a run |
| `via`                | `local` watches on Windows: the WSL distro an nmap or BBOT watch runs through. Left out, Lattice uses the first distro that has the tool and remembers it                                                                                                                                                                          |
| `sshUser`, `startVm` | VM watches: the login name in the VM, and whether Lattice may start the VM when it is off (it never does otherwise)                                                                                                                                                                                                                |
| `rate`, `header`     | Optional: a program's most requests a second (`5`) and a header it wants on every request (`"X-Bug-Bounty: yourhandle"`), sent as a hand scan's are; see [the program's rate and header](bug-bounty.md#the-programs-rate-and-header)                                                                                               |

#### The `interface` field

- **If it is down at the start:** the run doesn't start. It is skipped, with one message. The watch tries again at its next time, with no backing off.
- **While the scan runs:** Lattice also looks at it every 15 seconds. It stops the scan if the interface has been gone for two looks in a row.
- **Why:** a scan meant for a VPN never carries on over the ordinary connection.
- **How it is recorded:** the run is recorded as interrupted, with the reason.

### When runs happen

- **Timing:** the next run is timed from the end of the last one, plus a little random jitter (up to a tenth of the interval, at most 10 minutes).
- **After sleep:** after the computer sleeps, a watch runs once when it wakes, not once for every run it missed.
- **One at a time:** each location runs one scan at a time. A watch whose location is busy waits its turn.
- **Stopped distros:** a stopped WSL distro is started for a watch. On Windows, the distro a **This PC** nmap or BBOT watch runs through is started too.

### How a run ends

Each run is recorded as one of:

- **complete**, or **complete, nothing found:** the scanner said it finished (nmap's closing `exit="success"`, BBOT's `FINISHED`). Only these are compared and can declare anything gone.
- **timed out:** it hit its time limit.
- **interrupted:** Lattice stopped while it was running. It runs again as soon as it can.
- **stopped for a scan started by hand:** you started a scan on that location from **Run scan**, which always comes first. The watch run stops and runs again once the location is free.
- **failed:** the scanner failed, or its output didn't say it finished.
  - Three failures in a row double the interval (up to a day) and send one webhook message.
  - The first run that succeeds goes back to the normal interval.
- **skipped:** a name in `targets` now resolves to an address it didn't resolve to when the watch was accepted (its first run), so Lattice didn't scan it.
  - You get one message.
  - If the change is expected, delete `resolved` from the watch's file in `scanstate/` in the data folder to accept it.

### In the app (scan watches)

**Changes** lists scan watches above the folder watches. Each shows:

- its state (scanning, waiting for its location, or when it runs next);
- how its last run ended, and why;
- where and how often it runs.

More details:

- **Runs:** expand one for its complete runs. Clicking one draws it.
- **Run log:** **Show the run log** lists every scan the watch has ended, newest first (when, how it ended, how long, what it found, and the reason when it didn't complete).
- **How long the log lasts:** it keeps about the last few days. The file is moved aside once it passes half a megabyte.
- **The Run panel:** while a watch is scanning a location, the Run panel says so when you pick that location. It never draws, saves or restores the watch's run as your own.

### Public targets need a scope file

- **Private or local addresses:** a watch on one (`127.0.0.1`, `192.168.x`, `10.x` and the like) runs as it is.
- **Anything public:** a watch runs only if every target is wholly inside a scope file you name when you start Lattice: `LATTICE_SCOPE=/path/to/scope.txt`.
- **The page can't set or change it.**

One rule per line:

```
# The program's scope
example.com
*.example.com
198.51.100.0/24
192.0.2.7
!dev.example.com
```

What the rules mean:

| Rule                       | What it covers                                |
| -------------------------- | --------------------------------------------- |
| `example.com`              | That name only                                |
| `*.example.com`            | The names under it (not `example.com` itself) |
| an address or a CIDR range | Those addresses                               |
| a line starting with `!`   | Takes a name, address or range out            |

Other rules:

- **Ranges:** a range target must lie wholly inside one rule, with no exclusion overlapping it.
- **BBOT on a domain:** it needs both the name and `*.name`, since BBOT finds names under it. Exclusions under it are passed to BBOT as its blacklist.
- **Read again:** the file is read again before every run, so a target taken out of scope stops at its next run.
- **Refused at load:** a watch refused at load is named at the top of the watches list with the rule that refused it.
- **Unreadable file:** if the file can't be read, no public target runs.

### When Lattice stops

- **Ctrl+C or a stop request:** Lattice stops its running scans and records watch runs as interrupted before it exits.
- **If Lattice is killed:** each scan also carries its time limit at the location itself (`timeout`), so it can't run on for long.
- **Cleaning up:** before a scan starts, Lattice writes down where it runs, and the scanner's process id once known. The next time Lattice starts, before anything else, it stops any scanner left behind, found by a random tag it gave that run.

### Ship rhythm

Targets ship on a schedule: a team deploys on weekdays after its stand-up, or every Thursday afternoon.

**How it works.** Each run that found something new, gone or back means the target changed some time between the run before it and that run.

- **What counts:** a host, a port, a web origin, technology. A finding does not count, which is the scanner's.
- **What Lattice does:** it spreads each such window over the hours of the week it covered, and sets that against how long the runs watched each hour.
- **What it says:** when changes land: "Changes land mostly on Tue–Thu, 14:00–18:00 (67% of them, about 3 changes a week)".
- **Where to see it:** open a watch in **Changes**, for folder watches too.

![A watch's rhythm under Changes: changes land mostly on Tue–Thu afternoons](images/rhythm.png)

- **From an AI tool:** a [connected AI tool](ai.md) reads it with `lattice_rhythm`.

**Why it matters.** A scan right after a deploy finds a new host while it is new, before anyone else has looked. A scan the next day finds it with everyone else.

- **With `"rhythm": true`:** a scan watch does that by itself. After each run, the next one comes just after the end of the usual block (half an hour after) on one of its days, if that is sooner than the interval would have it.
- **With it off:** the watch only says when that would be.

**What it needs.**

- runs at most 36 hours apart (a window longer than that says nothing about the hour);
- at least a week of them;
- four runs that saw a change.

Until then it says what it is still waiting for.

**When a rhythm is named.**

- **The test:** one 4-hour block holds at least 40% of the changes, and they are at least 1.5 times likelier there than on average.
- **Otherwise:** it says changes come at any time.
- **Hours:** they are this computer's.
- **Privacy:** it reads the watch's runs and sends nothing anywhere.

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

   Then run these:
   - `systemctl --user daemon-reload`
   - `systemctl --user enable --now lattice`
   - `loginctl enable-linger "$USER"`, so it keeps running after you log out and starts at boot.

   `journalctl --user -u lattice` has its output, including the address to open.

4. From your own computer, open the tunnel and then the address Lattice printed, with the launch key after `#k=` (it is also in `~/.lattice/launch.key` on the server):

   ```
   ssh -N -L 8137:127.0.0.1:8137 you@your-server
   ```

   Then browse to `http://localhost:8137/#k=<the key>`. Open it as `localhost` (or `127.0.0.1`), as above: Lattice refuses requests addressed to any other name, so a reverse proxy or a public address won't work.

Alerts reach you through the [webhook](#the-webhook), so nothing needs the page open.

On a computer you switch on and off, the equivalent is:

- **Windows:** a Task Scheduler task.
- **macOS:** a launchd agent.
- **Either way:** it runs `npm start` in the clone at log-in. There is no installer, on purpose.

### The data folder

`~/.lattice` (or `LATTICE_HOME`) holds:

| Path                           | What it is                                                                                                                                                                              |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.json`                  | The watches and webhook settings                                                                                                                                                        |
| `lattice.log`                  | What Lattice printed when an AI tool started it in the background                                                                                                                       |
| `launch.key`                   | The launch key                                                                                                                                                                          |
| `webhook.json`                 | The address set from the app, owner-only                                                                                                                                                |
| `digest.json`                  | When the last digest went out                                                                                                                                                           |
| `projects/<id>/`               | One folder per project: `project.json` with its name, `state.json` with its names, marks, notes and history, and `runs/` with each scan as the scanner wrote it, listed in `runs.jsonl` |
| `inventory/<id>.json`          | One per watch: the inventory, which runs were used, the changes waiting for review, and messages waiting to be sent                                                                     |
| `runs/<id>.jsonl`              | Each run's changes, append-only                                                                                                                                                         |
| `shots/`                       | Kept [screenshots](bug-bounty.md#screenshots): `index.json` and a folder of pictures per page                                                                                           |
| `log.jsonl` and `runlog.jsonl` | Every scan Lattice started, by hand or by a watch: when, who, the command, how it ended                                                                                                 |

Scan watches also keep:

| Path                  | What it is                                                            |
| --------------------- | --------------------------------------------------------------------- |
| `scanstate/<id>.json` | When the watch runs next, how its last run ended, the run in progress |
| `attempts/<id>.jsonl` | Every run started and how it ended; the run log                       |
| `output/<id>/`        | The newest 30 runs' raw output                                        |

How files are written:

- Files are written one at a time to a temporary file that is flushed and then renamed over the real one.
- Renames are retried, because Windows refuses a rename while another program has the file open.
- A file that can't be read is never overwritten.
- A half-written last line of a log is ignored.
- File names are built only from ids Lattice made, never from text in a scan.

Keeping it safe:

- **Privacy:** it holds host names and open ports from your scans, so keep it as private as the scans themselves.
- **Start a watch over:** delete the watch's `inventory` file.
- **The launch key:** keep `launch.key` as private as a password.

### Limits

- Put one target's scans in one watch folder: Lattice compares every run with everything before it, so scans of different targets in one folder would show each other as gone.
- A folder watch reads BBOT output only. A scan watch can run nmap, BBOT or the built-in scanner.
- A watch on a WSL distro starts the distro when it reads it or scans from it.
- Don't run two copies of Lattice on the same data folder.
- The browser's own history (`lattice.snapshots.v2`), the Run panel's **Monitor** and hand-run scans work exactly as before; watches are an addition to them.

---

[← Back to the README](../README.md)
