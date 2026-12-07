# Security and privacy

[← Back to the README](../README.md)

## The launch key

Everything that starts, stops or reads a scan, and everything that reads the background monitor, needs Lattice's launch key.

- **Where it comes from:** Lattice makes it the first time it starts (32 random bytes) and keeps it in `launch.key` in its data folder, readable only by you. It is reused after restarts.
- **Using your own:** set `LATTICE_KEY` (16 to 256 letters, digits, `-` or `_`).
- **In the browser:** open the address Lattice prints. The page keeps the key in this browser and takes it out of the address bar.
- **Without the key:** the page still works as a viewer. Import, the sample and the map all work. **Run scan**, **Follow** and the watches say how to open the keyed address, with a box to paste the key (or the whole address) instead.
- **Lost it?** A browser that loses the key (cleared site data, another browser) needs it again the same way.

Every request to Lattice's server must:

1. come from this computer (`localhost`, `127.0.0.1` or `[::1]`);
2. come from Lattice's own page;
3. carry the key;
4. send JSON.

Anything else is refused. Another website, or another program on your network, can't start a scan even if it can reach the port.

## Who can start scans

Only two things can:

- **You**, from a page on the computer running Lattice that has the [launch key](#the-launch-key).
- **Lattice itself**, for the scan watches you wrote into `config.json`.

Lattice doesn't listen on your network unless you set `LATTICE_ALLOW_NETWORK=1`.

## Limits on every scan

- **Permission:** every scan needs the permission box ticked for its exact target. Lattice warns you when a target is public.
- **Scope rules:** a scan you start by hand must stay inside the set's [scope rules](bug-bounty.md#scans-stay-inside-it), when it has some. The server checks.
- **Scope file:** a scan watch on a public target needs the [scope file](watches.md#scan-watches-lattice-runs-the-scans). When Lattice was started with one, a scan you start by hand has to be inside it too.
- **Checked again at every run:** a scan watch's target, location, scanner and profile go through the same checks as a scan you start by hand, each time it runs. An edited or damaged `config.json` can't slip anything through, and a target that starts with `-` never reaches a scanner.
- **One at a time:** one scan per location.
- **Time limits:** these apply unless a watch sets its own, and are also enforced at the location.

  | Scanner  | Stops after |
  | -------- | ----------- |
  | Built-in | 20 minutes  |
  | nmap     | 30 minutes  |
  | BBOT     | 2 hours     |

## Turning things off

Start Lattice with any of these:

| Setting                 | What it turns off                                                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LATTICE_SCAN=off`      | Run scan and scan watches, plus Follow's file reads, its **Recent scans** list, **Find the real servers**, the takeover check and screenshots. Only Import is left. |
| `LATTICE_MONITOR=off`   | The background monitor: folder and scan watches alike.                                                                                                              |
| `LATTICE_AI=off`        | The [AI connection](ai.md) (`/mcp`).                                                                                                                                |
| `LATTICE_WSL_LINK=off`  | Putting back WSL's link to Windows programs when a distro removed it (see [An AI tool in WSL](ai.md#an-ai-tool-in-wsl-lattice-on-windows)).                         |
| `LATTICE_SHOTS_VIA=off` | Loading screenshots through a WSL distro when Windows can't reach the page (see [Pages only WSL reaches](bug-bounty.md#pages-only-wsl-reaches-windows)).            |
| `LATTICE_WSL_MTU=off`   | Lowering a WSL VPN's packet size when WSL's network can't carry it (see [Lab VPNs](running-scans.md#lab-vpns-hack-the-box-tryhackme)).                              |

The AI connection needs the key like everything else, and only reads unless Lattice was started with `LATTICE_AI_SCAN=on`. Even then, your AI tool asks you before each scan or settings change, the scope file can't be changed from it, a scan for a project is held to its scope rules, and a scope file (`LATTICE_SCOPE`) holds every scan (see [Letting it scan](ai.md#letting-it-scan)).

## What stays on your machine

- **Scan results** live in memory and in your browser tab.
- **Files Lattice writes:** only its launch key, the background monitor's files, kept screenshots and the projects you create, all in its data folder (see [The data folder](watches.md#the-data-folder)).
- **In your browser:** host names, statuses, notes and scan-history snapshots. Also in a project's folder while that project is open. The browser also remembers your last location and VM login names.
- **Backups and shared maps** are files your browser saves when you ask. They are made on your machine and sent nowhere.
- **BBOT** keeps its own copy of each run in `~/.bbot/scans` on the machine where it ran.
- **Follow** reads a file on your own machine (or in its WSL distros) through Lattice's local server. The server refuses:
  - anything that isn't a `.json`, `.jsonl` or `.ndjson` file;
  - anything inside Lattice's own data folder;
  - any request that doesn't come from Lattice's own page.

## How the page protects itself

- **Scan text is only ever text.** Text from a scan or an imported file is shown as text, never run as part of the page.
- **Hidden characters are removed.** Control characters and text-direction overrides (the ones that can make a name read backwards or hide text) are replaced by spaces as a scan is read. What is drawn, searched, copied, put in a report, kept by the monitor or sent in an alert is plain text.
- **Odd names are just names.** A host called `__proto__` or `constructor` is an ordinary host.
- **Content security policy:** the built server sends one with every page.
  - The browser runs only Lattice's own scripts, and the framework's start-up scripts that carry that page's one-time nonce.
  - The page can connect only to Lattice and the hosts in [What leaves your machine](#what-leaves-your-machine). `src/lib/auth/headers.ts` lists them, and a test fails if the code fetches any other.
  - So even text from a scan that somehow got past escaping could not run as script or send anything anywhere.
  - `npm run dev` leaves the policy out, since Vite injects scripts of its own.
- **No framing:** no website can put Lattice in a frame (`frame-ancestors 'none'`, `X-Frame-Options: DENY`).
- **Other headers:** `nosniff`, `no-referrer`, and a policy that turns off camera, microphone and location.
- **Not indexed:** pages are marked `noindex`.

## What leaves your machine

Nothing is sent unless you use one of the features below.

| Feature                                                                       | Sent to                                                               | What it sees                                                    | When                                                            |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------- |
| Street tiles on the flat map                                                  | OpenFreeMap                                                           | Which part of the world you're looking at, never your scan data | Only after you zoom in past country level yourself              |
| Single-IP lookup, **Locate my connection**                                    | A geolocation service                                                 | One public IP                                                   | On a button press                                               |
| **Check exposure**                                                            | Shodan's InternetDB                                                   | One public IP                                                   | On a button press                                               |
| The city database                                                             | download.db-ip.com                                                    | Nothing of yours (a one-time download)                          | Once                                                            |
| Placing hosts the city database misses                                        | ip-api.com (batch)                                                    | Those public addresses                                          | Unless you untick **Look up the rest online**                   |
| **Find the real servers**, [takeover check](bug-bounty.md#subdomain-takeover) | The target's own names and addresses; cloudflare-dns.com              | The target names' DNS questions                                 | After you tick that you have permission                         |
| [Duplicate risk](bug-bounty.md#duplicate-risk)                                | crt.sh (or api.certspotter.com), web.archive.org, Shodan's InternetDB | In-scope public names and their public addresses                | On a button press                                               |
| Public bounty program lists                                                   | raw.githubusercontent.com                                             | Nothing of yours (a download)                                   | With duplicate risk, at most daily                              |
| [Screenshots](bug-bounty.md#screenshots)                                      | The page's own host only, from a browser on your computer             | The page you picked                                             | After you tick that you have permission, or from a watch's list |
| Monitor webhook                                                               | The address you set                                                   | A short message per finished run, or a daily digest             | Only if you set one                                             |

Details:

- **The map without zooming in** makes no outside request. The world view, like the globe, is drawn from bundled outlines. Picking a host centres on it without zooming in past country level. Zooming in means the wheel, a pinch, a double-click, the **+** button, or opening a cluster.
- **Single-IP features** are only offered for public addresses. A private, loopback, documentation or other reserved address is never sent. Pressing Enter in the search box only picks a host already loaded.
- **Locations:** untick **Look up the rest online** under **Data → Locations** to keep every address on your machine.
- **Server, not page:** these requests come from Lattice's server, not the page.
- **DNS over HTTPS** is used only where no DNS server can be asked directly.
- **The webhook address** can be set in the app, in an environment variable or in the monitor's settings file.
- **Screenshots** load a page with every request to another host held back, so trackers and CDNs on the page see nothing.
- **Duplicate risk** never contacts the target. It leaves out names the scope rules exclude, and internal names.
- **Nothing slips in:** the page's content security policy is built from the same short list of hosts, and CI checks every outside address in the built page against it.

## WSL caveat

On Windows, nmap inside WSL reaches your LAN through Windows, so it can miss devices that ignore pings. The built-in scanner on **This PC** also reads Windows' neighbour table and is better at finding phones and TVs.

## Reporting a vulnerability

Found a way around any of this? Please report it privately, as [SECURITY.md](../SECURITY.md) describes, not in a public issue.

---

[← Back to the README](../README.md)
