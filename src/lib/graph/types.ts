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
};
