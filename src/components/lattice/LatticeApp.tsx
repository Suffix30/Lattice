import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  Activity,
  Bookmark,
  Filter,
  Flame,
  Globe,
  ListTree,
  Copy,
  LocateFixed,
  Map as MapIcon,
  Table2,
  Minus,
  Pin,
  Plus,
  Radar,
  RotateCw,
  Search,
  Share2,
  SlidersHorizontal,
  Snowflake,
  Trash2,
  Upload,
  X,
  HardDrive,
  CircleHelp,
  ChevronRight,
  CloudOff,
} from "lucide-react";
import { parseScan } from "@/lib/graph/import";
import { BbotFeed } from "@/lib/graph/bbot";
import { geolocateGraph } from "@/lib/geo/from-graph";
import { looksLikeExposure, parseExposure } from "@/lib/geo/exposure";
import { geolocateIpList, looksLikeIpList, parseIpList } from "@/lib/geo/iplist";
import { haversineKm } from "@/lib/geo/distance";
import { GeoInspector, GeoNodes } from "@/components/lattice/GeoPanels";
import { ExposurePanel } from "@/components/lattice/ExposurePanel";
import { ScopeControl } from "@/components/lattice/ScopeControl";
import { geolocate, isIp, jitter } from "@/lib/geo/geoip";
import { geolocateOnline } from "@/lib/geo/online";
import { locateAddresses } from "@/lib/geo/api";
import type { FinePlacer } from "@/lib/geo/place";
import { geoOnline, hideCdnSaved, setHideCdnSaved } from "@/lib/geo/prefs";
import type { GeoHost } from "@/lib/geo/types";
import { ImportSection } from "@/components/lattice/ImportSection";
import { useFollow, type LiveOpts, type LiveResult } from "@/components/lattice/useFollow";
import type { GlobeHandle } from "@/components/lattice/GlobeView";
// three.js + globe.gl are heavy and only needed for the globe, so load them on demand.
const GlobeView = lazy(() =>
  import("@/components/lattice/GlobeView").then((m) => ({ default: m.GlobeView })),
);
import type { MapHandle } from "@/components/lattice/MapView";
// maplibre-gl is heavy and only needed for the map, so load it on demand.
const MapView = lazy(() =>
  import("@/components/lattice/MapView").then((m) => ({ default: m.MapView })),
);
const MiniMap = lazy(() =>
  import("@/components/lattice/MiniMap").then((m) => ({ default: m.MiniMap })),
);
import { RunTab, type MapMeta, type MapOpts } from "@/components/lattice/RunTab";
import { drawGraph, kindLabel, readPalette, type Palette } from "@/lib/graph/draw";
import {
  EMPTY_GRAPH,
  pivots,
  searchNodes,
  softwareByHost,
  techHosts,
  type Pivot,
} from "@/lib/graph/search";
import {
  STATUSES,
  STATUS_COLOR,
  STATUS_KEY,
  STATUS_LABEL,
  NOTE_MAX,
  loadNotes,
  marked,
  noteFor,
  noteKey,
  saveNotes,
  stepFrom,
  withNote,
  type Note,
  type Notes,
  type Status,
} from "@/lib/graph/notes";
import { copyDict, dict, dictFrom, own } from "@/lib/dict";
import { addressFromId, loadLabels, nameFor, saveLabels, type Labels } from "@/lib/graph/labels";
import { loadScope, saveScope, scopeFor, type ScopeMap, type ScopeState } from "@/lib/graph/scope";
import {
  cleanSetName,
  clearSet,
  DEFAULT_SET,
  loadSets,
  saveSets,
  type SetList,
} from "@/lib/graph/sets";
import { MarkSets } from "@/components/lattice/MarkSets";
import { ScopeRulesEditor } from "@/components/lattice/ScopeRulesEditor";
import {
  hostRows,
  mapHosts,
  undrawnHosts,
  type HostRow,
  type MapHost,
} from "@/lib/graph/hosttable";
import { HostTableView } from "@/components/lattice/HostTableView";
import {
  effectiveScope,
  loadRules,
  readRules,
  ruleVerdict,
  saveRules,
  scopeCounts,
  type ScopeInfo,
} from "@/lib/graph/scoperules";
import { CopyAs } from "@/components/lattice/CopyAs";
import {
  bySeverity,
  diffSnapshots,
  diffSummary,
  rankChanges,
  snapshotFromGraph,
  type HostChange,
  type Snapshot,
  type SnapshotDiff,
} from "@/lib/monitor/snapshot";
import { addSnapshot, clearSnapshots, loadSnapshots } from "@/lib/monitor/store";
import { historyOf, planRun } from "@/lib/monitor/history";
import { diagnostics, VERSION } from "@/lib/diagnostics";
import { Projects } from "@/components/lattice/Projects";
import { ReportMenu } from "@/components/lattice/ReportMenu";
import { SavedData } from "@/components/lattice/SavedData";
import { OriginFinder } from "@/components/lattice/OriginFinder";
import { originTargets, withoutExcluded, type OriginReport } from "@/lib/geo/origin";
import {
  takeoverLeads,
  takeoverState,
  type TakeoverCheck,
  type TakeoverLead,
} from "@/lib/graph/takeover";
import { ShotPanel } from "@/components/lattice/Screenshots";
import { TakeoverList, TakeoverPanel } from "@/components/lattice/TakeoverList";
import { pickUrls } from "@/lib/shots/shots";
import { FreshnessList } from "@/components/lattice/FreshnessList";
import { freshNames } from "@/lib/graph/freshness";
import { LookAlikePanel, LookAlikes } from "@/components/lattice/LookAlikes";
import { VariantPanel } from "@/components/lattice/Variants";
import { lookGroups, originLeads, sharedBy, type OriginLead } from "@/lib/graph/lookalike";
import { Locations } from "@/components/lattice/Locations";
import { keepScanInProject, putProjectRun, putProjectState } from "@/lib/project/api";
import type { ProjectInfo } from "@/lib/project/projects.server";
import {
  applyProjectState,
  loadActive,
  projectSet,
  projectState,
  saveActive,
  withHistory,
  type ActiveProject,
  type ProjectState,
} from "@/lib/project/state";
import { ShareMap } from "@/components/lattice/ShareMap";
import { looksLikeShare, readShare, type ShareBundle } from "@/lib/share";
import {
  addPending,
  dropHistory,
  loadPending,
  markReviewed,
  type PendingRun,
} from "@/lib/monitor/review";
import { CompareWith, ReviewQueue } from "@/components/lattice/ReviewQueue";
import { combineGeo, combineGraphs } from "@/lib/graph/combine";
import { getRunText, getUnread, getWatchTimeline } from "@/lib/monitor/api";
import { diffFromRun } from "@/lib/monitor/rundiff";
import { sampleRuns, sampleTimeline, SAMPLE_TARGET } from "@/lib/monitor/sample";
import { TimeSlider } from "@/components/lattice/TimeSlider";
import { GeoMenu, MapMenu } from "@/components/lattice/NodeMenu";
import type { GeoMenuAt } from "@/components/lattice/MapView";
import { useTimelineView, type TimelineState } from "@/components/lattice/useTimelineView";
import { WatchesPanel } from "@/components/lattice/WatchesPanel";
import type { RunRecord, WatchView } from "@/lib/monitor/watches.server";
import { enrichIp, type Enrichment } from "@/lib/enrich";
import { buildReportHtml, reportFileName } from "@/lib/report";
import { isPublicIp } from "@/lib/scan/target";
import { isFiniteNumber, isStringList, readJson, writeJson, type Check } from "@/lib/storage";
import {
  ForceSim,
  hitTest,
  type Camera,
  type Forces,
  type SimNode,
  DEFAULT_FORCES,
} from "@/lib/graph/simulation";
import type { GraphData, GraphNode, Kind } from "@/lib/graph/types";
import { splitFacts } from "@/lib/graph/facts";

type Api = {
  reheat: () => void;
  toggleFreeze: () => void;
  fit: () => void;
  zoomBy: (factor: number) => void;
  centerOn: (id: string, onlyIfHidden: boolean) => void;
  toggleHold: (id: string) => boolean;
  onChromeChange: () => void;
  load: (data: GraphData) => void;
  /** Grow or update the drawn graph in place, keeping positions and the camera. */
  merge: (data: GraphData) => void;
  recolor: () => void;
  setForces: (forces: Forces) => void;
};

const KINDS: Kind[] = ["host", "port", "web", "tech", "finding", "mail", "net"];
/** Rows per kind in the Nodes list; search narrows a big scan down. */
const LIST_MAX = 200;
/** Far enough out to frame a scan of a few thousand nodes. */
const MIN_ZOOM = 0.03;

/** What you can do, one per icon in the side bar. */
type Section = "run" | "import" | "nodes" | "changes" | "data" | "map";

const SECTIONS: Array<{ id: Section; label: string; hint: string; icon: typeof Radar }> = [
  { id: "run", label: "Run", hint: "Run a scan", icon: Radar },
  { id: "import", label: "Import", hint: "Import a scan file", icon: Upload },
  { id: "nodes", label: "Nodes", hint: "Search and browse what's on the map", icon: ListTree },
  { id: "changes", label: "Changes", hint: "What changed since the last scan", icon: Activity },
  {
    id: "data",
    label: "Data",
    hint: "Projects on disk, backups and what is kept",
    icon: HardDrive,
  },
  { id: "map", label: "Layout", hint: "Legend and layout controls", icon: SlidersHorizontal },
];

const EMPTY_SET: Set<string> = new Set();

const PANEL = { min: 300, max: 760, initial: 420 };
const DETAILS = { min: 280, max: 640, initial: 380 };
/** The map always keeps at least this much width when panels are dragged wider. */
const MAP_MIN = 360;

const SECTION_IDS: readonly string[] = SECTIONS.map((s) => s.id);
const isSectionPref = (v: unknown): v is Section | null =>
  v === null || (typeof v === "string" && SECTION_IDS.includes(v));
const isWidthPref = (v: unknown): v is number => isFiniteNumber(v) && v > 0;

/** A saved layout choice, or `fallback` when it is missing or the wrong shape. */
function readPref<T>(key: string, check: Check<T>, fallback: T): T {
  return readJson(key, check, fallback);
}

/** Storage can be off in private windows; the layout just won't be remembered. */
function writePref(key: string, value: unknown) {
  writeJson(key, value);
}

export function LatticeApp() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const heatRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<HTMLSpanElement>(null);
  const apiRef = useRef<Api | null>(null);
  const wakeRef = useRef<() => void>(() => {});
  const toggleHoldRef = useRef<(id: string) => void>(() => {});
  const stateRef = useRef({
    selectedId: null as string | null,
    hoverId: null as string | null,
    matchIds: null as Set<string> | null,
    importOpen: false,
    layoutOpen: false,
    dockOpen: true,
    labels: dict<string>(),
    newIds: new Set<string>(),
    changedIds: new Set<string>(),
    vulnIds: new Set<string>(),
    takeoverIds: new Set<string>(),
    originIds: new Set<string>(),
    outIds: new Set<string>(),
    hideOut: false,
    hiddenIds: new Set<string>(),
    ghostIds: new Set<string>(),
    graphView: true,
  });

  const [graph, setGraph] = useState<GraphData>(EMPTY_GRAPH);
  const [diff, setDiff] = useState<SnapshotDiff | null>(null);
  const [diffTarget, setDiffTarget] = useState<string | null>(null);
  /** The history the shown diff belongs to, when the earlier run it is compared with was. */
  const [diffKey, setDiffKey] = useState<string | null>(null);
  const [diffSince, setDiffSince] = useState<number | null>(null);
  /** Why the map on screen has no comparison, when that needs saying. */
  const [changesNote, setChangesNote] = useState<string | null>(null);
  const [unseenChanges, setUnseenChanges] = useState(false);
  /** Changes the background monitor raised that nobody has marked reviewed. */
  const [unreadWatch, setUnreadWatch] = useState(0);
  /** Runs you scanned whose changes are waiting for review, newest first. */
  const [pending, setPending] = useState<PendingRun[]>([]);
  /** The waiting run whose changes are on show. */
  const [shownPending, setShownPending] = useState<string | null>(null);
  /** The saved run the map on screen is: its history and when it was taken. */
  const [mapRun, setMapRun] = useState<{ key: string; at: number } | null>(null);
  /** What the shown comparison is against, when you picked it with "Compare the map with". */
  const [compareLabel, setCompareLabel] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [enrichment, setEnrichment] = useState<Record<string, Enrichment>>(dict);
  const [enrichBusy, setEnrichBusy] = useState<string | null>(null);
  /** Opt-in: ask Shodan's free InternetDB what it knows about one public IP. */
  async function enrichHost(ip: string) {
    if (own(enrichment, ip) || enrichBusy) return;
    setEnrichBusy(ip);
    try {
      const e = await enrichIp(ip);
      if (e) setEnrichment((cur) => dictFrom([...Object.entries(cur), [ip, e]]));
    } finally {
      setEnrichBusy(null);
    }
  }
  // In/out marks set by hand. What the rest of the page reads is `scope`, below: these marks
  // over the scope rules.
  const [marks, setScopeMap] = useState<ScopeMap>(dict);
  const [rulesText, setRulesText] = useState("");
  const [hideOut, setHideOut] = useState(false);
  const [savedQueries, setSavedQueries] = useState<string[]>([]);
  const saveQuery = (q: string) => {
    const t = q.trim();
    if (!t) return;
    setSavedQueries((cur) => {
      const next = cur.includes(t) ? cur : [...cur, t].slice(-12);
      writePref("lattice.queries", next);
      return next;
    });
  };
  const removeQuery = (q: string) => {
    setSavedQueries((cur) => {
      const next = cur.filter((x) => x !== q);
      writePref("lattice.queries", next);
      return next;
    });
  };
  // Names and scope marks live in a named set, so one network's names never show on another's.
  const [markSets, setMarkSets] = useState<SetList>({ current: DEFAULT_SET, names: [DEFAULT_SET] });
  const markSet = markSets.current;
  /** Mark a host in or out of scope (or clear it with null), stored in the browser. */
  const setScope = (address: string, state: ScopeState | null) => {
    setScopeMap((cur) => {
      const next = copyDict(cur);
      if (state) next[address] = state;
      else delete next[address];
      saveScope(next, markSet);
      return next;
    });
  };
  const [labels, setLabels] = useState<Labels>(dict);
  /** Give a host a name (or clear it with an empty string), stored in the browser. */
  const setLabel = (address: string, name: string) => {
    setLabels((cur) => {
      const next = copyDict(cur);
      const trimmed = name.trim();
      if (trimmed) next[address] = trimmed;
      else delete next[address];
      saveLabels(next, markSet);
      return next;
    });
  };
  const [notes, setNotes] = useState<Notes>(dict);
  // The project on disk that is open, if any, and what happened to it last.
  const [project, setProject] = useState<ActiveProject | null>(null);
  const [projectStatus, setProjectStatus] = useState<string | null>(null);
  const [projectRuns, setProjectRuns] = useState(0);
  const [projectEdits, setProjectEdits] = useState(0);
  const lastTitleRef = useRef("");
  /** Set a node's status (null clears it) or note, stored in the browser with the set. */
  const setNote = (id: string, change: { status?: Status | null; note?: string }) => {
    setNotes((cur) => {
      const next = withNote(cur, noteKey(id), change);
      saveNotes(next, markSet);
      return next;
    });
  };
  /** Load every set, the review list and saved searches again (after a backup is restored). */
  const reloadSaved = () => {
    const sets = loadSets();
    setMarkSets(sets);
    setLabels(loadLabels(sets.current));
    setNotes(loadNotes(sets.current));
    setScopeMap(loadScope(sets.current));
    setRulesText(loadRules(sets.current));
    setSavedQueries(readPref("lattice.queries", isStringList, []));
    setPending(loadPending());
    clearChanges();
  };
  /** Use another set of names and marks (creating it if new). */
  const switchMarkSet = (name: string) => {
    const next: SetList = {
      current: name,
      names: markSets.names.includes(name) ? markSets.names : [...markSets.names, name],
    };
    setMarkSets(next);
    saveSets(next);
    setLabels(loadLabels(name));
    setNotes(loadNotes(name));
    setScopeMap(loadScope(name));
    setRulesText(loadRules(name));
  };
  /** Change the scope rules of the set in use. */
  const changeRules = (text: string) => {
    setRulesText(text);
    saveRules(text, markSet);
  };
  /** Forget every name and mark in the set in use. Default stays; another set is removed. */
  const clearMarkSet = () => {
    clearSet(markSet);
    setLabels(dict());
    setNotes(dict());
    setScopeMap(dict());
    setRulesText("");
    if (markSet !== DEFAULT_SET) {
      const next: SetList = {
        current: DEFAULT_SET,
        names: markSets.names.filter((n) => n !== markSet),
      };
      setMarkSets(next);
      saveSets(next);
      setLabels(loadLabels(DEFAULT_SET));
      setNotes(loadNotes(DEFAULT_SET));
      setScopeMap(loadScope(DEFAULT_SET));
      setRulesText(loadRules(DEFAULT_SET));
    }
  };
  const [section, setSection] = useState<Section | null>(null);
  const [panelW, setPanelW] = useState(PANEL.initial);
  const [detailsW, setDetailsW] = useState(DETAILS.initial);
  const [scansRunning, setScansRunning] = useState(0);
  const [view, setView] = useState<"graph" | "globe" | "map" | "table">("graph");
  const [geo, setGeo] = useState<GeoHost[]>([]);
  const [geoSelId, setGeoSelId] = useState<string | null>(null);
  /** CDN and proxy addresses left off the globe and map (see cdn.ts). */
  const [hideCdn, setHideCdn] = useState(hideCdnSaved);
  /** The last search for the real servers behind this map's CDN names. */
  const [originReport, setOriginReport] = useState<OriginReport | null>(null);
  /** What the takeover checks so far found, by name. */
  const [takeoverChecks, setTakeoverChecks] = useState<Record<string, TakeoverCheck>>({});
  const [spin, setSpin] = useState(true);
  const globeRef = useRef<GlobeHandle>(null);
  const mapViewRef = useRef<MapHandle>(null);
  const [radiusOn, setRadiusOn] = useState(false);
  const [radiusCenter, setRadiusCenter] = useState<{ lat: number; lon: number } | null>(null);
  const [radiusKm, setRadiusKm] = useState(1500);
  const [lookAt, setLookAt] = useState<{ lat: number; lon: number } | null>(null);
  /** The history on the map, when a watch's runs or the sample are drawn: the time slider. */
  const [timeline, setTimeline] = useState<TimelineState | null>(null);
  const timelineRef = useRef<TimelineState | null>(null);
  timelineRef.current = timeline;
  const tv = useTimelineView(graph, geo, timeline);
  // One host table behind the table view, scope, report and Copy as (see hosttable.ts).
  const tableRows = useMemo(() => mapHosts(graph, geo), [graph, geo]);
  const scopeRules = useMemo(() => readRules(rulesText), [rulesText]);
  const { scope, info: scopeInfo } = useMemo(
    () => effectiveScope(tableRows, marks, scopeRules.rules),
    [tableRows, marks, scopeRules],
  );
  const shownGeo = useMemo(() => {
    const inRadius =
      radiusOn && radiusCenter
        ? tv.timedGeo.filter(
            (h) => haversineKm(radiusCenter.lat, radiusCenter.lon, h.lat, h.lon) <= radiusKm,
          )
        : tv.timedGeo;
    const inScope = hideOut ? inRadius.filter((h) => own(scope, h.ip) !== "out") : inRadius;
    const base = hideCdn ? inScope.filter((h) => !h.cdn) : inScope;
    const newIps = new Set(diff?.hasPrev ? diff.newHosts.map((h) => h.address) : []);
    const changedIps = new Set(diff?.hasPrev ? diff.changedHosts.map((h) => h.address) : []);
    return base.map((h) => {
      const dim = own(scope, h.ip) === "out" || h.dim === true;
      // On the slider, the run on show decides what is new, not the last comparison.
      const flag: GeoHost["flag"] = own(enrichment, h.ip)?.vulns.length
        ? "vuln"
        : timeline
          ? h.flag
          : newIps.has(h.ip)
            ? "new"
            : changedIps.has(h.ip)
              ? "changed"
              : undefined;
      const label = own(labels, h.ip) ?? h.label;
      return flag || dim || label !== h.label ? { ...h, label, flag, dim } : h;
    });
  }, [
    tv.timedGeo,
    timeline,
    labels,
    scope,
    hideOut,
    hideCdn,
    enrichment,
    diff,
    radiusOn,
    radiusCenter,
    radiusKm,
  ]);
  const setCenter = (lat: number, lon: number) => {
    setRadiusCenter({ lat, lon });
    setRadiusOn(true);
  };
  const worldView = view === "globe" || view === "map";
  const geoSelRaw = tv.timedGeo.find((h) => h.id === geoSelId) ?? null;
  const geoSel =
    geoSelRaw && own(labels, geoSelRaw.ip)
      ? { ...geoSelRaw, label: own(labels, geoSelRaw.ip)! }
      : geoSelRaw;
  /** Places addresses to the city on Lattice's server (see city.server.ts). */
  const finePlace: FinePlacer = async (ips) =>
    (await locateAddresses({ data: { ips: ips.slice(0, 5000), online: geoOnline() } })).places;
  /** Put the real servers a search found on the map, each saying which names it serves. */
  function placeOrigins(report: OriginReport) {
    setOriginReport(report);
    const byIp = new Map<string, OriginReport["hits"]>();
    for (const h of report.hits) byIp.set(h.ip, [...(byIp.get(h.ip) ?? []), h]);
    if (!byIp.size) return;
    const entries = [...byIp].map(([ip, hits]) => ({
      ip,
      ports: [],
      label: `Real server of ${hits[0].name}`,
    }));
    void geolocateIpList(entries, finePlace).then(({ hosts }) => {
      const found = hosts.map((h) => {
        const hits = byIp.get(h.ip) ?? [];
        return {
          ...h,
          originOf: [...new Set(hits.map((x) => x.name))],
          notes: hits.map(
            (x) =>
              `Real server of ${x.name} (${x.score >= 4 ? "confirmed" : "likely"}): ${x.evidence.join(", and ")}.`,
          ),
        };
      });
      setGeo((cur) => combineGeo(cur, found));
    });
  }
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupNote, setLookupNote] = useState<string | null>(null);
  const focusGeo = (host: GeoHost) => {
    setGeoSelId(host.id);
    if (view === "globe") globeRef.current?.focus(host.lat, host.lon, 0.6);
    else mapViewRef.current?.flyTo(host.lat, host.lon);
  };
  /** Add a located host to the map, select it, and fly to it (switching to the map if needed). */
  const plotHost = (host: GeoHost) => {
    setGeo((prev) => {
      const without = prev.filter((h) => h.id !== host.id);
      return [...without, host];
    });
    setGeoSelId(host.id);
    if (view === "globe") globeRef.current?.focus(host.lat, host.lon, 0.6);
    else if (view === "map") mapViewRef.current?.flyTo(host.lat, host.lon);
    else {
      setView("map");
      window.setTimeout(() => mapViewRef.current?.flyTo(host.lat, host.lon), 700);
    }
  };
  /**
   * Look up a single IP the person typed and drop it on the map. Tries the online service
   * first for a city-level fix, then falls back to the offline country-level database.
   */
  async function lookupHost(ip: string) {
    setLookupNote(null);
    setLookupBusy(true);
    try {
      const fine = (await finePlace([ip]).catch(() => null))?.[ip.toLowerCase()];
      if (fine) {
        plotHost({
          id: `geo:${ip}`,
          lookup: true,
          ip,
          lat: fine.lat,
          lon: fine.lon,
          label: ip,
          city: fine.city,
          region: fine.region,
          country: fine.cc,
          org: fine.org,
          precision: "city",
          ports: [],
        });
        return;
      }
      const online = await geolocateOnline(ip);
      if (online) {
        plotHost({
          id: `geo:${ip}`,
          lookup: true,
          ip,
          lat: online.lat,
          lon: online.lon,
          label: ip,
          city: online.city,
          country: online.country,
          org: online.org,
          ports: [],
        });
        return;
      }
      const loc = await geolocate(ip);
      if (!loc) {
        setLookupNote(`Couldn't place ${ip}. It may be private, reserved, or not in the database.`);
        return;
      }
      plotHost({
        id: `geo:${ip}`,
        lookup: true,
        ip,
        lat: jitter(ip, loc.lat, 0.4),
        lon: jitter(`${ip}x`, loc.lon, 0.4),
        label: ip,
        country: loc.cc,
        ports: [],
        notes: ["Country-level only — the city service didn't answer."],
      });
    } finally {
      setLookupBusy(false);
    }
  }
  /** Find and plot this connection's public exit (the VPN exit, if one is on). */
  async function locateConnection() {
    setLookupNote(null);
    setLookupBusy(true);
    try {
      const me = await geolocateOnline();
      if (!me) {
        setLookupNote("Couldn't reach the location service. Check your connection and try again.");
        return;
      }
      const where = [me.city, me.country].filter(Boolean).join(", ");
      plotHost({
        id: `geo:me`,
        lookup: true,
        ip: me.ip,
        lat: me.lat,
        lon: me.lon,
        label: "Your connection",
        city: me.city,
        country: me.country,
        org: me.org,
        ports: [],
        notes: [`Your public exit is ${me.ip}${where ? ` — ${where}` : ""}.`],
      });
    } finally {
      setLookupBusy(false);
    }
  }
  const [draft, setDraft] = useState("");
  const [importNote, setImportNote] = useState<string | null>(null);
  const [forces, setForces] = useState<Forces>(DEFAULT_FORCES);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // What the table view needs besides the host table: CVEs from exposure checks, and what
  // the last comparison found new or changed.
  const tableVulns = useMemo(
    () => dictFrom(Object.values(enrichment).map((e) => [e.ip, e.vulns] as const)),
    [enrichment],
  );
  const tableFresh = useMemo(
    () => ({
      fresh: new Set(diff?.hasPrev ? diff.newHosts.map((h) => h.address) : []),
      changed: new Set(
        diff?.hasPrev
          ? diff.changedHosts.filter((h) => h.newPorts.length).map((h) => h.address)
          : [],
      ),
    }),
    [diff],
  );
  /** Open a table row's host: its details beside the table, or its place on the map. */
  const openTableHost = (row: MapHost) => {
    if (graph.nodes.some((n) => n.id === row.id)) {
      setGeoSelId(null);
      setSelectedId(row.id);
      return;
    }
    // A host that is only on the world map: show it there.
    const point = geo.find((g) => g.id === (row.geoId ?? row.id));
    if (!point) return;
    setSelectedId(null);
    setGeoSelId(point.id);
    setView("map");
    window.setTimeout(() => mapViewRef.current?.flyTo(point.lat, point.lon), 700);
  };
  const [query, setQuery] = useState("");
  const [focusSearch, setFocusSearch] = useState(0);
  const [frozen, setFrozen] = useState(false);
  // The map's right-click menu: where it opened, and the node under it (null: empty space).
  const [menu, setMenu] = useState<{ x: number; y: number; id: string | null } | null>(null);
  /** The globe's or map's right-click menu, where it was opened. */
  const [geoMenu, setGeoMenu] = useState<GeoMenuAt | null>(null);
  const closeGeoMenu = useCallback(() => setGeoMenu(null), []);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [holds, setHolds] = useState<Set<string>>(() => new Set());

  // A node the slider hasn't reached yet is not searched, listed or clicked.
  // The host table of what is drawn, for `port:`, `service:` and the counts by port and software.
  const shownRows = useMemo(() => hostRows(tv.shownGraph), [tv.shownGraph]);
  const software = useMemo(() => softwareByHost(techHosts(tv.shownGraph)), [tv.shownGraph]);
  const matches = useMemo(
    () =>
      searchNodes(tv.shownGraph.nodes, query, labels, {
        rows: new Map(shownRows.map((r) => [r.id, r])),
        notes,
        scope,
        software,
        links: tv.shownGraph.links,
      }),
    [tv.shownGraph, shownRows, software, query, labels, notes, scope],
  );
  // Working through the map from the keyboard: t, i, d and x set the selected node's status
  // (the same key again clears it); ] and [ step through the search matches, or, with no
  // search, through everything that has a status.
  const workKeys = useRef<(e: KeyboardEvent) => void>(() => {});
  workKeys.current = (e) => {
    const t = e.target;
    const typing =
      t instanceof HTMLElement &&
      (t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        t.tagName === "SELECT" ||
        t.isContentEditable);
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    const status = STATUSES.find((s) => STATUS_KEY[s] === e.key.toLowerCase());
    if (status && selectedId) {
      e.preventDefault();
      const cur = noteFor(notes, selectedId)?.status;
      setNote(selectedId, { status: cur === status ? null : status });
    } else if (e.key === "]" || e.key === "[") {
      e.preventDefault();
      const list = matches ?? marked(tv.shownGraph.nodes, notes);
      const next = stepFrom(list, selectedId, e.key === "]" ? 1 : -1);
      if (next) {
        setSelectedId(next);
        apiRef.current?.centerOn(next, false);
      }
    }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => workKeys.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  // Which drawn host nodes are new / changed since the last scan, for the graph badges.
  const changeIds = useMemo(() => {
    const isNew = new Set<string>();
    const changed = new Set<string>();
    if (!diff?.hasPrev) return { isNew, changed };
    const ids = new Set(graph.nodes.map((n) => n.id));
    const pick = (addr: string) =>
      [`ip:${addr.toLowerCase()}`, `dns:${addr.toLowerCase()}`].find((id) => ids.has(id));
    for (const h of diff.newHosts) {
      const id = pick(h.address);
      if (id) isNew.add(id);
    }
    for (const h of diff.changedHosts) {
      const id = pick(h.address);
      if (id) changed.add(id);
    }
    return { isNew, changed };
  }, [diff, graph]);
  // Out-of-scope host node ids, for dimming (or hiding) on the graph.
  const outIds = useMemo(() => {
    const ids = new Set<string>();
    if (!Object.keys(scope).length) return ids;
    for (const n of graph.nodes) if (scopeFor(scope, n.id) === "out") ids.add(n.id);
    return ids;
  }, [scope, graph]);
  // Host nodes whose IP has a known CVE (from an opt-in exposure check), for the red badge.
  const vulnIds = useMemo(() => {
    const ids = new Set<string>();
    const vulnIps = new Set(
      Object.values(enrichment)
        .filter((e) => e.vulns.length > 0)
        .map((e) => e.ip),
    );
    if (!vulnIps.size) return ids;
    for (const n of graph.nodes) {
      const addr = addressFromId(n.id);
      if (addr && vulnIps.has(addr)) ids.add(n.id);
    }
    return ids;
  }, [enrichment, graph]);
  // Names that may be open to takeover, and the ones that look open, for the red ring.
  const leads = useMemo(() => takeoverLeads(graph), [graph]);
  const freshList = useMemo(() => freshNames(graph), [graph]);
  const takeoverIds = useMemo(() => {
    const ids = new Set<string>();
    for (const lead of leads) {
      if (takeoverState(lead, own(takeoverChecks, lead.name))?.hot) ids.add(lead.nodeId);
    }
    return ids;
  }, [leads, takeoverChecks]);
  // Hosts that share a fingerprint, and addresses that may be the real server behind a CDN.
  const looks = useMemo(() => {
    const groups = lookGroups(graph);
    return { groups, origins: originLeads(graph, groups) };
  }, [graph]);
  const originIds = useMemo(() => new Set(looks.origins.map((o) => o.hostId)), [looks]);
  const originsByAddress = useMemo(
    () =>
      new Map(looks.origins.map((o) => [o.hostId.replace(/^(dns|ip):/, ""), o.fronted.join(", ")])),
    [looks],
  );
  const takeoverNames = useMemo(
    () => new Set(leads.filter((l) => takeoverIds.has(l.nodeId)).map((l) => l.name)),
    [leads, takeoverIds],
  );
  const selected = tv.shownGraph.nodes.find((n) => n.id === selectedId) ?? null;

  stateRef.current.selectedId = selectedId;
  stateRef.current.matchIds = matches ? new Set(matches.map((m) => m.id)) : null;
  stateRef.current.importOpen = section !== null;
  stateRef.current.labels = labels;
  // On the slider the rings come from the run on show, not from the last comparison.
  stateRef.current.newIds = tv.vis ? tv.vis.fresh : changeIds.isNew;
  stateRef.current.changedIds = tv.vis ? EMPTY_SET : changeIds.changed;
  stateRef.current.graphView = view === "graph";
  stateRef.current.hiddenIds = tv.vis?.hidden ?? EMPTY_SET;
  stateRef.current.ghostIds = tv.vis?.ghost ?? EMPTY_SET;
  stateRef.current.vulnIds = vulnIds;
  stateRef.current.takeoverIds = takeoverIds;
  stateRef.current.originIds = originIds;
  stateRef.current.outIds = outIds;
  stateRef.current.hideOut = hideOut;
  // Repaint the canvas when names, change/vuln sets, or scope shift, even if the layout has settled.
  useEffect(() => {
    wakeRef.current?.();
  }, [labels, changeIds, vulnIds, takeoverIds, originIds, outIds, hideOut, tv.vis, view]);
  // Sliding to a run the selected node isn't in yet puts the selection away.
  useEffect(() => {
    if (selectedId && tv.vis?.hidden.has(selectedId)) setSelectedId(null);
  }, [selectedId, tv.vis]);
  // The count on the Changes icon: read now, and every half minute, even with the panel shut.
  // A page without the launch key (or with no server) simply shows none.
  useEffect(() => {
    let live = true;
    const read = () =>
      getUnread({ data: {} })
        .then((n) => live && setUnreadWatch(n))
        .catch(() => undefined);
    void read();
    const timer = window.setInterval(() => void read(), 30_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);
  useEffect(() => setPending(loadPending()), []);
  // Clear the "changes" flag once the Changes panel is open, and let a toast fade on its own.
  useEffect(() => {
    if (section === "changes") setUnseenChanges(false);
  }, [section]);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 7000);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Remember the open section and panel sizes between visits.
  useEffect(() => {
    setSection(readPref("lattice.section", isSectionPref, null));
    setPanelW(readPref("lattice.panelWidth", isWidthPref, PANEL.initial));
    setDetailsW(readPref("lattice.detailsWidth", isWidthPref, DETAILS.initial));
    const sets = loadSets();
    setMarkSets(sets);
    setLabels(loadLabels(sets.current));
    setNotes(loadNotes(sets.current));
    setScopeMap(loadScope(sets.current));
    setRulesText(loadRules(sets.current));
    setSavedQueries(readPref("lattice.queries", isStringList, []));
    setProject(loadActive());
  }, []);
  // While a project is open, its names, marks, notes and history are saved to its folder a
  // moment after they change.
  useEffect(() => {
    if (!project) return;
    const t = window.setTimeout(() => {
      putProjectState({ data: { id: project.id, state: projectState(project) } })
        .then(() => setProjectStatus((s) => (s?.startsWith("Not saved") ? null : s)))
        .catch((e) =>
          setProjectStatus(
            `Not saved to the project: ${e instanceof Error ? e.message : "Lattice couldn't reach its server."}`,
          ),
        );
    }, 1200);
    return () => window.clearTimeout(t);
  }, [project, labels, marks, rulesText, notes, projectEdits]);
  useEffect(() => writePref("lattice.section", section), [section]);
  useEffect(() => writePref("lattice.panelWidth", panelW), [panelW]);
  useEffect(() => writePref("lattice.detailsWidth", detailsW), [detailsW]);

  // "/" opens Nodes and puts the cursor in its search box.
  useEffect(() => {
    if (focusSearch) searchRef.current?.focus();
  }, [focusSearch]);

  useEffect(() => {
    apiRef.current?.onChromeChange();
    wakeRef.current();
  }, [selectedId, query]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const sim = new ForceSim(EMPTY_GRAPH);
    sim.settle();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let cam: Camera = { x: 0, y: 0, k: 1 };
    let camAnim: { from: Camera; to: Camera; t0: number; dur: number } | null = null;
    let palette: Palette = readPalette(canvas.parentElement);
    const view = { w: 1, h: 1, dpr: 1 };
    let userMoved = false;
    let fitted = false;
    let running = false;
    let raf = 0;
    let mode: "none" | "pan" | "drag" | "pinch" = "none";
    let dragNode: SimNode | null = null;
    let moved = 0;
    // A long press on a touch screen opens the map's menu, as a right-click does.
    let press = 0;
    let pressedAt = -Infinity;
    const stopPress = () => {
      window.clearTimeout(press);
      press = 0;
    };
    let last = { x: 0, y: 0 };
    let pinchDist = 1;
    let pinchMid = { x: 0, y: 0 };
    const pts = new Map<number, { x: number; y: number }>();

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const prevW = view.w;
      const prevH = view.h;
      view.w = Math.max(1, rect.width);
      view.h = Math.max(1, rect.height);
      if (fitted && prevW > 1 && prevH > 1) {
        // Keep the spot in the middle of the view in the middle, and scale with the
        // area so opening then closing a panel lands back where you were.
        const wx = (prevW / 2 - cam.x) / cam.k;
        const wy = (prevH / 2 - cam.y) / cam.k;
        cam.k = clamp(cam.k * Math.sqrt((view.w * view.h) / (prevW * prevH)), MIN_ZOOM, 3.4);
        cam.x = view.w / 2 - wx * cam.k;
        cam.y = view.h / 2 - wy * cam.k;
      }
      view.dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(view.w * view.dpr);
      canvas.height = Math.round(view.h * view.dpr);
    };

    // Panels sit beside the map now, so it only needs breathing room at the edges.
    const pads = () => ({ top: 24, bottom: 24, left: 24, right: 24 });

    const cameraForFit = (): Camera => {
      // Nothing to frame yet: keep the origin in the middle of the view.
      if (!sim.nodes.length) return { k: 1, x: view.w / 2, y: view.h / 2 };
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const n of sim.nodes) {
        minX = Math.min(minX, n.x - n.r - 36);
        minY = Math.min(minY, n.y - n.r - 20);
        maxX = Math.max(maxX, n.x + n.r + 36);
        maxY = Math.max(maxY, n.y + n.r + 42);
      }
      const p = pads();
      const bw = Math.max(80, maxX - minX);
      const bh = Math.max(80, maxY - minY);
      const availW = Math.max(48, view.w - p.left - p.right);
      const availH = Math.max(48, view.h - p.top - p.bottom);
      const k = clamp(Math.min(availW / bw, availH / bh), MIN_ZOOM, 1.65);
      const sx = p.left + availW / 2;
      const sy = p.top + availH / 2;
      return { k, x: sx - ((minX + maxX) / 2) * k, y: sy - ((minY + maxY) / 2) * k };
    };

    const wake = () => {
      if (running) return;
      running = true;
      raf = requestAnimationFrame(frame);
    };
    wakeRef.current = wake;

    const paint = () => {
      const status = sim.frozen
        ? "Frozen"
        : sim.dragging
          ? "Dragging"
          : sim.alpha > 0.02
            ? "Cooling"
            : "Settled";
      // The globe and map write their own count there; a repaint must not overwrite it.
      if (statusRef.current && stateRef.current.graphView) {
        const hidden = stateRef.current.hiddenIds.size;
        statusRef.current.textContent =
          hidden > 0
            ? `${sim.nodes.length - hidden} of ${sim.nodes.length} nodes · ${status}`
            : `${sim.nodes.length} nodes · ${sim.links.length} links · ${status}`;
      }
      if (heatRef.current)
        heatRef.current.style.width = `${Math.round(Math.min(1, sim.alpha) * 100)}%`;
      if (zoomRef.current) zoomRef.current.textContent = `${Math.round(cam.k * 100)}%`;
      drawGraph(ctx, {
        sim,
        cam,
        width: view.w,
        height: view.h,
        dpr: view.dpr,
        palette,
        selectedId: stateRef.current.selectedId,
        hoverId: stateRef.current.hoverId,
        matchIds: stateRef.current.matchIds,
        labels: stateRef.current.labels,
        newIds: stateRef.current.newIds,
        changedIds: stateRef.current.changedIds,
        vulnIds: stateRef.current.vulnIds,
        takeoverIds: stateRef.current.takeoverIds,
        originIds: stateRef.current.originIds,
        outIds: stateRef.current.outIds,
        hideOut: stateRef.current.hideOut,
        hiddenIds: stateRef.current.hiddenIds,
        ghostIds: stateRef.current.ghostIds,
      });
    };

    function frame(now: number) {
      let again = false;
      if (camAnim) {
        const u = Math.min(1, (now - camAnim.t0) / camAnim.dur);
        const e = 1 - (1 - u) ** 3;
        cam.x = camAnim.from.x + (camAnim.to.x - camAnim.from.x) * e;
        cam.y = camAnim.from.y + (camAnim.to.y - camAnim.from.y) * e;
        cam.k = camAnim.from.k + (camAnim.to.k - camAnim.from.k) * e;
        if (u >= 1) camAnim = null;
        else again = true;
      }
      if (sim.tick()) again = true;
      // Until you pan or zoom yourself, the camera keeps the whole map framed as it moves.
      if (!userMoved && fitted && !camAnim && !sim.dragging && sim.alpha > 0.002) {
        const target = cameraForFit();
        cam.x += (target.x - cam.x) * 0.18;
        cam.y += (target.y - cam.y) * 0.18;
        cam.k += (target.k - cam.k) * 0.18;
      }
      paint();
      if (again || sim.alpha > 0.0015 || sim.dragging || mode !== "none") {
        raf = requestAnimationFrame(frame);
      } else {
        running = false;
      }
    }

    const snapFit = () => {
      const next = cameraForFit();
      cam = next;
      camAnim = null;
      fitted = true;
      wake();
    };

    const animateTo = (target: Camera) => {
      if (reduced || !fitted) {
        cam.x = target.x;
        cam.y = target.y;
        cam.k = target.k;
        fitted = true;
        camAnim = null;
        wake();
        return;
      }
      camAnim = { from: { ...cam }, to: target, t0: performance.now(), dur: 320 };
      wake();
    };

    const toWorld = (sx: number, sy: number) => ({
      x: (sx - cam.x) / cam.k,
      y: (sy - cam.y) / cam.k,
    });

    const local = (e: { clientX: number; clientY: number }) => {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    const zoomAt = (sx: number, sy: number, nextK: number) => {
      const k = clamp(nextK, MIN_ZOOM, 3.4);
      const wx = (sx - cam.x) / cam.k;
      const wy = (sy - cam.y) / cam.k;
      cam.k = k;
      cam.x = sx - wx * k;
      cam.y = sy - wy * k;
      userMoved = true;
      camAnim = null;
      wake();
    };

    const endDrag = () => {
      if (!dragNode) return;
      sim.dragging = false;
      if (dragNode.held) {
        dragNode.fx = dragNode.x;
        dragNode.fy = dragNode.y;
      } else {
        dragNode.fx = null;
        dragNode.fy = null;
      }
      dragNode = null;
    };

    apiRef.current = {
      reheat: () => {
        sim.reheat();
        setFrozen(false);
        wake();
      },
      toggleFreeze: () => {
        if (sim.frozen) {
          sim.frozen = false;
          sim.alpha = 0;
          setFrozen(false);
        } else {
          endDrag();
          mode = "none";
          sim.freeze();
          setFrozen(true);
        }
        wake();
      },
      fit: () => {
        // Fit also turns framing back on, so later panel changes and reheats stay framed.
        userMoved = false;
        animateTo(cameraForFit());
      },
      zoomBy: (factor) => {
        const p = pads();
        zoomAt(
          p.left + (view.w - p.left - p.right) / 2,
          p.top + (view.h - p.top - p.bottom) / 2,
          cam.k * factor,
        );
      },
      centerOn: (id, onlyIfHidden) => {
        const n = sim.byId.get(id);
        if (!n) return;
        const sx = n.x * cam.k + cam.x;
        const sy = n.y * cam.k + cam.y;
        const p = pads();
        const hidden = sx < p.left || sx > view.w - p.right || sy < p.top || sy > view.h - p.bottom;
        if (onlyIfHidden && !hidden) return;
        const k = clamp(Math.max(cam.k, 1), MIN_ZOOM, 3.4);
        const cx = (p.left + view.w - p.right) / 2;
        const cy = (p.top + view.h - p.bottom) / 2;
        userMoved = true;
        animateTo({ k, x: cx - n.x * k, y: cy - n.y * k });
      },
      toggleHold: (id) => sim.toggleHold(id),
      load: (data) => {
        endDrag();
        mode = "none";
        sim.replace(data);
        setFrozen(false);
        userMoved = false;
        palette = readPalette(canvas.parentElement);
        snapFit();
      },
      merge: (data) => {
        sim.merge(data);
        // Until you pan or zoom, keep the growing graph framed. A frozen graph doesn't
        // move, so the frame loop won't refit it on its own.
        if (!userMoved && (sim.frozen || sim.alpha <= 0.002)) animateTo(cameraForFit());
        else wake();
      },
      recolor: () => {
        palette = readPalette(canvas.parentElement);
        wake();
      },
      setForces: (next) => {
        sim.setForces(next);
        wake();
      },
      onChromeChange: () => {
        if (!userMoved) {
          if (!fitted) snapFit();
          else animateTo(cameraForFit());
        } else wake();
      },
    };

    const pick = (sx: number, sy: number) => {
      const w = toWorld(sx, sy);
      return hitTest(
        sim,
        w.x,
        w.y,
        cam.k,
        [stateRef.current.hoverId, stateRef.current.selectedId],
        stateRef.current.hiddenIds,
      );
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      canvas.setPointerCapture(e.pointerId);
      const p = local(e);
      pts.set(e.pointerId, p);
      moved = 0;
      if (pts.size >= 2) {
        stopPress();
        endDrag();
        const arr = [...pts.values()];
        mode = "pinch";
        pinchDist = Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y) || 1;
        pinchMid = { x: (arr[0].x + arr[1].x) / 2, y: (arr[0].y + arr[1].y) / 2 };
        return;
      }
      const hit = pick(p.x, p.y);
      stopPress();
      if (e.pointerType !== "mouse") {
        const at = { x: e.clientX, y: e.clientY };
        press = window.setTimeout(() => {
          press = 0;
          if (moved > 8 || pts.size !== 1) return;
          pressedAt = performance.now();
          endDrag();
          mode = "none";
          setMenu({ ...at, id: hit?.id ?? null });
        }, 550);
      }
      if (hit) {
        mode = "drag";
        dragNode = hit;
        setSelectedId(hit.id);
        if (!sim.frozen) {
          hit.fx = hit.x;
          hit.fy = hit.y;
          sim.dragging = true;
          sim.alpha = Math.max(sim.alpha, 0.42);
        }
      } else {
        mode = "pan";
        dragNode = null;
      }
      last = p;
      canvas.style.cursor = "grabbing";
      wake();
    };

    const onPointerMove = (e: PointerEvent) => {
      const p = local(e);
      if (!pts.has(e.pointerId) && mode === "none") {
        const hit = pick(p.x, p.y);
        const next = hit?.id ?? null;
        canvas.style.cursor = hit ? "pointer" : "grab";
        if (stateRef.current.hoverId !== next) {
          stateRef.current.hoverId = next;
          wake();
        }
        return;
      }
      if (!pts.has(e.pointerId)) return;
      const prev = pts.get(e.pointerId)!;
      moved += Math.hypot(p.x - prev.x, p.y - prev.y);
      pts.set(e.pointerId, p);
      if (moved > 8) stopPress();

      if (mode === "pinch" && pts.size >= 2) {
        const arr = [...pts.values()];
        const dist = Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y) || 1;
        const mid = { x: (arr[0].x + arr[1].x) / 2, y: (arr[0].y + arr[1].y) / 2 };
        cam.x += mid.x - pinchMid.x;
        cam.y += mid.y - pinchMid.y;
        const k = clamp(cam.k * (dist / pinchDist), MIN_ZOOM, 3.4);
        const wx = (mid.x - cam.x) / cam.k;
        const wy = (mid.y - cam.y) / cam.k;
        cam.k = k;
        cam.x = mid.x - wx * k;
        cam.y = mid.y - wy * k;
        pinchDist = dist;
        pinchMid = mid;
        userMoved = true;
        camAnim = null;
        wake();
        return;
      }
      if (mode === "drag" && dragNode) {
        const w = toWorld(p.x, p.y);
        dragNode.x = w.x;
        dragNode.y = w.y;
        dragNode.vx = 0;
        dragNode.vy = 0;
        if (!sim.frozen) {
          dragNode.fx = w.x;
          dragNode.fy = w.y;
          sim.dragging = true;
          sim.alpha = Math.max(sim.alpha, 0.42);
        } else if (dragNode.held) {
          dragNode.fx = w.x;
          dragNode.fy = w.y;
        }
        if (moved > 3) userMoved = true;
        wake();
        return;
      }
      if (mode === "pan") {
        cam.x += p.x - last.x;
        cam.y += p.y - last.y;
        last = p;
        if (moved > 3) {
          userMoved = true;
          camAnim = null;
        }
        wake();
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      stopPress();
      pts.delete(e.pointerId);
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      if (pts.size >= 2) return;
      if (pts.size === 1) {
        mode = "pan";
        endDrag();
        const only = [...pts.values()][0];
        last = only;
        return;
      }
      if (mode === "pan" && moved < 5) setSelectedId(null);
      endDrag();
      mode = "none";
      const p = local(e);
      const hit = pick(p.x, p.y);
      stateRef.current.hoverId = hit?.id ?? null;
      canvas.style.cursor = hit ? "pointer" : "grab";
      wake();
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      const factor = Math.exp(-e.deltaY * 0.0014);
      zoomAt(p.x, p.y, cam.k * factor);
    };

    // The map's own menu in place of the browser's (which only offers to save the canvas).
    const onMenu = (e: MouseEvent) => {
      e.preventDefault();
      // Some phones send this after a long press too: that press has opened the menu already.
      if (performance.now() - pressedAt < 1000) return;
      const p = local(e);
      const hit = pick(p.x, p.y);
      setMenu({ x: e.clientX, y: e.clientY, id: hit?.id ?? null });
    };

    const onDbl = (e: MouseEvent) => {
      const p = local(e);
      const hit = pick(p.x, p.y);
      if (hit) toggleHoldRef.current(hit.id);
    };

    const onKey = (e: KeyboardEvent) => {
      const typing =
        e.target instanceof HTMLElement &&
        (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA");
      if (e.key === "Escape") {
        setSelectedId(null);
        return;
      }
      // Leave browser shortcuts (Ctrl/Cmd+F, Ctrl+R, Ctrl+0) to the browser.
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        setSection("nodes");
        setFocusSearch((n) => n + 1);
      } else if (e.key === "r" || e.key === "R") {
        apiRef.current?.reheat();
      } else if (e.key === "f" || e.key === "F") {
        apiRef.current?.toggleFreeze();
      } else if (e.key === "0") {
        apiRef.current?.fit();
      }
    };

    resize();
    snapFit();
    palette = readPalette(canvas.parentElement);
    paint();

    const ro = new ResizeObserver(() => {
      resize();
      if (!userMoved) snapFit();
      else wake();
    });
    ro.observe(canvas);
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("dblclick", onDbl);
    canvas.addEventListener("contextmenu", onMenu);
    window.addEventListener("keydown", onKey);
    const onFonts = () => {
      palette = readPalette(canvas.parentElement);
      wake();
    };
    document.fonts?.ready.then(onFonts).catch(() => {});

    return () => {
      cancelAnimationFrame(raf);
      running = false;
      wakeRef.current = () => {};
      apiRef.current = null;
      ro.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("dblclick", onDbl);
      canvas.removeEventListener("contextmenu", onMenu);
      stopPress();
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  function toggleHold(id: string) {
    const on = apiRef.current?.toggleHold(id);
    if (on == null) return;
    setHolds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
    wakeRef.current();
  }
  toggleHoldRef.current = toggleHold;

  function selectFromSearch(id: string) {
    setSelectedId(id);
    apiRef.current?.centerOn(id, false);
  }

  /** Jump to a host by its address (from the Changes panel), showing it on the graph. */
  function selectByAddress(addr: string) {
    const id = [`ip:${addr.toLowerCase()}`, `dns:${addr.toLowerCase()}`].find((i) =>
      tv.shownGraph.nodes.some((n) => n.id === i),
    );
    if (!id) return;
    setView("graph");
    setSelectedId(id);
    apiRef.current?.centerOn(id, false);
  }

  function selectNeighbor(id: string) {
    setSelectedId(id);
    apiRef.current?.centerOn(id, true);
  }

  function applyGraph(next: GraphData) {
    setGraph(next);
    lastTitleRef.current = next.title;
    // Any other map ends the history that was on show.
    setTimeline(null);
    setSelectedId(null);
    setQuery("");
    setHolds(new Set());
    setFrozen(false);
    apiRef.current?.load(next);
  }

  /** Update the drawn graph to a newer version of itself, keeping layout, zoom and selection. */
  function mergeGraph(next: GraphData) {
    const ids = new Set(next.nodes.map((n) => n.id));
    setGraph(next);
    setTimeline(null);
    setSelectedId((cur) => (cur && ids.has(cur) ? cur : null));
    setHolds((cur) => {
      const kept = [...cur].filter((id) => ids.has(id));
      return kept.length === cur.size ? cur : new Set(kept);
    });
    apiRef.current?.merge(next);
  }

  // ---- Live drawing: a scan that is still running, or a file another program is writing.
  // Every live source keeps its own feed of events. One at a time is drawn; loading any
  // other map stops drawing it, and it doesn't take the map back by itself.
  const feedsRef = useRef(new Map<string, BbotFeed>());
  const liveRef = useRef<{ id: string; drawn: boolean; pending: boolean } | null>(null);
  const ignoredRef = useRef(new Set<string>());
  const geoSeqRef = useRef(0);

  /** Place a graph's public hosts on the globe and map, ignoring answers that came too late. */
  function locateGraph(next: GraphData, pickView: boolean) {
    const seq = ++geoSeqRef.current;
    void geolocateGraph(next, finePlace).then(({ hosts }) => {
      if (seq !== geoSeqRef.current) return;
      setGeo(hosts);
      if (pickView) {
        setOriginReport(null);
        setGeoSelId(null);
        setView(hosts.length > 0 ? "map" : "graph");
      }
    });
  }

  /** The map on screen is not a saved run: drop the comparison that belonged to the last one. */
  function clearChanges(note?: string) {
    setDiff(null);
    setDiffTarget(null);
    setDiffKey(null);
    setDiffSince(null);
    setChangesNote(note ?? null);
    setUnseenChanges(false);
    setShownPending(null);
    setMapRun(null);
    setCompareLabel(null);
  }

  /** Show the changes of a run that is waiting for review. */
  function openPending(run: PendingRun) {
    setDiff(run.diff);
    setDiffTarget(run.title);
    setDiffKey(run.key);
    setDiffSince(run.since);
    setShownPending(run.id);
    setCompareLabel(null);
    setChangesNote(
      mapRun && mapRun.key === run.key && mapRun.at === run.at
        ? null
        : "These are the changes of an earlier run; the map shows something else.",
    );
  }

  function review(ids: string[] | "all") {
    setPending(markReviewed(ids));
  }

  /** Compare the map on screen with an earlier snapshot: a stored run, or a scan file. */
  function compareWith(prev: Snapshot, label: string, since: number | null) {
    const cur = snapshotFromGraph(graph, mapRun?.key ?? "compare");
    setDiff(diffSnapshots(prev, cur));
    setDiffTarget((t) => t ?? graph.title);
    setDiffKey(mapRun?.key ?? null);
    setDiffSince(since);
    setShownPending(null);
    setCompareLabel(label);
    setChangesNote(null);
  }

  async function compareFile(file: File) {
    let text: string;
    try {
      text = await file.text();
    } catch {
      setChangesNote(`Couldn't read ${file.name}.`);
      return;
    }
    const result = parseScan(text);
    if (!result.ok) {
      setChangesNote(`${file.name}: ${result.error}`);
      return;
    }
    compareWith(snapshotFromGraph(result.graph, "file"), file.name, null);
  }

  /** Another map is being loaded: stop every live source from drawing over it. */
  function detachLive() {
    geoSeqRef.current += 1;
    for (const id of feedsRef.current.keys()) ignoredRef.current.add(id);
    if (liveRef.current) ignoredRef.current.add(liveRef.current.id);
    feedsRef.current.clear();
    liveRef.current = null;
  }

  /**
   * New text from a live source. "live": it is on the map. "waiting": another live source
   * has the map, so this one is gathered and drawn once that one ends. "off": another map
   * was loaded since, so the source should stop sending.
   */
  function liveText(id: string, text: string, opts: LiveOpts): LiveResult {
    if (opts.takeOver) {
      if (liveRef.current?.id !== id) detachLive();
      ignoredRef.current.delete(id);
    }
    if (ignoredRef.current.has(id)) return "off";
    let feed = feedsRef.current.get(id);
    if (!feed || opts.reset) {
      feed = new BbotFeed();
      feedsRef.current.set(id, feed);
    }
    const added = text ? feed.push(text) : 0;
    if (!liveRef.current) liveRef.current = { id, drawn: false, pending: false };
    const live = liveRef.current;
    if (live.id !== id) return "waiting";
    if (opts.reset) live.drawn = false;
    if (added) live.pending = true;
    // Still catching up on a backlog: gather it all, then draw it in one go.
    if (opts.hold || (live.drawn && !live.pending && !opts.takeOver)) return "live";

    live.pending = false;
    const result = feed.build();
    if (!result.ok) {
      if (!live.drawn) setImportNote(`${opts.label} · waiting for something to draw…`);
      return "live";
    }
    const next = opts.meta ? { ...result.graph, ...opts.meta } : result.graph;
    setImportNote(`${opts.label} · ${result.note}`);
    if (live.drawn) mergeGraph(next);
    else {
      applyGraph(next);
      clearChanges();
    }
    locateGraph(next, !live.drawn);
    live.drawn = true;
    return "live";
  }

  /** Stop drawing a live source and forget its events. */
  function endLive(id: string) {
    if (liveRef.current?.id === id) liveRef.current = null;
    feedsRef.current.delete(id);
    ignoredRef.current.delete(id);
  }

  const follow = useFollow(liveText, endLive);

  function tune(next: Forces) {
    setForces(next);
    apiRef.current?.setForces(next);
  }

  /** The report as HTML, built from what is loaded. It is inert: see REPORT_CSP. */
  function reportTitle() {
    return (
      diffTarget ||
      (graph.nodes.length ? graph.title : geo.length ? "Located hosts" : "Lattice report")
    ).trim();
  }

  function reportParts() {
    const title = reportTitle();
    return {
      title,
      html: buildReportHtml({ title, graph, geo, enrichment, labels, scope, hideOut }),
    };
  }

  /** Open the report in a new tab. */
  function exportReport() {
    const { html } = reportParts();
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    window.open(url, "_blank", "noopener,noreferrer");
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  /** Download the report as a file, to keep or send. */
  function saveReport() {
    const { title, html } = reportParts();
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = reportFileName(title);
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  /** Something is on the map, or on its way there from a live source. */
  const mapInUse =
    graph.nodes.length > 0 ||
    geo.length > 0 ||
    follow.state?.status === "starting" ||
    follow.state?.status === "following";

  /**
   * Save a complete run in its history and compare it with the run before it. `show`: it is
   * the map on screen, so the Changes panel shows this comparison. What is saved and compared
   * is decided in history.ts.
   */
  function recordRun(
    graph: GraphData,
    history: { key: string; run: string },
    title: string,
    kicker: string,
    show: boolean,
  ) {
    const {
      snap,
      prev,
      diff: d,
      summary,
      again,
      waiting,
    } = planRun(loadSnapshots(history.key), graph, history, kicker);
    const saved = addSnapshot(snap);
    // A run loaded while a project is open belongs to it: its history is saved there.
    setProject((p) => {
      if (!p) return p;
      const next = withHistory(p, history.key);
      if (next !== p) saveActive(next);
      return next;
    });
    setProjectEdits((n) => n + 1);
    // A run that changed something waits for review, drawn or not, so the next run of a
    // Monitor can't push it off the screen.
    if (waiting && summary) {
      setPending(
        addPending({
          key: history.key,
          title,
          at: snap.at,
          since: prev?.at ?? null,
          summary,
          diff: d,
        }),
      );
    }
    if (show) {
      setDiff(d);
      setDiffTarget(title);
      setDiffKey(history.key);
      setDiffSince(prev?.at ?? null);
      setMapRun({ key: history.key, at: snap.at });
      setCompareLabel(null);
      setShownPending(waiting ? `${history.key}|${snap.at}` : null);
      setChangesNote(
        saved
          ? null
          : "This run could not be saved: the browser's storage for Lattice is full. Clear some history to keep comparing.",
      );
    }
    // Only announce what the Changes panel is showing: a run saved without being drawn
    // would send you to another map's comparison. It still waits in the list for review.
    if (show && summary && !again) {
      setUnseenChanges(true);
      setToast(`${title} · ${summary}`);
    }
  }

  /**
   * Layer a file onto the map on screen instead of replacing it. The result is several runs
   * on one map, so it is not saved as a run or compared with one.
   */
  function addText(text: string): boolean {
    if (!graph.nodes.length && !geo.length) return mapText(text);
    detachLive();
    follow.release();
    const seq = ++geoSeqRef.current;
    const placed = (hosts: GeoHost[]) => {
      if (seq === geoSeqRef.current) setGeo((cur) => combineGeo(cur, hosts));
    };
    const notSaved =
      "Several files on one map are not one run, so this map is not saved or compared with earlier runs.";
    if (looksLikeShare(text)) {
      setImportNote("A shared map opens on its own: use Import, not Add to this map.");
      return false;
    }
    if (looksLikeExposure(text)) {
      const ex = parseExposure(text);
      if (!ex.ok) {
        setImportNote(ex.error);
        return false;
      }
      const { graph: next, added } = combineGraphs(graph, ex.graph);
      mergeGraph(next);
      placed(ex.geo);
      clearChanges(notSaved);
      setImportNote(`Added ${ex.source} · ${added.nodes} new nodes · ${ex.geo.length} on the map`);
      return true;
    }
    if (looksLikeIpList(text)) {
      const entries = parseIpList(text);
      if (!entries.length) {
        setImportNote("No IP addresses found in that list.");
        return false;
      }
      setImportNote(`Adding an IP list · placing ${entries.length} addresses…`);
      void geolocateIpList(entries, finePlace).then(({ hosts, total }) => {
        placed(hosts);
        setImportNote(`Added an IP list · ${hosts.length} of ${total} placed`);
      });
      clearChanges(notSaved);
      return true;
    }
    const result = parseScan(text);
    if (!result.ok) {
      setImportNote(result.error);
      return false;
    }
    const { graph: next, added } = combineGraphs(graph, result.graph);
    mergeGraph(next);
    clearChanges(notSaved);
    setImportNote(
      `Added ${result.format === "nmap" ? "nmap XML" : "BBOT events"} · ${added.nodes} new nodes, ${added.links} new links`,
    );
    void geolocateGraph(next, finePlace).then(({ hosts }) => placed(hosts));
    return true;
  }

  /**
   * Open a project: its set takes the names and marks saved in it, and its histories are put
   * back. A new project starts from the set of the same name, if there is one.
   */
  function openProject(info: ProjectInfo, state: ProjectState | null) {
    const set = projectSet(info.name);
    const ok = state ? applyProjectState(set, state) : true;
    switchMarkSet(set);
    if (state) setPending(loadPending());
    const next: ActiveProject = {
      id: info.id,
      name: info.name,
      set,
      keys: state ? Object.keys(state.histories) : [],
    };
    saveActive(next);
    setProject(next);
    setProjectStatus(
      ok
        ? `Opened. Names and marks are in the set "${set}".`
        : "Opened, but the browser's storage for Lattice is full, so some history was left out.",
    );
  }

  function closeProject() {
    saveActive(null);
    setProject(null);
    setProjectStatus(null);
  }

  /** Map a scan, and keep its text in the open project. */
  function mapAndKeep(text: string, meta?: MapMeta, opts?: MapOpts): boolean {
    const ok = mapText(text, meta, opts);
    const p = project;
    if (!ok || !p || !text.trim() || opts?.restore || looksLikeShare(text)) return ok;
    keepInProject(p, meta, (name) => putProjectRun({ data: { id: p.id, name, text } }));
    return ok;
  }

  /** A scan drawn live has finished: the server keeps its output in the open project. */
  function keepLiveScan(scan: string, meta: MapMeta) {
    const p = project;
    if (p) keepInProject(p, meta, (name) => keepScanInProject({ data: { id: p.id, scan, name } }));
  }

  function keepInProject(
    p: ActiveProject,
    meta: MapMeta | undefined,
    put: (name: string) => Promise<{ run: { name: string }; added: boolean }>,
  ) {
    const name = meta?.title || lastTitleRef.current || "Scan";
    put(name)
      .then((r) => {
        setProjectRuns((n) => n + 1);
        setProjectStatus(r.added ? `Kept ${r.run.name} in the project.` : null);
      })
      .catch((e) =>
        setProjectStatus(
          `${name} was not kept in the project: ${e instanceof Error ? e.message : "Lattice couldn't reach its server."}`,
        ),
      );
  }

  /**
   * Open a map a teammate shared. Its names, scope and notes go in a set of their own, so they
   * never mix with yours; it is not one of your runs, so it is not saved or compared.
   */
  function openShare(b: ShareBundle) {
    applyGraph(b.graph);
    clearChanges("A shared map is not one of your runs, so it is not saved or compared with them.");
    setGeo(b.geo);
    setGeoSelId(null);
    setView(b.graph.nodes.length ? "graph" : "map");
    const has =
      Object.keys(b.labels).length ||
      Object.keys(b.scope).length ||
      b.rules.trim() ||
      Object.keys(b.notes).length;
    let where = "";
    if (has) {
      const base = cleanSetName(`Shared · ${b.title}`) ?? "Shared";
      let name = base;
      for (let i = 2; markSets.names.includes(name); i++) name = `${base.slice(0, 36)} ${i}`;
      saveLabels(b.labels, name);
      saveScope(b.scope, name);
      saveRules(b.rules, name);
      saveNotes(b.notes, name);
      switchMarkSet(name);
      where = ` · its names and scope are in the set "${name}"`;
    }
    setImportNote(
      `Shared map "${b.title}" · ${b.graph.nodes.length} nodes · ${b.geo.length} on the world map${where}`,
    );
    if (b.graph.nodes.length) window.setTimeout(() => apiRef.current?.fit(), 60);
  }

  function mapText(text: string, meta?: MapMeta, opts?: MapOpts): boolean {
    // A scan that had finished before this page opened fills an empty map, nothing more:
    // it never replaces something you loaded since. It still goes into its history.
    if (opts?.saveOnly || (opts?.restore && (mapInUse || liveRef.current))) {
      const result = parseScan(text);
      if (result.ok) {
        const { history } = historyOf(result, opts, Boolean(meta), false);
        const graph = meta ? { ...result.graph, ...meta } : result.graph;
        if (history && graph.nodes.length) {
          recordRun(graph, history, graph.title, graph.kicker, false);
        }
      }
      return true;
    }
    // A live scan finishing: its events are already drawn, so update in place.
    const live = liveRef.current;
    const feedId = opts?.feed;
    const finishing = Boolean(feedId && live?.id === feedId && live.drawn);
    const feed = finishing && feedId ? feedsRef.current.get(feedId) : undefined;
    if (feedId) endLive(feedId);
    if (!finishing) {
      detachLive();
      follow.release();
    }
    // A map a teammate shared: its own hosts, names and scope, in a set of its own.
    if (looksLikeShare(text)) {
      const r = readShare(text);
      if (!r.ok) {
        setImportNote(r.error);
        return false;
      }
      openShare(r.bundle);
      return true;
    }
    // Shodan / Censys / geo-CSV exports carry their own coordinates — use them straight.
    if (looksLikeExposure(text)) {
      const ex = parseExposure(text);
      if (!ex.ok) {
        setImportNote(ex.error);
        return false;
      }
      setImportNote(`${ex.source} · ${ex.note}`);
      applyGraph(meta ? { ...ex.graph, ...meta } : ex.graph);
      clearChanges();
      setGeo(ex.geo);
      setGeoSelId(null);
      setView(ex.geo.length > 0 ? "map" : "graph");
      return true;
    }
    // A plain list of IP addresses: geolocate it offline and drop it on the map.
    if (looksLikeIpList(text)) {
      const entries = parseIpList(text);
      if (!entries.length) {
        setImportNote("No IP addresses found in that list.");
        return false;
      }
      applyGraph(EMPTY_GRAPH);
      clearChanges();
      setImportNote(`IP list · placing ${entries.length} addresses…`);
      void geolocateIpList(entries, finePlace).then(({ hosts, unplaceable, total }) => {
        setGeo(hosts);
        setGeoSelId(null);
        setView(hosts.length > 0 ? "map" : "graph");
        setImportNote(
          `IP list · ${hosts.length} of ${total} placed` +
            (unplaceable ? ` · ${unplaceable} with no known location` : ""),
        );
      });
      return true;
    }
    const fromFeed = feed?.build();
    const result = fromFeed?.ok ? { ...fromFeed, format: "bbot" as const } : parseScan(text);
    if (!result.ok) {
      setImportNote(result.error);
      return false;
    }
    setImportNote(`${result.format === "nmap" ? "nmap XML" : "BBOT events"} · ${result.note}`);
    const graph = meta ? { ...result.graph, ...meta } : result.graph;
    if (finishing) mergeGraph(graph);
    else applyGraph(graph);
    // Monitoring: save a complete run and compare it with the last one in the same history
    // (same target, scanner and place).
    const { history, label, why } = historyOf(result, opts, Boolean(meta), Boolean(fromFeed?.ok));
    if (history && graph.nodes.length) {
      recordRun(graph, history, meta?.title ?? label ?? graph.title, graph.kicker, true);
    } else {
      clearChanges(
        why && graph.nodes.length
          ? `${why}, so it was not saved or compared with earlier runs.`
          : undefined,
      );
    }
    // The scan type picks the view: public (out in the world) hosts go on the map,
    // a private network stays on the graph. A live scan picked its view when it started.
    locateGraph(graph, !finishing);
    return true;
  }

  /** Show what a watch run changed in the Changes panel. */
  function showRunDiff(
    watch: Pick<WatchView, "id" | "name">,
    run: RunRecord,
    before: RunRecord | undefined,
    truncated: string,
  ) {
    const d = diffFromRun(run);
    if (d) {
      setDiff(d);
      setDiffTarget(watch.name);
      setDiffKey(null);
      setShownPending(null);
      setCompareLabel(null);
      setMapRun(null);
      setDiffSince(before?.at ?? null);
      setChangesNote(truncated.trim() || null);
    } else {
      clearChanges(
        run.baseline || run.seed
          ? `Baseline: Lattice recorded ${run.hosts} hosts and ${run.ports} open ports as what already exists. Changes show from the next run.${truncated}`
          : `This run was already in the folder when the watch began, so it is history, not news.${truncated}`,
      );
    }
  }

  /**
   * Draw a run the background monitor compared, and show what it found in Changes. A watch
   * with two or more runs is drawn whole, laid out once, with the time slider on the run
   * that was picked; picking another of its runs then only moves the slider.
   */
  async function drawWatchRun(
    watch: Pick<WatchView, "id" | "name">,
    run: RunRecord,
    before: RunRecord | undefined,
  ): Promise<string | null> {
    const cur = timelineRef.current;
    const there = cur && cur.watch === watch.id ? cur.runKeys.indexOf(run.key) : -1;
    if (cur && there >= 0) {
      setTimeline({ ...cur, index: there });
      showRunDiff(watch, run, before, "");
      return null;
    }
    let history: Awaited<ReturnType<typeof getWatchTimeline>> = null;
    try {
      history = await getWatchTimeline({ data: { watch: watch.id } });
    } catch {
      // The slider is an extra: without it the run is drawn on its own, as before.
    }
    const at = history ? history.runKeys.indexOf(run.key) : -1;
    if (at < 0) history = null;
    let res;
    try {
      res = history
        ? { text: history.text, truncated: history.truncated }
        : await getRunText({ data: { watch: watch.id, key: run.key } });
    } catch (e) {
      return e instanceof Error ? e.message : "Couldn't read that run.";
    }
    const when = new Date(run.at).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    // The watch keeps its own history on the server; it is not added to this browser's.
    const drawn = mapText(
      res.text,
      { title: watch.name, kicker: `Watch · ${when}` },
      { partial: "This run belongs to a watch" },
    );
    if (!drawn) return "There was nothing to draw in that run.";
    if (history) {
      setTimeline({
        watch: watch.id,
        name: watch.name,
        runKeys: history.runKeys,
        runs: history.runs,
        records: history.records,
        index: at,
        namesOnly: history.namesOnly,
      });
    }
    showRunDiff(watch, run, before, res.truncated ? " The file was too large to draw whole." : "");
    return null;
  }

  /** A made-up target with five weekly runs: Changes for the last one, and the time slider. */
  function loadSample() {
    const runs = sampleRuns();
    for (const text of runs.slice(0, -1)) mapText(text, undefined, { saveOnly: true });
    mapText(runs[runs.length - 1]);
    setSection("changes");
    // The same target with every host it ever had, laid out once, for the slider.
    const sample = sampleTimeline(Date.now());
    const parsed = parseScan(sample.text);
    if (!parsed.ok) return;
    applyGraph({ ...parsed.graph, title: SAMPLE_TARGET, kicker: "Sample · a made-up target" });
    // The sample's addresses can't be looked up, so it brings its own places for the globe.
    geoSeqRef.current += 1;
    setGeo(sample.geo);
    setGeoSelId(null);
    setTimeline({
      watch: "sample",
      name: SAMPLE_TARGET,
      runKeys: sample.runs.map((_, i) => `sample-${i + 1}`),
      runs: sample.runs,
      records: sample.records,
      index: sample.runs.length - 1,
      namesOnly: true,
    });
  }

  /** Click a side-bar icon to open its section; click it again to close the panel. */
  function toggleSection(next: Section) {
    setSection((cur) => (cur === next ? null : next));
  }

  const onScanActivity = useCallback((n: number) => setScansRunning(n), []);
  const empty = graph.nodes.length === 0;
  // Each panel can grow only until the map would drop below its minimum width.
  const room = (other: number) =>
    typeof window === "undefined" ? 9999 : window.innerWidth - 64 - other - MAP_MIN;
  const panelMax = Math.max(PANEL.min, Math.min(PANEL.max, room(selected ? detailsW : 0)));
  const detailsMax = Math.max(DETAILS.min, Math.min(DETAILS.max, room(section ? panelW : 0)));
  const sectionInfo = SECTIONS.find((s) => s.id === section);

  return (
    <main className="flex h-dvh w-full flex-col overflow-hidden bg-bg text-fg sm:flex-row">
      <p className="sr-only" aria-live="polite">
        {selected ? `Selected ${selected.label}, ${selected.role}.` : "No node selected."}
        {matches ? ` ${matches.length} ${matches.length === 1 ? "match" : "matches"}.` : ""}
      </p>

      {/* Side bar: one icon per section. Phones get it as a bottom tab bar. */}
      <nav
        aria-label="Sections"
        className="order-last flex shrink-0 items-center justify-around border-t border-line bg-surface px-2 py-1 sm:order-none sm:w-16 sm:flex-col sm:justify-start sm:gap-1 sm:border-t-0 sm:border-r sm:px-0 sm:py-3"
      >
        <span
          className="font-display mb-3 hidden text-xl leading-none text-fg sm:block"
          aria-hidden
        >
          L
        </span>
        {SECTIONS.map((s) => {
          const Icon = s.icon;
          const on = section === s.id;
          return (
            <button
              key={s.id}
              type="button"
              aria-pressed={on}
              title={s.hint}
              onClick={() => toggleSection(s.id)}
              className={
                "relative flex h-14 w-16 flex-col items-center justify-center gap-1 rounded-xl text-[11px] sm:w-14 " +
                (on ? "bg-surface-2 text-fg" : "text-muted hover:bg-surface-2 hover:text-fg")
              }
            >
              <span
                aria-hidden
                className={
                  "absolute top-2 left-0 hidden h-10 w-0.5 rounded-full sm:block " +
                  (on ? "bg-accent" : "bg-transparent")
                }
              />
              <Icon className={"size-5" + (on ? " text-accent" : "")} />
              {s.label}
              {s.id === "run" && scansRunning > 0 && (
                <span
                  className="absolute top-2 right-3 size-2 animate-pulse rounded-full bg-accent"
                  aria-label={`${scansRunning} ${scansRunning === 1 ? "scan" : "scans"} running`}
                />
              )}
              {s.id === "changes" && unreadWatch + pending.length > 0 && (
                <span
                  className="absolute top-1.5 right-2 min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 font-medium text-accent-ink"
                  aria-label={`${unreadWatch + pending.length} to review`}
                >
                  {unreadWatch + pending.length > 99 ? "99+" : unreadWatch + pending.length}
                </span>
              )}
              {s.id === "changes" && unseenChanges && unreadWatch + pending.length === 0 && (
                <span
                  className="absolute top-2 right-3 size-2 animate-pulse rounded-full"
                  style={{ background: "#5ee6a0" }}
                  aria-label="Changes detected since the last scan"
                />
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 p-2 sm:flex-row sm:gap-0 sm:p-3">
        {/* Section panel. Always mounted so a running scan keeps going while it's closed. */}
        <aside
          aria-label={sectionInfo ? sectionInfo.hint : undefined}
          style={{ "--w": `${Math.min(panelW, panelMax)}px` } as React.CSSProperties}
          className={
            "@container flex max-h-[48dvh] min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-2xl border border-line bg-surface sm:max-h-none sm:w-(--w)" +
            (section ? "" : " hidden") +
            // On a phone, let node details take the space instead of stacking three panels.
            (selected ? " max-sm:hidden" : "")
          }
        >
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-line pr-1 pl-4">
            <h2 className="font-display text-lg text-fg">{sectionInfo?.hint}</h2>
            <button
              type="button"
              aria-label="Close panel"
              title="Close panel"
              onClick={() => setSection(null)}
              className="grid size-10 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-fg"
            >
              <X className="size-4" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <RunTab
              visible={section === "run"}
              active={section === "run"}
              onMap={mapAndKeep}
              onLive={liveText}
              onKeep={keepLiveScan}
              onActivity={onScanActivity}
              scopeRules={rulesText}
              program={scopeRules.program}
            />
            {section === "import" && (
              <ImportSection
                draft={draft}
                onDraft={setDraft}
                note={importNote}
                onNote={setImportNote}
                onMap={mapAndKeep}
                onAdd={graph.nodes.length || geo.length ? addText : undefined}
                follow={follow.state}
                onFollow={follow.start}
                onStopFollow={follow.stop}
              />
            )}
            {section === "nodes" && (
              <MarkSets
                sets={markSets}
                names={Object.keys(labels).length}
                marks={Object.keys(marks).length}
                onUse={switchMarkSet}
                onClear={clearMarkSet}
              />
            )}
            {section === "nodes" && (
              <ScopeRulesEditor
                text={rulesText}
                onText={changeRules}
                problems={scopeRules.problems}
                ruleCount={scopeRules.rules.length}
                counts={scopeCounts(
                  scopeInfo,
                  tableRows.map((r) => r.address),
                )}
                setName={markSet}
                program={scopeRules.program}
              />
            )}
            {section === "nodes" && !worldView && (
              <TakeoverList
                leads={leads}
                checks={takeoverChecks}
                onChecks={(checked) =>
                  setTakeoverChecks((prev) => {
                    const next = { ...prev };
                    for (const c of checked) next[c.name] = c;
                    return next;
                  })
                }
                excluded={(name) =>
                  scopeRules.rules.length > 0 &&
                  ruleVerdict([name], scopeRules.rules).state === "out"
                }
                program={scopeRules.program}
                onSelect={(id) => {
                  setView("graph");
                  selectFromSearch(id);
                }}
              />
            )}
            {section === "nodes" && !worldView && (
              <FreshnessList
                names={freshList}
                excluded={(name) =>
                  scopeRules.rules.length > 0 &&
                  ruleVerdict([name], scopeRules.rules).state === "out"
                }
                onSelect={(id) => {
                  setView("graph");
                  selectFromSearch(id);
                }}
              />
            )}
            {section === "nodes" && !worldView && (
              <LookAlikes
                groups={looks.groups}
                origins={looks.origins}
                onSelect={(id) => {
                  setView("graph");
                  selectFromSearch(id);
                }}
              />
            )}
            {section === "nodes" &&
              (worldView ? (
                <GeoNodes
                  hosts={geo}
                  query={query}
                  onQuery={(q) => {
                    setQuery(q);
                    setLookupNote(null);
                  }}
                  selectedId={geoSelId}
                  onSelect={focusGeo}
                  onLookup={lookupHost}
                  onLocateMe={locateConnection}
                  lookupBusy={lookupBusy}
                  note={lookupNote}
                  inputRef={searchRef}
                />
              ) : (
                <NodesSection
                  graph={tv.shownGraph}
                  query={query}
                  onQuery={setQuery}
                  matches={matches}
                  selectedId={selectedId}
                  labels={labels}
                  notes={notes}
                  rows={shownRows}
                  savedQueries={savedQueries}
                  onSaveQuery={() => saveQuery(query)}
                  onRemoveQuery={removeQuery}
                  onSelect={selectFromSearch}
                  inputRef={searchRef}
                />
              ))}
            {section === "changes" && (
              <div className="grid gap-4">
                <ChangesSection
                  diff={diff}
                  target={diffTarget}
                  since={diffSince}
                  note={changesNote}
                  against={compareLabel}
                  labels={labels}
                  scope={scope}
                  onSelect={selectByAddress}
                  queue={
                    <ReviewQueue
                      pending={pending}
                      shown={shownPending}
                      onOpen={openPending}
                      onReview={review}
                    />
                  }
                  compare={
                    graph.nodes.length > 0 ? (
                      <CompareWith
                        runs={
                          mapRun ? loadSnapshots(mapRun.key).filter((r) => r.at !== mapRun.at) : []
                        }
                        onRun={(r) =>
                          compareWith(
                            r,
                            `the run of ${new Date(r.at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`,
                            r.at,
                          )
                        }
                        onFile={(f) => void compareFile(f)}
                      />
                    ) : null
                  }
                  onClear={
                    diffKey
                      ? () => {
                          clearSnapshots(diffKey);
                          setPending(dropHistory(diffKey));
                          clearChanges();
                        }
                      : undefined
                  }
                />
                <WatchesPanel
                  active={section === "changes"}
                  onDraw={drawWatchRun}
                  onUnread={setUnreadWatch}
                />
              </div>
            )}
            {section === "data" && (
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 text-xs">
                <Projects
                  active={project}
                  status={projectStatus}
                  runsChanged={projectRuns}
                  onOpen={openProject}
                  onClose={closeProject}
                  onLoadRun={(text) => mapText(text)}
                />
                <Locations
                  onChanged={() => {
                    if (graph.nodes.length) locateGraph(graph, false);
                  }}
                />
                <SavedData
                  onDeleteHistory={(key) => {
                    clearSnapshots(key);
                    setPending(dropHistory(key));
                    if (key === diffKey) clearChanges();
                  }}
                  onRestored={reloadSaved}
                />
              </div>
            )}
            {section === "map" && (
              <MapSection
                graph={graph}
                forces={forces}
                onForces={tune}
                diag={() =>
                  diagnostics({
                    graph,
                    view,
                    placed: geo.length,
                    live: follow.state?.status,
                    pending: pending.length,
                    userAgent: navigator.userAgent,
                  })
                }
              />
            )}
          </div>
        </aside>
        {section && (
          <Divider
            label="Resize the panel"
            value={Math.min(panelW, panelMax)}
            min={PANEL.min}
            max={panelMax}
            initial={PANEL.initial}
            direction={1}
            onChange={setPanelW}
          />
        )}

        {/* The map (graph or globe), with its own toolbar above it. */}
        <section className="@container flex min-h-48 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-line bg-bg">
          <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-line py-1 pr-1.5 pl-2">
            <div
              className="flex shrink-0 items-center rounded-full border border-line p-0.5"
              role="radiogroup"
              aria-label="View"
            >
              <button
                type="button"
                role="radio"
                aria-checked={view === "graph"}
                title="Graph view"
                onClick={() => setView("graph")}
                className={
                  "grid size-8 place-items-center rounded-full " +
                  (view === "graph" ? "bg-accent text-accent-ink" : "text-muted hover:text-fg")
                }
              >
                <Share2 className="size-4" />
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={view === "globe"}
                title="Globe view"
                onClick={() => setView("globe")}
                className={
                  "grid size-8 place-items-center rounded-full " +
                  (view === "globe" ? "bg-accent text-accent-ink" : "text-muted hover:text-fg")
                }
              >
                <Globe className="size-4" />
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={view === "map"}
                title="Map view"
                onClick={() => setView("map")}
                className={
                  "grid size-8 place-items-center rounded-full " +
                  (view === "map" ? "bg-accent text-accent-ink" : "text-muted hover:text-fg")
                }
              >
                <MapIcon className="size-4" />
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={view === "table"}
                title="Table view: every host, sortable, with what is worth a look"
                onClick={() => setView("table")}
                className={
                  "grid size-8 place-items-center rounded-full " +
                  (view === "table" ? "bg-accent text-accent-ink" : "text-muted hover:text-fg")
                }
              >
                <Table2 className="size-4" />
              </button>
            </div>
            <div className="min-w-28 flex-1">
              <p className="truncate text-sm leading-tight text-fg">
                {view === "graph"
                  ? graph.title
                  : view === "globe"
                    ? "Globe"
                    : view === "table"
                      ? "Table"
                      : "Map"}
              </p>
              <p
                ref={statusRef}
                className="truncate text-[11px] leading-tight text-muted tabular-nums"
              >
                {view === "graph"
                  ? `${graph.nodes.length} nodes · ${graph.links.length} links · Settled`
                  : view === "table"
                    ? `${tableRows.length} ${tableRows.length === 1 ? "host" : "hosts"}`
                    : `${tv.timedGeo.length} located ${tv.timedGeo.length === 1 ? "host" : "hosts"}`}
              </p>
            </div>
            {Object.keys(scope).length > 0 && (
              <ToolButton
                label={hideOut ? "In scope" : "Scope"}
                title="Hide hosts marked out of scope"
                pressed={hideOut}
                onClick={() => setHideOut((v) => !v)}
              >
                <Filter className="size-4" />
              </ToolButton>
            )}
            {worldView && geo.some((h) => h.cdn) && (
              <ToolButton
                label={hideCdn ? "CDN hidden" : "CDN"}
                title={
                  hideCdn
                    ? "Show CDN and proxy addresses again"
                    : "Hide CDN and proxy addresses: they sit at the provider's edge, not where the site runs"
                }
                pressed={hideCdn}
                onClick={() => {
                  setHideCdn((v) => !v);
                  setHideCdnSaved(!hideCdn);
                }}
              >
                <CloudOff className="size-4" />
              </ToolButton>
            )}
            {(graph.nodes.length > 0 || geo.length > 0) && (
              <ReportMenu onOpen={exportReport} onSave={saveReport} />
            )}
            {(graph.nodes.length > 0 || geo.length > 0) && (
              <CopyAs graph={graph} geo={geo} scope={scope} />
            )}
            {(graph.nodes.length > 0 || geo.length > 0) && (
              <ShareMap
                title={reportTitle()}
                graph={graph}
                geo={geo}
                labels={labels}
                scope={scope}
                marks={marks}
                rules={rulesText}
                notes={notes}
              />
            )}
            {view === "graph" ? (
              <>
                <div
                  className="hidden h-1 w-16 overflow-hidden rounded-full bg-line md:block"
                  title="Layout activity"
                >
                  <div ref={heatRef} className="h-full w-0 rounded-full bg-accent" />
                </div>
                <ToolButton
                  label="Reheat"
                  title="Let the layout move again (R)"
                  onClick={() => apiRef.current?.reheat()}
                >
                  <Flame className="size-4" />
                </ToolButton>
                <ToolButton
                  label={frozen ? "Frozen" : "Freeze"}
                  title="Freeze or resume the layout (F)"
                  pressed={frozen}
                  onClick={() => apiRef.current?.toggleFreeze()}
                >
                  <Snowflake className="size-4" />
                </ToolButton>
                <ToolButton
                  label="Fit"
                  title="Fit the whole map (0)"
                  onClick={() => apiRef.current?.fit()}
                >
                  <LocateFixed className="size-4" />
                </ToolButton>
                <div className="flex shrink-0 items-center rounded-full border border-line">
                  <button
                    type="button"
                    aria-label="Zoom out"
                    title="Zoom out"
                    onClick={() => apiRef.current?.zoomBy(1 / 1.2)}
                    className="grid size-9 place-items-center rounded-full text-fg hover:bg-surface-2"
                  >
                    <Minus className="size-4" />
                  </button>
                  <span
                    ref={zoomRef}
                    className="w-10 text-center text-[11px] text-muted tabular-nums"
                  >
                    100%
                  </span>
                  <button
                    type="button"
                    aria-label="Zoom in"
                    title="Zoom in"
                    onClick={() => apiRef.current?.zoomBy(1.2)}
                    className="grid size-9 place-items-center rounded-full text-fg hover:bg-surface-2"
                  >
                    <Plus className="size-4" />
                  </button>
                </div>
              </>
            ) : view === "table" ? null : view === "globe" ? (
              <>
                {geo.length > 0 && (
                  <ToolButton
                    label="Fit"
                    title="Back to the whole globe"
                    onClick={() => globeRef.current?.focus(20, 0, 2.4)}
                  >
                    <LocateFixed className="size-4" />
                  </ToolButton>
                )}
                <ToolButton
                  label={spin ? "Spinning" : "Spin"}
                  title="Auto-rotate the globe"
                  pressed={spin}
                  onClick={() => setSpin((s) => !s)}
                >
                  <RotateCw className="size-4" />
                </ToolButton>
              </>
            ) : (
              <>
                {geo.length > 0 && (
                  <ToolButton
                    label="Fit"
                    title="Back to the whole map"
                    onClick={() => mapViewRef.current?.reset()}
                  >
                    <LocateFixed className="size-4" />
                  </ToolButton>
                )}
                <div className="flex shrink-0 items-center rounded-full border border-line">
                  <button
                    type="button"
                    aria-label="Zoom out"
                    title="Zoom out"
                    onClick={() => mapViewRef.current?.zoomOut()}
                    className="grid size-9 place-items-center rounded-full text-fg hover:bg-surface-2"
                  >
                    <Minus className="size-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Zoom in"
                    title="Zoom in"
                    onClick={() => mapViewRef.current?.zoomIn()}
                    className="grid size-9 place-items-center rounded-full text-fg hover:bg-surface-2"
                  >
                    <Plus className="size-4" />
                  </button>
                </div>
              </>
            )}
          </div>
          <div className="relative min-h-0 flex-1">
            <canvas
              ref={canvasRef}
              className={
                "absolute inset-0 h-full w-full touch-none select-none" +
                (view !== "graph" ? " invisible" : "")
              }
              role="application"
              aria-label={`Force-directed graph: ${graph.title}. Drag nodes, scroll or pinch to zoom, and drag empty space to pan.`}
            />
            {view === "graph" && empty && (
              <div className="absolute inset-0 grid place-items-center p-6">
                <div className="grid max-w-sm justify-items-center gap-3 text-center">
                  <p className="font-display text-2xl text-fg">Nothing mapped yet</p>
                  <p className="text-sm text-pretty text-muted">
                    Import a BBOT <span className="text-fg">output.json</span> or nmap XML file you
                    already have, or run a scan from this computer, a WSL distro or a VM.
                  </p>
                  <div className="flex flex-wrap justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSection("import")}
                      className="inline-flex h-11 items-center gap-2 rounded-full border border-line px-4 text-sm text-fg hover:bg-surface-2"
                    >
                      <Upload className="size-4" /> Import a file
                    </button>
                    <button
                      type="button"
                      onClick={() => setSection("run")}
                      className="inline-flex h-11 items-center gap-2 rounded-full bg-accent px-4 text-sm text-accent-ink"
                    >
                      <Radar className="size-4" /> Run a scan
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={loadSample}
                    className="inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-sm text-muted underline-offset-4 hover:text-fg hover:underline"
                  >
                    <Activity className="size-4" /> Try a sample: a made-up target, five weekly runs
                  </button>
                </div>
              </div>
            )}
            {view === "table" && (
              <HostTableView
                hosts={tableRows}
                labels={labels}
                scopeInfo={scopeInfo}
                rulesOn={scopeRules.rules.length > 0}
                hideOut={hideOut}
                vulns={tableVulns}
                fresh={tableFresh.fresh}
                changed={tableFresh.changed}
                takeover={takeoverNames}
                origins={originsByAddress}
                undrawn={undrawnHosts(graph)}
                shots={{
                  program: scopeRules.program,
                  scopeRules: rulesText,
                  excluded: (host) =>
                    scopeRules.rules.length > 0 &&
                    ruleVerdict([host], scopeRules.rules).state === "out",
                }}
                onOpen={openTableHost}
                onScope={(addresses, state) => {
                  for (const a of addresses) setScope(a, state);
                }}
              />
            )}
            {(view === "globe" || view === "map") &&
              (geo.length === 0 ? (
                <div className="absolute inset-0 grid place-items-center p-6">
                  <div className="grid max-w-sm justify-items-center gap-3 text-center">
                    <p className="font-display text-2xl text-fg">Nothing to plot yet</p>
                    <p className="text-sm text-pretty text-muted">
                      The {view === "map" ? "map" : "globe"} plots hosts that have a location. Paste
                      a list of IPs or a Shodan/Censys export in Import, look up an IP in the Nodes
                      panel, or use “Locate my connection.” An IP list is placed offline, no API
                      key.
                    </p>
                  </div>
                </div>
              ) : view === "globe" ? (
                <Suspense
                  fallback={
                    <div className="absolute inset-0 grid place-items-center text-sm text-muted">
                      Loading the globe…
                    </div>
                  }
                >
                  <GlobeView
                    hosts={shownGeo}
                    spin={spin}
                    selectedId={geoSelId}
                    center={radiusOn ? radiusCenter : null}
                    onSelect={(h) => setGeoSelId(h ? h.id : null)}
                    onPick={setCenter}
                    onMenu={setGeoMenu}
                    onView={(lat, lon) => setLookAt({ lat, lon })}
                    handle={globeRef}
                  />
                </Suspense>
              ) : (
                <Suspense
                  fallback={
                    <div className="absolute inset-0 grid place-items-center text-sm text-muted">
                      Loading the map…
                    </div>
                  }
                >
                  <MapView
                    hosts={shownGeo}
                    selectedId={geoSelId}
                    radius={radiusOn && radiusCenter ? { ...radiusCenter, km: radiusKm } : null}
                    onSelect={(h) => setGeoSelId(h ? h.id : null)}
                    onPick={setCenter}
                    onMenu={setGeoMenu}
                    handle={mapViewRef}
                  />
                </Suspense>
              ))}
            {(view === "globe" || view === "map") && geo.length > 0 && (
              <>
                {view === "globe" && (
                  <div className="absolute bottom-3 left-3 z-10">
                    <Suspense fallback={null}>
                      <MiniMap
                        hosts={geo}
                        lookAt={lookAt}
                        onPick={(lat, lon) => globeRef.current?.focus(lat, lon, 0.8)}
                      />
                    </Suspense>
                  </div>
                )}
                <RadiusControl
                  on={radiusOn}
                  km={radiusKm}
                  hasCenter={radiusCenter != null}
                  shown={shownGeo.length}
                  total={tv.timedGeo.length}
                  where={view === "globe" ? "globe" : "map"}
                  onToggle={(v) => {
                    setRadiusOn(v);
                    if (!v) setRadiusCenter(null);
                  }}
                  onKm={setRadiusKm}
                />
              </>
            )}
          </div>
          {timeline && tv.moment && (
            <TimeSlider
              name={timeline.name}
              runs={timeline.runs}
              index={timeline.index}
              counts={tv.moment.counts}
              onIndex={(index) => setTimeline((cur) => (cur ? { ...cur, index } : cur))}
              onClose={() => setTimeline(null)}
            />
          )}
        </section>

        {(worldView ? geoSel : selected) && (
          <>
            <Divider
              label="Resize the details"
              value={Math.min(detailsW, detailsMax)}
              min={DETAILS.min}
              max={detailsMax}
              initial={DETAILS.initial}
              direction={-1}
              onChange={setDetailsW}
            />
            {worldView && geoSel ? (
              <GeoInspector
                // A new set of names re-reads the name box.
                key={markSet}
                host={geoSel}
                width={Math.min(detailsW, detailsMax)}
                name={own(labels, geoSel.ip) ?? ""}
                onRename={setLabel}
                scopeInfo={own(scopeInfo, geoSel.ip)}
                rulesOn={scopeRules.rules.length > 0}
                onScope={(s) => setScope(geoSel.ip, s)}
                enrichment={own(enrichment, geoSel.ip) ?? null}
                onEnrich={() => enrichHost(geoSel.ip)}
                enrichBusy={enrichBusy === geoSel.ip}
                onClose={() => setGeoSelId(null)}
                onFocus={() => focusGeo(geoSel)}
                origin={
                  geoSel.cdn ? (
                    <OriginFinder
                      targets={withoutExcluded(
                        originTargets(graph),
                        (v) =>
                          scopeRules.rules.length > 0 &&
                          ruleVerdict([v], scopeRules.rules).state === "out",
                      )}
                      report={originReport}
                      onReport={placeOrigins}
                      program={scopeRules.program}
                      onShow={(ip) => {
                        const h = geo.find((x) => x.ip === ip);
                        if (h) focusGeo(h);
                      }}
                    />
                  ) : undefined
                }
              />
            ) : (
              selected && (
                <Inspector
                  key={markSet}
                  width={Math.min(detailsW, detailsMax)}
                  graph={tv.shownGraph}
                  node={selected}
                  held={holds.has(selected.id)}
                  labels={labels}
                  onRename={setLabel}
                  note={noteFor(notes, selected.id)}
                  onNote={(change) => setNote(selected.id, change)}
                  scopeInfo={scopeInfo}
                  rulesOn={scopeRules.rules.length > 0}
                  onScope={setScope}
                  enrichment={enrichment}
                  onEnrich={enrichHost}
                  enrichBusy={enrichBusy}
                  onClose={() => setSelectedId(null)}
                  onSelect={selectNeighbor}
                  onHold={() => toggleHold(selected.id)}
                  onTag={(tag) => {
                    setQuery(tag);
                    setSection("nodes");
                  }}
                  takeover={{
                    lead: leads.find((l) => l.nodeId === selected.id),
                    check: selected.id.startsWith("dns:")
                      ? own(takeoverChecks, selected.id.slice(4))
                      : undefined,
                  }}
                  looks={{
                    shared: sharedBy(selected.id, looks.groups),
                    origin: looks.origins.find((o) => o.hostId === selected.id),
                  }}
                  history={mapRun?.key ?? ""}
                  shots={{
                    urls: pickUrls(
                      selected.id.startsWith("web:")
                        ? [selected.id.slice(4)]
                        : (shownRows.find((r) => r.id === selected.id)?.web ?? []),
                    ),
                    program: scopeRules.program,
                    scopeRules: rulesText,
                    excluded: (host) =>
                      scopeRules.rules.length > 0 &&
                      ruleVerdict([host], scopeRules.rules).state === "out",
                  }}
                />
              )
            )}
          </>
        )}
      </div>
      {menu && view === "graph" && (
        <MapMenu
          at={menu}
          graph={tv.shownGraph}
          held={menu.id ? holds.has(menu.id) : false}
          status={menu.id ? (noteFor(notes, menu.id)?.status ?? null) : null}
          marks={marks}
          frozen={frozen}
          onClose={closeMenu}
          actions={{
            onCopy: (text) =>
              void navigator.clipboard
                .writeText(text)
                .then(() => setToast(`Copied ${text}`))
                .catch(() => setToast("The browser didn't allow copying.")),
            onOpen: (url) => void window.open(url, "_blank", "noopener,noreferrer"),
            onDetails: () => menu.id && setSelectedId(menu.id),
            onStatus: (status) => menu.id && setNote(menu.id, { status }),
            onScope: (state) => {
              const address = menu.id ? addressFromId(menu.id) : null;
              if (address) setScope(address, state);
            },
            onHold: () => menu.id && toggleHold(menu.id),
            onNear: () => {
              if (!menu.id) return;
              setQuery(
                `near:${/[\s"]/.test(menu.id) ? `"${menu.id.replace(/"/g, "")}"` : menu.id}`,
              );
              setSection("nodes");
            },
            onFit: () => apiRef.current?.fit(),
            onReheat: () => apiRef.current?.reheat(),
            onFreeze: () => apiRef.current?.toggleFreeze(),
          }}
        />
      )}
      {geoMenu && worldView && (
        <GeoMenu
          x={geoMenu.x}
          y={geoMenu.y}
          host={(geoMenu.hostId && shownGeo.find((h) => h.id === geoMenu.hostId)) || null}
          scope={(() => {
            const h = geoMenu.hostId ? shownGeo.find((x) => x.id === geoMenu.hostId) : null;
            return h ? (own(marks, h.ip) ?? null) : null;
          })()}
          onClose={closeGeoMenu}
          actions={(() => {
            const h = geoMenu.hostId ? shownGeo.find((x) => x.id === geoMenu.hostId) : null;
            return {
              onCopy: (text: string) =>
                void navigator.clipboard
                  .writeText(text)
                  .then(() => setToast(`Copied ${text}`))
                  .catch(() => setToast("The browser didn't allow copying.")),
              onOpen: (url: string) => void window.open(url, "_blank", "noopener,noreferrer"),
              onDetails: () => h && setGeoSelId(h.id),
              onFly: () => h && focusGeo(h),
              onScope: h && !h.lookup ? (state) => setScope(h.ip, state) : undefined,
              onRealServers: h?.cdn
                ? () => {
                    setGeoSelId(h.id);
                    window.setTimeout(
                      () =>
                        document
                          .querySelector('[aria-label="Find the real servers"]')
                          ?.scrollIntoView({ block: "center", behavior: "smooth" }),
                      150,
                    );
                  }
                : undefined,
              onFit: () => (view === "globe" ? globeRef.current?.fit() : mapViewRef.current?.fit()),
              onRadiusHere: () => setCenter(geoMenu.lat, geoMenu.lon),
              onClearRadius: radiusOn
                ? () => {
                    setRadiusOn(false);
                    setRadiusCenter(null);
                  }
                : undefined,
            };
          })()}
        />
      )}
      {toast && (
        <button
          type="button"
          onClick={() => {
            setSection("changes");
            setToast(null);
          }}
          className="lattice-rise fixed bottom-4 left-1/2 z-50 inline-flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 rounded-full border border-line bg-surface px-4 py-2 text-xs text-fg shadow-[0_8px_24px_rgb(0_0_0/0.5)] hover:border-accent"
        >
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full"
            style={{ background: "#5ee6a0" }}
          />
          <span className="font-medium">Changes detected</span>
          <span className="truncate text-muted">{toast}</span>
        </button>
      )}
    </main>
  );
}

/** Floating control to show only hosts within a distance of a point. */
function RadiusControl({
  on,
  km,
  hasCenter,
  shown,
  total,
  where,
  onToggle,
  onKm,
}: {
  on: boolean;
  km: number;
  hasCenter: boolean;
  shown: number;
  total: number;
  where: "globe" | "map";
  onToggle: (on: boolean) => void;
  onKm: (km: number) => void;
}) {
  return (
    <div className="absolute right-3 bottom-3 z-10 w-56 rounded-xl border border-line bg-surface/90 p-3 text-xs backdrop-blur">
      <label className="flex items-center gap-2 text-fg">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => onToggle(e.target.checked)}
          className="size-4"
          style={{ accentColor: "var(--color-accent)" }}
        />
        Radius filter
      </label>
      {on && (
        <div className="mt-2 grid gap-1.5 text-muted">
          {!hasCenter ? (
            <p>Click the {where} to set the centre.</p>
          ) : (
            <p className="text-fg tabular-nums">
              {shown} of {total} hosts within {km.toLocaleString()} km
            </p>
          )}
          <input
            type="range"
            min={100}
            max={8000}
            step={100}
            value={km}
            aria-label="Radius in kilometres"
            onChange={(e) => onKm(Number(e.target.value))}
            className="h-8 w-full cursor-pointer"
            style={{ accentColor: "var(--color-accent)" }}
          />
          <button
            type="button"
            onClick={() => onToggle(false)}
            className="h-8 justify-self-start rounded-full border border-line px-3 text-fg hover:bg-surface-2"
          >
            Clear
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * A draggable divider between two columns. Drag it, use the arrow keys, or
 * double-click to go back to the default size.
 */
function Divider({
  label,
  value,
  min,
  max,
  initial,
  direction,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  initial: number;
  /** 1 when the panel is left of the divider, -1 when it is right of it. */
  direction: 1 | -1;
  onChange: (width: number) => void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const set = (w: number) => onChange(clamp(Math.round(w), min, max));
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title={`${label}. Double-click to reset.`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, width: value };
      }}
      onPointerMove={(e) => {
        if (drag.current) set(drag.current.width + direction * (e.clientX - drag.current.x));
      }}
      onPointerUp={(e) => {
        drag.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onDoubleClick={() => set(initial)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          const step = e.shiftKey ? 64 : 16;
          set(value + (e.key === "ArrowRight" ? step : -step) * direction);
        }
      }}
      className="group relative hidden w-3 shrink-0 cursor-col-resize touch-none outline-none sm:block"
    >
      <span
        aria-hidden
        className="absolute inset-y-8 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-transparent transition-colors group-hover:bg-accent group-focus-visible:bg-accent group-active:bg-accent"
      />
    </div>
  );
}

/** Search plus a browsable list of everything on the map, grouped by kind. */
function NodesSection({
  graph,
  query,
  onQuery,
  matches,
  selectedId,
  labels,
  notes,
  rows,
  savedQueries,
  onSaveQuery,
  onRemoveQuery,
  onSelect,
  inputRef,
}: {
  graph: GraphData;
  query: string;
  onQuery: (q: string) => void;
  matches: GraphNode[] | null;
  selectedId: string | null;
  labels: Labels;
  notes: Notes;
  rows: HostRow[];
  savedQueries: string[];
  onSaveQuery: () => void;
  onRemoveQuery: (q: string) => void;
  onSelect: (id: string) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const list = matches ?? graph.nodes;
  const display = (n: GraphNode) => nameFor(labels, n.id) ?? n.label;
  const groups = KINDS.map((kind) => ({
    kind,
    nodes: list.filter((n) => n.kind === kind).sort((a, b) => display(a).localeCompare(display(b))),
  })).filter((g) => g.nodes.length > 0);
  const [rare, setRare] = useState(true);
  const counts = useMemo(() => pivots(rows, graph, rare), [rows, graph, rare]);
  const statusCounts = useMemo(() => {
    const c = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>;
    for (const n of graph.nodes) {
      const s = noteFor(notes, n.id)?.status;
      if (s) c[s]++;
    }
    return c;
  }, [graph, notes]);
  const statusQuery = (s: Status) => (s === "false-positive" ? "status:fp" : `status:${s}`);

  return (
    <div className="grid gap-3 text-xs">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && list[0]) {
              e.preventDefault();
              onSelect(list[0].id);
            } else if (e.key === "Escape") {
              e.stopPropagation();
              onQuery("");
            }
          }}
          placeholder="Search, or port:3389  service:ssh  sev:high  -status:tested"
          aria-label="Search the map"
          autoComplete="off"
          spellCheck={false}
          className="h-10 w-full rounded-full border border-line bg-bg pr-10 pl-9 text-sm text-fg outline-none placeholder:text-muted focus-visible:border-accent"
        />
        {query && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => onQuery("")}
            className="absolute top-1/2 right-1 grid size-8 -translate-y-1/2 place-items-center rounded-full text-muted hover:text-fg"
          >
            <X className="size-4" />
          </button>
        )}
      </div>
      {(query.trim() || savedQueries.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {query.trim() && !savedQueries.includes(query.trim()) && (
            <button
              type="button"
              onClick={onSaveQuery}
              className="inline-flex h-7 items-center gap-1 rounded-full border border-line px-2.5 text-[11px] text-muted hover:border-accent hover:text-fg"
            >
              <Bookmark className="size-3" /> Save search
            </button>
          )}
          {savedQueries.map((q) => (
            <span
              key={q}
              className="inline-flex h-7 items-center rounded-full border border-line pl-2.5 text-[11px] text-fg"
            >
              <button type="button" onClick={() => onQuery(q)} className="hover:text-accent">
                {q}
              </button>
              <button
                type="button"
                aria-label={`Remove saved search ${q}`}
                onClick={() => onRemoveQuery(q)}
                className="grid size-5 place-items-center text-muted hover:text-fg"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      {STATUSES.some((s) => statusCounts[s] > 0) && (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Statuses">
          {STATUSES.filter((s) => statusCounts[s] > 0).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => onQuery(statusQuery(s))}
              className="inline-flex h-7 items-center gap-1.5 rounded-full border border-line px-2.5 text-[11px] text-fg hover:border-accent"
            >
              <StatusDot status={s} /> {STATUS_LABEL[s]} · {statusCounts[s]}
            </button>
          ))}
          <span className="text-[11px] text-muted">
            ] and [ step through them, or through the matches when you search.
          </span>
        </div>
      )}
      {rows.length > 0 && (
        <details className="rounded-xl border border-line px-3 py-2">
          <summary className="cursor-pointer text-[11px] tracking-widest text-muted uppercase">
            Counts by port and software
          </summary>
          <div className="mt-2 grid gap-3">
            <div className="flex items-center gap-1.5" role="group" aria-label="Order">
              {[
                { on: true, label: "Rare first" },
                { on: false, label: "Common first" },
              ].map((o) => (
                <button
                  key={o.label}
                  type="button"
                  aria-pressed={rare === o.on}
                  onClick={() => setRare(o.on)}
                  className={
                    "h-7 rounded-full border px-2.5 text-[11px] " +
                    (rare === o.on
                      ? "border-accent bg-accent text-accent-ink"
                      : "border-line text-muted hover:text-fg")
                  }
                >
                  {o.label}
                </button>
              ))}
              <span className="text-[11px] text-muted">
                Hosts per item. The odd one out is often the one to look at.
              </span>
            </div>
            <PivotGroup title="Ports" items={counts.ports} query={query} onQuery={onQuery} />
            <PivotGroup title="Services" items={counts.services} query={query} onQuery={onQuery} />
            <PivotGroup title="Software" items={counts.tech} query={query} onQuery={onQuery} />
          </div>
        </details>
      )}
      <p className="text-muted tabular-nums">
        {graph.nodes.length === 0
          ? "Nothing on the map yet."
          : matches
            ? `${matches.length} of ${graph.nodes.length} nodes match. Matches are highlighted on the map.`
            : `${graph.nodes.length} nodes. Click one to open it.`}
      </p>
      {groups.map((g) => (
        <section key={g.kind} className="grid gap-1">
          <h3 className="flex items-center gap-2 text-[11px] tracking-widest text-muted uppercase">
            <Swatch kind={g.kind} /> {kindLabel(g.kind)} · {g.nodes.length}
          </h3>
          <ul className="grid">
            {g.nodes.slice(0, LIST_MAX).map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => onSelect(n.id)}
                  className={
                    "flex min-h-9 w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-surface-2 " +
                    (n.id === selectedId ? "bg-surface-2 text-fg" : "text-fg")
                  }
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {noteFor(notes, n.id)?.status && (
                      <StatusDot status={noteFor(notes, n.id)!.status!} />
                    )}
                    <span className="min-w-0 truncate text-sm">{display(n)}</span>
                  </span>
                  <span className="shrink-0 truncate text-muted">
                    {nameFor(labels, n.id) ? n.label : n.role}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {g.nodes.length > LIST_MAX && (
            <p className="px-2 text-muted">
              {g.nodes.length - LIST_MAX} more. Search to find the one you want.
            </p>
          )}
        </section>
      ))}
    </div>
  );
}

function StatusDot({ status }: { status: Status }) {
  return (
    <span
      title={STATUS_LABEL[status]}
      aria-label={STATUS_LABEL[status]}
      className="inline-block size-2 shrink-0 rounded-full"
      style={{ background: STATUS_COLOR[status] }}
    />
  );
}

const PIVOT_SHOWN = 24;

/** One row of counts: each item a button that searches for it. */
function PivotGroup({
  title,
  items,
  query,
  onQuery,
}: {
  title: string;
  items: Pivot[];
  query: string;
  onQuery: (q: string) => void;
}) {
  if (!items.length) return null;
  return (
    <section className="grid gap-1.5">
      <h4 className="text-[11px] text-muted">
        {title} · {items.length}
      </h4>
      <div className="flex flex-wrap gap-1.5">
        {items.slice(0, PIVOT_SHOWN).map((p) => (
          <button
            key={p.key}
            type="button"
            aria-pressed={query.trim() === p.query}
            onClick={() => onQuery(query.trim() === p.query ? "" : p.query)}
            className={
              "inline-flex h-7 max-w-full items-center gap-1 rounded-full border px-2.5 text-[11px] " +
              (query.trim() === p.query
                ? "border-accent text-fg"
                : "border-line text-fg hover:border-accent")
            }
          >
            <span className="truncate">{p.key}</span>
            <span className="text-muted tabular-nums">{p.count}</span>
          </button>
        ))}
      </div>
      {items.length > PIVOT_SHOWN && (
        <p className="text-[11px] text-muted">{items.length - PIVOT_SHOWN} more.</p>
      )}
    </section>
  );
}

/** What the map is showing, how to read it, and the layout forces. */
function MapSection({
  graph,
  forces,
  onForces,
  diag,
}: {
  graph: GraphData;
  forces: Forces;
  onForces: (next: Forces) => void;
  diag: () => string;
}) {
  const counts = KINDS.map((kind) => ({
    kind,
    n: graph.nodes.filter((x) => x.kind === kind).length,
  }));
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 text-xs">
      <section className="grid gap-1">
        <p className="font-display text-base text-fg">{graph.title}</p>
        <p className="text-muted">{graph.kicker}</p>
        <p className="text-muted tabular-nums">
          {graph.nodes.length} nodes · {graph.links.length} links
        </p>
      </section>

      <section className="grid gap-2">
        <h3 className="text-[11px] tracking-widest text-muted uppercase">Legend</h3>
        <ul className="grid grid-cols-2 gap-x-3 gap-y-2">
          {counts.map(({ kind, n }) => (
            <li key={kind} className="flex items-center gap-2 text-muted">
              <Swatch kind={kind} />
              <span className="text-fg">{kindLabel(kind)}</span>
              <span className="tabular-nums">{n}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="grid gap-2">
        <h3 className="text-[11px] tracking-widest text-muted uppercase">Layout</h3>
        <ForceSlider
          label="Repel"
          hint="Push nodes apart"
          min={0.2}
          max={3}
          value={forces.repel}
          onChange={(repel) => onForces({ ...forces, repel })}
        />
        <ForceSlider
          label="Links"
          hint="Pull along a connection"
          min={0.05}
          max={1.6}
          value={forces.link}
          onChange={(link) => onForces({ ...forces, link })}
        />
        <ForceSlider
          label="Distance"
          hint="How long a connection wants to be"
          min={0.7}
          max={2.6}
          value={forces.distance}
          onChange={(distance) => onForces({ ...forces, distance })}
        />
        <ForceSlider
          label="Center"
          hint="Gather the map toward the middle"
          min={0}
          max={1.6}
          value={forces.center}
          onChange={(center) => onForces({ ...forces, center })}
        />
        <button
          type="button"
          onClick={() => onForces(DEFAULT_FORCES)}
          className="h-9 justify-self-start rounded-full border border-line px-3 text-fg hover:bg-surface-2"
        >
          Reset layout
        </button>
      </section>

      <details className="group grid min-w-0 gap-1 text-pretty text-muted">
        <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 hover:text-fg">
          <CircleHelp className="size-3.5 shrink-0" />
          <span>Mouse and keys</span>
        </summary>
        <div className="mt-1 grid gap-1">
          <p>Drag a node to move it, drag empty space to pan, scroll or pinch to zoom.</p>
          <p>Double-click a node to hold it in place. Held nodes stay put when you reheat.</p>
          <p>
            Keys: / search, R reheat, F freeze, 0 fit, Esc close details. On the selected node: T to
            do, I interesting, D tested, X false positive (again to clear). ] and [ step through the
            matches, or through everything with a status.
          </p>
        </div>
      </details>
      <DiagnosticsBlock read={diag} />
    </div>
  );
}

function FactList({ facts, className }: { facts: GraphNode["facts"]; className?: string }) {
  return (
    <dl className={className}>
      {facts.map((f) => (
        <div
          key={f.k}
          className="flex items-baseline justify-between gap-4 border-t border-line py-2 text-sm"
        >
          <dt className="shrink-0 text-muted">{f.k}</dt>
          <dd className="min-w-0 text-right break-words text-fg tabular-nums">{f.v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The version, and a block of counts (no target data) to paste into a bug report. */
function DiagnosticsBlock({ read }: { read: () => string }) {
  const [text, setText] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <section className="grid gap-2 border-t border-line pt-4">
      <p className="text-muted">Lattice {VERSION}</p>
      <details onToggle={(e) => e.currentTarget.open && setText(read())}>
        <summary className="cursor-pointer text-[11px] tracking-widest text-muted uppercase">
          Diagnostics
        </summary>
        <p className="mt-2 text-pretty text-muted">
          Counts only, for a bug report: no host, address, name or anything else from your scans.
        </p>
        <pre className="mt-2 overflow-x-auto rounded-lg border border-line bg-bg p-2 text-[11px] whitespace-pre-wrap text-fg">
          {text}
        </pre>
        <button
          type="button"
          onClick={() => {
            const now = read();
            setText(now);
            navigator.clipboard
              .writeText(now)
              .then(() => setCopied("Copied."))
              .catch(() => setCopied("The browser didn't allow copying: select the text instead."));
          }}
          className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-xs text-fg hover:border-accent"
        >
          <Copy className="size-3.5" /> Copy diagnostics
        </button>
        {copied && <span className="ml-2 text-muted">{copied}</span>}
      </details>
    </section>
  );
}

function ForceSlider({
  label,
  hint,
  min,
  max,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  min: number;
  max: number;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="grid grid-cols-[4.5rem_1fr_2rem] items-center gap-2 text-xs text-muted">
      <span title={hint}>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={0.05}
        value={value}
        aria-label={label}
        title={hint}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-9 w-full cursor-pointer"
        style={{ accentColor: "var(--color-accent)" }}
      />
      <span className="text-right text-fg tabular-nums">{value.toFixed(1)}</span>
    </label>
  );
}

function ToolButton({
  label,
  title,
  pressed,
  onClick,
  children,
}: {
  label: string;
  title: string;
  pressed?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={
        "inline-flex h-11 w-11 shrink-0 items-center justify-center gap-2 rounded-full border text-sm @min-[74rem]:w-auto @min-[74rem]:px-3.5 " +
        "transition-[background-color,border-color,color] duration-150 ease-out " +
        (pressed
          ? "border-accent bg-accent text-accent-ink"
          : "border-line bg-surface text-fg hover:bg-surface-2")
      }
    >
      {children}
      <span className="hidden whitespace-nowrap @min-[74rem]:inline">{label}</span>
    </button>
  );
}

function Swatch({ kind }: { kind: Kind }) {
  if (kind === "finding" || kind === "mail") {
    return <span className="inline-block size-3 rounded-full bg-accent" aria-hidden />;
  }
  if (kind === "port" || kind === "tech") {
    return <span className="inline-block size-2.5 rotate-45 border border-fg" aria-hidden />;
  }
  if (kind === "web" || kind === "net") {
    return <span className="inline-block h-2.5 w-3.5 rounded-sm bg-fg" aria-hidden />;
  }
  return (
    <span className="inline-block size-3 rounded-full border-2 border-surface bg-fg" aria-hidden />
  );
}

const SEVERITY_COLOR: Record<string, string> = {
  CRITICAL: "#ff6b6b",
  HIGH: "#ff6b6b",
  MEDIUM: "#ffa94d",
  LOW: "#f5c26b",
  INFO: "#8b95a1",
};

/** Every new finding since the last run, most severe first, each opening its host. */
function FindingGroup({
  hosts,
  display,
  onSelect,
}: {
  hosts: HostChange[];
  display: (h: HostChange) => string;
  onSelect: (addr: string) => void;
}) {
  const [all, setAll] = useState(false);
  const rows = hosts
    .flatMap((h) => h.newFindings.map((f) => ({ ...f, host: h })))
    .sort((a, b) => bySeverity(a, b) || a.host.address.localeCompare(b.host.address));
  if (!rows.length) return null;
  const shown = all ? rows : rows.slice(0, 25);
  return (
    <section className="grid gap-1">
      <h3 className="flex items-center gap-2 text-[11px] tracking-widest text-muted uppercase">
        <span aria-hidden className="size-2 rounded-full" style={{ background: "#ff6b6b" }} /> New
        findings · {rows.length}
      </h3>
      <ul className="grid">
        {shown.map((f, i) => (
          <li key={`${f.host.address}|${f.severity}|${f.title}|${i}`}>
            <button
              type="button"
              onClick={() => onSelect(f.host.address)}
              className="flex min-h-9 w-full flex-col justify-center rounded-lg px-2 py-1.5 text-left hover:bg-surface-2"
            >
              <span className="flex min-w-0 items-center gap-2 text-sm text-fg">
                <span
                  className="shrink-0 text-[10px] font-medium tracking-wider"
                  style={{ color: SEVERITY_COLOR[f.severity] ?? "#8b95a1" }}
                >
                  {f.severity}
                </span>
                <span className="truncate">{f.title}</span>
              </span>
              <span className="truncate text-muted">{display(f.host)}</span>
            </button>
          </li>
        ))}
      </ul>
      {rows.length > shown.length && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="justify-self-start rounded-full px-2 py-1 text-muted hover:text-fg"
        >
          Show all {rows.length}
        </button>
      )}
    </section>
  );
}

/** A list of host changes of one kind (new / changed / gone), with a coloured dot. */
function ChangeGroup({
  title,
  color,
  items,
  kind,
  display,
  scope,
  onSelect,
}: {
  title: string;
  color: string;
  items: HostChange[];
  kind: "new" | "changed" | "gone";
  display: (h: HostChange) => string;
  scope: ScopeMap;
  onSelect: (addr: string) => void;
}) {
  if (!items.length) return null;
  const ranked = rankChanges(items, (a) => own(scope, a));
  const detail = (h: HostChange) => {
    if (kind === "gone")
      return h.closedPorts.length ? `had ${h.closedPorts.join(", ")}` : h.address;
    const found = h.newFindings.length;
    const bits = [
      own(scope, h.address) === "out" ? "out of scope" : "",
      found ? `${found} new finding${found > 1 ? "s" : ""}` : "",
      h.newPorts.length ? `+${h.newPorts.join(", ")}` : "",
      h.closedPorts.length ? `−${h.closedPorts.join(", ")}` : "",
      h.newServices.map((s) => `${s.port} ${s.service}`).join(", "),
      h.newWeb.length === 1 ? h.newWeb[0] : h.newWeb.length ? `${h.newWeb.length} web origins` : "",
    ].filter(Boolean);
    return bits.join(" · ") || h.address;
  };
  return (
    <section className="grid gap-1">
      <h3 className="flex items-center gap-2 text-[11px] tracking-widest text-muted uppercase">
        <span aria-hidden className="size-2 rounded-full" style={{ background: color }} /> {title} ·{" "}
        {items.length}
      </h3>
      <ul className="grid">
        {ranked.map((h) => (
          <li key={h.address}>
            <button
              type="button"
              onClick={() => onSelect(h.address)}
              className="flex min-h-9 w-full flex-col justify-center rounded-lg px-2 py-1.5 text-left hover:bg-surface-2"
            >
              <span className="truncate text-sm text-fg">{display(h)}</span>
              <span className="truncate text-muted">{detail(h)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The Changes panel: what a re-scan of the same target added, dropped, or altered. */
function ChangesSection({
  diff,
  target,
  since,
  note,
  against,
  labels,
  scope,
  onSelect,
  queue,
  compare,
  onClear,
}: {
  diff: SnapshotDiff | null;
  target: string | null;
  /** When the run this one is compared with was taken. */
  since: number | null;
  /** Why there is no comparison, or why this run could not be saved. */
  note: string | null;
  /** What the comparison is against, when it is not simply the run before. */
  against: string | null;
  labels: Labels;
  scope: ScopeMap;
  onSelect: (addr: string) => void;
  /** Runs waiting for review, and the "compare with" controls. */
  queue: React.ReactNode;
  compare: React.ReactNode;
  /** Forget this history. Missing for a watch run, whose history the server keeps. */
  onClear?: () => void;
}) {
  const display = (h: HostChange) => own(labels, h.address) ?? h.label;
  if (!diff || !target) {
    return (
      <div className="grid gap-3 text-xs text-pretty">
        {queue}
        {note && <p className="text-fg">{note}</p>}
        <p className="text-muted">
          Run a scan to the end, then scan the same target the same way again — Lattice remembers
          each finished run and shows what changed: new findings, new hosts, new or closed ports,
          web origins and services that appeared. History stays on your machine.
        </p>
        {compare}
      </div>
    );
  }
  const when =
    since != null
      ? new Date(since).toLocaleString([], {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })
      : null;
  const summary = diffSummary(diff);
  const nothing =
    diff.hasPrev && !diff.newHosts.length && !diff.goneHosts.length && !diff.changedHosts.length;
  return (
    <div className="grid gap-3 text-xs">
      {queue}
      <div>
        <p className="font-display text-sm break-all text-fg">{target}</p>
        <p className="text-pretty text-muted">
          {against
            ? `Compared with ${against} · ${summary ?? "no differences"}`
            : diff.hasPrev
              ? summary
                ? `Since the last scan${when ? ` (${when})` : ""} · ${summary}`
                : `No changes since the last scan${when ? ` (${when})` : ""}.`
              : `Baseline recorded · ${diff.newHosts.length} host${diff.newHosts.length === 1 ? "" : "s"}. Scan this target again to see changes.`}
        </p>
      </div>
      {note && <p className="text-pretty text-fg">{note}</p>}
      {nothing && (
        <p className="text-muted">
          {against ? "Everything matches." : "Everything matches the previous scan."}
        </p>
      )}
      {diff.hasPrev && (
        <>
          <FindingGroup
            hosts={[...diff.newHosts, ...diff.changedHosts]}
            display={display}
            onSelect={onSelect}
          />
          <ChangeGroup
            title="New"
            color="#5ee6a0"
            items={diff.newHosts}
            kind="new"
            display={display}
            scope={scope}
            onSelect={onSelect}
          />
          <ChangeGroup
            title="Changed"
            color="#ffb703"
            items={diff.changedHosts}
            kind="changed"
            display={display}
            scope={scope}
            onSelect={onSelect}
          />
          <ChangeGroup
            title="Gone"
            color="#7f9c98"
            items={diff.goneHosts}
            kind="gone"
            display={display}
            scope={scope}
            onSelect={onSelect}
          />
        </>
      )}
      {onClear && (
        <button
          type="button"
          onClick={onClear}
          className="mt-1 inline-flex h-9 items-center gap-2 justify-self-start rounded-full border border-line px-3 text-muted hover:border-accent hover:text-fg"
        >
          <Trash2 className="size-3.5" /> Clear history for this target
        </button>
      )}
      {compare}
    </div>
  );
}

function Inspector({
  width,
  graph,
  node,
  held,
  labels,
  onRename,
  note,
  onNote,
  scopeInfo,
  rulesOn,
  onScope,
  enrichment,
  onEnrich,
  enrichBusy,
  onClose,
  onSelect,
  onHold,
  onTag,
  takeover,
  looks,
  history,
  shots,
}: {
  width: number;
  graph: GraphData;
  node: GraphNode;
  held: boolean;
  labels: Labels;
  onRename: (address: string, name: string) => void;
  note: Note | undefined;
  onNote: (change: { status?: Status | null; note?: string }) => void;
  scopeInfo: Record<string, ScopeInfo>;
  rulesOn: boolean;
  onScope: (address: string, state: ScopeState | null) => void;
  enrichment: Record<string, Enrichment>;
  onEnrich: (ip: string) => void;
  enrichBusy: string | null;
  onClose: () => void;
  onSelect: (id: string) => void;
  onHold: () => void;
  onTag: (tag: string) => void;
  takeover: { lead?: TakeoverLead; check?: TakeoverCheck };
  looks: { shared: ReturnType<typeof sharedBy>; origin?: OriginLead };
  /** The history the map's run is kept in. */
  history: string;
  /** The host's web pages, for screenshots, and what may be taken. */
  shots: ComponentProps<typeof ShotPanel>;
}) {
  const address = addressFromId(node.id);
  const name = nameFor(labels, node.id);
  const enrichIpAddr = address && isIp(address) && isPublicIp(address) ? address : null;
  const neighbors = useMemo(() => {
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const rows: { id: string; label: string; edge: string; kind: Kind }[] = [];
    for (const l of graph.links) {
      const otherId = l.source === node.id ? l.target : l.target === node.id ? l.source : null;
      if (!otherId) continue;
      const other = byId.get(otherId);
      if (!other) continue;
      rows.push({
        id: other.id,
        label: nameFor(labels, other.id) ?? other.label,
        edge: l.label,
        kind: other.kind,
      });
    }
    rows.sort((a, b) => a.label.localeCompare(b.label));
    return rows;
  }, [graph, node.id, labels]);
  const facts = useMemo(() => splitFacts(node, [kindLabel(node.kind), name ?? ""]), [node, name]);

  return (
    <aside
      style={{ "--w": `${width}px` } as React.CSSProperties}
      className="lattice-rise flex max-h-[45dvh] w-full shrink-0 flex-col overflow-hidden rounded-2xl border border-line bg-surface text-fg sm:max-h-none sm:w-(--w)"
      aria-label="Node details"
    >
      <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-line sm:hidden" aria-hidden />
      <div className="flex items-start justify-between gap-3 px-4 pt-3 sm:pt-4">
        <div className="min-w-0">
          <p className="text-xs tracking-widest text-muted uppercase">{kindLabel(node.kind)}</p>
          <h2 className="font-display text-2xl leading-tight text-balance text-fg">
            {name ?? node.label}
          </h2>
          <p className="mt-1 text-sm text-muted">
            {name ? `${node.label} · ` : ""}
            {node.role} · {node.zone}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close details"
          className="grid size-11 shrink-0 place-items-center rounded-full border border-line text-fg hover:bg-surface-2"
        >
          <X className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-4">
        <p className="text-sm text-pretty text-fg">{node.summary}</p>
        {address && (
          <label className="mt-4 grid gap-1.5">
            <span className="text-xs tracking-widest text-muted uppercase">Name</span>
            <input
              key={node.id}
              defaultValue={name ?? ""}
              onChange={(e) => onRename(address, e.target.value)}
              placeholder={`Name this host (e.g. Pi5) — ${node.label}`}
              aria-label={`Name for ${node.label}`}
              autoComplete="off"
              spellCheck={false}
              className="h-10 w-full rounded-lg border border-line bg-bg px-3 text-sm text-fg outline-none placeholder:text-muted focus-visible:border-accent"
            />
          </label>
        )}
        <div className="mt-4 grid gap-1.5">
          <span className="text-xs tracking-widest text-muted uppercase">Status</span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Status">
            {STATUSES.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={note?.status === s}
                onClick={() => onNote({ status: note?.status === s ? null : s })}
                title={`${STATUS_LABEL[s]} (key ${STATUS_KEY[s]})`}
                className={
                  "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs " +
                  (note?.status === s
                    ? "border-accent bg-surface-2 text-fg"
                    : "border-line text-muted hover:text-fg")
                }
              >
                <StatusDot status={s} /> {STATUS_LABEL[s]}
                <kbd className="text-[10px] text-muted">{STATUS_KEY[s]}</kbd>
              </button>
            ))}
          </div>
          <textarea
            key={node.id}
            defaultValue={note?.note ?? ""}
            onChange={(e) => onNote({ note: e.target.value })}
            maxLength={NOTE_MAX}
            rows={3}
            placeholder="A note: what you tried, what to try next"
            aria-label={`Note for ${node.label}`}
            spellCheck={false}
            className="w-full resize-y rounded-lg border border-line bg-bg px-3 py-2 text-sm text-fg outline-none placeholder:text-muted focus-visible:border-accent"
          />
        </div>
        {address && (
          <ScopeControl
            info={own(scopeInfo, address)}
            rulesOn={rulesOn}
            onSet={(s) => onScope(address, s)}
          />
        )}
        {facts.main.length > 0 && <FactList facts={facts.main} className="mt-4" />}
        {facts.raw.length > 0 && (
          <details className="group mt-3 min-w-0 text-sm">
            <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 text-xs text-muted hover:text-fg">
              <ChevronRight className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
              What the scanner recorded · {facts.raw.length}
            </summary>
            <FactList facts={facts.raw} className="mt-1" />
          </details>
        )}
        <ul className="mt-3 flex flex-wrap gap-2">
          {node.tags.map((tag) => (
            <li key={tag}>
              <button
                type="button"
                onClick={() => onTag(tag)}
                className="rounded-full border border-line px-3 py-1.5 text-xs text-muted hover:border-accent hover:text-fg"
              >
                {tag}
              </button>
            </li>
          ))}
        </ul>
        <ExposurePanel
          ip={enrichIpAddr}
          enrichment={enrichIpAddr ? (own(enrichment, enrichIpAddr) ?? null) : null}
          busy={enrichBusy === enrichIpAddr}
          onEnrich={() => enrichIpAddr && onEnrich(enrichIpAddr)}
        />
        <TakeoverPanel lead={takeover.lead} check={takeover.check} />
        <LookAlikePanel
          hostId={node.id}
          shared={looks.shared}
          origin={looks.origin}
          onSelect={onSelect}
        />
        <VariantPanel
          key={node.id}
          graph={graph}
          node={node}
          history={history}
          onSelect={onSelect}
        />
        <ShotPanel key={`shots-${node.id}`} {...shots} />
        <h3 className="mt-5 text-xs tracking-widest text-muted uppercase">
          Connected · {neighbors.length}
        </h3>
        <ul className="mt-2">
          {neighbors.map((n) => (
            <li key={n.id + n.edge}>
              <button
                type="button"
                onClick={() => onSelect(n.id)}
                className="flex min-h-11 w-full items-center justify-between gap-3 border-t border-line py-2 text-left hover:text-accent"
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm text-fg">{n.label}</span>
                  <span className="block text-xs text-muted">{kindLabel(n.kind)}</span>
                </span>
                <span className="shrink-0 text-xs text-muted">{n.edge}</span>
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          onClick={onHold}
          aria-pressed={held}
          className={
            "mt-4 inline-flex h-11 w-full items-center justify-center gap-2 rounded-full border text-sm " +
            "transition-[background-color,border-color,color] duration-150 ease-out " +
            (held
              ? "border-accent bg-accent text-accent-ink"
              : "border-line bg-transparent text-fg hover:bg-surface-2")
          }
        >
          <Pin className="size-4" />
          {held ? "Release node" : "Hold position"}
        </button>
        <p className="mt-2 text-xs text-pretty text-muted">
          Held nodes stay put when you reheat. Everyone else is free to move.
        </p>
      </div>
    </aside>
  );
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}
