import { useMemo } from "react";
import type { GeoHost } from "@/lib/geo/types";
import type { GraphData } from "@/lib/graph/types";
import {
  indexGraph,
  namesByAddress,
  stateAt,
  timeGeo,
  visibilityAt,
  type Moment,
  type TimeRecord,
  type Visibility,
} from "@/lib/monitor/timeline";

/** The history on the map: a watch's runs, or the sample's, and which one is showing. */
export type TimelineState = {
  /** The watch's id, or "sample". */
  watch: string;
  name: string;
  runKeys: string[];
  /** Run times, oldest first. */
  runs: number[];
  records: Record<string, TimeRecord>;
  /** The run on show. */
  index: number;
  namesOnly: boolean;
};

export type TimelineView = {
  moment: Moment | null;
  vis: Visibility | null;
  /** What is on show: the graph without the nodes not seen yet. */
  shownGraph: GraphData;
  /** The located hosts as they were at the run on show. */
  timedGeo: GeoHost[];
};

/**
 * What the time slider shows of the graph and the globe at the chosen run. The graph keeps
 * every node, so the layout is made once; only what is drawn, clicked and searched changes.
 * With no timeline it hands back what it was given.
 */
export function useTimelineView(
  graph: GraphData,
  geo: GeoHost[],
  timeline: TimelineState | null,
): TimelineView {
  const records = timeline?.records;
  // Worked out once per graph, not once per step.
  const index = useMemo(() => (records ? indexGraph(graph) : null), [graph, records]);
  const namesOf = useMemo(() => (records ? namesByAddress(graph) : null), [graph, records]);

  const moment = useMemo(
    () =>
      timeline
        ? stateAt(timeline.records, timeline.runs, timeline.index, {
            namesOnly: timeline.namesOnly,
          })
        : null,
    [timeline],
  );
  const vis = useMemo(
    () =>
      timeline && moment && index
        ? visibilityAt(index, timeline.records, moment, { namesOnly: timeline.namesOnly })
        : null,
    [timeline, moment, index],
  );
  const shownGraph = useMemo(() => {
    if (!vis || !vis.hidden.size) return graph;
    const hidden = vis.hidden;
    // The table of every host (a run too big to draw) loses what is hidden too: a host, or a
    // finding or web origin of one, that the run on show had not seen yet.
    const hosts = graph.hosts
      ?.filter((r) => !hidden.has(r.id))
      .map((r) =>
        r.findings.some((f) => hidden.has(f.id)) || r.web.some((w) => hidden.has(`web:${w}`))
          ? {
              ...r,
              findings: r.findings.filter((f) => !hidden.has(f.id)),
              web: r.web.filter((w) => !hidden.has(`web:${w}`)),
            }
          : r,
      );
    return {
      ...graph,
      ...(hosts ? { hosts } : {}),
      nodes: graph.nodes.filter((n) => !vis.hidden.has(n.id)),
      links: graph.links.filter((l) => !vis.hidden.has(l.source) && !vis.hidden.has(l.target)),
    };
  }, [graph, vis]);
  const timedGeo = useMemo(
    () => (timeline && moment && namesOf ? timeGeo(geo, timeline.records, moment, namesOf) : geo),
    [geo, timeline, moment, namesOf],
  );
  return { moment, vis, shownGraph, timedGeo };
}
