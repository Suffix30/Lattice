# Troubleshooting

[← Back to the README](../README.md)

- **"Port 8137 is already in use"**: close the other program, or pick another port with `PORT` (see [Quick start](../README.md#quick-start)).
- **Run scan says scans can't start:** open Lattice at `http://localhost:…` on the same computer, not through your network address.
- **"This page doesn't have Lattice's launch key":** open the address Lattice printed when it started (the one with `#k=`), or paste the key from `launch.key` in the data folder into the box.
- **A scan watch is missing from the list:** it didn't pass the checks; the reason is at the top of the watches list (a public target outside the scope file, a range too wide, an interval too short). **Skipped** means a name now resolves somewhere new; see [Scan watches](watches.md#scan-watches-lattice-runs-the-scans).
- **A WSL distro shows only its internal network:** that's how WSL's default networking works. Scan your LAN from **This PC** instead.
- **Follow says there is no file:** a Linux path (`/home/…`, `~/…`) needs the WSL distro picked, not **This PC**. `~` means that distro's default user's home. A file written by a Docker container is followed at the path it has *outside* the container, where the volume is mounted.
- **A big scan stops growing on the map:** Lattice draws up to 6,000 nodes, for BBOT and nmap alike. Past that, open ports are already shown on their hosts, and the lowest-priority items (BBOT keeps findings first; nmap keeps hosts, then findings) are counted under the map, as lower-priority events or nodes that "did not fit", rather than drawn. If whole hosts had to be left out, that run isn't saved for **Changes**. Opening a scan that big takes a second or two; after that, the layout keeps cooling on screen.
- **Changes shows nothing after a scan:** only scans that ran to the end are saved and compared, and only against earlier runs of the same target with the same scanner, profile and location. The panel says when a run was left out and why. Histories saved by earlier versions of Lattice were keyed by target alone and are not carried over.
- **A watch says it can't read its folder:** the folder must exist at that location (a Linux path needs a `wsl:<distro>` location, not `local`), and each scan must be in its own subfolder holding an `output.json`.
- **A watch shows no new run:** only a finished run is used, and only once. Check that BBOT's `output.json` ends with a `SCAN` event whose status is `FINISHED`, and that its scan id (or folder) hasn't been used before.
- **No webhook message arrived:** the heartbeat line shows messages waiting to send, and the Changes panel says when the last one failed; use **Send a test** under **Alerts** to check the address. Nothing is sent for a run with no changes, and with the daily digest on nothing is sent until it is due.
- **The flat map shows no streets:** street detail needs a connection to OpenFreeMap, and loads the first time you zoom in past country level. Without one, the country outlines and your hosts still draw.
- **A VM isn't answering on SSH:** it may still be booting (give it a minute), or its SSH service is off. See [VirtualBox VMs](running-scans.md#virtualbox-vms).

---

[← Back to the README](../README.md)
