# The globe and the world map

[← Back to the README](../README.md)

![Hosts placed on the globe](images/globe.png)

Lattice chooses the view from the data:

- A scan of **your own network** (private addresses like `192.168.x`, `10.x`) opens the **graph** — the network and everything on it.
- A scan or import of **public, internet-facing hosts** opens the **globe / world map**, with each host placed by its approximate location.

A name is placed at the public addresses it resolved to (up to 16 per name), even when BBOT reported those addresses only on the name itself, as it usually does; the addresses are listed as **Addresses** in the name's details, and searching an address finds the names on it. Private hosts have no real-world location, so they stay on the graph.

## Where hosts are placed

![The flat world map, zoomed in on the hosts](images/map.png)

Each public address is placed to its city: first from DB-IP's free city database, which Lattice's server downloads into its data folder the first time it is needed (about 130 MB; **Data → Locations** shows its month and updates it), then, for addresses it doesn't know, from ip-api.com (on by default; untick **Look up the rest online** to keep addresses on your machine). Only if neither places an address does it fall back to the bundled country table, and its details say so. The city, region and, from online lookups, the organisation show in the host's details. An address only tells the city, never the building: each dot is also nudged a few kilometres so hosts in one city don't stack. Zoom the map in past city level and each host gets a shaded circle reaching about 25 km from its dot (300 km when only the country is known), the area it may really be in, so a dot that lands on a building is never read as that building.

An address on a CDN or proxy (Cloudflare, Fastly, Akamai, CloudFront and others) is the provider's edge, not where the site runs, so Lattice marks it: from the providers' published ranges, BBOT's tags (`cdn-*`, `waf-*`), or the organisation an online lookup names. Some providers sell plain servers as well as a CDN (BBOT tags a Gcore VPS `cdn-gcore`), so a tag counts only for a provider that runs nothing but edges, and a host with ports an edge never answers on (SSH, mail, DNS and the like) is always treated as a server. The host's details say which CDN, and the **CDN** button above the map hides them all.

To find the **real servers** behind those names, open a CDN address and use **Find the real servers**. One press checks every in-scope name behind a CDN, 25 at a time (**Check the next** finishes a bigger scan). Lattice gathers addresses that might be one (the scan's own addresses in the same domains that are not a CDN's, the domain's MX hosts and SPF addresses, and names that often skip the CDN, like `origin.` or `direct.`; where the network won't let it ask a DNS server for MX and TXT records directly, it asks Cloudflare's DNS over HTTPS), asks each for the site directly (HTTPS with the name in SNI and the Host header), and reports an address whose certificate covers the name or that serves the same page as the CDN, as **likely**, or **confirmed** when both hold. Found servers are placed on the map, each saying which names it serves. This sends requests to the target, so it asks for your permission first, like a scan. It leaves alone any name or address your [scope rules](bug-bounty.md#a-programs-scope) exclude, and keeps to the program's `@rate` and `@header` when you've set them. You can switch views by hand any time with the icons above the map; the fourth icon is the table. To put hosts on the world map without a scan, import a Shodan/Censys export or a list of IPs, look up a public IP in **Nodes**, or use **Locate my connection**.

---

[← Back to the README](../README.md)
