[← Back to the README](../README.md)

# Bug bounty work

Lattice can keep you inside a program's rules: what you may touch, how fast, and with which header. Only scan systems you own or have written permission to test.

## A program's scope

Each set of names and marks (chosen at the top of **Nodes**) has its own **Scope rules**. Use one set per program. Open **Nodes → Scope rules** and paste the program's scope, one rule per line:

```
example.com
*.example.com
192.0.2.0/24
!dev.example.com
```

`example.com` is that name only, `*.example.com` is the names under it (not `example.com` itself), an address or range is those addresses, and `!` in front takes any of them out. Out wins over in. Every host on the map is then **in**, **out** or **unlisted**, and its details say which rule decided. See [Using the map](using-lattice.md) for marks and the **Scope** toggle.

### Importing it from the platform

**Import a program's scope…** reads the file a platform gives you and adds its rules under a line saying where they came from. The file is read in your browser and sent nowhere. It understands:

- HackerOne's scope CSV (download it from the program's scope page) and its API JSON. Rows not eligible for submission become `!` exclusions.
- Program lists shaped like the public bounty-targets data, with `in_scope` and `out_of_scope` lists, using HackerOne's, Bugcrowd's, Intigriti's or YesWeHack's field names.
- Any other CSV with a column such as `identifier`, `target`, `endpoint` or `asset`, a JSON list, or a plain list (one asset per line; `!` or "(out of scope)" marks an exclusion).

A URL becomes its host name (`https://app.example.com/login` → `app.example.com`), and `*.example.com` stays as it is. A range keeps its prefix. An asset listed both in and out is kept out. Anything that can't be a rule is added as a comment that says why, so nothing is lost and nothing is widened:

```
# From scope.csv (HackerOne CSV): 12 in, 2 out, 3 skipped
...
# skipped com.example.android: an Android app
# skipped *.example.*: a wildcard in the middle or at the end can't be matched
# skipped 2001:db8::/32: IPv6 isn't in scope rules yet
```

Look the rules over after an import: they decide what **Run scan** may do.

### Scans stay inside it

A scan you start from **Run scan** must be inside the set's scope rules, checked by Lattice's server before anything starts. A target no rule covers, or one an exclusion takes out, is refused with the rule quoted. A BBOT scan of a name needs `*.name` too, since BBOT looks for the names under it, and the exclusions under it are passed to BBOT as its blacklist. Private and local addresses are allowed whatever the rules say. If a line can't be read, no scan starts until it's fixed, since a mistyped exclusion must never let more through.

Scope rules only narrow what you may do: you still tick the permission box. (The [scope file](watches.md#scan-watches-lattice-runs-the-scans) named with `LATTICE_SCOPE` is different: it is the permission, for watches and for hand scans when it is set.) With no scope rules, nothing changes.

The [origin search](world-map.md) leaves alone any name or address your scope rules exclude.

## The program's rate and header

Many programs cap how many requests a second you may send, and ask for a header on every request (often `X-Bug-Bounty: <your handle>`, or a User-Agent naming you). Add them to the scope rules as two more lines:

```
@rate 5
@header X-Bug-Bounty: yourhandle
```

They travel with the scope rules (in the set, a project, a backup and a shared map). The line under **Start** in **Run scan** shows the command with them in it, and says plainly what a tool can't do. Each tool gets them as far as it can:

| | Rate | Header |
|---|---|---|
| Built-in scanner | Every ping, port check and page read waits its turn | Sent with every page it reads; a User-Agent takes the place of Lattice's own |
| nmap | `--max-rate` (packets a second) | Only a User-Agent, and only with the **Certificates and page titles** profile (`--script-args http.useragent=…`). nmap has no way to add any other header, and says so |
| BBOT | BBOT has no requests-a-second setting, so Lattice runs at most that many of its web probes (httpx) at once instead, and says so | `-c web.http_headers={Name: 'value'}`, or `web.user_agent` for a User-Agent. BBOT adds it to the headers in your own BBOT settings |
| Lattice's own checks (the origin search) | Every request waits its turn | Sent with every request |

A header value can use letters, digits, spaces and punctuation, but no quotes or backslashes. `Host`, `Cookie`, `Authorization` and the headers that shape a request can't be set. A line Lattice can't read is shown under the box, and **Run** won't start a scan until it's fixed.

A [scan watch](watches.md#scan-watches-lattice-runs-the-scans) takes the same two settings as `rate` and `header` in `config.json`.

---

[← Back to the README](../README.md)
