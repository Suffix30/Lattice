import { describe, expect, it } from "vitest";
import { parseBbot } from "@/lib/graph/bbot";
import { parseScan } from "@/lib/graph/import";
import { isList, listEvent, readList } from "@/lib/graph/plainlist";

describe("one line of a list", () => {
  it.each([
    ["app.example.com", "DNS_NAME", "app.example.com"],
    ["APP.Example.com.", "DNS_NAME", "app.example.com"],
    ["*.example.com", "DNS_NAME", "example.com"],
    ["192.0.2.7", "IP_ADDRESS", "192.0.2.7"],
    ["2001:db8::1", "IP_ADDRESS", "2001:db8::1"],
    ["app.example.com:8443", "OPEN_TCP_PORT", "app.example.com:8443"],
    ["192.0.2.7:22", "OPEN_TCP_PORT", "192.0.2.7:22"],
    ["[2001:db8::1]:443", "OPEN_TCP_PORT", "2001:db8::1:443"],
    ["https://app.example.com/login", "URL", "https://app.example.com/login"],
  ])("%s", (line, type, data) => {
    expect(listEvent(line)).toMatchObject({ type, data });
  });

  it("reads only the first word, as httpx and amass write them", () => {
    expect(listEvent("https://a.example.com [200] [Home]")?.type).toBe("URL");
    expect(listEvent("a.example.com (FQDN) --> a_record --> 192.0.2.1")?.data).toBe(
      "a.example.com",
    );
    expect(listEvent("b.example.com,")?.data).toBe("b.example.com");
  });

  it("gives a URL its host and port", () => {
    expect(listEvent("http://a.example.com/")).toMatchObject({ host: "a.example.com", port: 80 });
    expect(listEvent("https://a.example.com:8443/")).toMatchObject({ port: 8443 });
  });

  it.each([
    "hello",
    "Nmap scan report for host",
    "999.1.1.1",
    "a.example.com:99999",
    "a.example.com:0",
    "ftp://a.example.com",
    "javascript:alert(1)",
    "# a comment",
    "<xml>",
    "a_b.invalid_tld1",
  ])("skips %s", (line) => {
    expect(listEvent(line)).toBeNull();
  });
});

describe("a whole list", () => {
  const list = [
    "# from subfinder",
    "www.example.com",
    "api.example.com",
    "",
    "mail.example.com",
    "192.0.2.10:443",
    "https://shop.example.com/",
  ].join("\n");

  it("counts the lines that held something", () => {
    const read = readList(list);
    expect(read.lines).toBe(5 + 0);
    expect(isList(read)).toBe(true);
  });

  it("draws as a BBOT map, with ports and sites on their hosts", () => {
    const result = parseBbot(list);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const labels = result.graph.nodes.map((n) => n.id);
    expect(labels).toEqual(
      expect.arrayContaining([
        "dns:www.example.com",
        "dns:api.example.com",
        "ip:192.0.2.10",
        "port:192.0.2.10:443/tcp",
        "web:https://shop.example.com",
      ]),
    );
  });

  it("goes through the same door as a file import", () => {
    const result = parseScan("a.example.com\r\nb.example.com\r\n");
    expect(result.ok).toBe(true);
    expect(result.format).toBe("bbot");
  });

  it("is not tricked by prose or logs that happen to hold a name", () => {
    expect(isList(readList("Starting scan of example.com\nwrote the results\nall done\n"))).toBe(
      false,
    );
    const result = parseBbot("Starting scan of example.com\nwrote the results\nall done\n");
    expect(result.ok).toBe(false);
  });

  it("still says what to use when nothing is readable", () => {
    const result = parseBbot("hello\nworld");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/names, host:port pairs or URLs/);
  });
});
