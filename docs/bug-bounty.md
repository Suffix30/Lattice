[← Back to the README](../README.md)

# Bug bounty work

Lattice can keep you inside a program's rules (what you may touch, how fast, and with which header) points out names that may be open to subdomain takeover, links hosts that share a certificate or a page, and finds hosts in your other programs built like one where you found something. Only scan systems you own or have written permission to test.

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
| Lattice's own checks (the origin search, the takeover check) | Every request waits its turn | Sent with every request |

A header value can use letters, digits, spaces and punctuation, but no quotes or backslashes. `Host`, `Cookie`, `Authorization` and the headers that shape a request can't be set. A line Lattice can't read is shown under the box, and **Run** won't start a scan until it's fixed.

A [scan watch](watches.md#scan-watches-lattice-runs-the-scans) takes the same two settings as `rate` and `header` in `config.json`.

## Subdomain takeover

A name that points (CNAME) at a hosting service keeps pointing there after the site on the service is deleted. On many services anyone can then create a site under that name and serve pages on the program's domain. Lattice knows about 30 such services (S3, GitHub Pages, Heroku, Azure, Shopify, Netlify, Zendesk and more) by their domains and by the page each shows for a site nobody has. The list comes from public research and is never complete; services change their rules.

**From the scans you already have**, with no requests: BBOT writes where each name points, and so does httpx with `-cname`. Lattice adds the CNAME to the name's details, and for each name pointing at a service on the list it shows one of:

- **Likely open:** the name had no address and the service gives a missing name to whoever asks for it (Heroku, Azure, Elastic Beanstalk). Lattice adds a medium finding, *Possible subdomain takeover (Heroku)*, so it shows in **Worth a look**, in **Changes** when a re-scan finds it, in a watch's webhook message and in the report. A takeover reported by BBOT's `baddns` module or a nuclei template counts as likely too.
- **To check:** the name points at a service on the list, but whether the site there still exists takes a look at the page.

Names that are likely open get a red ring on the graph. Press **Try a sample** on the empty first screen and look at `promo.northwind.example` to see one (its Heroku app was deleted in the last run); `docs.northwind.example` is one to check.

**Checking them:** open **Nodes → Takeover**, tick that you have permission and press **Check**. For each name Lattice follows its CNAME chain and looks at where it ends: a name that doesn't exist (NXDOMAIN) on a service that gives names away, or a page with the service's "no such site" text, is **likely open**; a real site is **in use**; a name that no longer points at a service on the list is **no longer a lead**. Each answer says what was seen, and the name's details show the chain and what to do next. The check asks DNS about each name and sends one or two web requests to it, keeping to the program's rate and header. It leaves alone names your scope rules exclude, doesn't fetch a name that resolves to a private address, checks up to 200 names at a time and stops after a minute. `LATTICE_SCAN=off` turns it off.

Lattice only looks. It never creates anything on a service. To confirm a lead, see whether the name it points at can be created with your own account, following the program's rules; programs usually want that proof without serving content to their users. Shopify, Fastly, Netlify, Vercel, Webflow and Unbounce only sometimes let a name be taken, and the answer says so.

## Hidden links

Two hosts that present the same certificate, serve the same front page, show the same favicon or answer TLS the same way (JARM) usually belong together, even when DNS doesn't say so. Lattice draws a dashed blue line between them. A name and the address it resolves to already belong together, so they get none; a group of ten draws nine lines, not forty-five.

The fingerprints come from what the scanners already recorded; nothing is sent to find them:

| From | Certificate | Front page | Favicon | TLS setup (JARM) |
|---|---|---|---|---|
| httpx JSON | with `-tls-grab` | with `-hash sha256` | with `-favicon` | with `-jarm` |
| nmap | the **Certificates and page titles** profile (ssl-cert) | | | |
| The built-in scanner | yes | yes, for a page under 64 KB | | |

BBOT's output.json leaves out its HTTP responses by default, so a BBOT run usually brings none; run httpx with those flags over its names and lay that on the same map ([Add a file to this map](getting-data-in.md)). The certificate is compared by its SHA-1, which all of them give. Each fingerprint is listed in its site's details. An empty page, an all-zero JARM and a missing favicon say nothing and are ignored. A fingerprint shared by more than 40 hosts is most likely a default page or a CDN's own certificate, so it isn't drawn; **Nodes → Look-alikes** says how many.

**Possible real server:** when a name behind a CDN shares its certificate, front page or favicon with an address outside the CDN, that address may be the server the CDN hides. It gets a dashed blue ring, it is listed first under **Look-alikes** and in **Worth a look**, and its details say which names it may serve. (A TLS setup alone is too common to say so.) Ask it for the name directly to be sure: **Find the real servers** on the [world map](world-map.md) does that. In the sample, the last run has `shop.northwind.example` behind a CDN and `198.51.100.23` with the same certificate; `api` and `staging` share a wildcard certificate.

Each host's details have a **Look-alikes** part listing what it shares and with whom; click a host to go to it.

## Variant hunting

A bug in one copy of a product is usually in every copy. When you find something on a host, its details have a **Variants** part: **Find variants** looks through every program you have saved for hosts built the same way, so you can try the same thing there, often before anyone else reports it.

It compares what each host's newest run recorded, and sends nothing anywhere:

| Shared | Counts for |
|---|---|
| Front page (SHA-256) | 5 |
| Favicon hash, certificate, software at the same version (`Apache httpd 2.4.49`) | 4 each |
| Page title | 2 |
| TLS setup (JARM), product without a version | 1 each |

A host needs 2 to be listed, so a product name or a JARM alone never is. A match shared by many hosts counts for less (the sixtieth `nginx 1.18.0` is not much of a lead), and default page titles (`404 Not Found`, `Welcome to nginx!`) are ignored. Each thing the host carries is a chip you can switch off before searching; after a search each chip says how many hosts share it.

It searches the map on screen, the newest run of every scan history this browser keeps, and the newest run of every scan history in your [projects on disk](using-lattice.md#keeping-your-work). A host that already has a finding of the same name is listed last, as already found there. **Copy the hosts to try** copies the rest, one per line, ready for nuclei or httpx. Hosts on the map on screen are links; the others say which program they are in.

Fingerprints and page titles are kept on the newest run of each history only, so a long history stays small; runs saved before this version have only their software to compare. In the sample, `jenkins.northwind.example` has a finding, and `build.northwind.example` (run 5) has the same favicon and page title and none yet.

## Duplicate risk

A finding on a host every hunter has looked at is likely a duplicate. **Nodes → Duplicate risk** says how picked over each name in the map is, from four public records, and lists the fresh ones first:

| Asked | What raises the risk |
|---|---|
| crt.sh (Certificate Transparency), or Cert Spotter when crt.sh doesn't answer | A certificate names it: up to 25 the older the first one is. None at all means tools that watch new certificates never saw it |
| The Internet Archive | It was archived: 10 in the last year, 20 before |
| Shodan's InternetDB, for its public addresses | Shodan knows the name 20, or has its address 10; 5 more if Shodan lists CVEs for it. A CDN's address says nothing about the name, so only the name counts there |
| The public bounty program lists ([bounty-targets-data](https://github.com/arkadiyt/bounty-targets-data)) | A public program names it 30, or covers it with a wildcard 15 |

Under 30 is **Fresh**, under 60 **Some eyes**, the rest **Picked over**. A source that doesn't answer keeps what it said last time; if it never has, that part is left out of the score and the label gets a `?`. crt.sh is often down, so Cert Spotter is asked in its place, and the Internet Archive can take most of a minute. It is a hint for where to look first, not a measure: a fresh name can still have been reported.

**Look up** sends each name to crt.sh (or Cert Spotter) and the Internet Archive and each of its public addresses to Shodan, and downloads the public lists from GitHub once a day (that download sends nothing). Nothing goes to the target, so it doesn't ask for permission to test; names your scope rules exclude, names only ever seen with private addresses, and internal names (`.local`, `.internal`…) are never sent. It looks up 50 at a time, those never looked up first; crt.sh is slow, so a batch takes a minute or two. What it finds is kept in Lattice's data folder for a week and shown again when the names are on the map, and a [connected AI tool](ai.md) can read it with `lattice_freshness`.

---

[← Back to the README](../README.md)
