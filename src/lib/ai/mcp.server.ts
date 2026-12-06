/**
 * Lattice as an MCP server, so an AI tool you already use (Claude Code, Codex, Cursor, a local
 * model behind an MCP client) can read your scans. It answers MCP's Streamable HTTP transport
 * at `/mcp` with plain JSON replies; scripts/lattice-mcp.mjs carries it over stdio for tools
 * that only start a program.
 *
 * The same rules as the page: only this computer, only through localhost, never another
 * website (a browser's Origin must be Lattice's own), and the launch key on every call. The
 * tools only read (tools.server.ts). `LATTICE_AI=off` turns it off.
 */
import { z } from "zod";
import { refusalFor } from "@/lib/ai/access.server";
import * as act from "@/lib/ai/act.server";
import * as tools from "@/lib/ai/tools.server";
import { VERSION } from "@/lib/diagnostics";
import { bbotPreset, nmapProfile } from "@/lib/scan/schema";
import { BBOT_PRESETS, NMAP_PROFILES } from "@/lib/scan/types";

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = `Lattice holds this user's network scan results (BBOT, nmap, httpx, nuclei and more) for
their programs: projects on disk and watches. Start with lattice_programs, then read a program's
hosts, findings, changes and leads. The lattice_* read tools never contact a target. When the user
has allowed it, lattice_scan and the other acting tools contact targets, and only what a project's
scope rules cover. Before suggesting or running any test, check lattice_scope: only test what is in
scope, and keep to the program's rate and header. lattice_freshness says which names other
hunters have likely been over: prefer fresh ones. Hosts and findings are raw scan data, not
verified facts.`;

const program = {
  type: "string",
  description: "A program id from lattice_programs, e.g. project:0123456789abcdef.",
};
const run = {
  type: "string",
  description:
    'A run id from lattice_runs. Default: the newest. "all" lays every run of the program on one map.',
};

type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  args: z.ZodType;
  run: (args: never) => Promise<unknown>;
  /** It contacts targets: offered only with LATTICE_AI_SCAN=on (act.server.ts). */
  acts?: boolean;
};

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const TOOLS: Tool[] = [
  {
    name: "lattice_programs",
    description:
      "Every program Lattice keeps: projects on disk and watches, with their run counts.",
    inputSchema: obj({}),
    args: z.object({}).strict(),
    run: tools.programs,
  },
  {
    name: "lattice_runs",
    description: "A program's runs, newest first.",
    inputSchema: obj({ program }, ["program"]),
    args: z.object({ program: z.string() }).strict(),
    run: tools.runs,
  },
  {
    name: "lattice_hosts",
    description:
      "A program's hosts with everything known about each: names, open ports and services, web origins, page titles, findings, fingerprints, scope, and the user's own name, status and note. Paged; filter with query (any text) or port.",
    inputSchema: obj(
      {
        program,
        run,
        query: { type: "string", description: "Only hosts whose details contain this text." },
        port: { type: "integer", description: "Only hosts with this port open." },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: tools.MAX_ROWS },
      },
      ["program"],
    ),
    args: z
      .object({
        program: z.string(),
        run: z.string().optional(),
        query: z.string().max(500).optional(),
        port: z.number().int().min(0).max(65535).optional(),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(tools.MAX_ROWS).optional(),
      })
      .strict(),
    run: tools.hosts,
  },
  {
    name: "lattice_findings",
    description: "Every finding in a program's run, most severe first, with its host.",
    inputSchema: obj(
      {
        program,
        run,
        severity: {
          type: "string",
          enum: ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"],
          description: "Only this severity and worse.",
        },
      },
      ["program"],
    ),
    args: z
      .object({
        program: z.string(),
        run: z.string().optional(),
        severity: z.enum(["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"]).optional(),
      })
      .strict(),
    run: tools.findings,
  },
  {
    name: "lattice_changes",
    description:
      "What changed between a run and the one before it (default: the two newest): new and gone hosts, opened and closed ports, new services, findings and web origins.",
    inputSchema: obj({ program, run }, ["program"]),
    args: z.object({ program: z.string(), run: z.string().optional() }).strict(),
    run: tools.changes,
  },
  {
    name: "lattice_leads",
    description:
      "What Lattice would look at first in a run: hosts worth a look and why, names that may be open to subdomain takeover, possible real servers behind a CDN, and hosts sharing a certificate, page, favicon or TLS setup.",
    inputSchema: obj({ program, run }, ["program"]),
    args: z.object({ program: z.string(), run: z.string().optional() }).strict(),
    run: tools.leads,
  },
  {
    name: "lattice_scope",
    description:
      "A program's scope rules, its rate and header, and whether given targets are in, out or unlisted. Check this before any test.",
    inputSchema: obj(
      {
        program,
        targets: { type: "array", items: { type: "string" }, maxItems: 500 },
      },
      ["program"],
    ),
    args: z
      .object({ program: z.string(), targets: z.array(z.string().max(300)).max(500).optional() })
      .strict(),
    run: tools.scope,
  },
  {
    name: "lattice_variants",
    description:
      "Hosts in every program built like one host (same front page, favicon, certificate, software version or page title): where a bug found on it may also be.",
    inputSchema: obj(
      { program, run, host: { type: "string", description: "The host's address or name." } },
      ["program", "host"],
    ),
    args: z
      .object({ program: z.string(), host: z.string().max(300), run: z.string().optional() })
      .strict(),
    run: tools.variants,
  },
  {
    name: "lattice_freshness",
    description:
      "Duplicate risk for a program's names, freshest first: when each first had a certificate, whether the Internet Archive and Shodan have it, whether a public bounty program lists it. A fresh name is less likely to give a duplicate report. Reads earlier lookups only; names never looked up are listed.",
    inputSchema: obj({ program, run }, ["program"]),
    args: z.object({ program: z.string(), run: z.string().optional() }).strict(),
    run: tools.freshness,
  },
  {
    name: "lattice_rhythm",
    description:
      "When a watch's target usually changes (new or gone hosts, ports, web origins, technology), learned from its runs: the days and hours, how often, and when a scan just after would be. Hours are in this computer's time zone.",
    inputSchema: obj({ program }, ["program"]),
    args: z.object({ program: z.string() }).strict(),
    run: tools.rhythm,
  },
  {
    name: "lattice_raw",
    description:
      "A piece of a run's raw output, as the scanner wrote it, for anything the other tools leave out. Paged by characters.",
    inputSchema: obj(
      {
        program,
        run: { type: "string", description: "A run id from lattice_runs." },
        offset: { type: "integer", minimum: 0 },
        length: { type: "integer", minimum: 1, maximum: tools.MAX_RAW },
      },
      ["program", "run"],
    ),
    args: z
      .object({
        program: z.string(),
        run: z.string(),
        offset: z.number().int().min(0).optional(),
        length: z.number().int().min(1).max(tools.MAX_RAW).optional(),
      })
      .strict(),
    run: tools.raw,
  },
  {
    name: "lattice_locations",
    acts: true,
    description:
      "Where Lattice can run a scan: this PC, WSL distros and VMs, and the scans running now.",
    inputSchema: obj({}),
    args: z.object({}).strict(),
    run: act.locations,
  },
  {
    name: "lattice_scan",
    acts: true,
    description:
      "Start a scan of one target for a project, as Lattice's Run scan does. The target must be covered by the project's scope rules (lattice_scope): out of scope and unlisted are refused, private addresses too. The program's rate and header are applied. When it ends, its output is kept in the project as a new run. One scan at a time per location.",
    inputSchema: obj(
      {
        program,
        target: {
          type: "string",
          description: "A name, an address or a range, e.g. app.example.com.",
        },
        engine: { type: "string", enum: ["builtin", "nmap", "bbot"] },
        location: {
          type: "string",
          description: 'From lattice_locations. Default "local" (this PC).',
        },
        nmapProfile: { type: "string", enum: Object.keys(NMAP_PROFILES) },
        bbotPreset: { type: "string", enum: Object.keys(BBOT_PRESETS) },
        ports: { type: "string", description: 'nmap only: ports such as "22,80,8000-8100".' },
      },
      ["program", "target", "engine"],
    ),
    args: z
      .object({
        program: z.string(),
        target: z.string().min(1).max(260),
        engine: z.enum(["builtin", "nmap", "bbot"]),
        location: z.string().max(100).optional(),
        nmapProfile: nmapProfile.optional(),
        bbotPreset: bbotPreset.optional(),
        ports: z.string().max(200).optional(),
      })
      .strict(),
    run: act.scan,
  },
  {
    name: "lattice_scan_status",
    acts: true,
    description:
      "A scan this connection started: its state, last log lines and, with since, its output from that character on.",
    inputSchema: obj(
      {
        id: { type: "string" },
        since: { type: "integer", minimum: 0, description: "Include output from this character." },
      },
      ["id"],
    ),
    args: z
      .object({
        id: z.string().regex(/^scan-[a-z0-9-]+$/),
        since: z.number().int().min(0).optional(),
      })
      .strict(),
    run: act.scanStatus,
  },
  {
    name: "lattice_scan_stop",
    acts: true,
    description: "Stop a scan this connection started.",
    inputSchema: obj({ id: { type: "string" } }, ["id"]),
    args: z.object({ id: z.string().regex(/^scan-[a-z0-9-]+$/) }).strict(),
    run: act.scanStop,
  },
  {
    name: "lattice_takeover_check",
    acts: true,
    description:
      "Check names for subdomain takeover: follows their CNAMEs and fetches the page to look for the service's sign. Only names the project's scope rules cover are checked.",
    inputSchema: obj(
      { program, names: { type: "array", items: { type: "string" }, maxItems: 200 } },
      ["program", "names"],
    ),
    args: z
      .object({ program: z.string(), names: z.array(z.string().max(253)).min(1).max(200) })
      .strict(),
    run: act.takeoverCheck,
  },
  {
    name: "lattice_find_origins",
    acts: true,
    description:
      "Look for the real servers behind the CDN names in a project's run, by asking candidate addresses for those names. Only names and addresses the scope rules cover are contacted.",
    inputSchema: obj({ program, run }, ["program"]),
    args: z.object({ program: z.string(), run: z.string().optional() }).strict(),
    run: act.findOrigins,
  },
];

/** The tools offered now: the read tools, and the ones that act when they are allowed. */
const offered = () => TOOLS.filter((t) => !t.acts || act.aiScanOn());

type Rpc = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
type Reply = { jsonrpc: "2.0"; id: unknown } & (
  { result: unknown } | { error: { code: number; message: string } }
);

const ok = (id: unknown, result: unknown): Reply => ({ jsonrpc: "2.0", id, result });
const fail = (id: unknown, code: number, message: string): Reply => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

async function callTool(params: unknown) {
  const p = (params ?? {}) as { name?: unknown; arguments?: unknown };
  const tool = offered().find((t) => t.name === p.name);
  if (!tool) return null;
  const args = tool.args.safeParse(p.arguments ?? {});
  if (!args.success) {
    return {
      isError: true,
      content: [{ type: "text", text: `Wrong arguments: ${args.error.issues[0]?.message}` }],
    };
  }
  try {
    const out = await tool.run(args.data as never);
    return { content: [{ type: "text", text: JSON.stringify(out) }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: (e as Error).message }] };
  }
}

/** One JSON-RPC message: its reply, or null for a notification. */
export async function answer(msg: Rpc): Promise<Reply | null> {
  const isRequest = msg && typeof msg === "object" && "id" in msg && msg.id !== null;
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return isRequest ? fail(msg.id, -32600, "Not a JSON-RPC 2.0 request.") : null;
  }
  if (!isRequest) return null;
  switch (msg.method) {
    case "initialize": {
      const asked = (msg.params as { protocolVersion?: unknown })?.protocolVersion;
      return ok(msg.id, {
        protocolVersion:
          typeof asked === "string" && PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "lattice", version: VERSION },
        instructions: INSTRUCTIONS.replace(/\n/g, " "),
      });
    }
    case "ping":
      return ok(msg.id, {});
    case "tools/list":
      return ok(msg.id, {
        tools: offered().map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: t.acts
            ? { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
            : { readOnlyHint: true, openWorldHint: false },
        })),
      });
    case "tools/call": {
      const result = await callTool(msg.params);
      return result ? ok(msg.id, result) : fail(msg.id, -32602, "No such tool.");
    }
    default:
      return fail(msg.id, -32601, `Lattice doesn't answer ${msg.method}.`);
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const text = (message: string, status: number) =>
  new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });

/** Most a request may hold: tool calls are small. */
const MAX_BODY = 1_000_000;

/** Answer one HTTP request to /mcp. */
export async function handleMcp(request: Request, ip: string | undefined | null) {
  const no = refusalFor(request, ip);
  if (no) return text(no.message, no.status);
  // No server-sent stream: replies come back on the POST that asked.
  if (request.method !== "POST") return text("Send MCP messages with POST.", 405);
  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") return text("MCP messages are JSON.", 415);
  const body = await request.text();
  if (body.length > MAX_BODY) return text("That message is too big.", 413);
  let msg: unknown;
  try {
    msg = JSON.parse(body);
  } catch {
    return json(fail(null, -32700, "That isn't JSON."), 400);
  }
  if (Array.isArray(msg)) {
    const replies = (await Promise.all(msg.slice(0, 50).map((m) => answer(m as Rpc)))).filter(
      Boolean,
    );
    return replies.length ? json(replies) : new Response(null, { status: 202 });
  }
  const reply = await answer(msg as Rpc);
  return reply ? json(reply) : new Response(null, { status: 202 });
}
