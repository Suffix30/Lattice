import type { HostRow } from "@/lib/graph/hosttable";

export type Kind = "host" | "port" | "web" | "tech" | "finding" | "mail" | "net";

export type Fact = { k: string; v: string };

export type GraphNode = {
  id: string;
  label: string;
  kind: Kind;
  zone: string;
  role: string;
  summary: string;
  facts: Fact[];
  tags: string[];
  /**
   * Open ports known on this host that are not drawn as nodes of their own (a scan too big
   * to draw port by port). Changes, the report and the world map read these as well.
   */
  ports?: number[];
  /** What runs on some of those ports (or on this port), e.g. 22 → "OpenSSH 9.6". */
  services?: Record<number, string>;
};

export type GraphLink = {
  source: string;
  target: string;
  label: string;
};

export type GraphData = {
  title: string;
  kicker: string;
  nodes: GraphNode[];
  links: GraphLink[];
  /**
   * Every host the run found, with its ports, services, web origins and findings, kept beside
   * the drawn nodes when the run was too big to draw whole. The host table (hosttable.ts)
   * reads this instead of the nodes when it is there, so Changes, the report, Copy as and the
   * table view still see every host. Absent when everything found is drawn.
   */
  hosts?: HostRow[];
};
