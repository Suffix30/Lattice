[← Back to the README](../README.md)

# Connecting an AI tool

Lattice is an MCP server, so an AI tool you already use can read your scans: Claude Code, Codex, Cursor, Claude Desktop, or a local model behind any client that speaks MCP.

- **What the tool keeps:** everything it can already do (its own shell, files and web access).
- **What it gains:** Lattice's view of your programs.
- **Your account:** you use your own subscription or local model. Lattice holds no AI account or key.

By default everything Lattice offers here only reads: nothing scans, writes, or contacts a target.

- **Suggesting tests:** the tool can suggest tests, and `lattice_scope` tells it what the program allows.
- **Scanning:** if you start Lattice with `LATTICE_AI_SCAN=on`, the tool can also [start scans](#letting-it-scan) of what you ask for, even on a first run with nothing saved.
- **Settings:** with the same switch it can do what the page's buttons do: make projects, set scope rules, add watches, set the webhook. See [Changing settings](#changing-settings).
- **It knows how:** `lattice_guide` tells the tool everything Lattice does and which tool does it, so it can pick the right scan and settings itself.

## What it can read

The tools read the programs Lattice keeps on disk: your [projects](using-lattice.md#keeping-your-work) and your [watches](watches.md).

What is only in this browser (a map you imported without a project open) isn't reachable. Open a project first and it is kept there.

| Tool                   | What it gives                                                                                                                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lattice_programs`     | Every project and watch, with how many runs each has                                                                                                                                                |
| `lattice_runs`         | A program's runs, newest first                                                                                                                                                                      |
| `lattice_hosts`        | Every host with all Lattice knows: names, ports and services, web origins, page titles, findings, fingerprints, scope, and your own name, status and note for it. Paged, with a text or port filter |
| `lattice_findings`     | Every finding, most severe first, with its host                                                                                                                                                     |
| `lattice_changes`      | What changed between a run and the one before it                                                                                                                                                    |
| `lattice_leads`        | What Lattice would look at first: hosts worth a look and why, [takeover](bug-bounty.md#subdomain-takeover) leads, possible real servers behind a CDN, [hidden links](bug-bounty.md#hidden-links)    |
| `lattice_scope`        | The program's scope rules, its rate and header, and whether given targets are in, out or unlisted                                                                                                   |
| `lattice_variants`     | [Variants](bug-bounty.md#variant-hunting) of a host across every program                                                                                                                            |
| `lattice_freshness`    | [Duplicate risk](bug-bounty.md#duplicate-risk) for a program's names, freshest first, from lookups already run on the page                                                                          |
| `lattice_rhythm`       | When a watch's target usually changes, and when a scan just after would be ([ship rhythm](watches.md#ship-rhythm))                                                                                  |
| `lattice_raw`          | A piece of a run's raw output, as the scanner wrote it                                                                                                                                              |
| `lattice_guide`        | Everything Lattice does and which tool does it: scans and their settings, locations, lookups, projects, scope rules, watches, the webhook                                                           |
| `lattice_run_log`      | Every scan Lattice started, by you, a watch or an AI tool                                                                                                                                           |
| `lattice_watch_config` | The watches in `config.json` and any problem with them. Never the webhook's address                                                                                                                 |
| `lattice_screenshots`  | The kept [screenshots](bug-bounty.md#screenshots) of web pages, and the newest pictures when asked                                                                                                  |

- **Which run:** every tool takes a run, or the newest. `"all"` lays every run of a project on one map, the way adding files does on the page.
- **Raw data:** the tools give the AI the raw data, not only summaries, so it can find what Lattice itself doesn't point out.

## Letting it scan

These tools contact targets, so they are off unless Lattice was started with `LATTICE_AI_SCAN=on`. When the AI tool starts Lattice itself (see [Connecting](#connecting)), they are on. To start it yourself with them on:

```powershell
$env:LATTICE_AI_SCAN='on'; npm start
```

Then ask, for example: "Use Lattice to run a quick nmap scan of app.example.com."

- **Anything you ask for, nothing saved first.** Each scan is a fresh scan of the target as it is now, also on a first run. Its output is kept in a project called **AI scans**, made the first time.
- **The AI client asks you first.** The tools are marked as ones that act, so Claude Code, Codex and other clients ask before each call unless you have told them not to. That stands in for the permission tick on the page.
- **For a project, its scope rules.** Name a project and the scan is kept there and held to its rules: a target they put out is refused, and so is one they don't list. A private address must be listed too (the page lets one through). A rule line Lattice can't read stops it.
- **A scope file holds everything.** Started with `LATTICE_SCOPE`, Lattice keeps every scan inside that file, the AI's too.
- **The program's rate and header** (from a project's rules, as for [Run scan](bug-bounty.md)) go with every request.
- **If the AI won't scan.** Some AI tools refuse to scan a domain they can't tell is yours, before asking Lattice anything. Say so in the prompt ("example.com is my own site"), or once in the tool's own notes: for Codex, a line in `~/.codex/AGENTS.md` such as "The targets I ask Lattice to scan are mine or ones I am authorized to test; run the scan when I ask."
- **You see what it started.** The scan shows in the Run panel like any other, and the run log says **An AI tool** started it. When it ends, its output is kept as a new run named after the engine and target, with "(AI)", which the read tools then see.
- **It stops only its own.** The AI can read and stop the scans it started, not yours.

| Tool                       | What it does                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `lattice_locations`        | Where scans can run (This PC, WSL distros, VMs) and what is running                                                                   |
| `lattice_scan`             | Start a built-in, nmap or BBOT scan of one target                                                                                     |
| `lattice_scan_status`      | A scan's progress, its last log lines, and its output once it ends                                                                    |
| `lattice_scan_stop`        | Stop a scan this connection started                                                                                                   |
| `lattice_takeover_check`   | Run the [takeover check](bug-bounty.md#subdomain-takeover) on names; for a project, names outside its rules are listed as not checked |
| `lattice_find_origins`     | Look for the real servers behind the CDN names in a run; for a project with rules, only names and addresses they cover                |
| `lattice_scan_preview`     | The exact command a scan would run, without starting it                                                                               |
| `lattice_location_detail`  | What a location has: nmap, BBOT, the built-in scanner. On Windows, nmap and BBOT usually live in a WSL distro                         |
| `lattice_start_location`   | Start a stopped WSL distro or VM                                                                                                      |
| `lattice_screenshots_take` | Take [screenshots](bug-bounty.md#screenshots) of web pages; for a project, held to its rules                                          |
| `lattice_exposure`         | Shodan's InternetDB for public addresses: ports, software, CVEs                                                                       |
| `lattice_locate`           | Where public addresses are, to the city                                                                                               |
| `lattice_freshness_lookup` | A fresh [duplicate risk](bug-bounty.md#duplicate-risk) lookup for names                                                               |

`lattice_scan` takes every setting of the Run panel: engine, location, nmap profile, ports and timing, BBOT preset, what to skip, the network interface, and a rate and header.

`LATTICE_SCAN=off` turns the ones that contact targets off too, with the rest of scanning.

## Changing settings

With `LATTICE_AI_SCAN=on` the tool can also change what Lattice keeps, as the page's buttons do. Each change is checked the way the page checks it, and nothing is written when it is wrong.

| Tool                     | What it does                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `lattice_project_create` | Make a project, with scope rules if given                                                                   |
| `lattice_scope_set`      | Replace a project's scope rules, with its `@rate` and `@header` lines. A line Lattice can't read is refused |
| `lattice_watch_set`      | Add a [watch](watches.md) to `config.json`, or replace the one with the same name                           |
| `lattice_watch_remove`   | Remove a watch; its runs stay                                                                               |
| `lattice_mark_reviewed`  | Mark a watch's changes reviewed                                                                             |
| `lattice_webhook_set`    | Set the [webhook](watches.md) and its options. Lattice hands back only a masked address                     |
| `lattice_webhook_remove` | Forget the webhook set from the page or an AI tool                                                          |
| `lattice_webhook_test`   | Send one test message                                                                                       |

- **The scope file stays yours.** A scan watch on a public target runs only inside the `LATTICE_SCOPE` file, and nothing here can change that file or its path.
- **`LATTICE_WATCHES` wins.** If Lattice was started with it, watch changes are refused, since `config.json`'s watches aren't used.

## Connecting

Every call needs the [launch key](security.md#the-launch-key): the part after `#k=` in the address Lattice prints, also kept in `launch.key` in Lattice's data folder.

There are two ways in, and they reach the same tools.

- **An address:** `http://localhost:8137/mcp` (MCP's Streamable HTTP), with the key as an `x-lattice-key` header or `Authorization: Bearer <key>`.
- **A program:** `node scripts/lattice-mcp.mjs`, for tools that start a program and talk to it (stdio). **If Lattice isn't running, it starts Lattice itself** in the background, with AI scans allowed (unless `LATTICE_AI_SCAN=off`), and that Lattice keeps running after the AI tool closes. What it prints goes to `lattice.log` in the data folder. `LATTICE_NO_START=1` turns this off. It needs a build (`npm run build`), which the release folder has. It finds the key in the data folder by itself; `PORT` or `LATTICE_URL` says where Lattice is if it isn't on 8137, and `LATTICE_HOME` or `LATTICE_KEY` if the key isn't in the usual place.

In the examples, replace the path with where Lattice is on your computer.

- **Tried:** Claude Code, both ways, and from WSL. Codex 0.174, Cursor's agent (`cursor-agent`) and Grok's CLI 1.0.104 from WSL, by the program.
- **Grok:** it starts a project's servers (`grok mcp add -s project …`) only once you have opened `grok` in that folder and said yes to trusting it.
- **Not tried yet:** Claude Desktop. Its settings are the standard MCP ones.

**Claude Code**

```
claude mcp add lattice -- node /path/to/lattice/scripts/lattice-mcp.mjs
```

or by address:

```
claude mcp add --transport http lattice http://localhost:8137/mcp --header "Authorization: Bearer <key>"
```

**Codex** (`~/.codex/config.toml`)

```toml
[mcp_servers.lattice]
command = "node"
args = ["/path/to/lattice/scripts/lattice-mcp.mjs"]
```

Or for one run, without changing the file: `codex -c 'mcp_servers.lattice.command="node"' -c 'mcp_servers.lattice.args=["/path/to/lattice/scripts/lattice-mcp.mjs"]'`. Write a Windows path with forward slashes there (`C:/path/...`): backslashes break the setting.

If Codex says it can't find `codex-code-mode-host`, it can't call any tool: update Codex (`npm install -g @openai/codex@latest`).

**Cursor, Claude Desktop and others** take the same command in their MCP settings:

```json
{
  "mcpServers": {
    "lattice": { "command": "node", "args": ["/path/to/lattice/scripts/lattice-mcp.mjs"] }
  }
}
```

For Cursor, put it in `.cursor/mcp.json` in the project, or `~/.cursor/mcp.json` for every project. Run without a window (`cursor-agent -p`), Cursor's agent refuses tool calls unless you pass `--approve-mcps --force`.

### An AI tool in WSL, Lattice on Windows

WSL doesn't reach Windows' `localhost` by default, and Lattice listens nowhere else.

Have the tool start the program with Windows' own Node instead (WSL can run Windows programs). It then reaches Lattice as if it ran on Windows:

```
claude mcp add lattice -- "/mnt/c/Program Files/nodejs/node.exe" 'C:\path\to\lattice\scripts\lattice-mcp.mjs'
```

WSL has a [bug](https://github.com/microsoft/WSL/issues/8952) that breaks this: every distro shares its link to Windows programs, and when any distro with systemd shuts down (Kali or Arch after Lattice ran nmap there, say), the link is gone for all of them. The AI tool then says the server failed to start, and `node.exe` gives "Exec format error".

- **Lattice puts it back.** While it runs on Windows it checks every 30 seconds, through a distro that is running, and adds the link again as WSL itself does at start-up. It changes no file and starts no distro, and `lattice.log` says when it did. `LATTICE_WSL_LINK=off` turns this off.
- **If Lattice isn't running** and the link is gone, the AI tool can't start it. Put the link back by hand (in PowerShell, with your distro's name), then restart the AI tool:

```powershell
wsl -d Ubuntu -u root sh -c "echo ':WSLInterop:M::MZ::/init:P' > /proc/sys/fs/binfmt_misc/register"
```

Other ways: turn on WSL's mirrored networking (`networkingMode=mirrored` under `[wsl2]` in `.wslconfig`), or run Lattice in WSL too.

## What leaves your machine

- **Lattice:** it sends nothing to any AI service.
- **The AI tool you connect:** it sends what it reads to whoever runs its model, as it does with anything else it reads. Your scan data goes to that provider unless the model runs on your computer.
- **Your choice:** connect only a tool you would trust with the scans.
- **With `LATTICE_AI_SCAN=on`:** a scan the AI starts contacts its target the way one you start does. Its lookups go where the page's do: addresses to Shodan's InternetDB and ip-api.com, names to certificate logs and the Internet Archive, watch changes to your webhook.

## Turning it off

- **`LATTICE_AI=off`:** start Lattice with it and the address answers nothing.
- **Scanning and settings:** scanning, lookups and changing settings from an AI tool are off unless you start Lattice with `LATTICE_AI_SCAN=on` (an AI tool that starts Lattice itself turns it on).
- **Without the key:** nothing can use it. Another program on this computer is refused, and so is any website (a browser's request must come from Lattice's own page).

---

[← Back to the README](../README.md)
