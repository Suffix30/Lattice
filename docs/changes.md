# Changes and the time slider

[← Back to the README](../README.md)

![The Changes panel after a re-scan: new hosts, a changed port, runs to review](images/changes.png)

Every scan that runs to the end is saved in your browser. Scan the same target again, with the same scanner and profile from the same place, and the **Changes** panel shows what's different since last time: new findings (high and critical first), hosts that are new or gone, ports that opened or closed, new web origins, and services that appeared. Each group is ordered by what matters: a host with a new high finding, then any new finding, then a new host you marked in scope, then a new remote-access, database, file-sharing or management port, then the rest; out-of-scope hosts sink to the bottom. The toast and the summary line say it the same way, for example "+1 high finding · +2 hosts · +3 ports". Runs saved by earlier versions didn't keep findings or web origins, so the first comparison with one of them reports only hosts and ports. On the graph, a new host gets a green ring and a changed host an amber ring; click an entry in the panel to jump to it.

Runs are only compared like with like:

- A different scanner, profile or location has its own history, so an nmap run is never read as changes to a built-in run.
- An imported file is compared with earlier imports of the same thing: for BBOT, the same scan targets and preset; for nmap, the same command (without its output-file options). A file that doesn't say what was scanned is drawn but not compared.
- A run that isn't the whole picture is drawn but not saved: a scan that was stopped, timed out or failed; an nmap file that is cut short or ends with an nmap error; a BBOT file without BBOT's closing event saying the scan finished; or a map too big to show every host. Otherwise the hosts it never reached would show up as gone, and as new again next time. The **Changes** panel says so when this happens.
- Drawing the same run twice, after a reload or by importing the same file again (even an older one), counts once: it keeps its place in the history and is compared with the run before it.
- A scan that finished while Lattice wasn't open is saved when you next open **Run scan**, even if it isn't drawn because you have something else on the map.

Turn on **Monitor** in the Run tab to re-run the current scan automatically, every 5 to 60 minutes, while Lattice is open. Monitor remembers the scan it was turned on with (place, scanner, target and settings), so editing the form afterwards doesn't change what it runs; the line beside it says what it re-runs. A run waits while that place is still busy. Runs that Monitor starts draw once, when they finish, so the map you're comparing against isn't wiped at the start of each run. When a run turns up something new, a toast pops up and the **Changes** tab is badged, so you notice without watching. Monitor keeps running while the Run panel is closed. History stays on your machine (up to 30 runs per history; when the browser's storage fills up, the oldest runs are dropped first); **Clear history** forgets the one on screen.

**Changes wait for you.** Every run that changed something is listed at the top of **Changes** under **runs to review**, newest first, whether it was drawn or not, and the **Changes** icon counts them. An overnight Monitor that scans again at 03:00 doesn't push the 02:00 run off the screen: click a run to see its changes, and mark it reviewed (or **Mark all reviewed**) when you have looked. Reviewing changes nothing on the map or in the history. The 50 newest waiting runs are kept, in the browser.

**Compare with.** Under the changes, **Compare the map with** compares the map on screen with any earlier run of the same history (pick it by time) or with **a scan file** you choose, BBOT or nmap. The panel then says what it was compared with. Nothing is saved by comparing.

## The time slider

![The time slider showing an earlier run](images/slider.png)

When a watch (or the sample) is on the map, a **History** button under the map says which run is shown; click it for a slider over its runs, with a play button (the arrow beside the cross folds it back). It works on the graph, the globe and the flat map. Moving it shows the target as it was at that run:

- Hosts and open ports **not seen yet** are hidden: not drawn, not clickable and not found by search or listed in Nodes.
- Ones **declared gone** by then (missing from two complete runs in a row) are drawn faded, with a dashed ring, and greyed on the globe and map. A name that was missing for one run and came back was never gone, so it is never faded; one that went and later returned is faded exactly for the runs it was gone, and carries the "new" ring in the run it came back.
- Ones **new in that run** carry the green "new" ring. The first run of a history is its baseline, so nothing in it is ringed.
- The bar says which run it is, its date, and a count line: hosts and open ports present, how many are new, and how many are gone. A port that appeared or went with its host is counted with that host. For a watch on domains, the addresses names resolve to are not counted.

**Play** steps through the runs so a month of history takes about ten seconds, whatever the number of runs (a history of only a few runs plays at most one run every 1.5 seconds). It pauses when you press it again or move the slider, and plays again from the start when it is at the end. The slider is a native range control, so the arrow keys, Home and End move it, and Space plays or pauses. The layout is made once, for every host the history ever had, and only what is shown changes, so nothing moves while you slide. Closing the bar (the cross) shows everything again. The Changes panel keeps listing the run you opened.

The slider reads the first-seen and gone times the inventory keeps. Watches that were being kept before the slider existed have no record of a name that went and came back earlier, so such a name is shown as present throughout; names still gone are faded from the second run after the last one that had them. The slider covers a watch's latest 366 runs, and draws at most the 6,000 nodes the map always does.

---

[← Back to the README](../README.md)
