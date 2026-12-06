/**
 * What the right-click menu on a node offers to copy and open. Hosts copy their address, ports
 * `host:port`, web pages their URL; anything else copies its label.
 */
import { addressFromId } from "@/lib/graph/labels";
import type { GraphNode } from "@/lib/graph/types";

export type NodeCopy = { label: string; text: string };

/** `port:host:443/tcp` → `host:443`, with an IPv6 address in brackets. Null if not a port id. */
export function hostPort(id: string): string | null {
  if (!id.startsWith("port:")) return null;
  const s = id.slice(5).replace(/\/[a-z]+$/i, "");
  const i = s.lastIndexOf(":");
  if (i <= 0) return null;
  const host = s.slice(0, i);
  const port = s.slice(i + 1);
  if (!/^\d{1,5}$/.test(port)) return null;
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
}

/** A web node's address, only when it is http or https, so nothing else is ever opened. */
export function webUrl(node: Pick<GraphNode, "id" | "kind">): string | null {
  if (node.kind !== "web" || !node.id.startsWith("web:")) return null;
  try {
    const u = new URL(node.id.slice(4));
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

export function copyFor(node: Pick<GraphNode, "id" | "kind" | "label">): NodeCopy {
  const address = addressFromId(node.id);
  if (address) return { label: "Copy the address", text: address };
  const hp = hostPort(node.id);
  if (hp) return { label: "Copy host:port", text: hp };
  const url = webUrl(node);
  if (url) return { label: "Copy the URL", text: url };
  return { label: "Copy the name", text: node.label };
}
