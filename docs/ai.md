[← Back to the README](../README.md)

# Connecting an AI tool

Lattice is an MCP server, so an AI tool you already use can read your scans: Claude Code, Codex, Cursor, Claude Desktop, or a local model behind any client that speaks MCP.

- **What the tool keeps:** everything it can already do (its own shell, files and web access).
- **What it gains:** Lattice's view of your programs.
- **Your account:** you use your own subscription or local model. Lattice holds no AI account or key.

By default everything Lattice offers here only reads: nothing scans, writes, or contacts a target.

- **Suggesting tests:** the tool can suggest tests, and `lattice_scope` tells it what the program allows.
- **Scanning:** if you start Lattice with `LATTICE_AI_SCAN=on`, the tool can also [start scans](#letting-it-scan), held to the program's scope rules.

## What it can read

The tools read the programs Lattice keeps on disk: your [projects](using-lattice.md#keeping-your-work) and your [watches](watches.md).

What is only in this browser (a map you imported without a project open) isn't reachable. Open a project first and it is kept there.

| Tool                | What it gives                                                                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lattice_programs`  | Every project and watch, with how many runs each has                                                                                                                                                |
| `lattice_runs`      | A program's runs, newest first                                                                                                                                                                      |
| `lattice_hosts`     | Every host with all Lattice knows: names, ports and services, web origins, page titles, findings, fingerprints, scope, and your own name, status and note for it. Paged, with a text or port filter |
| `lattice_findings`  | Every finding, most severe first, with its host                                                                                                                                                     |
| `lattice_changes`   | What changed between a run and the one before it                                                                                                                                                    |
| `lattice_leads`     | What Lattice would look at first: hosts worth a look and why, [takeover](bug-bounty.md#subdomain-takeover) leads, possible real servers behind a CDN, [hidden links](bug-bounty.md#hidden-links)    |
| `lattice_scope`     | The program's scope rules, its rate and header, and whether given targets are in, out or unlisted                                                                                                   |
| `lattice_variants`  | [Variants](bug-bounty.md#variant-hunting) of a host across every program                                                                                                                            |
| `lattice_freshness` | [Duplicate risk](bug-bounty.md#duplicate-risk) for a program's names, freshest first, from lookups already run on the page                                                                          |
| `lattice_rhythm`    | When a watch's target usually changes, and when a scan just after would be ([ship rhythm](watches.md#ship-rhythm))                                                                                  |
| `lattice_raw`       | A piece of a run's raw output, as the scanner wrote it                                                                                                                                              |

- **Which run:** every tool takes a run, or the newest. `"all"` lays every run of a project on one map, the way adding files does on the page.
- **Raw data:** the tools give the AI the raw data, not only summaries, so it can find what Lattice itself doesn't point out.

## Letting it scan

These tools contact targets, so they are off unless Lattice was started with `LATTICE_AI_SCAN=on`. They are held tighter than Run scan on the page:

- **Only a project with scope rules.** A watch, or a project with no rules (or a rule line Lattice can't read), can't be scanned from an AI tool. Add the program's scope in **Nodes → Scope rules** while the project is open.
- **Only what the rules cover.** A target the rules put out is refused, and so is one they don't list. A private address must be covered too: the page lets one through, an AI tool doesn't. There is no permission tick for the AI to tick: the rules are the permission.
- **The program's rate and header** (from the rules, as for [Run scan](bug-bounty.md)) go with every request.
- **The AI client asks you first.** The tools are marked as ones that act, so Claude Code and other clients ask before each call unless you have told them not to.
- **You see what it started.** The scan shows in the Run panel like any other, and the run log says **An AI tool** started it. When it ends, its output is kept in the project as a new run named after the engine and target, with "(AI)", which the read tools then see.
- **It stops only its own.** The AI can read and stop the scans it started, not yours.

| Tool                     | What it does                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `lattice_locations`      | Where scans can run (This PC, WSL distros, VMs) and what is running                                                             |
| `lattice_scan`           | Start a built-in, nmap or BBOT scan of one in-scope target                                                                      |
| `lattice_scan_status`    | A scan's progress, its last log lines, and its output once it ends                                                              |
| `lattice_scan_stop`      | Stop a scan this connection started                                                                                             |
| `lattice_takeover_check` | Run the [takeover check](bug-bounty.md#subdomain-takeover) on in-scope names; names outside the rules are listed as not checked |
| `lattice_find_origins`   | Look for the real servers behind the CDN names in a run, in-scope names and addresses only                                      |

`LATTICE_SCAN=off` turns these off too, with the rest of scanning.

## Connecting

Lattice must be running. Every call needs the [launch key](security.md#the-launch-key): the part after `#k=` in the address Lattice prints, also kept in `launch.key` in Lattice's data folder.

There are two ways in, and they reach the same tools.

- **An address:** `http://localhost:8137/mcp` (MCP's Streamable HTTP), with the key as an `x-lattice-key` header or `Authorization: Bearer <key>`.
- **A program:** `node scripts/lattice-mcp.mjs`, for tools that start a program and talk to it (stdio). It finds the key in the data folder by itself; `PORT` or `LATTICE_URL` says where Lattice is if it isn't on 8137, and `LATTICE_HOME` or `LATTICE_KEY` if the key isn't in the usual place.

In the examples, replace the path with where Lattice is on your computer.

- **Tried:** Claude Code, both ways, and from WSL. Codex 0.174 and Cursor's agent (`cursor-agent`) from WSL, by the program.
- **Settings checked, not run yet:** Grok's CLI reads the settings below without complaint, but no call has gone through it yet.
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

Other ways: turn on WSL's mirrored networking (`networkingMode=mirrored` under `[wsl2]` in `.wslconfig`), or run Lattice in WSL too.

## What leaves your machine

- **Lattice:** it sends nothing to any AI service.
- **The AI tool you connect:** it sends what it reads to whoever runs its model, as it does with anything else it reads. Your scan data goes to that provider unless the model runs on your computer.
- **Your choice:** connect only a tool you would trust with the scans.
- **With `LATTICE_AI_SCAN=on`:** a scan the AI starts contacts its target the way one you start does.

## Turning it off

- **`LATTICE_AI=off`:** start Lattice with it and the address answers nothing.
- **Scanning:** scanning from an AI tool is off unless you start Lattice with `LATTICE_AI_SCAN=on`.
- **Without the key:** nothing can use it. Another program on this computer is refused, and so is any website (a browser's request must come from Lattice's own page).

---

[← Back to the README](../README.md)
