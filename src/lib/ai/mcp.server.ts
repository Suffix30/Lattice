/**
 * Lattice as an MCP server, so an AI tool you already use (Claude Code, Codex, Cursor, a local
 * model behind an MCP client) can read your scans. It answers MCP's Streamable HTTP transport
 * at `/mcp` with plain JSON replies; scripts/lattice-mcp.mjs carries it over stdio for tools
 * that only start a program.
 *
 * The same rules as the page: only this computer, only through localhost, never another
 * website (a browser's Origin must be Lattice's own), and the launch key on every call. The
 * read tools only read (tools.server.ts); the ones that scan, look things up or change settings
 * (act.server.ts, manage.server.ts) are offered only with LATTICE_AI_SCAN=on. `LATTICE_AI=off`
 * turns it all off.
 */
import { z } from "zod";
import { refusalFor } from "@/lib/ai/access.server";
import * as act from "@/lib/ai/act.server";
import { GUIDE } from "@/lib/ai/guide";
import * as manage from "@/lib/ai/manage.server";
import * as tools from "@/lib/ai/tools.server";
import { VERSION } from "@/lib/diagnostics";
import { MAX_RATE, parseHeader } from "@/lib/scan/program";
import {
  bbotPreset,
  INTERFACE,
  locationId,
  nmapProfile,
  nmapTiming,
  skipText,
  sshUser,
} from "@/lib/scan/schema";
import { BBOT_PRESETS, NMAP_PROFILES, NMAP_TIMING } from "@/lib/scan/types";

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = `Lattice holds this user's network scan results (BBOT, nmap, httpx, nuclei and more) for
their programs: projects on disk and watches. Read lattice_guide first: it says everything Lattice
does and which tool does it. Then lattice_programs, and a program's hosts, findings, changes and
leads. The lattice_* read tools never contact a target. When Lattice was started with AI scanning
on, lattice_scan and the other acting tools contact targets: a fresh scan of whatever the user
asks for, even with nothing saved yet. The user runs Lattice on their own computer and answers for
what they scan, as with any scanner they run themselves: a scan or watch they ask for is one they
have said they may run, so start it without asking again. A project's scope rules are the user's
own list of what they may test, and Lattice refuses a project's scan they don't cover. The settings tools make projects, set scope rules, watches and the
webhook, as the page does. Hosts and findings are raw scan data, not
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
  /**
   * It contacts targets or outside services, or changes settings: offered only with
   * LATTICE_AI_SCAN=on (act.server.ts).
   */
  acts?: boolean;
  /** It only changes what is kept on this computer: no target or outside service hears of it. */
  local?: boolean;
  /** It removes something. */
  removes?: boolean;
};

/** A tool's answer as MCP content of its own (text and images), not one JSON text. */
type OwnContent = { mcpContent: unknown[] };
const isOwnContent = (out: unknown): out is OwnContent =>
  !!out && typeof out === "object" && Array.isArray((out as OwnContent).mcpContent);

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

/** A scan's other settings, as the Run panel has them. */
const scanExtras = {
  sshUser: { type: "string", description: "A VM location's login name." },
  timing: {
    type: "string",
    enum: Object.keys(NMAP_TIMING),
    description: "nmap only: slower than the profile's own (normal T3, polite T2).",
  },
  skip: {
    type: "string",
    description: "Addresses or ranges (nmap, builtin) or names (bbot) to leave alone.",
  },
  iface: { type: "string", description: "Send only through this network interface (a VPN)." },
  rate: {
    type: "integer",
    minimum: 1,
    maximum: MAX_RATE,
    description: "At most this many requests a second. A named project's own rate wins.",
  },
  header: {
    type: "string",
    description:
      'A header to send with every request, e.g. "X-Bug-Bounty: name". A named project\'s own wins.',
  },
};
const header = z
  .string()
  .max(270)
  .refine((h) => parseHeader(h).ok, "That header isn't one Lattice can send.");
const scanExtraArgs = {
  sshUser: sshUser.optional(),
  timing: nmapTiming.optional(),
  skip: skipText.optional(),
  iface: z.string().regex(INTERFACE).optional(),
};
const scanBase = {
  target: { type: "string", description: "A name, an address or a range, e.g. app.example.com." },
  engine: { type: "string", enum: ["builtin", "nmap", "bbot"] },
  location: { type: "string", description: 'From lattice_locations. Default "local" (this PC).' },
  nmapProfile: { type: "string", enum: Object.keys(NMAP_PROFILES) },
  bbotPreset: { type: "string", enum: Object.keys(BBOT_PRESETS) },
  ports: { type: "string", description: 'nmap only: ports such as "22,80,8000-8100".' },
};
const ips = { type: "array", items: { type: "string" }, minItems: 1 };
const urls = {
  type: "array",
  items: { type: "string", description: "A page address, e.g. https://app.example.com/." },
  minItems: 1,
};
const watchShape = {
  type: "object",
  description:
    'A watch as config.json holds it, e.g. {"name":"Shop","source":{"kind":"scan","location":"local","engine":"nmap","targets":["shop.example.com"],"every":"6h"}}. lattice_guide lists every field.',
};

const TOOLS: Tool[] = [
  {
    name: "lattice_guide",
    description:
      "Everything Lattice does and which lattice_* tool does it: programs, scans and their settings, locations, screenshots, lookups, projects, scope rules, watches and the webhook. Read it first.",
    inputSchema: obj({}),
    args: z.object({}).strict(),
    run: async () => GUIDE,
  },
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
      "A program's scope rules, its rate and header, and whether given targets are in, out or unlisted. With no rules, nothing is held back.",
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
      "Duplicate risk for a program's names, freshest first: when each first had a certificate, whether the Internet Archive and Shodan have it, whether a public bounty program lists it. A fresh name is less likely to give a duplicate report. Reads earlier lookups only; names never looked up are listed: lattice_freshness_lookup looks them up.",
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
      "Start a new scan of one target, as Lattice's Run scan does: always a fresh scan of the target as it is now. Leave program out to scan anything the person asks for; the output is kept in the project \"AI scans\". Name a project to keep it there and hold it to that project's scope rules (lattice_scope), with its rate and header: then out of scope and unlisted are refused, private addresses too. A scope file Lattice was started with holds every scan. When it ends, its output is the newest run, which the read tools see. One scan at a time per location.",
    inputSchema: obj(
      {
        program: {
          type: "string",
          description:
            "Optional: a project id from lattice_programs, to keep the scan there and hold it to that project's scope rules.",
        },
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
        ...scanExtras,
      },
      ["target", "engine"],
    ),
    args: z
      .object({
        program: z.string().optional(),
        target: z.string().min(1).max(260),
        engine: z.enum(["builtin", "nmap", "bbot"]),
        location: z.string().max(100).optional(),
        nmapProfile: nmapProfile.optional(),
        bbotPreset: bbotPreset.optional(),
        ports: z.string().max(200).optional(),
        ...scanExtraArgs,
        rate: z.number().int().min(1).max(MAX_RATE).optional(),
        header: header.optional(),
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
      "Check names for subdomain takeover: follows their CNAMEs and fetches the page to look for the service's sign. With a project named, only names its scope rules cover are checked.",
    inputSchema: obj(
      { program, names: { type: "array", items: { type: "string" }, maxItems: 200 } },
      ["names"],
    ),
    args: z
      .object({
        program: z.string().optional(),
        names: z.array(z.string().max(253)).min(1).max(200),
      })
      .strict(),
    run: act.takeoverCheck,
  },
  {
    name: "lattice_find_origins",
    acts: true,
    description:
      "Look for the real servers behind the CDN names in a project's run, by asking candidate addresses for those names. When the project has scope rules, only names and addresses they cover are contacted.",
    inputSchema: obj({ program, run }, ["program"]),
    args: z.object({ program: z.string(), run: z.string().optional() }).strict(),
    run: act.findOrigins,
  },
  {
    name: "lattice_run_log",
    description:
      "Every scan Lattice has started, newest first: by the user, by a watch or by an AI tool, with its target, engine, where it ran and how it ended.",
    inputSchema: obj({ limit: { type: "integer", minimum: 1, maximum: 500 } }),
    args: z.object({ limit: z.number().int().min(1).max(500).optional() }).strict(),
    run: manage.runLog,
  },
  {
    name: "lattice_watch_config",
    description:
      "The watches as config.json holds them, how many Lattice runs, and any problem it found with them. Never the webhook's address.",
    inputSchema: obj({}),
    args: z.object({}).strict(),
    run: manage.watchConfig,
  },
  {
    name: "lattice_screenshots",
    description:
      "The kept screenshots of web pages: when each was taken, its title and status. With images, the newest picture of up to 4 pages too.",
    inputSchema: obj({ urls: { ...urls, maxItems: 200 }, images: { type: "boolean" } }, ["urls"]),
    args: z
      .object({
        urls: z.array(z.string().trim().max(2048)).min(1).max(200),
        images: z.boolean().optional(),
      })
      .strict(),
    run: manage.shotsRead,
  },
  {
    name: "lattice_scan_preview",
    acts: true,
    local: true,
    description:
      "The exact command a scan would run and where, and what the scope file says of the target, without starting it or contacting anything.",
    inputSchema: obj({ ...scanBase, ...scanExtras }, ["target", "engine"]),
    args: z
      .object({
        target: z.string().min(1).max(260),
        engine: z.enum(["builtin", "nmap", "bbot"]),
        location: z.string().max(100).optional(),
        nmapProfile: nmapProfile.optional(),
        bbotPreset: bbotPreset.optional(),
        ports: z.string().max(200).optional(),
        ...scanExtraArgs,
        rate: z.number().int().min(1).max(MAX_RATE).optional(),
        header: header.optional(),
      })
      .strict(),
    run: manage.preview,
  },
  {
    name: "lattice_location_detail",
    acts: true,
    local: true,
    description:
      "What a location has: its system and whether nmap, BBOT and the built-in scanner are there. On Windows nmap and BBOT usually live in a WSL distro.",
    inputSchema: obj({ location: { type: "string" }, sshUser: scanExtras.sshUser }, ["location"]),
    args: z.object({ location: locationId, sshUser: sshUser.optional() }).strict(),
    run: manage.locationDetail,
  },
  {
    name: "lattice_start_location",
    acts: true,
    local: true,
    description: "Start a stopped WSL distro or VirtualBox VM so scans can run there.",
    inputSchema: obj({ location: { type: "string" } }, ["location"]),
    args: z.object({ location: locationId }).strict(),
    run: manage.startLocation,
  },
  {
    name: "lattice_screenshots_take",
    acts: true,
    description:
      "Screenshot web pages with a headless browser that loads only each page's own host, as the page's Screenshots button does. A picture is kept again only when it looks different. With a project named, its scope rules, rate and header hold.",
    inputSchema: obj({ program, urls: { ...urls, maxItems: 25 } }, ["urls"]),
    args: z
      .object({
        program: z.string().optional(),
        urls: z.array(z.string().trim().max(2048)).min(1).max(25),
      })
      .strict(),
    run: manage.shotsTake,
  },
  {
    name: "lattice_exposure",
    acts: true,
    description:
      "What Shodan's InternetDB knows of public addresses (at most 20): open ports, software, CVEs and tags. Sends the addresses to Shodan, never to the target.",
    inputSchema: obj({ ips: { ...ips, maxItems: 20 } }, ["ips"]),
    args: z.object({ ips: z.array(z.string().max(60)).min(1).max(20) }).strict(),
    run: manage.exposure,
  },
  {
    name: "lattice_locate",
    acts: true,
    description:
      "Where public addresses are, to the city: the database on this computer first, then ip-api.com for the rest.",
    inputSchema: obj({ ips: { ...ips, maxItems: 5000 } }, ["ips"]),
    args: z.object({ ips: z.array(z.string().max(60)).min(1).max(5000) }).strict(),
    run: manage.locate,
  },
  {
    name: "lattice_freshness_lookup",
    acts: true,
    description:
      "A fresh duplicate-risk lookup for up to 50 names (with their addresses if known): certificate logs, the Internet Archive and Shodan. Never contacts the target. lattice_freshness reads the result after.",
    inputSchema: obj(
      {
        names: {
          type: "array",
          maxItems: 50,
          items: obj(
            {
              name: { type: "string" },
              ips: { type: "array", items: { type: "string" }, maxItems: 8 },
            },
            ["name"],
          ),
        },
      },
      ["names"],
    ),
    args: z
      .object({
        names: z
          .array(
            z
              .object({
                name: z.string().min(1).max(253),
                ips: z.array(z.string().max(60)).max(8).optional(),
              })
              .strict(),
          )
          .min(1)
          .max(50),
      })
      .strict(),
    run: manage.freshnessLookup,
  },
  {
    name: "lattice_project_create",
    acts: true,
    local: true,
    description:
      "Make a new project on disk, with scope rules if given (see lattice_scope_set). Returns its program id.",
    inputSchema: obj({ name: { type: "string" }, rules: { type: "string" } }, ["name"]),
    args: z
      .object({ name: z.string().trim().min(1).max(80), rules: z.string().max(200_000).optional() })
      .strict(),
    run: manage.projectCreate,
  },
  {
    name: "lattice_scope_set",
    acts: true,
    local: true,
    description:
      'Replace a project\'s scope rules: one a line, a name, "*.name", an address or a range, "!" in front to leave it out, and "@rate 5" and "@header Name: value" lines. A line Lattice can\'t read is refused and nothing is saved.',
    inputSchema: obj({ program, rules: { type: "string" } }, ["program", "rules"]),
    args: z.object({ program: z.string(), rules: z.string().max(200_000) }).strict(),
    run: manage.scopeSet,
  },
  {
    name: "lattice_watch_set",
    acts: true,
    local: true,
    description:
      "Add a watch to config.json, or replace the one with the same name: a folder of scan output, or a scan on a timer. Checked first; nothing is written when it is wrong. A scan watch on a public target runs only when the scope file Lattice was started with covers it.",
    inputSchema: obj({ watch: watchShape }, ["watch"]),
    args: z.object({ watch: z.record(z.string(), z.unknown()) }).strict(),
    run: manage.watchSet,
  },
  {
    name: "lattice_watch_remove",
    acts: true,
    local: true,
    removes: true,
    description: "Remove a watch from config.json by name. Its runs and history stay.",
    inputSchema: obj({ name: { type: "string" } }, ["name"]),
    args: z.object({ name: z.string().min(1).max(80) }).strict(),
    run: manage.watchRemove,
  },
  {
    name: "lattice_mark_reviewed",
    acts: true,
    local: true,
    description:
      "Mark a watch's waiting changes reviewed (all, or the ids given), or waiting again with reviewed false.",
    inputSchema: obj(
      {
        program: { type: "string", description: "A watch id from lattice_programs." },
        ids: { type: "array", items: { type: "string" }, maxItems: 1000 },
        reviewed: { type: "boolean" },
      },
      ["program"],
    ),
    args: z
      .object({
        program: z.string(),
        ids: z.array(z.string().max(200)).max(1000).optional(),
        reviewed: z.boolean().optional(),
      })
      .strict(),
    run: manage.markReviewed,
  },
  {
    name: "lattice_webhook_set",
    acts: true,
    local: true,
    description:
      "Where watch changes are sent: a Discord, ntfy or plain JSON webhook address, whether host names go too, and a daily digest instead of one message a change. Leave url out to change only the rest. Hands back only a masked address.",
    inputSchema: obj({
      url: { type: "string" },
      kind: { type: "string", enum: ["auto", "discord", "ntfy", "json"] },
      names: { type: "boolean" },
      digest: { type: "boolean" },
    }),
    args: z
      .object({
        url: z.string().trim().max(2048).optional(),
        kind: z.enum(["auto", "discord", "ntfy", "json"]).optional(),
        names: z.boolean().optional(),
        digest: z.boolean().optional(),
      })
      .strict(),
    run: manage.webhookSet,
  },
  {
    name: "lattice_webhook_remove",
    acts: true,
    local: true,
    removes: true,
    description:
      "Forget the webhook set from the page or an AI tool. One from LATTICE_WEBHOOK_URL or config.json stays.",
    inputSchema: obj({}),
    args: z.object({}).strict(),
    run: manage.webhookRemove,
  },
  {
    name: "lattice_webhook_test",
    acts: true,
    description: "Send one test message to the webhook in force.",
    inputSchema: obj({}),
    args: z.object({}).strict(),
    run: manage.webhookTest,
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
    if (isOwnContent(out)) return { content: out.mcpContent };
    return {
      content: [{ type: "text", text: typeof out === "string" ? out : JSON.stringify(out) }],
    };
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
            ? { readOnlyHint: false, destructiveHint: !!t.removes, openWorldHint: !t.local }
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
