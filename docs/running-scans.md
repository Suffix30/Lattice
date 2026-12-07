# Running scans

[← Back to the README](../README.md)

## Starting a scan

1. Click **Run scan**.
2. Pick where the scan runs and which scanner to use.
3. Enter a target.
4. Tick the permission box.
5. Click **Start**.

- **The tick:** it is for that one target from that place. Change the target and it needs ticking again (unless a scope file covers it, below).

### While it runs

- **BBOT and built-in scans draw live:** new hosts, ports and findings join the map within a couple of seconds of the scanner reporting them. They don't move what's already drawn.
- **When it finishes:** the map updates in place and the run is saved for **Changes**.
- **nmap scans:** they draw when they finish.
- **Importing or following something else:** this takes the map over while a scan runs. **Draw so far** puts the running scan back and keeps drawing it live.
- **Stop:** it ends a scan early and keeps what it found on the map.
- **Not saved:** a scan that was stopped, timed out or failed is not saved for **Changes**.

### More options

Under the target are the same safeguards a scan watch has. **Skip**, **Ports**, **Speed**, **Only through** and **Monitor** sit under **More options**. It stays open, and says what is set, while any of them is in use.

- **Skip:** leaves things alone.
  - For nmap and the built-in scanner it takes addresses and ranges (`192.0.2.1, 192.0.2.64/26`). nmap gets `--exclude`. The built-in scanner never contacts them.
  - For BBOT it takes names, addresses or ranges. It is passed as BBOT's blacklist (`-b`).
  - The server checks every entry. It refuses a skip list that covers the whole target.
- **Ports** and **Speed** (nmap only):
  - They replace the profile's port list (`-p 22,80,8000-8100`) and its `-T4` with a slower `-T3` or `-T2`, for programs with a rate limit.
  - Ports are numbers and ranges from 1 to 65535, checked on the server.
- **Only through:** pins the scan to one network interface, usually a VPN.
  - nmap is told to send from it (`-e`).
  - The server won't start the scan while the interface is down. It stops the scan if the interface goes down mid-scan, so it never carries on over your ordinary connection.
  - BBOT and the built-in scanner can't be bound to one network, so for them the pin only guards the scan.
- **Will run:** under Start, this shows the exact command and where it runs, as the server will run it (nothing goes through a shell). If the scan can't start, the same line says why.

### The run log

- **What it lists:** every scan Lattice has started, newest first. The run log sits below the scan log.
- **What each entry shows:** when, who started it (you, the Monitor timer in the page, or a scan watch), how it ended, where it ran, the networks it could leave from, and the command.
- **Where it lives:** in the data folder (`runlog.jsonl`, about a quarter of a megabyte, one older copy).
- **What it holds:** no scan results. So "was that you, at 02:14?" has an answer.
- **Cut off:** a scan that Lattice never saw end (it was stopped or crashed) shows as _cut off_.

### Scope locks hand scans too

- **A scope file:** when Lattice was started with `LATTICE_SCOPE=<file>` (see [scan watches](watches.md#scan-watches-lattice-runs-the-scans)), a scan started by hand must be inside it.
  - The server refuses a target outside the file and quotes the rule, whatever the page says.
  - A public target the file covers needs no permission box, since the file is the permission. The Run panel shows which rule covers it.
  - A private or local target is always allowed by the file, but still needs the box.
  - Without a scope file nothing changes: a public target needs the box.
- **Your scope rules:** when the set in use has [scope rules](bug-bounty.md#scans-stay-inside-it), a scan must be inside them.
  - The server refuses a target they don't cover or take out.
  - It passes their exclusions to BBOT as its blacklist.
  - They narrow what you may scan but are not permission: the box is still needed.
  - Their `@rate` and `@header` lines go to the scanner as far as it can take them. The line under **Start** says what it can't. See [the program's rate and header](bug-bounty.md#the-programs-rate-and-header).

### After a scan

- **Availability:** a finished scan stays available for half an hour.
- **After a page reload:** opening **Run scan** puts the last one back on an empty map.
- **If you have loaded something else since:** it leaves your map alone. **Show this scan on the map** brings the scan back when you want it.

## Scanners

| Scanner      | Needs                             | What it does                                                                                                                                                                                                                                                                                                      |
| ------------ | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Built-in** | Node.js on the machine it runs on | Pings the range, reads the neighbour (ARP) table, checks 34 common TCP ports, grabs SSH/FTP/mail banners, and reads web page titles and `Server` headers. Ranges up to /24. A host counts as up only if it answers ping or on a port, a single address included.                                                  |
| **nmap**     | nmap installed there              | Runs nmap with XML output. **Quick** checks the top 100 ports. **Services** checks the top 200 and identifies versions. **Certificates and page titles** is Services plus the `ssl-cert` and `http-title` scripts, for the names certificates reveal and the titles the login-page check reads. Ranges up to /16. |
| **BBOT**     | BBOT installed there              | Runs BBOT with a preset: **Subdomains**, **Web basics**, or both. Subdomain presets query public sources and take several minutes. BBOT's first run installs its module dependencies.                                                                                                                             |

### Installing the scanners

|          | Windows                                               | Linux                                                                                                          | macOS               |
| -------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------- |
| **nmap** | [nmap.org](https://nmap.org) installer, or inside WSL | `sudo apt install nmap` (Debian, Ubuntu, Kali), `sudo pacman -S nmap` (Arch), `sudo dnf install nmap` (Fedora) | `brew install nmap` |
| **BBOT** | Inside WSL only: `pipx install bbot`                  | `pipx install bbot`                                                                                            | `pipx install bbot` |

- **Where Lattice looks:** it finds tools on the PATH, and also in `~/.local/bin` (where pipx installs), `/usr/local/bin`, `/snap/bin` and Homebrew's folders.
- **After installing:** click ↻ to look again.

### nmap and BBOT on Windows

- **No native build:** nmap and BBOT have no native Windows build.
- **Through WSL:** if you pick one on **This PC** running Windows and a WSL distro has it, Lattice runs it through that distro (shown as _via Ubuntu_). A distro that is stopped is started for the scan when no running one has the tool. The Start button reads **Start on this PC (via Ubuntu)**.
- **Your network:** WSL reaches your Windows network over its NAT, so you still scan your own range.

## Run on: where the scan comes from

The **Run on** row lists every place Lattice can scan from, found automatically:

| Place              | What it is                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------------- |
| **This PC**        | The computer running Lattice.                                                                |
| **WSL distros**    | Windows only. Each distro, such as Ubuntu, Kali or Arch. Picking a stopped distro starts it. |
| **VirtualBox VMs** | Each VM. A VM that's off gets a **Start** button, which boots it in the background.          |

### Picking a place

- **What Lattice shows:** what that machine has installed and which networks it's on, including VPNs such as a `tun0` lab VPN.
- **Where scans run:** **on that machine**, through its network and VPN.
- **One at a time:** each location runs one scan at a time. Different locations can scan at once.
- **Scanning now:** a pulsing dot marks the ones that are scanning.
- **Built-in scanner on another machine:** Lattice sends it one self-contained script (`scripts/lattice-agent.mjs`) and runs it with that machine's Node.js.
- **nmap and BBOT:** they simply need to be installed there.

### Networks

- **What it lists:** the selected machine's networks, its LAN first, then VPNs.
- **Using one:** click a network to fill in its range.
- **A VPN:** click it to send the scan only through that VPN. It never fills in the VPN's own range: on a lab VPN such as Hack The Box or TryHackMe, that range is other players' machines. Type the box's address yourself.
- **Hidden:** container and VM bridges.

### Lab VPNs (Hack The Box, TryHackMe)

- **VPN in a WSL distro** (`sudo openvpn lab.ovpn` in Kali): nmap and BBOT scans in that distro reach the boxes; pick it, or **This PC**, which runs them there. Screenshots load through the distro (see [Pages only WSL reaches](bug-bounty.md#pages-only-wsl-reaches-windows)). Windows itself can't reach the boxes, so the built-in scanner on **This PC** can't either.
- **VPN on Windows** (the OpenVPN client): everything reaches the boxes, including your own browser, and WSL distros usually reach them through Windows too.
- **Every distro:** WSL distros share one network, so a VPN started in Kali covers Ubuntu too. Each keeps its own `/etc/hosts`.
- **Packet size:** a VPN started in WSL usually expects bigger packets than WSL's own network carries, so small replies arrive and big ones (a web app's scripts, a download) stall. While Lattice runs on Windows it lowers the VPN's packet size to fit, as root through a running distro, and `lattice.log` says when. It lasts until the VPN reconnects, when Lattice does it again. `LATTICE_WSL_MTU=off` turns it off.
- **A box name** (`box.htb`): add it to the `/etc/hosts` of the distro with the VPN, as the box's page says.

## VirtualBox VMs

Lattice reaches a VM over SSH, using the route in the VM's own settings. That is one of:

- a NAT port-forwarding rule to guest port 22 (for example host `127.0.0.1:2222` → guest `22`);
- a host-only or bridged address reported by Guest Additions.

### First time

1. Enter your login name in the VM. Lattice remembers it in this browser.
2. If your usual SSH key already gets you in, you're done. Otherwise Lattice shows one command to paste into a terminal in the VM. It adds Lattice's own key (`~/.ssh/lattice_ed25519` on your computer). Lattice never asks for or handles your password.
3. If SSH is off in the VM, turn it on there once with `sudo systemctl enable --now ssh`.

### How the connection is sealed

- **What is blocked:** no agent, X11, port or tunnel forwarding, no shared connections, no proxy or local command from your own SSH settings, and never a password or keyboard prompt. So a VM can't reach back into your computer through it.
- **Keys offered:** when Lattice's own key exists, only that key is offered.
- **What a VM sends back:** it is read as scan output and nothing else.
- **Host keys:** Lattice keeps VM host keys in its own file, `~/.ssh/lattice_known_hosts`, filed under each VM's VirtualBox ID.
  - VMs that share a forwarded port each keep their own key.
  - A VM whose key changes is refused.
  - Your own `known_hosts` is never touched.
- **Shared forwarded ports:** VMs that share one can't run at the same time. Give each its own host port in VirtualBox if you want them up together.

### Missing disk

- **What you see:** a VM whose disk file is missing shows **can't start**, with the missing path.
- **The fix:** if you moved a VM, add it again in VirtualBox (**Machine → Add**) and point its disk at the new location.

---

[← Back to the README](../README.md)
