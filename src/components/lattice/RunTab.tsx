import type { ProgramRules } from "@/lib/scan/program";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  Check,
  ChevronRight,
  Copy,
  KeyRound,
  Loader2,
  Monitor,
  Play,
  Power,
  RefreshCw,
  Server,
  Square,
  SquareTerminal,
} from "lucide-react";
import {
  getLocationDetail,
  getRunnerInfo,
  getScan,
  getSshKey,
  previewScan,
  startLocation,
  startScan,
  stopScan,
} from "@/lib/scan/api";
import { parsePorts } from "@/lib/scan/command";
import { RunLog } from "@/components/lattice/RunLog";
import { MIN_PREFIX, parseTarget } from "@/lib/scan/target";
import {
  BBOT_PRESETS,
  NMAP_PROFILES,
  NMAP_TIMING,
  type BbotPreset,
  type Engine,
  type JobView,
  type LocationDetail,
  type NmapProfile,
  type NmapTiming,
  type RunnerInfo,
  type ScanLocation,
  type SshKeyInfo,
  type StartPreview,
} from "@/lib/scan/types";
import type { LiveOpts, LiveResult } from "@/components/lattice/useFollow";
import { KeyNotice } from "@/components/lattice/KeyNotice";
import { isKeyRefusal } from "@/lib/auth/key";
import { isString, readDict, readJson, writeJson } from "@/lib/storage";

export type MapMeta = { title: string; kicker: string };
export type MapOpts = {
  /** The live source this text finishes, so the map updates in place instead. */
  feed?: string;
  /**
   * A complete run, to save for Changes: `key` names the history it is compared within
   * (same target, scanner, profile and place), `run` is this run's own id.
   */
  history?: { key: string; run: string };
  /** Why a run is not saved for Changes, to say so there (stopped early, still running). */
  partial?: string;
  /** A scan that had finished before this page opened: draw it only onto an empty map. */
  restore?: boolean;
  /** Save the run for Changes without drawing it (a finished scan at another location). */
  saveOnly?: boolean;
};

const ENGINES: Array<{ id: Engine; label: string; hint: string }> = [
  {
    id: "builtin",
    label: "Built-in",
    hint: "Pings the range, reads the neighbour (ARP) table, checks 34 common ports, and reads web page titles. Ranges up to /24.",
  },
  {
    id: "nmap",
    label: "nmap",
    hint: "Runs nmap and reads its XML. Quick checks the top 100 ports; Services also identifies versions.",
  },
  {
    id: "bbot",
    label: "BBOT",
    hint: "Runs BBOT with the preset below. Subdomain presets query public sources and usually take several minutes.",
  },
];

type DetailState = { loading: boolean; detail?: LocationDetail; error?: string };

/** One scan, as sent to the runner. Monitor keeps the one it was turned on with. */
type ScanPlan = {
  location: string;
  locationName: string;
  sshUser?: string;
  engine: Engine;
  target: string;
  authorized: boolean;
  nmapProfile?: NmapProfile;
  bbotPreset?: BbotPreset;
  ports?: string;
  timing?: NmapTiming;
  skip?: string;
  iface?: string;
};

/**
 * "I have permission" is given for one target from one place. A different target, even one
 * character off, needs the box ticked again.
 */
function authKey(location: string, target: string): string {
  return `${location} ${target.trim().toLowerCase()}`;
}

const LS_LOCATION = "lattice.location";
const LS_USERS = "lattice.sshUsers";

/** The newest job per location, preferring one that is still running. */
function latestByLocation(jobs: JobView[]): Record<string, JobView> {
  const out: Record<string, JobView> = {};
  for (const job of jobs) {
    const cur = out[job.location];
    if (
      !cur ||
      (job.state === "running" && cur.state !== "running") ||
      (cur.state !== "running" && job.startedAt > cur.startedAt)
    ) {
      out[job.location] = job;
    }
  }
  return out;
}

export function RunTab({
  visible,
  active,
  onMap,
  onLive,
  onKeep,
  onActivity,
  scopeRules,
  program,
}: {
  visible: boolean;
  active: boolean;
  onMap: (text: string, meta?: MapMeta, opts?: MapOpts) => boolean;
  /** Hand the map new events from a scan that is still running. */
  onLive: (id: string, text: string, opts: LiveOpts) => LiveResult;
  /** A scan drawn live has finished: keep it (the server has its output) where it belongs. */
  onKeep?: (scan: string, meta: MapMeta) => void;
  /** Called with the number of scans running anywhere. */
  onActivity?: (running: number) => void;
  /** The set's scope rules as typed: a scan must stay inside them (the server checks). */
  scopeRules?: string;
  /** The program's rate and header, from the scope rules' @rate and @header lines. */
  program?: ProgramRules;
}) {
  const onKeepRef = useRef(onKeep);
  onKeepRef.current = onKeep;
  const [info, setInfo] = useState<RunnerInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [locId, setLocId] = useState<string>("local");
  const [details, setDetails] = useState<Record<string, DetailState>>({});
  const [users, setUsers] = useState<Record<string, string>>({});
  const [userDraft, setUserDraft] = useState("");
  const [jobs, setJobs] = useState<Record<string, JobView>>({});
  const [unseen, setUnseen] = useState<Record<string, boolean>>({});
  const [engines, setEngines] = useState<Record<string, Engine>>({});
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [authorized, setAuthorized] = useState<Record<string, boolean>>({});
  const [nmapProfile, setNmapProfile] = useState<NmapProfile>("quick");
  const [bbotPreset, setBbotPreset] = useState<BbotPreset>("subdomain-enum");
  const [ports, setPorts] = useState("");
  const [timing, setTiming] = useState<NmapTiming | "default">("default");
  // What to leave alone, and which network to scan through, are about one place and target.
  const [skips, setSkips] = useState<Record<string, string>>({});
  const [ifaces, setIfaces] = useState<Record<string, string>>({});
  // What Start would run, from the server (see previewScan).
  const [preview, setPreview] = useState<StartPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [booting, setBooting] = useState<string | null>(null);
  const [key, setKey] = useState<SshKeyInfo | null>(null);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // What Monitor re-runs: taken from the form when it was turned on, so editing the form later
  // never changes what runs on the timer.
  const [monitorPlan, setMonitorPlan] = useState<ScanPlan | null>(null);
  const monitorOn = monitorPlan != null;
  const [monitorEvery, setMonitorEvery] = useState(15); // minutes
  const [moreOpen, setMoreOpen] = useState(false);
  const drawnRef = useRef<Set<string>>(new Set());
  // Scans this page has seen, and those that had already finished when it first saw them
  // (a reload, or another tab's scan). The latter never replace a map you have loaded.
  const seenRef = useRef(new Set<string>());
  const staleRef = useRef(new Set<string>());
  const savedRef = useRef(new Set<string>());
  // Live drawing of running BBOT-format scans: how much output each has handed over, which
  // are on the map now, which the map turned away, and which Monitor started (those draw
  // once at the end, as before).
  const offsetsRef = useRef(new Map<string, number>());
  const liveOnRef = useRef(new Set<string>());
  const liveOffRef = useRef(new Set<string>());
  const autoRef = useRef(new Set<string>());
  const takeOverRef = useRef(new Set<string>());
  const pollingRef = useRef(new Set<string>());
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  const onLiveRef = useRef(onLive);
  onLiveRef.current = onLive;
  const monitorRef = useRef(false);
  monitorRef.current = monitorOn;
  const tickRef = useRef<() => void>(() => {});
  const logRef = useRef<HTMLPreElement>(null);

  const locations = info?.enabled ? info.locations : [];
  const loc = locations.find((l) => l.id === locId) ?? locations[0];
  const detailState = loc ? details[loc.id] : undefined;
  const detail = detailState?.detail;
  const job = loc ? jobs[loc.id] : undefined;
  const running = job?.state === "running";
  const user = loc ? users[loc.id] : undefined;
  const engine: Engine = running && job ? job.engine : ((loc && engines[loc.id]) ?? "builtin");
  const setEngine = (next: Engine) => {
    if (loc) setEngines((cur) => ({ ...cur, [loc.id]: next }));
  };

  // Restore the last location and VM login names.
  useEffect(() => {
    setLocId(readJson(LS_LOCATION, isString, "local"));
    setUsers(readDict(LS_USERS, isString));
  }, []);

  const loadInfo = useCallback((recheck: boolean) => {
    setChecking(true);
    getRunnerInfo({ data: { recheck } })
      .then((next) => {
        setInfo(next);
        if (next.enabled) {
          for (const j of next.jobs) {
            if (seenRef.current.has(j.id)) continue;
            seenRef.current.add(j.id);
            if (j.state !== "running") staleRef.current.add(j.id);
          }
          setJobs((cur) => ({ ...latestByLocation(next.jobs), ...pickRunning(cur) }));
        }
      })
      .catch((err: unknown) => setInfo({ enabled: false, reason: message(err) }))
      .finally(() => setChecking(false));
  }, []);

  const loadDetail = useCallback(
    (location: ScanLocation, sshUser: string | undefined, recheck: boolean) => {
      setDetails((cur) => ({
        ...cur,
        [location.id]: { ...cur[location.id], loading: true, error: undefined },
      }));
      return getLocationDetail({ data: { location: location.id, sshUser, recheck } })
        .then((detail) => {
          setDetails((cur) => ({ ...cur, [location.id]: { loading: false, detail } }));
          if (detail.ok) {
            setInfo((cur) =>
              cur?.enabled
                ? {
                    ...cur,
                    locations: cur.locations.map((l) =>
                      l.id === location.id ? { ...l, state: "running" } : l,
                    ),
                  }
                : cur,
            );
            // First visit: fill in that location's own network.
            const first = detail.networks.find((n) => n.kind === "lan") ?? detail.networks[0];
            setTargets((cur) =>
              cur[location.id] || !first ? cur : { ...cur, [location.id]: first.cidr },
            );
          }
          return detail;
        })
        .catch((err: unknown) => {
          setDetails((cur) => ({ ...cur, [location.id]: { loading: false, error: message(err) } }));
          return null;
        });
    },
    [],
  );

  useEffect(() => {
    if (visible && active && !info && !checking) loadInfo(false);
  }, [visible, active, info, checking, loadInfo]);

  // Load what the selected location can do the first time it's picked.
  useEffect(() => {
    if (
      !visible ||
      !loc ||
      details[loc.id]?.loading ||
      details[loc.id]?.detail ||
      details[loc.id]?.error
    )
      return;
    void loadDetail(loc, users[loc.id] ?? loc.userHint, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, loc?.id]);

  // Step off the default (Built-in) only when it isn't available on this location.
  // A scanner the person picked themselves is left selected even if it isn't installed,
  // so they can read how to install it instead of the choice snapping back.
  useEffect(() => {
    if (!detail?.ok || running) return;
    if (engine !== "builtin" || detail.tools.builtin.available) return;
    const next = ENGINES.find((e) => detail.tools[e.id].available);
    if (next && loc) setEngines((cur) => ({ ...cur, [loc.id]: next.id }));
  }, [detail, engine, running, loc]);

  // Poll every running scan, wherever it runs.
  const runningIds = Object.values(jobs)
    .filter((j) => j.state === "running")
    .map((j) => j.id)
    .join(",");
  useEffect(() => {
    onActivity?.(runningIds ? runningIds.split(",").length : 0);
  }, [runningIds, onActivity]);

  useEffect(() => {
    if (!runningIds) return;
    const timer = window.setInterval(() => {
      setNow(Date.now());
      for (const id of runningIds.split(",")) {
        if (pollingRef.current.has(id)) continue;
        const known = Object.values(jobsRef.current).find((j) => j.id === id);
        const live =
          known?.format === "bbot" && !autoRef.current.has(id) && !liveOffRef.current.has(id);
        const since = live ? (offsetsRef.current.get(id) ?? 0) : undefined;
        pollingRef.current.add(id);
        getScan({ data: { id, since } })
          .then(async (next) => {
            if (!next) return;
            if (live && since != null && next.output != null) {
              // Draw so far may have restarted this feed meanwhile; then this slice is stale.
              if ((offsetsRef.current.get(id) ?? 0) === since) {
                offsetsRef.current.set(id, next.outputSize ?? since + next.output.length);
                const takeOver = takeOverRef.current.delete(id);
                const shown = onLiveRef.current(id, next.output, {
                  label: liveLabel(next),
                  meta: metaFor(next),
                  reset: since === 0,
                  takeOver,
                });
                if (shown === "live") liveOnRef.current.add(id);
                else liveOnRef.current.delete(id);
                if (shown === "off") liveOffRef.current.add(id);
              }
            }
            // A scan drawn live already handed over every event; don't fetch it all again.
            const final =
              next.state === "running" || liveOnRef.current.has(id)
                ? { ...next, output: undefined }
                : ((await getScan({ data: { id, withOutput: true } })) ?? next);
            setJobs((cur) => ({ ...cur, [final.location]: final }));
            if (final.state !== "running") setUnseen((cur) => ({ ...cur, [final.location]: true }));
          })
          .catch((err: unknown) => setError(message(err)))
          .finally(() => pollingRef.current.delete(id));
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [runningIds]);

  // Draw a finished scan once: when you're on the Run tab, or always while monitoring, or
  // when it was being drawn live (then it updates in place and its snapshot is taken).
  useEffect(() => {
    for (const j of Object.values(jobs)) {
      if (j.state === "running" || drawnRef.current.has(j.id)) continue;
      const wasLive = liveOnRef.current.has(j.id);
      if (!wasLive && j.id !== job?.id) {
        // A scan at another location that had finished before this page opened: it is not
        // drawn until you pick that location, but its run is saved now, while it is kept.
        if (visible && staleRef.current.has(j.id) && !savedRef.current.has(j.id)) {
          savedRef.current.add(j.id);
          if (j.output?.trim()) onMap(j.output, metaFor(j), { saveOnly: true, ...historyFor(j) });
        }
        continue;
      }
      if (!wasLive && !visible && !monitorRef.current) continue;
      drawnRef.current.add(j.id);
      liveOnRef.current.delete(j.id);
      offsetsRef.current.delete(j.id);
      setUnseen((cur) => ({ ...cur, [j.location]: false }));
      if (wasLive || j.output?.trim()) {
        // A live scan's events are already in its feed, so there's no text to send.
        const ok = onMap(j.output ?? "", metaFor(j), {
          feed: j.id,
          restore: staleRef.current.has(j.id),
          ...historyFor(j),
        });
        if (!ok && j.state === "done") setError("The scan finished but found nothing to draw.");
        // Its events came in pieces, so the page has no whole file to keep: the server has.
        if (ok && wasLive && !staleRef.current.has(j.id)) onKeepRef.current?.(j.id, metaFor(j));
      } else if (j.state === "done") setError("The scan finished but found nothing to draw.");
    }
  }, [jobs, job?.id, onMap, visible]);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [job?.log]);

  // Monitoring timer: fire the current tick action on the chosen interval, while open.
  useEffect(() => {
    if (!monitorOn) return;
    const ms = Math.max(1, monitorEvery) * 60_000;
    const timer = window.setInterval(() => tickRef.current(), ms);
    return () => window.clearInterval(timer);
  }, [monitorOn, monitorEvery]);

  function choose(id: string) {
    setLocId(id);
    setError(null);
    writeJson(LS_LOCATION, id); // private windows can refuse storage; the panel still works
    const picked = locations.find((l) => l.id === id);
    setUserDraft(users[id] ?? picked?.userHint ?? "");
  }

  function refresh() {
    setDetails({});
    loadInfo(true);
  }

  async function boot() {
    if (!loc) return;
    setBooting(loc.id);
    setError(null);
    try {
      await startLocation({ data: { location: loc.id } });
      const fresh = await getRunnerInfo({ data: { recheck: true } });
      setInfo(fresh);
      const started = fresh.enabled ? fresh.locations.find((l) => l.id === loc.id) : undefined;
      // A VM needs a little while before SSH answers; keep trying for two minutes.
      for (let i = 0; i < 24 && started; i++) {
        const d = await loadDetail(started, users[started.id] ?? started.userHint, true);
        if (!d || d.ok || (d.needs !== "ssh-down" && d.needs !== "start")) break;
        await new Promise((r) => setTimeout(r, 5000));
      }
    } catch (err) {
      setError(message(err));
    } finally {
      setBooting(null);
    }
  }

  function connectAs(name: string) {
    if (!loc) return;
    const clean = name.trim();
    const next = { ...users, [loc.id]: clean };
    setUsers(next);
    writeJson(LS_USERS, next);
    void loadDetail(loc, clean, true);
  }

  async function prepareKey(create: boolean) {
    try {
      setKey(await getSshKey({ data: { create } }));
    } catch (err) {
      setError(message(err));
    }
  }

  /** The scan the form describes now, or null if it can't be built. */
  function planFromForm(): ScanPlan | null {
    if (!loc) return null;
    const t = (targets[loc.id] ?? "").trim();
    return {
      location: loc.id,
      locationName: loc.kind === "local" ? "this PC" : loc.name,
      sshUser: loc.kind === "vbox" ? (user ?? loc.userHint) : undefined,
      engine,
      target: t,
      authorized: Boolean(authorized[authKey(loc.id, t)]),
      nmapProfile: engine === "nmap" ? nmapProfile : undefined,
      bbotPreset: engine === "bbot" ? bbotPreset : undefined,
      ports: engine === "nmap" && ports.trim() ? ports.trim() : undefined,
      timing: engine === "nmap" && timing !== "default" ? timing : undefined,
      skip: skips[loc.id]?.trim() || undefined,
      iface: ifaces[loc.id] || undefined,
    };
  }

  /** The runner's request for a plan, less the permission tick. */
  function requestOf(plan: ScanPlan) {
    return {
      location: plan.location,
      sshUser: plan.sshUser,
      engine: plan.engine,
      target: plan.target,
      nmapProfile: plan.nmapProfile,
      bbotPreset: plan.bbotPreset,
      ports: plan.ports,
      timing: plan.timing,
      skip: plan.skip,
      iface: plan.iface,
      program,
      scopeRules: scopeRules?.trim() ? scopeRules : undefined,
    };
  }

  /** `auto`: a Monitor re-run of a remembered plan, which draws once at the end instead of live. */
  async function start(auto?: ScanPlan) {
    const plan = auto ?? planFromForm();
    if (!plan) return;
    setError(null);
    setStarting(true);
    try {
      const next = await startScan({
        data: { ...requestOf(plan), authorized: plan.authorized, auto: auto ? true : undefined },
      });
      setNow(Date.now());
      seenRef.current.add(next.id);
      if (auto) autoRef.current.add(next.id);
      // You started it, so it takes the map as soon as its first results arrive.
      else takeOverRef.current.add(next.id);
      setJobs((cur) => ({ ...cur, [next.location]: next }));
    } catch (err) {
      setError(message(err));
    } finally {
      setStarting(false);
    }
  }

  async function stop() {
    if (!job) return;
    try {
      const next = await stopScan({ data: { id: job.id } });
      if (next) setJobs((cur) => ({ ...cur, [next.location]: next }));
    } catch (err) {
      setError(message(err));
    }
  }

  async function drawSoFar() {
    if (!job) return;
    if (job.format === "bbot" && !autoRef.current.has(job.id)) {
      // Put this scan back on the map and keep drawing it live from here.
      liveOffRef.current.delete(job.id);
      offsetsRef.current.set(job.id, 0);
      takeOverRef.current.add(job.id);
      return;
    }
    try {
      const snap = await getScan({ data: { id: job.id, withOutput: true } });
      if (snap?.output?.trim()) onMap(snap.output, metaFor(snap), historyFor(snap));
      else setError("Nothing to draw yet.");
    } catch (err) {
      setError(message(err));
    }
  }

  /** Put a finished scan's result on the map again (or for the first time after a reload). */
  async function drawResult() {
    if (!job || job.state === "running") return;
    setError(null);
    try {
      // A scan that was drawn live never had its whole output sent here; ask for it now.
      const full = job.output?.trim()
        ? job
        : await getScan({ data: { id: job.id, withOutput: true } });
      if (!full) {
        setError("That scan's result is no longer kept. Run it again.");
        return;
      }
      drawnRef.current.add(full.id);
      setUnseen((cur) => ({ ...cur, [full.location]: false }));
      if (!full.output?.trim() || !onMap(full.output, metaFor(full), historyFor(full))) {
        setError("That scan has nothing to draw.");
      }
    } catch (err) {
      setError(message(err));
    }
  }

  // Worked out on every render, shown or not: Monitor's timer reads it while the panel is
  // closed, and must see whether a run is still going.
  const target = loc ? (targets[loc.id] ?? "") : "";
  const parsed = target.trim() ? parseTarget(target) : null;
  const tool = detail?.ok ? detail.tools[engine] : undefined;
  const minPrefix = MIN_PREFIX[engine];
  const tooWide = parsed?.ok && parsed.target.kind === "cidr" && parsed.target.prefix < minPrefix;
  const portsCheck = engine === "nmap" && ports.trim() ? parsePorts(ports) : null;
  const portsBad = portsCheck != null && !portsCheck.ok;
  const previewReady = Boolean(
    loc && detail?.ok && tool?.available && parsed?.ok && !tooWide && !running && !portsBad,
  );
  // Ask the server what Start would run, a moment after the form stops changing.
  const formPlan = previewReady ? planFromForm() : null;
  const previewKey = formPlan ? JSON.stringify(requestOf(formPlan)) : "";
  useEffect(() => {
    if (!previewKey) {
      setPreview(null);
      return;
    }
    let stale = false;
    const timer = window.setTimeout(() => {
      previewScan({ data: JSON.parse(previewKey) })
        .then((next) => !stale && setPreview(next))
        .catch((err: unknown) => {
          if (!stale) setPreview({ ok: false, reason: message(err), scope: { lock: false } });
        });
    }, 350);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [previewKey]);
  // A scope file (LATTICE_SCOPE) that covers the target stands in for the permission box; one
  // that refuses it stops the scan.
  const scopeNote = previewReady ? preview?.scope : undefined;
  const scopeCovers = scopeNote?.lock === true && scopeNote.covered;
  const scopeRefuses = scopeNote?.lock === true && !scopeNote.covered && scopeNote.refused;
  const canStart = Boolean(
    loc &&
    detail?.ok &&
    tool?.available &&
    parsed?.ok &&
    !tooWide &&
    !portsBad &&
    (authorized[authKey(loc.id, target)] || scopeCovers) &&
    !scopeRefuses &&
    !running &&
    !starting,
  );
  // Monitoring: re-run the remembered scan on a timer while Lattice is open. Each run draws
  // and diffs. It waits while its location is still busy.
  tickRef.current = () => {
    if (!monitorPlan || starting) return;
    if (jobsRef.current[monitorPlan.location]?.state === "running") return;
    void start(monitorPlan);
  };

  if (!visible) return null;

  if (!info) {
    return (
      <p className="mt-3 flex items-center gap-2 text-xs text-muted">
        <Loader2 className="size-3.5 animate-spin" /> Looking for this PC, WSL and VirtualBox…
      </p>
    );
  }

  if (!info.enabled) {
    if (isKeyRefusal(info.reason)) {
      return (
        <div className="mt-2">
          <KeyNotice onKey={() => loadInfo(false)} />
        </div>
      );
    }
    return (
      <div className="mt-2 text-xs text-pretty text-muted">
        <p className="text-fg">{info.reason}</p>
        <p className="mt-1">
          Scans start only from a browser on the computer that is running Lattice, opened at a{" "}
          <span className="text-fg">localhost</span> address. Import works from anywhere.
        </p>
      </div>
    );
  }

  const elapsed = job ? Math.max(0, Math.round(((job.endedAt ?? now) - job.startedAt) / 1000)) : 0;
  const shownNetworks = detail?.ok
    ? detail.networks.some((n) => n.kind !== "virtual")
      ? detail.networks.filter((n) => n.kind !== "virtual")
      : detail.networks
    : [];
  // What is set under "More options", named on its line so nothing set is out of sight.
  const extras = loc
    ? [
        (skips[loc.id] ?? "").trim() ? "skip list" : "",
        engine === "nmap" && ports.trim() ? `ports ${ports.trim()}` : "",
        engine === "nmap" && timing !== "default" ? "speed set" : "",
        ifaces[loc.id] ? `through ${ifaces[loc.id]}` : "",
        monitorOn ? "monitoring" : "",
      ].filter(Boolean)
    : [];

  return (
    <div className="mt-2 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 text-xs">
      {/* Where the scan runs: one even grid of places, so no place sits alone on a row. */}
      <div className="grid gap-1.5">
        <div className="flex items-center justify-between">
          <span className="text-muted">Run on</span>
          <button
            type="button"
            onClick={refresh}
            disabled={checking}
            aria-label="Look for WSL distros and VMs again"
            title="Look for WSL distros and VMs again"
            className="-my-1.5 grid size-9 place-items-center rounded-full text-muted hover:text-fg disabled:opacity-60"
          >
            <RefreshCw className={"size-4" + (checking ? " animate-spin" : "")} />
          </button>
        </div>
        <div
          className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-1.5"
          role="radiogroup"
          aria-label="Run on"
        >
          {locations.map((l) => {
            const lj = jobs[l.id];
            const busy = lj?.state === "running";
            return (
              <button
                key={l.id}
                type="button"
                role="radio"
                aria-checked={loc?.id === l.id}
                onClick={() => choose(l.id)}
                title={
                  l.kind === "vbox" && l.ssh ? `SSH via ${l.ssh.host}:${l.ssh.port}` : undefined
                }
                className={
                  "flex h-11 min-w-0 items-center gap-2 rounded-xl border px-3 text-left " +
                  (loc?.id === l.id
                    ? "border-accent text-fg"
                    : "border-line text-muted hover:text-fg")
                }
              >
                {l.kind === "local" ? (
                  <Monitor className="size-4 shrink-0" />
                ) : l.kind === "wsl" ? (
                  <SquareTerminal className="size-4 shrink-0" />
                ) : (
                  <Server className="size-4 shrink-0" />
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm leading-tight">
                    {l.kind === "local" ? "This PC" : l.name}
                  </span>
                  <span className="truncate text-[10px] leading-tight text-muted">
                    {l.kind === "local"
                      ? l.label.replace("This PC · ", "")
                      : l.kind === "wsl"
                        ? "WSL"
                        : "VirtualBox"}
                    {" · "}
                    {busy
                      ? "scanning"
                      : l.problem
                        ? "can't start"
                        : l.state === "running"
                          ? "on"
                          : "off"}
                  </span>
                </span>
                <span
                  aria-hidden
                  className={
                    "size-2 shrink-0 rounded-full " +
                    (busy
                      ? "animate-pulse bg-accent"
                      : unseen[l.id]
                        ? "bg-accent"
                        : l.state === "running"
                          ? "bg-fg/60"
                          : "bg-line")
                  }
                />
              </button>
            );
          })}
        </div>
      </div>
      {loc && info.watchRuns?.some((w) => w.location === loc.id) && (
        <p className="text-pretty text-muted" role="status">
          {info.watchRuns.find((w) => w.location === loc.id)?.watch} is scanning here for its watch.
          Starting a scan here stops it; it runs again afterwards.
        </p>
      )}

      {loc && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 @3xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-2">
            <LocationGate
              loc={loc}
              state={detailState}
              booting={booting === loc.id}
              userDraft={userDraft}
              onUserDraft={setUserDraft}
              onBoot={boot}
              onConnect={connectAs}
              onRetry={() => void loadDetail(loc, user ?? loc.userHint, true)}
              keyInfo={key}
              onKey={prepareKey}
              copied={copied}
              onCopy={(text) => {
                void navigator.clipboard?.writeText(text).then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1500);
                });
              }}
            />

            {detail?.ok && (
              <>
                <div
                  className="flex flex-wrap items-center gap-1.5"
                  role="radiogroup"
                  aria-label="Scanner"
                >
                  {ENGINES.map((e) => {
                    const status = detail.tools[e.id];
                    return (
                      <button
                        key={e.id}
                        type="button"
                        role="radio"
                        aria-checked={engine === e.id}
                        disabled={running}
                        onClick={() => setEngine(e.id)}
                        className={
                          "flex h-11 flex-col items-start justify-center rounded-xl border px-3 text-left disabled:opacity-60 " +
                          (engine === e.id
                            ? "border-accent text-fg"
                            : "border-line text-muted hover:text-fg")
                        }
                      >
                        <span className="text-sm leading-tight">{e.label}</span>
                        <span className="text-[10px] leading-tight text-muted">
                          {status.available
                            ? status.via
                              ? `via ${status.via}`
                              : (status.version ?? "ready")
                            : "not installed"}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <p className="text-pretty text-muted">
                  {ENGINES.find((e) => e.id === engine)?.hint}
                </p>
                {tool?.available && tool.via && (
                  <p className="text-pretty text-fg">
                    Runs inside {tool.via} (WSL) — it reaches this PC's network over WSL's NAT, so
                    scan this PC's range as usual.
                  </p>
                )}
                {tool && !tool.available && <p className="text-pretty text-fg">{tool.missing}</p>}

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={target}
                    onChange={(e) => setTargets((cur) => ({ ...cur, [loc.id]: e.target.value }))}
                    disabled={running}
                    placeholder="10.10.11.0/24, 192.168.1.5, or example.com"
                    aria-label="Scan target"
                    spellCheck={false}
                    autoComplete="off"
                    className="h-11 min-w-0 flex-1 rounded-full border border-line bg-bg px-4 text-sm text-fg outline-none placeholder:text-muted focus-visible:border-accent"
                  />
                  {engine === "nmap" && (
                    <Choice
                      label="Profile"
                      value={nmapProfile}
                      options={NMAP_PROFILES}
                      onChange={setNmapProfile}
                      disabled={running}
                    />
                  )}
                  {engine === "bbot" && (
                    <Choice
                      label="Preset"
                      value={bbotPreset}
                      options={BBOT_PRESETS}
                      onChange={setBbotPreset}
                      disabled={running}
                    />
                  )}
                </div>
                {portsCheck && !portsCheck.ok && <p className="text-fg">{portsCheck.error}</p>}
                {shownNetworks.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-muted">
                      Networks on {loc.kind === "local" ? "this PC" : loc.name}
                    </span>
                    {shownNetworks.map((n) => (
                      <button
                        key={n.name + n.cidr}
                        type="button"
                        disabled={running}
                        // A VPN's own network is other people's machines (a lab's other
                        // players, say), so its chip picks the VPN to send through, never a target.
                        onClick={() =>
                          n.kind === "vpn"
                            ? setIfaces((cur) => ({
                                ...cur,
                                [loc.id]: cur[loc.id] === n.name ? "" : n.name,
                              }))
                            : setTargets((cur) => ({ ...cur, [loc.id]: n.cidr }))
                        }
                        title={
                          n.kind === "vpn"
                            ? `Send this scan only through ${n.name} (${n.address})`
                            : `${n.name} · ${n.address}`
                        }
                        className={
                          "h-8 rounded-full border px-3 disabled:opacity-60 " +
                          ((n.kind === "vpn" ? ifaces[loc.id] === n.name : target === n.cidr)
                            ? "border-accent text-fg"
                            : "border-line text-muted hover:text-fg")
                        }
                      >
                        {n.kind === "vpn" ? `Through VPN ${n.name}` : `${n.name} · ${n.cidr}`}
                      </button>
                    ))}
                  </div>
                )}
                {parsed && !parsed.ok && <p className="text-fg">{parsed.error}</p>}
                {tooWide && (
                  <p className="text-fg">
                    That range is too wide for this scanner. Use /{minPrefix} or smaller.
                  </p>
                )}
                {parsed?.ok && !parsed.target.private && (
                  <p className="text-pretty text-fg">
                    This is a public target. Only scan systems you own or are authorized in writing
                    to test.
                  </p>
                )}
                {scopeCovers && scopeNote?.lock && scopeNote.covered && (
                  <p className="text-pretty text-fg">
                    Inside your scope file ({scopeNote.rule}). No permission box needed.
                  </p>
                )}
                {scopeRefuses && scopeNote?.lock && !scopeNote.covered && (
                  <p className="text-pretty text-fg">{scopeNote.reason}</p>
                )}
                {/* Seldom needed: folded, and open on its own while any of it is set. */}
                <details
                  className="group grid min-w-0 gap-2"
                  open={moreOpen || extras.length > 0}
                  onToggle={(e) => setMoreOpen(e.currentTarget.open)}
                >
                  <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 text-muted hover:text-fg">
                    <ChevronRight className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
                    <span className="truncate">
                      More options{extras.length ? ` · ${extras.join(" · ")}` : ""}
                    </span>
                  </summary>
                  <div className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        value={skips[loc.id] ?? ""}
                        onChange={(e) => setSkips((cur) => ({ ...cur, [loc.id]: e.target.value }))}
                        disabled={running}
                        placeholder={
                          engine === "bbot"
                            ? "Skip: names to leave alone, e.g. dev.example.com"
                            : "Skip: addresses or ranges to leave alone, e.g. 192.0.2.1, 192.0.2.64/26"
                        }
                        aria-label="Skip"
                        title={
                          engine === "bbot"
                            ? "Passed to BBOT as its blacklist (-b)"
                            : engine === "nmap"
                              ? "Passed to nmap as --exclude"
                              : "The built-in scanner never contacts these"
                        }
                        spellCheck={false}
                        autoComplete="off"
                        className="h-9 w-full rounded-full border border-line bg-bg px-3 text-xs text-fg outline-none placeholder:text-muted focus-visible:border-accent"
                      />
                      {engine === "nmap" && (
                        <>
                          <input
                            value={ports}
                            onChange={(e) => setPorts(e.target.value)}
                            disabled={running}
                            placeholder="Ports, e.g. 22,80,8000-8100"
                            aria-label="Ports"
                            title="Replaces the profile's port list (nmap -p)"
                            spellCheck={false}
                            autoComplete="off"
                            className="h-9 w-48 rounded-full border border-line bg-bg px-3 text-xs text-fg outline-none placeholder:text-muted focus-visible:border-accent"
                          />
                          <Choice
                            label="Speed"
                            value={timing}
                            options={{ default: { label: "Profile's (T4)" }, ...NMAP_TIMING }}
                            onChange={setTiming}
                            disabled={running}
                          />
                        </>
                      )}
                      {(detail.networks.length > 0 || ifaces[loc.id]) && (
                        <Choice
                          label="Only through"
                          value={ifaces[loc.id] ?? ""}
                          options={Object.fromEntries([
                            ["", { label: "Any network" }],
                            ...detail.networks.map((n) => [
                              n.name,
                              {
                                label: `${n.name}${n.kind === "vpn" ? " (VPN)" : ""} · ${n.address}`,
                              },
                            ]),
                            ...(ifaces[loc.id] &&
                            !detail.networks.some((n) => n.name === ifaces[loc.id])
                              ? [[ifaces[loc.id], { label: `${ifaces[loc.id]} (not up)` }]]
                              : []),
                          ])}
                          onChange={(v) => setIfaces((cur) => ({ ...cur, [loc.id]: v }))}
                          disabled={running}
                        />
                      )}
                    </div>
                    {ifaces[loc.id] && (
                      <p className="text-pretty text-muted">{ifaceNote(engine, ifaces[loc.id])}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setMonitorPlan(monitorOn ? null : planFromForm())}
                        disabled={!monitorOn && !canStart}
                        aria-pressed={monitorOn}
                        title="Re-run this scan on a timer and flag what changed"
                        className={
                          "inline-flex h-9 items-center gap-2 rounded-full border px-3 text-xs disabled:opacity-50 " +
                          (monitorOn
                            ? "border-accent text-fg"
                            : "border-line text-muted hover:text-fg")
                        }
                      >
                        <Activity
                          className={"size-3.5" + (monitorOn ? " animate-pulse text-accent" : "")}
                        />
                        {monitorOn ? "Monitoring" : "Monitor"}
                      </button>
                      <label className="flex items-center gap-1.5 text-xs text-muted">
                        every
                        <select
                          value={monitorEvery}
                          onChange={(e) => setMonitorEvery(Number(e.target.value))}
                          className="h-9 rounded-lg border border-line bg-bg px-2 text-xs text-fg outline-none focus-visible:border-accent"
                        >
                          <option value={5}>5 min</option>
                          <option value={15}>15 min</option>
                          <option value={30}>30 min</option>
                          <option value={60}>60 min</option>
                        </select>
                      </label>
                      {monitorPlan && (
                        <span className="text-xs text-muted">
                          re-runs {monitorPlan.target} on {monitorPlan.locationName} while Lattice
                          is open · changes flag in the Changes panel
                        </span>
                      )}
                    </div>
                  </div>
                </details>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <label
                    className={
                      "flex min-h-9 items-center gap-2 text-pretty text-muted" +
                      (scopeCovers || scopeRefuses ? " hidden" : "")
                    }
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(authorized[authKey(loc.id, target)])}
                      disabled={running}
                      onChange={(e) =>
                        setAuthorized((cur) => ({
                          ...cur,
                          [authKey(loc.id, target)]: e.target.checked,
                        }))
                      }
                      className="size-4 shrink-0"
                      style={{ accentColor: "var(--color-accent)" }}
                    />
                    <span>I own this network or target, or I have permission to scan it.</span>
                  </label>
                  {running ? (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={stop}
                        className="inline-flex h-11 items-center gap-2 rounded-full bg-accent px-4 text-sm text-accent-ink"
                      >
                        <Square className="size-3.5" /> Stop
                      </button>
                      <button
                        type="button"
                        onClick={drawSoFar}
                        className="h-11 rounded-full border border-line px-4 text-sm text-fg hover:bg-surface-2"
                      >
                        Draw so far
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void start()}
                      disabled={!canStart}
                      className="inline-flex h-11 items-center gap-2 rounded-full bg-accent px-4 text-sm text-accent-ink disabled:opacity-50"
                    >
                      {starting ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Play className="size-3.5" />
                      )}{" "}
                      Start on {loc.kind === "local" ? "this PC" : loc.name}
                      {tool?.via ? ` (via ${tool.via})` : ""}
                    </button>
                  )}
                </div>
                {!running && preview && !(scopeRefuses && !preview.ok) && (
                  <p className="text-pretty break-words text-muted" aria-live="polite">
                    {preview.ok ? (
                      <>
                        Will run:{" "}
                        <code className="break-all font-mono text-fg">{preview.command}</code> on{" "}
                        {preview.where}
                        {preview.notes.map((n) => (
                          <span key={n} className="mt-1 block">
                            {n}
                          </span>
                        ))}
                      </>
                    ) : (
                      <span className="text-fg">{preview.reason}</span>
                    )}
                  </p>
                )}
              </>
            )}
          </div>

          <div className="flex min-h-0 flex-col gap-2 border-t border-line pt-3 @3xl:max-h-72 @3xl:border-t-0 @3xl:border-l @3xl:pt-0 @3xl:pl-3">
            {job && (
              <p className="text-muted tabular-nums">
                {stateLabel(job)} · {job.target} · {elapsed}s
                {job.events ? ` · ${job.events} ${job.format === "nmap" ? "hosts" : "events"}` : ""}
              </p>
            )}
            {job && !running && job.events > 0 && (
              <button
                type="button"
                onClick={() => void drawResult()}
                className="h-8 justify-self-start self-start rounded-full border border-line px-3 text-muted hover:border-accent hover:text-fg"
              >
                Show this scan on the map
              </button>
            )}
            {running && (
              <div className="h-1 w-full overflow-hidden rounded-full bg-line" aria-hidden>
                <div
                  className={
                    "h-full rounded-full bg-accent" +
                    (job?.progress == null ? " w-1/3 animate-pulse" : "")
                  }
                  style={
                    job?.progress != null
                      ? { width: `${Math.round(job.progress * 100)}%` }
                      : undefined
                  }
                />
              </div>
            )}
            {error && <p className="text-pretty text-fg">{error}</p>}
            {job?.error && <p className="text-pretty text-fg">{job.error}</p>}
            {job && job.log.length > 0 ? (
              <pre
                ref={logRef}
                className="max-h-64 min-h-16 flex-1 overflow-x-hidden overflow-y-auto rounded-xl @3xl:max-h-none border border-line bg-bg px-3 py-2 font-sans text-[11px] leading-snug break-all whitespace-pre-wrap text-muted"
              >
                {job.log.join("\n")}
              </pre>
            ) : (
              <p className="text-pretty text-muted">
                {job
                  ? "Waiting for output…"
                  : `No scan on ${loc.kind === "local" ? "this PC" : loc.name} yet. BBOT and built-in results draw on the map as they arrive.`}
              </p>
            )}
            <RunLog
              active={visible}
              refreshKey={Object.values(jobs)
                .map((j) => j.id + j.state)
                .join()}
            />
            {Object.values(jobs).some((j) => j.state === "running" && j.location !== loc.id) && (
              <p className="text-muted">
                Also scanning:{" "}
                {Object.values(jobs)
                  .filter((j) => j.state === "running" && j.location !== loc.id)
                  .map((j) => `${j.locationLabel} (${j.target})`)
                  .join(", ")}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Everything between picking a location and being able to scan on it. */
function LocationGate({
  loc,
  state,
  booting,
  userDraft,
  onUserDraft,
  onBoot,
  onConnect,
  onRetry,
  keyInfo,
  onKey,
  copied,
  onCopy,
}: {
  loc: ScanLocation;
  state: DetailState | undefined;
  booting: boolean;
  userDraft: string;
  onUserDraft: (v: string) => void;
  onBoot: () => void;
  onConnect: (user: string) => void;
  onRetry: () => void;
  keyInfo: SshKeyInfo | null;
  onKey: (create: boolean) => void;
  copied: boolean;
  onCopy: (text: string) => void;
}) {
  if (booting) {
    return (
      <Note>
        <Loader2 className="size-3.5 animate-spin" /> Starting {loc.name}
        {loc.kind === "vbox" ? " and waiting for SSH. This can take a minute." : "…"}
      </Note>
    );
  }
  if (!state || state.loading) {
    return (
      <Note>
        <Loader2 className="size-3.5 animate-spin" />
        {loc.kind === "local"
          ? "Checking this PC…"
          : loc.kind === "wsl"
            ? `Connecting to ${loc.name}${loc.state === "stopped" ? " (starting it)" : ""}…`
            : `Connecting to ${loc.name} over SSH…`}
      </Note>
    );
  }
  if (state.error) {
    return (
      <Card>
        <p className="text-fg">{state.error}</p>
        <SmallButton onClick={onRetry}>Try again</SmallButton>
      </Card>
    );
  }
  const d = state.detail;
  if (!d || d.ok) return null;

  if (d.needs === "start") {
    return (
      <Card>
        <p className="text-fg">{d.reason}</p>
        <p className="text-muted">
          Lattice starts it in the background (no window). Use VirtualBox to see its screen.
        </p>
        <SmallButton onClick={onBoot} primary>
          <Power className="size-3.5" /> Start {loc.name}
        </SmallButton>
      </Card>
    );
  }
  if (d.needs === "user") {
    return (
      <Card>
        <p className="text-fg">{d.reason}</p>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (userDraft.trim()) onConnect(userDraft);
          }}
        >
          <input
            value={userDraft}
            onChange={(e) => onUserDraft(e.target.value)}
            placeholder={loc.userHint ?? "kali"}
            aria-label={`Login name in ${loc.name}`}
            autoComplete="username"
            spellCheck={false}
            className="h-9 w-40 rounded-full border border-line bg-bg px-3 text-sm text-fg outline-none focus-visible:border-accent"
          />
          <SmallButton submit primary>
            Connect
          </SmallButton>
        </form>
      </Card>
    );
  }
  if (d.needs === "ssh-key") {
    const command = keyInfo?.publicKey
      ? `mkdir -p ~/.ssh && echo '${keyInfo.publicKey}' >> ~/.ssh/authorized_keys && chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys`
      : "";
    return (
      <Card>
        <p className="text-fg">{d.reason}</p>
        <p className="text-muted">
          One-time setup. Lattice logs in with its own key, so it never needs your password. You can
          remove the key from the VM any time.
        </p>
        {!keyInfo ? (
          <SmallButton onClick={() => onKey(false)}>
            <KeyRound className="size-3.5" /> Show setup
          </SmallButton>
        ) : !keyInfo.exists ? (
          <SmallButton onClick={() => onKey(true)} primary>
            <KeyRound className="size-3.5" /> Create Lattice's key
          </SmallButton>
        ) : (
          <>
            <p className="text-muted">
              Run this once in a terminal inside {loc.name}, then try again:
            </p>
            <pre className="overflow-x-auto rounded-xl border border-line bg-bg px-3 py-2 text-[11px] break-all whitespace-pre-wrap text-fg">
              {command}
            </pre>
            <div className="flex flex-wrap gap-2">
              <SmallButton onClick={() => onCopy(command)}>
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}{" "}
                {copied ? "Copied" : "Copy"}
              </SmallButton>
              <SmallButton onClick={onRetry} primary>
                Try again
              </SmallButton>
            </div>
          </>
        )}
      </Card>
    );
  }
  if (d.needs === "ssh-down") {
    return (
      <Card>
        <p className="text-fg">{d.reason}</p>
        <p className="text-muted">
          If it has finished booting, turn SSH on inside {loc.name} once with:{" "}
          <span className="text-fg">sudo systemctl enable --now ssh</span>
        </p>
        <SmallButton onClick={onRetry} primary>
          Try again
        </SmallButton>
      </Card>
    );
  }
  return (
    <Card>
      <p className="text-pretty text-fg">{d.reason}</p>
      <SmallButton onClick={onRetry}>Try again</SmallButton>
    </Card>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="flex items-center gap-2 text-muted">{children}</p>;
}

function Card({ children }: { children: ReactNode }) {
  return (
    <div className="grid gap-2 rounded-xl border border-line bg-bg p-3 text-pretty">{children}</div>
  );
}

function SmallButton({
  children,
  onClick,
  primary,
  submit,
}: {
  children: ReactNode;
  onClick?: () => void;
  primary?: boolean;
  submit?: boolean;
}) {
  return (
    <button
      type={submit ? "submit" : "button"}
      onClick={onClick}
      className={
        "inline-flex h-9 items-center gap-2 justify-self-start rounded-full px-3 text-xs " +
        (primary ? "bg-accent text-accent-ink" : "border border-line text-fg hover:bg-surface-2")
      }
    >
      {children}
    </button>
  );
}

function Choice<K extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: K;
  options: Record<K, { label: string }>;
  onChange: (value: K) => void;
  disabled?: boolean;
}) {
  return (
    <label className="flex max-w-full min-w-0 items-center gap-2 text-muted">
      <span>{label}</span>
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as K)}
        className="h-9 min-w-0 truncate rounded-full border border-line bg-bg px-3 text-xs text-fg outline-none focus-visible:border-accent"
      >
        {(Object.keys(options) as K[]).map((k) => (
          <option key={k} value={k}>
            {options[k].label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** What pinning a scan to a network does, for the engine it is pinned for. */
function ifaceNote(engine: Engine, iface: string): string {
  const guard = `Lattice won't start the scan while ${iface} is down, and stops it if ${iface} goes down, so it never carries on over your ordinary connection.`;
  return engine === "nmap"
    ? `nmap is told to send from ${iface}. ${guard}`
    : `${engine === "bbot" ? "BBOT" : "The built-in scanner"} can't be bound to one network, so the pin only guards it. ${guard}`;
}

function pickRunning(jobs: Record<string, JobView>): Record<string, JobView> {
  return Object.fromEntries(Object.entries(jobs).filter(([, j]) => j.state === "running"));
}

function stateLabel(job: JobView): string {
  if (job.state === "running")
    return job.progress != null ? `Running ${Math.round(job.progress * 100)}%` : "Running";
  if (job.state === "done") return "Finished";
  if (job.state === "stopped") return "Stopped";
  return "Failed";
}

function liveLabel(job: JobView): string {
  const engine = job.engine === "builtin" ? "Built-in" : "BBOT";
  return `${engine} scan of ${job.target} · live`;
}

/**
 * How a job's result counts for Changes. Only a scan that ran to the end is saved and
 * compared; one that was stopped, timed out, failed or is still going is drawn but not
 * recorded, since the hosts it never reached would look like hosts that went away.
 */
function historyFor(job: JobView): Pick<MapOpts, "history" | "partial"> {
  if (job.state === "running") return { partial: "This scan is still running" };
  if (job.state === "stopped") return { partial: "This scan was stopped before it finished" };
  if (job.state === "failed") return { partial: "This scan failed before it finished" };
  if (job.partial) return { partial: "This scan ended early or its output was cut short" };
  return {
    history: {
      key: ["scan", job.engine, job.profile ?? "", job.location, job.target].join("|"),
      run: job.id,
    },
  };
}

function metaFor(job: JobView): MapMeta {
  const engine = job.engine === "builtin" ? "Built-in" : job.engine === "nmap" ? "nmap" : "BBOT";
  const when = new Date(job.startedAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  return {
    title: job.target,
    kicker: `${engine} on ${job.locationLabel} · ${when}${job.state === "running" ? " · in progress" : ""}`,
  };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
