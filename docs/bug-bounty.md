[← Back to the README](../README.md)

# Bug bounty work

Lattice can help you with bug bounty work in five ways:

- **Keep you inside a program's rules:** what you may touch, how fast, and with which header.
- **Point out takeover risks:** names that may be open to subdomain takeover.
- **Link hosts that belong together:** hosts that share a certificate or a page.
- **Find variants:** hosts in your other programs built like one where you found something.
- **Keep screenshots of web pages:** only the ones you pick, kept again when they look different.

Only scan systems you own or have written permission to test.

## A program's scope

Each set of names and marks (chosen at the top of **Nodes**) has its own **Scope rules**. Use one set per program.

1. Open **Nodes → Scope rules**.
2. Paste the program's scope, one rule per line.

```
example.com
*.example.com
192.0.2.0/24
!dev.example.com
```

What each rule means:

| Rule                | Meaning                                        |
| ------------------- | ---------------------------------------------- |
| `example.com`       | That name only.                                |
| `*.example.com`     | The names under it (not `example.com` itself). |
| An address or range | Those addresses.                               |
| `!` in front        | Takes any of the above out. Out wins over in.  |

Every host on the map is then **in**, **out** or **unlisted**. Its details say which rule decided. See [Using the map](using-lattice.md) for marks and the **Scope** toggle.

### Importing it from the platform

**Import a program's scope…** reads the file a platform gives you. It adds the rules under a line saying where they came from. The file is read in your browser and sent nowhere.

It understands:

- **HackerOne:** the scope CSV (download it from the program's scope page) and its API JSON. Rows not eligible for submission become `!` exclusions.
- **Public bounty-targets data:** program lists with `in_scope` and `out_of_scope` lists, using HackerOne's, Bugcrowd's, Intigriti's or YesWeHack's field names.
- **Anything else:** any other CSV with a column such as `identifier`, `target`, `endpoint` or `asset`, a JSON list, or a plain list. In a plain list, one asset goes on each line, and `!` or "(out of scope)" marks an exclusion.

How assets are turned into rules:

- **URLs:** a URL becomes its host name (`https://app.example.com/login` → `app.example.com`).
- **Wildcards:** `*.example.com` stays as it is.
- **Ranges:** a range keeps its prefix.
- **In and out:** an asset listed both in and out is kept out.
- **Anything else:** anything that can't be a rule is added as a comment that says why. Nothing is lost and nothing is widened.

```
# From scope.csv (HackerOne CSV): 12 in, 2 out, 3 skipped
...
# skipped com.example.android: an Android app
# skipped *.example.*: a wildcard in the middle or at the end can't be matched
# skipped 2001:db8::/32: IPv6 isn't in scope rules yet
```

Look the rules over after an import. They decide what **Run scan** may do.

### Scans stay inside it

A scan you start from **Run scan** must be inside the set's scope rules. Lattice's server checks this before anything starts.

- **Not covered:** a target no rule covers, or one an exclusion takes out, is refused with the rule quoted.
- **BBOT:** a BBOT scan of a name needs `*.name` too, since BBOT looks for the names under it. The exclusions under it are passed to BBOT as its blacklist.
- **Private and local addresses:** these are allowed whatever the rules say.
- **Unreadable lines:** if a line can't be read, no scan starts until it's fixed. A mistyped exclusion must never let more through.
- **Permission:** scope rules only narrow what you may do. You still tick the permission box.
- **The scope file:** the [scope file](watches.md#scan-watches-lattice-runs-the-scans) named with `LATTICE_SCOPE` is different. It is the permission, for watches and for hand scans when it is set.
- **No scope rules:** nothing changes.
- **Origin search:** the [origin search](world-map.md) leaves alone any name or address your scope rules exclude.

## The program's rate and header

Many programs cap how many requests a second you may send. Many also ask for a header on every request. It is often `X-Bug-Bounty: <your handle>`, or a User-Agent naming you.

Add them to the scope rules as two more lines:

```
@rate 5
@header X-Bug-Bounty: yourhandle
```

- **They travel with the scope rules:** in the set, a project, a backup and a shared map.
- **Where to see them:** the line under **Start** in **Run scan** shows the command with them in it. It says plainly what a tool can't do.

### What each tool does with them

Each tool gets them as far as it can:

|                                                              | Rate                                                                                                                            | Header                                                                                                                                                                 |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Built-in scanner                                             | Every ping, port check and page read waits its turn                                                                             | Sent with every page it reads; a User-Agent takes the place of Lattice's own                                                                                           |
| nmap                                                         | `--max-rate` (packets a second)                                                                                                 | Only a User-Agent, and only with the **Certificates and page titles** profile (`--script-args http.useragent=…`). nmap has no way to add any other header, and says so |
| BBOT                                                         | BBOT has no requests-a-second setting, so Lattice runs at most that many of its web probes (httpx) at once instead, and says so | `-c web.http_headers={Name: 'value'}`, or `web.user_agent` for a User-Agent. BBOT adds it to the headers in your own BBOT settings                                     |
| Lattice's own checks (the origin search, the takeover check) | Every request waits its turn                                                                                                    | Sent with every request                                                                                                                                                |

### Limits on the header

- **Allowed:** a header value can use letters, digits, spaces and punctuation. No quotes or backslashes.
- **Not allowed:** `Host`, `Cookie`, `Authorization` and the headers that shape a request can't be set.
- **Unreadable lines:** a line Lattice can't read is shown under the box. **Run** won't start a scan until it's fixed.
- **Scan watches:** a [scan watch](watches.md#scan-watches-lattice-runs-the-scans) takes the same two settings as `rate` and `header` in `config.json`.

## Subdomain takeover

### How it happens

- **The cause:** a name that points (CNAME) at a hosting service keeps pointing there after the site on the service is deleted.
- **The risk:** on many services anyone can then create a site under that name. They can serve pages on the program's domain.
- **What Lattice knows:** about 30 such services (S3, GitHub Pages, Heroku, Azure, Shopify, Netlify, Zendesk and more). It knows them by their domains and by the page each shows for a site nobody has.
- **Caveat:** the list comes from public research and is never complete. Services change their rules.

### From the scans you already have

This needs no requests. BBOT writes where each name points, and so does httpx with `-cname`. Lattice adds the CNAME to the name's details. For each name pointing at a service on the list, it shows one of:

- **Likely open:** the name had no address and the service gives a missing name to whoever asks for it (Heroku, Azure, Elastic Beanstalk).
  - Lattice adds a medium finding, _Possible subdomain takeover (Heroku)_.
  - It shows in **Worth a look**, in **Changes** when a re-scan finds it, in a watch's webhook message and in the report.
  - A takeover reported by BBOT's `baddns` module or a nuclei template counts as likely too.
- **To check:** the name points at a service on the list, but whether the site there still exists takes a look at the page.

Names that are likely open get a red ring on the graph.

- **See it in the sample:** press **Try a sample** on the empty first screen.
- **Likely open:** look at `promo.northwind.example`. Its Heroku app was deleted in the last run.
- **To check:** `docs.northwind.example` is one to check.

### Checking them

1. Open **Nodes → Takeover**.
2. Tick that you have permission.
3. Press **Check**.

For each name, Lattice follows its CNAME chain and looks at where it ends:

| What it sees                                                                                                              | Answer               |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| A name that doesn't exist (NXDOMAIN) on a service that gives names away, or a page with the service's "no such site" text | **likely open**      |
| A real site                                                                                                               | **in use**           |
| A name that no longer points at a service on the list                                                                     | **no longer a lead** |

Each answer says what was seen. The name's details show the chain and what to do next.

How the check behaves:

- **Requests:** it asks DNS about each name and sends one or two web requests to it.
- **Rate and header:** it keeps to the program's rate and header.
- **Exclusions:** it leaves alone names your scope rules exclude.
- **Private addresses:** it doesn't fetch a name that resolves to a private address.
- **Limits:** it checks up to 200 names at a time and stops after a minute.
- **Turning it off:** `LATTICE_SCAN=off` turns it off.

### Confirming a lead

- **Lattice only looks:** it never creates anything on a service.
- **To confirm:** see whether the name it points at can be created with your own account, following the program's rules.
- **What programs want:** programs usually want that proof without serving content to their users.
- **Only sometimes:** Shopify, Fastly, Netlify, Vercel, Webflow and Unbounce only sometimes let a name be taken, and the answer says so.

## Hidden links

Two hosts usually belong together, even when DNS doesn't say so, if they:

- present the same certificate,
- serve the same front page,
- show the same favicon, or
- answer TLS the same way (JARM).

Lattice draws a dashed blue line between them.

- **Names and addresses:** a name and the address it resolves to already belong together, so they get none.
- **Groups:** a group of ten draws nine lines, not forty-five.

### Where the fingerprints come from

They come from what the scanners already recorded. Nothing is sent to find them.

| From                 | Certificate                                             | Front page                  | Favicon         | TLS setup (JARM) |
| -------------------- | ------------------------------------------------------- | --------------------------- | --------------- | ---------------- |
| httpx JSON           | with `-tls-grab`                                        | with `-hash sha256`         | with `-favicon` | with `-jarm`     |
| nmap                 | the **Certificates and page titles** profile (ssl-cert) |                             |                 |                  |
| The built-in scanner | yes                                                     | yes, for a page under 64 KB |                 |                  |

- **BBOT:** its output.json leaves out its HTTP responses by default, so a BBOT run usually brings none. Run httpx with those flags over its names and lay that on the same map ([Add a file to this map](getting-data-in.md)).
- **Certificates:** the certificate is compared by its SHA-1, which all of them give.
- **Where to see them:** each fingerprint is listed in its site's details.

### What is ignored

- **Empty values:** an empty page, an all-zero JARM and a missing favicon say nothing and are ignored.
- **Common ones:** a fingerprint shared by more than 40 hosts is most likely a default page or a CDN's own certificate, so it isn't drawn. **Nodes → Look-alikes** says how many.

### Possible real server

When a name behind a CDN shares its certificate, front page or favicon with an address outside the CDN, that address may be the server the CDN hides. (A TLS setup alone is too common to say so.)

- **How it shows:** it gets a dashed blue ring. It is listed first under **Look-alikes** and in **Worth a look**.
- **Details:** its details say which names it may serve.
- **To be sure:** ask it for the name directly. **Find the real servers** on the [world map](world-map.md) does that.
- **In the sample:** the last run has `shop.northwind.example` behind a CDN and `198.51.100.23` with the same certificate. `api` and `staging` share a wildcard certificate.

### Look-alikes in a host's details

Each host's details have a **Look-alikes** part listing what it shares and with whom. Click a host to go to it.

## Variant hunting

A bug in one copy of a product is usually in every copy. When you find something on a host, its details have a **Variants** part. **Find variants** looks through every program you have saved for hosts built the same way. You can then try the same thing there, often before anyone else reports it.

### What it compares

It compares what each host's newest run recorded. It sends nothing anywhere.

| Shared                                                                          | Counts for |
| ------------------------------------------------------------------------------- | ---------- |
| Front page (SHA-256)                                                            | 5          |
| Favicon hash, certificate, software at the same version (`Apache httpd 2.4.49`) | 4 each     |
| Page title                                                                      | 2          |
| TLS setup (JARM), product without a version                                     | 1 each     |

- **To be listed:** a host needs 2, so a product name or a JARM alone never is.
- **Common matches:** a match shared by many hosts counts for less (the sixtieth `nginx 1.18.0` is not much of a lead).
- **Default titles:** default page titles (`404 Not Found`, `Welcome to nginx!`) are ignored.
- **Chips:** each thing the host carries is a chip you can switch off before searching. After a search each chip says how many hosts share it.

### Where it searches

- **The map on screen.**
- **Scan histories in this browser:** the newest run of every one this browser keeps.
- **Projects on disk:** the newest run of every scan history in your [projects on disk](using-lattice.md#keeping-your-work).

### Reading the results

- **Already found:** a host that already has a finding of the same name is listed last, as already found there.
- **Copy the hosts to try:** copies the rest, one per line, ready for nuclei or httpx.
- **Links:** hosts on the map on screen are links. The others say which program they are in.

### What is kept

- **Newest run only:** fingerprints and page titles are kept on the newest run of each history only, so a long history stays small.
- **Older runs:** runs saved before this version have only their software to compare.
- **In the sample:** `jenkins.northwind.example` has a finding. `build.northwind.example` (run 5) has the same favicon and page title and none yet.

## Duplicate risk

A finding on a host every hunter has looked at is likely a duplicate. **Nodes → Duplicate risk** says how picked over each name in the map is, from four public records. It lists the fresh ones first.

![Duplicate risk for the sample's names: fresh ones first, then picked over](images/freshness.png)

### The four records

| Asked                                                                                                    | What raises the risk                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| crt.sh (Certificate Transparency), or Cert Spotter when crt.sh doesn't answer                            | A certificate names it: up to 25 the older the first one is. None at all means tools that watch new certificates never saw it                                   |
| The Internet Archive                                                                                     | It was archived: 10 in the last year, 20 before                                                                                                                 |
| Shodan's InternetDB, for its public addresses                                                            | Shodan knows the name 20, or has its address 10; 5 more if Shodan lists CVEs for it. A CDN's address says nothing about the name, so only the name counts there |
| The public bounty program lists ([bounty-targets-data](https://github.com/arkadiyt/bounty-targets-data)) | A public program names it 30, or covers it with a wildcard 15                                                                                                   |

### The labels

| Score    | Label           |
| -------- | --------------- |
| Under 30 | **Fresh**       |
| Under 60 | **Some eyes**   |
| The rest | **Picked over** |

### When a source is missing

- **No answer:** a source that doesn't answer keeps what it said last time.
- **Never answered:** if it never has, that part is left out of the score and the label gets a `?`.
- **crt.sh:** it is often down, so Cert Spotter is asked in its place.
- **Cert Spotter:** its free lookup lists only certificates still valid, not expired ones. So its answer is the oldest current certificate, which is the least the name's age can be: the reason says "older ones not checked". An earlier full answer from crt.sh is kept over it.
- **Internet Archive:** it can take most of a minute.
- **A hint, not a measure:** it shows where to look first. A fresh name can still have been reported.

### What Look up sends

**Look up** sends:

- each name to crt.sh (or Cert Spotter) and the Internet Archive;
- each of its public addresses to Shodan.

It also downloads the public lists from GitHub once a day. That download sends nothing.

- **Permission:** nothing goes to the target, so it doesn't ask for permission to test.
- **Never sent:** names your scope rules exclude, names only ever seen with private addresses, and internal names (`.local`, `.internal`…).
- **Batches:** it looks up 50 at a time, those never looked up first. crt.sh is slow, so a batch takes a minute or two.
- **What is kept:** what it finds is kept in Lattice's data folder for a week. It is shown again when the names are on the map.
- **AI tools:** a [connected AI tool](ai.md) can read it with `lattice_freshness`.

## Screenshots

Lattice can keep a picture of a web page, so you can see what is there without opening it, and see when it changes. Nothing is taken until you ask, and only of the pages you pick.

![A host's details with two kept screenshots of its page; the newer one looks different](images/screenshots.png)

### Taking them

- **From a host's details:** **Screenshots** lists the host's web pages (the web origins the scan found). Press **Take screenshots**.
- **From the table:** tick hosts, then press **Screenshots (N)** above the table to take all their pages.
- **From a scan watch:** name the pages in the watch's `screenshots` field (see [the fields](watches.md#the-fields)). Without the field, a watch takes none.
- **Permission:** by hand, you tick "I own these hosts or have permission to test them." each time.
- **Scope:** pages your scope rules exclude are left out, and the server checks them again. With a scope file (`LATTICE_SCOPE`), pages outside it are refused too. A watch needs a scope file for a public page, as its scans do.
- **Limits:** at most 25 pages at once, one batch at a time, 20 seconds a page and 5 minutes a batch.

### What the browser does

- **Which browser:** Chrome, Chromium or Edge already on the computer running Lattice. It runs headless, with a new empty profile each time that is deleted afterwards. Set `CHROME` to its path if Lattice doesn't find it.
- **Only the page's own host:** the page may load only from its own host name. Requests to anything else (fonts, analytics, CDNs) are held back, and the result says how many hosts were. A redirect to another name is followed only when that name is the same machine (it has the same address, such as a box's address sending you to `box.htb`) and your scope allows it. The result says when it was.
- **The program's rate and header** go with every request, as with a scan.
- **Certificate errors** are ignored, since test hosts often have bad certificates.
- **Apps that draw themselves:** after the page loads, Lattice waits until nothing has loaded for a moment (at most 10 seconds more), so a page built by its scripts isn't taken blank.
- **What is kept:** the top 1280×800 of the page as a JPEG, with its title and status.

### Pages only WSL reaches (Windows)

A lab VPN (Hack The Box, TryHackMe) is often connected inside a WSL distro such as Kali, and Windows has no route to the boxes. Lattice still takes their pictures:

- **How:** when Windows can't reach a page but a running distro can, Lattice runs a small proxy in that distro for the batch. The browser stays on Windows, and the page loads through the distro and its VPN. The result says **Loaded through** and the distro.
- **Which distro:** one whose `/etc/hosts` names the page, where you work on that box, else the first that reaches it.
- **Names:** they resolve in the distro, so a box name in Kali's `/etc/hosts` (`box.htb`) works.
- **The proxy:** it listens on `127.0.0.1` (WSL forwards it to Windows), connects only to the machines of the pages asked for, and stops when the batch ends. It needs `python3` in the distro.
- **Small packets:** it asks the box for small packets, since a VPN in WSL often can't carry full-size ones (see [Lab VPNs](running-scans.md#lab-vpns-hack-the-box-tryhackme)).
- **The check:** before a batch, Lattice tries one connection to each page from Windows, and from a running distro for those Windows can't reach.
- **Turning it off:** `LATTICE_SHOTS_VIA=off`.

### When a page changes

- **Kept again only when it looks different:** each picture gets a small fingerprint of how it looks. A page that hasn't changed keeps its one picture, and the details say when it last looked the same.
- **In the details:** **looks different** marks a page whose newest picture differs from the one before. Older pictures are under their dates. Click a picture to see it large.
- **From a watch:** the run log says what was taken, and the webhook names the pages that look different.

### What is kept

- **Where:** in Lattice's data folder, under `shots/` (see [The data folder](watches.md#the-data-folder)).
- **How much:** at most 500 MB, or `LATTICE_SHOTS_MB`. Older pictures of a page go first, then the pages not taken for longest.
- **Turning it off:** `LATTICE_SCAN=off` stops screenshots. Pictures already kept can still be seen.
- **Not here yet:** BBOT's own screenshots (its `gowitness` module) aren't shown.

---

[← Back to the README](../README.md)
