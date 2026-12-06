import { describe, expect, it } from "vitest";
import { copyFor, hostPort, webUrl } from "@/lib/graph/nodemenu";
import { searchNodes } from "@/lib/graph/search";
import type { GraphNode } from "@/lib/graph/types";

const node = (id: string, kind: GraphNode["kind"], label = id): GraphNode => ({
  id,
  label,
  kind,
  zone: "",
  role: "",
  summary: "",
  facts: [],
  tags: [],
});

describe("the node menu", () => {
  it("copies what fits each kind of node", () => {
    expect(copyFor(node("ip:192.0.2.10", "host")).text).toBe("192.0.2.10");
    expect(copyFor(node("dns:www.example.com", "host")).text).toBe("www.example.com");
    expect(copyFor(node("port:www.example.com:3000/tcp", "port")).text).toBe(
      "www.example.com:3000",
    );
    expect(copyFor(node("web:https://www.example.com", "web")).text).toBe(
      "https://www.example.com/",
    );
    expect(copyFor(node("tech:nginx", "tech", "nginx"))).toEqual({
      label: "Copy the name",
      text: "nginx",
    });
  });

  it("puts an IPv6 address in brackets", () => {
    expect(hostPort("port:2001:db8::1:443/tcp")).toBe("[2001:db8::1]:443");
    expect(hostPort("ip:192.0.2.1")).toBeNull();
  });

  it("opens only http and https", () => {
    expect(webUrl(node("web:http://192.0.2.5:8080", "web"))).toBe("http://192.0.2.5:8080/");
    expect(webUrl(node("web:javascript:alert(1)", "web"))).toBeNull();
    expect(webUrl(node("web:file:///etc/passwd", "web"))).toBeNull();
    expect(webUrl(node("dns:www.example.com", "host"))).toBeNull();
  });
});

describe("near: in a search", () => {
  const nodes = [
    node("dns:a.example", "host"),
    node("port:a.example:443/tcp", "port"),
    node("web:https://a.example", "web"),
    node("dns:b.example", "host"),
  ];
  const links = [
    { source: "dns:a.example", target: "port:a.example:443/tcp" },
    { source: "port:a.example:443/tcp", target: "web:https://a.example" },
  ];

  it("finds a node and what is linked to it", () => {
    const r = searchNodes(nodes, "near:port:a.example:443/tcp", undefined, { links });
    expect(r?.map((n) => n.id)).toEqual([
      "dns:a.example",
      "port:a.example:443/tcp",
      "web:https://a.example",
    ]);
  });

  it("goes one step only", () => {
    const r = searchNodes(nodes, "near:dns:a.example", undefined, { links });
    expect(r?.map((n) => n.id)).toEqual(["dns:a.example", "port:a.example:443/tcp"]);
  });
});
