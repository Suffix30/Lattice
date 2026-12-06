# The globe and the world map

[← Back to the README](../README.md)

![Hosts placed on the globe](images/globe.png)

Lattice chooses the view from the data:

- A scan of **your own network** (private addresses like `192.168.x`, `10.x`) opens the **graph** — the network and everything on it.
- A scan or import of **public, internet-facing hosts** opens the **globe / world map**, with each host placed by its approximate location.

### Names and addresses

- **Where a name is placed:** at the public addresses it resolved to, up to 16 per name.
- **BBOT:** this holds even when BBOT reported those addresses only on the name itself, as it usually does.
- **In the details:** the addresses are listed as **Addresses** in the name's details.
- **Searching:** searching an address finds the names on it.
- **Private hosts:** they have no real-world location, so they stay on the graph.

## Where hosts are placed

![The flat world map, zoomed in on the hosts](images/map.png)

Each public address is placed to its city, from these sources in order:

| Order | Source                     | Notes                                                                                                                                               |
| ----- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | DB-IP's free city database | Lattice's server downloads it into its data folder the first time it is needed (about 130 MB). **Data → Locations** shows its month and updates it. |
| 2     | ip-api.com                 | For addresses the database doesn't know. On by default. Untick **Look up the rest online** to keep addresses on your machine.                       |
| 3     | The bundled country table  | Only if neither of the above places an address. The host's details say so.                                                                          |

### What you see

- **In the details:** the city, region and, from online lookups, the organisation show in the host's details.
- **City, not building:** an address only tells the city, never the building.
- **Nudged dots:** each dot is also nudged a few kilometres so hosts in one city don't stack.
- **Shaded circles:** zoom the map in past city level and each host gets one. It reaches about 25 km from its dot (300 km when only the country is known).
- **What the circle means:** it is the area the host may really be in, so a dot that lands on a building is never read as that building.

### CDNs and proxies

An address on a CDN or proxy (Cloudflare, Fastly, Akamai, CloudFront and others) is the provider's edge, not where the site runs. So Lattice marks it.

- **How it knows:** from the providers' published ranges, BBOT's tags (`cdn-*`, `waf-*`), or the organisation an online lookup names.
- **Providers that also sell servers:** some providers sell plain servers as well as a CDN (BBOT tags a Gcore VPS `cdn-gcore`). So a tag counts only for a provider that runs nothing but edges.
- **Ports an edge never answers on:** a host with these (SSH, mail, DNS and the like) is always treated as a server.
- **In the UI:** the host's details say which CDN. The **CDN** button above the map hides them all.

### Find the real servers

To find the **real servers** behind those names, open a CDN address and use **Find the real servers**.

- **How much it checks:** one press checks every in-scope name behind a CDN, 25 at a time. **Check the next** finishes a bigger scan.
- **Where candidates come from:** Lattice gathers addresses that might be the real server.
  - The scan's own addresses in the same domains that are not a CDN's.
  - The domain's MX hosts and SPF addresses.
  - Names that often skip the CDN, like `origin.` or `direct.`.
  - Where the network won't let it ask a DNS server for MX and TXT records directly, it asks Cloudflare's DNS over HTTPS.
- **How it tests them:** it asks each for the site directly (HTTPS with the name in SNI and the Host header).
- **What it reports:** an address whose certificate covers the name, or that serves the same page as the CDN, is **likely**. It is **confirmed** when both hold.
- **On the map:** found servers are placed there, each saying which names it serves.
- **Permission:** this sends requests to the target, so it asks for your permission first, like a scan.
- **Scope and limits:** it leaves alone any name or address your [scope rules](bug-bounty.md#a-programs-scope) exclude. It keeps to the program's `@rate` and `@header` when you've set them.

### Switching views and getting hosts on the map

- **Switching views:** you can do it by hand any time with the icons above the map. The fourth icon is the table.
- **Without a scan:** to put hosts on the world map, do one of these.
  - Import a Shodan/Censys export or a list of IPs.
  - Look up a public IP in **Nodes**.
  - Use **Locate my connection**.

---

[← Back to the README](../README.md)
