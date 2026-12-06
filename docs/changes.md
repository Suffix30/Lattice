# Changes and the time slider

[← Back to the README](../README.md)

![The Changes panel after a re-scan: new hosts, a changed port, runs to review](images/changes.png)

Every scan that runs to the end is saved in your browser. Scan the same target again, with the same scanner and profile from the same place, and the **Changes** panel shows what's different since last time.

### What the panel shows

- **New findings:** high and critical first.
- **Hosts:** ones that are new or gone.
- **Ports:** ones that opened or closed.
- **Web origins:** new ones.
- **Services:** ones that appeared.
- **Order inside each group:** by what matters.
  1. A host with a new high finding.
  2. Any new finding.
  3. A new host you marked in scope.
  4. A new remote-access, database, file-sharing or management port.
  5. The rest. Out-of-scope hosts sink to the bottom.
- **Toast and summary line:** they say it the same way, for example "+1 high finding · +2 hosts · +3 ports".
- **Older runs:** runs saved by earlier versions didn't keep findings or web origins. The first comparison with one of them reports only hosts and ports.
- **On the graph:** a new host gets a green ring and a changed host an amber ring. Click an entry in the panel to jump to it.

### What is compared

Runs are only compared like with like:

- **Own history:** a different scanner, profile or location has its own history, so an nmap run is never read as changes to a built-in run.
- **Imported files:** an imported file is compared with earlier imports of the same thing.
  - For BBOT, the same scan targets and preset.
  - For nmap, the same command (without its output-file options).
  - A file that doesn't say what was scanned is drawn but not compared.
- **Runs that aren't saved:** a run that isn't the whole picture is drawn but not saved. That covers:
  - a scan that was stopped, timed out or failed;
  - an nmap file that is cut short or ends with an nmap error;
  - a BBOT file without BBOT's closing event saying the scan finished;
  - a map too big to show every host.
- **Why they aren't saved:** otherwise the hosts it never reached would show up as gone, and as new again next time. The **Changes** panel says so when this happens.
- **Drawing a run twice:** after a reload, or by importing the same file again (even an older one), it counts once. It keeps its place in the history and is compared with the run before it.
- **Scans that finished while Lattice was closed:** the scan is saved when you next open **Run scan**, even if it isn't drawn because you have something else on the map.

### Monitor

Turn on **Monitor** in the Run tab to re-run the current scan automatically, every 5 to 60 minutes, while Lattice is open.

- **What it remembers:** the scan it was turned on with (place, scanner, target and settings). Editing the form afterwards doesn't change what it runs. The line beside it says what it re-runs.
- **Busy places:** a run waits while that place is still busy.
- **Drawing:** runs that Monitor starts draw once, when they finish, so the map you're comparing against isn't wiped at the start of each run.
- **Telling you:** when a run turns up something new, a toast pops up and the **Changes** tab is badged, so you notice without watching.
- **Panel closed:** Monitor keeps running while the Run panel is closed.
- **History:** it stays on your machine, up to 30 runs per history. When the browser's storage fills up, the oldest runs are dropped first.
- **Clear history:** it forgets the one on screen.

### Runs to review

**Changes wait for you.**

- **The list:** every run that changed something is listed at the top of **Changes** under **runs to review**, newest first, whether it was drawn or not. The **Changes** icon counts them.
- **Overnight runs:** a Monitor that scans again at 03:00 doesn't push the 02:00 run off the screen.
- **Reviewing:** click a run to see its changes. Mark it reviewed (or **Mark all reviewed**) when you have looked.
- **No side effects:** reviewing changes nothing on the map or in the history.
- **How many are kept:** the 50 newest waiting runs, in the browser.

### Compare with

**Compare with.** Under the changes, **Compare the map with** compares the map on screen with one of two things:

- **An earlier run** of the same history, picked by time.
- **A scan file** you choose, BBOT or nmap.

The panel then says what it was compared with. Nothing is saved by comparing.

## The time slider

![The time slider showing an earlier run](images/slider.png)

When a watch (or the sample) is on the map, a **History** button under the map says which run is shown.

- **Opening it:** click the button for a slider over its runs, with a play button. The arrow beside the cross folds it back.
- **Where it works:** the graph, the globe and the flat map.

### What moving it shows

Moving the slider shows the target as it was at that run:

- **Not seen yet:** hosts and open ports not seen yet are hidden. They are not drawn, not clickable and not found by search or listed in Nodes.
- **Declared gone:** ones declared gone by then (missing from two complete runs in a row) are drawn faded, with a dashed ring, and greyed on the globe and map.
  - A name that was missing for one run and came back was never gone, so it is never faded.
  - One that went and later returned is faded exactly for the runs it was gone, and carries the "new" ring in the run it came back.
- **New in that run:** these carry the green "new" ring. The first run of a history is its baseline, so nothing in it is ringed.
- **The bar:** it says which run it is, its date, and a count line.
  - The count line gives hosts and open ports present, how many are new, and how many are gone.
  - A port that appeared or went with its host is counted with that host.
  - For a watch on domains, the addresses names resolve to are not counted.

### Playing and controls

- **Play:** it steps through the runs so a month of history takes about ten seconds, whatever the number of runs. A history of only a few runs plays at most one run every 1.5 seconds.
- **Pausing:** it pauses when you press it again or move the slider. At the end, it plays again from the start.
- **Keys:** the slider is a native range control, so the arrow keys, Home and End move it, and Space plays or pauses.
- **Layout:** it is made once, for every host the history ever had, and only what is shown changes. Nothing moves while you slide.
- **Closing:** closing the bar (the cross) shows everything again.
- **Changes panel:** it keeps listing the run you opened.

### Limits

- **Where the times come from:** the slider reads the first-seen and gone times the inventory keeps.
- **Older watches:** watches that were being kept before the slider existed have no record of a name that went and came back earlier. Such a name is shown as present throughout.
- **Names still gone:** they are faded from the second run after the last one that had them.
- **How much it covers:** a watch's latest 366 runs. It draws at most the 6,000 nodes the map always does.

---

[← Back to the README](../README.md)
