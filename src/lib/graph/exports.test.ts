import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dictFrom } from "@/lib/dict";
import {
  csvCell,
  exportCaption,
  exportFilename,
  findingItems,
  findingMarkdown,
  findingRecords,
  findingsCsv,
  serviceItems,
  serviceRecords,
  servicesCsv,
  toCsv,
  toJson,
} from "@/lib/graph/exports";
import { hostRows, type HostFinding, type HostRow } from "@/lib/graph/hosttable";
import { parseNmap } from "@/lib/graph/nmap";
import type { ScopeMap } from "@/lib/graph/scope";

function host(over: Partial<HostRow> & { address: string }): HostRow {
  return {
    id: `ip:${over.address}`,
    isIp: true,
    label: over.address,
    names: [],
    ports: [],
    services: {},
    web: [],
    titles: [],
    findings: [],
    ...over,
  };
}

function found(over: Partial<HostFinding> = {}): HostFinding {
  return { id: "finding:1", title: "Weak thing", severity: "HIGH", detail: "It is weak.", ...over };
}

/** The records as rows of a parsed CSV (a small RFC 4180 reader, for checking what we wrote). */
function readCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const body = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (quoted) {
      if (c === '"' && body[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\r" && body[i + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 1;
    } else cell += c;
  }
  return rows;
}

describe("CSV cells", () => {
  it("quotes commas, quotes and line breaks, and doubles the quotes", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("one\ntwo")).toBe('"one\ntwo"');
    expect(csvCell("one\r\ntwo")).toBe('"one\r\ntwo"');
    expect(csvCell(443)).toBe("443");
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
  });

  it.each(["=", "+", "-", "@", "\t", "\r"])("neutralises a cell starting with %j", (start) => {
    const cell = csvCell(`${start}1+1`);
    const text = cell.startsWith('"') ? cell.slice(1) : cell;
    expect(text.startsWith(`'${start}`)).toBe(true);
  });

  it("leaves a cell that merely contains those characters alone", () => {
    expect(csvCell("a=b")).toBe("a=b");
    expect(csvCell("x-ray@example.com")).toBe("x-ray@example.com");
    expect(csvCell("'=already")).toBe("'=already");
  });

  it("neutralises the classic payload, and keeps it in one cell", () => {
    const payload = "=cmd|' /C calc'!A0";
    expect(csvCell(payload)).toBe(`'${payload}`);
    const csv = toCsv(["host"], [[payload]]);
    expect(readCsv(csv)).toEqual([["host"], [`'${payload}`]]);
  });

  it("starts with a byte order mark and ends every row, the last too, with CRLF", () => {
    const csv = toCsv(["a", "b"], [["1", "2"]]);
    expect(csv).toBe("\uFEFFa,b\r\n1,2\r\n");
  });

  it("treats headers like any other cell", () => {
    expect(toCsv(["=evil", "ok"], [])).toBe("\uFEFF'=evil,ok\r\n");
  });
});

describe("services", () => {
  const scope: ScopeMap = { "192.0.2.20": "out", "192.0.2.10": "in" };
  const hosts = [
    host({
      address: "192.0.2.10",
      label: "www.example.com",
      names: ["www.example.com", "mail.example.com"],
      ports: [22, 443],
      services: { 22: "OpenSSH 9.6" },
      protocols: { 22: "tcp", 443: "tcp" },
    }),
    host({ address: "192.0.2.20", ports: [3306], services: { 3306: "MySQL 8.0" } }),
    host({ address: "198.51.100.7", ports: [53], protocols: { 53: "udp" } }),
  ];

  it("has one row per open port with host, names, protocol, service and scope", () => {
    const { records } = serviceRecords(serviceItems(hosts), scope, true);
    expect(records).toHaveLength(4);
    expect(records[0]).toEqual({
      host: "www.example.com",
      address: "192.0.2.10",
      names: ["www.example.com", "mail.example.com"],
      port: 22,
      protocol: "tcp",
      service: "OpenSSH 9.6",
      scope: "in",
    });
    expect(records[1]).toMatchObject({ port: 443, service: "", protocol: "tcp" });
    expect(records[2]).toMatchObject({ address: "192.0.2.20", protocol: "", scope: "out" });
    expect(records[3]).toMatchObject({
      address: "198.51.100.7",
      protocol: "udp",
      scope: "unlisted",
    });
  });

  it("leaves out-of-scope hosts out, and counts them, unless asked for", () => {
    const left = serviceRecords(serviceItems(hosts), scope);
    expect(left.records.map((r) => r.address)).not.toContain("192.0.2.20");
    expect(left.outOfScope).toBe(1);
    expect(servicesCsv(left.records)).not.toContain("192.0.2.20");
    expect(serviceRecords(serviceItems(hosts), scope, true)).toMatchObject({ outOfScope: 0 });
    expect(exportCaption(1, false)).toBe("1 out of scope left out");
    expect(exportCaption(0, true)).toBe("out-of-scope included");
    expect(exportCaption(0, false)).toBe("");
  });

  it("writes a header and one CSV row per service, names joined", () => {
    const rows = readCsv(servicesCsv(serviceRecords(serviceItems(hosts), scope).records));
    expect(rows[0]).toEqual(["host", "address", "names", "port", "protocol", "service", "scope"]);
    expect(rows[1]).toEqual([
      "www.example.com",
      "192.0.2.10",
      "www.example.com; mail.example.com",
      "22",
      "tcp",
      "OpenSSH 9.6",
      "in",
    ]);
    expect(rows).toHaveLength(4);
  });

  it("writes JSON as plain objects with typed fields", () => {
    const json = toJson(serviceRecords(serviceItems(hosts), scope).records);
    const back = JSON.parse(json);
    expect(Array.isArray(back)).toBe(true);
    expect(Object.keys(back[0])).toEqual([
      "host",
      "address",
      "names",
      "port",
      "protocol",
      "service",
      "scope",
    ]);
    expect(back[0].port).toBe(22);
    expect(back[0].names).toEqual(["www.example.com", "mail.example.com"]);
    expect(Object.getPrototypeOf(back[0])).toBe(Object.prototype);
  });

  it("keeps __proto__ and constructor as ordinary host names", () => {
    const odd = [
      host({ address: "__proto__", ports: [80], services: { 80: "constructor" } }),
      host({ address: "constructor", ports: [8080], names: ["toString"] }),
    ];
    const { records } = serviceRecords(serviceItems(odd), { __proto__: "out" } as ScopeMap, false);
    expect(records.map((r) => r.address)).toEqual(["__proto__", "constructor"]);
    expect(records[0].scope).toBe("unlisted");
    const back = JSON.parse(toJson(records));
    expect(back[0].address).toBe("__proto__");
    expect(back[0].service).toBe("constructor");
    expect(back[1].names).toEqual(["toString"]);
    const rows = readCsv(servicesCsv(records));
    expect(rows[1][1]).toBe("__proto__");
    expect(rows[2][1]).toBe("constructor");
  });

  it("marks only a real mark as out of scope, not an inherited key", () => {
    const odd = [host({ address: "constructor", ports: [80] })];
    expect(serviceRecords(serviceItems(odd), {}, false).records).toHaveLength(1);
    const marked: ScopeMap = dictFrom([["constructor", "out" as const]]);
    expect(serviceRecords(serviceItems(odd), marked, false).records).toHaveLength(0);
  });

  it("neutralises a formula in a host name, a name or a banner, in every column", () => {
    const payload = "=cmd|' /C calc'!A0";
    const evil = [
      host({
        address: payload,
        label: payload,
        names: [payload, "+SUM(1)"],
        ports: [80],
        services: { 80: "@banner" },
      }),
    ];
    const csv = servicesCsv(serviceRecords(serviceItems(evil), {}).records);
    const [, row] = readCsv(csv);
    expect(row[0]).toBe(`'${payload}`);
    expect(row[1]).toBe(`'${payload}`);
    expect(row[2]).toBe(`'${payload}; +SUM(1)`);
    expect(row[5]).toBe("'@banner");
    // Only the first name leads a cell: a later one is inside text, after the "; ".
    for (const cell of row) expect(cell).not.toMatch(/^[=+\-@\t\r]/);
  });

  it("keeps line breaks in one cell", () => {
    const rows = readCsv(
      servicesCsv(
        serviceRecords(
          serviceItems([host({ address: "192.0.2.1", ports: [1], services: { 1: "a,b\r\nc" } })]),
          {},
        ).records,
      ),
    );
    // Controls are cleaned out of a one-line value, so the break becomes a space.
    expect(rows[1][5]).toBe("a,b  c");
    expect(rows).toHaveLength(2);
  });
});

describe("findings", () => {
  const hosts = [
    host({
      address: "192.0.2.10",
      label: "www.example.com",
      findings: [
        found({
          title: "Exposed admin",
          severity: "CRITICAL",
          detail: 'Line one\nLine two, with a comma and a "quote"',
          cves: ["CVE-2024-0001"],
          url: "https://www.example.com/admin",
        }),
      ],
    }),
    host({
      address: "192.0.2.20",
      findings: [
        found({
          id: "finding:2",
          title: "Old OpenSSH",
          detail: "Affected by cve-2023-38408.",
          port: "22/tcp",
        }),
      ],
    }),
  ];
  const scope: ScopeMap = { "192.0.2.20": "out" };

  it("has host, title, severity, detail, CVEs, location and scope", () => {
    const { records } = findingRecords(findingItems(hosts), scope, true);
    expect(records[0]).toEqual({
      host: "www.example.com",
      address: "192.0.2.10",
      title: "Exposed admin",
      severity: "CRITICAL",
      detail: 'Line one\nLine two, with a comma and a "quote"',
      cves: ["CVE-2024-0001"],
      location: "https://www.example.com/admin",
      scope: "unlisted",
    });
    // A CVE named only in the text is found too, in upper case.
    expect(records[1]).toMatchObject({
      cves: ["CVE-2023-38408"],
      location: "22/tcp",
      scope: "out",
    });
  });

  it("leaves out-of-scope hosts out unless asked for", () => {
    const left = findingRecords(findingItems(hosts), scope);
    expect(left.records).toHaveLength(1);
    expect(left.outOfScope).toBe(1);
    expect(findingsCsv(left.records)).not.toContain("Old OpenSSH");
  });

  it("round-trips multi-line details through CSV and keeps JSON plain", () => {
    const { records } = findingRecords(findingItems(hosts), scope);
    const rows = readCsv(findingsCsv(records));
    expect(rows[0]).toEqual([
      "host",
      "address",
      "title",
      "severity",
      "detail",
      "cves",
      "location",
      "scope",
    ]);
    expect(rows[1][4]).toBe('Line one\nLine two, with a comma and a "quote"');
    expect(JSON.parse(toJson(records))).toEqual(records);
  });

  it("neutralises formulas in a finding title and detail", () => {
    const evil = [
      host({
        address: "192.0.2.1",
        findings: [found({ title: "=1+1", detail: "-2+3\nsecond" })],
      }),
    ];
    const [, row] = readCsv(findingsCsv(findingRecords(findingItems(evil), {}).records));
    expect(row[2]).toBe("'=1+1");
    expect(row[4]).toBe("'-2+3\nsecond");
  });
});

describe("a finding as Markdown", () => {
  const h = host({ address: "192.0.2.10", label: "www.example.com" });

  it("has title, severity, host, URL, CVEs and detail", () => {
    const md = findingMarkdown(
      h,
      found({
        title: "Exposed admin",
        severity: "HIGH",
        detail: "The admin page answers without a login.",
        cves: ["CVE-2024-0001", "CVE-2024-0002"],
        url: "https://www.example.com/admin",
      }),
    );
    expect(md).toBe(
      [
        "### Exposed admin",
        "",
        "- **Severity:** HIGH",
        "- **Host:** `www.example.com` (`192.0.2.10`)",
        "- **URL:** `https://www.example.com/admin`",
        "- **CVE:** CVE-2024-0001, CVE-2024-0002",
        "",
        "The admin page answers without a login.",
        "",
      ].join("\n"),
    );
  });

  it("names the port when there is no URL, and leaves out CVEs and detail that aren't there", () => {
    const md = findingMarkdown(
      host({ address: "192.0.2.10" }),
      found({ detail: "", port: "22/tcp" }),
    );
    expect(md).toBe(
      [
        "### Weak thing",
        "",
        "- **Severity:** HIGH",
        "- **Host:** `192.0.2.10`",
        "- **Port:** `22/tcp`",
        "",
      ].join("\n"),
    );
  });

  it("cannot be made to add links, headings, HTML or code by what the scan said", () => {
    const md = findingMarkdown(
      host({ address: "192.0.2.10", label: "`evil`\nhost" }),
      found({
        title: "[click](https://evil.example) <b>hi</b> *x*",
        detail: "# Heading\n- item\n> quote\n<script>alert(1)</script>\n[a](b)\n1. one",
        url: "https://a.example/`x`",
      }),
    );
    expect(md).toContain("### \\[click\\](https://evil.example) \\<b\\>hi\\</b\\> \\*x\\*");
    expect(md).not.toMatch(/^# /m);
    expect(md).toContain("\\# Heading\n\\- item\n\\> quote\n\\<script\\>");
    expect(md).toContain("\\[a\\](b)\n\\1. one");
    expect(md).not.toMatch(/(^|[^\\])<[a-z]/i);
    // Backticks in a host or URL cannot close the code span early.
    expect(md).toContain("``" + " https://a.example/`x` " + "``");
    expect(md).toContain("`` `evil`  host ``".replace("  ", " "));
  });
});

describe("file names", () => {
  it("are lattice-<what>-<date>.<ext>", () => {
    const day = new Date(2026, 11, 5, 10, 0, 0);
    expect(exportFilename("services", "csv", day)).toBe("lattice-services-2026-12-05.csv");
    expect(exportFilename("findings", "json", day)).toBe("lattice-findings-2026-12-05.json");
  });
});

describe("from a real scan", () => {
  it("carries protocols, CVE ids and the port through the host table", () => {
    const r = parseNmap(
      readFileSync(new URL("./fixtures/nmap-vulners.xml", import.meta.url), "utf8"),
    );
    if (!r.ok) throw new Error("expected ok");
    const rows = hostRows(r.graph);
    const services = serviceRecords(serviceItems(rows), {}).records;
    expect(services.length).toBeGreaterThan(0);
    expect(services.every((s) => s.protocol === "tcp")).toBe(true);
    const findings = findingRecords(findingItems(rows), {}).records;
    expect(findings.some((f) => f.cves.includes("CVE-2023-38408"))).toBe(true);
    expect(findings.find((f) => f.cves.length)?.location).toMatch(/^\d+\/tcp$/);
  });
});
