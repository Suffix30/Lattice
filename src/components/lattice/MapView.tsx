import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import type {
  ExpressionSpecification,
  GeoJSONSource,
  Map as MlMap,
  MapSourceDataEvent,
  Marker,
  StyleSpecification,
} from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { getCountriesGeo } from "@/lib/geo/countries";
import { circlePolygon } from "@/lib/geo/distance";
import { hostColor, type GeoHost } from "@/lib/geo/types";

function emptyFc(): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

export type MapHandle = {
  zoomIn: () => void;
  zoomOut: () => void;
  reset: () => void;
  flyTo: (lat: number, lon: number) => void;
};

// The map starts from a style of its own that needs no network: a plain background, the
// bundled country outlines and the hosts. Roads and buildings come from OpenFreeMap, and
// are asked for only once you zoom in past country level yourself. Scan data never goes
// there; the tile server sees which part of the world you are looking at.
const BASE_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: "lattice-bg", type: "background", paint: { "background-color": "#05080c" } }],
};
const STREET_STYLE = "https://tiles.openfreemap.org/styles/dark";
/** Street detail starts here, where the country fill begins to fade. */
const STREET_ZOOM = 4;
/** How the outlines give way to streets as you zoom in, once the streets are loaded. */
const FILL_FADE: ExpressionSpecification = ["interpolate", ["linear"], ["zoom"], 4, 1, 6, 0];
const LINE_FADE: ExpressionSpecification = [
  "interpolate",
  ["linear"],
  ["zoom"],
  1,
  0.5,
  6,
  0.15,
  10,
  0,
];
/** After a failed try (no network), wait this long before asking again. */
const STREET_RETRY_MS = 30_000;

/** The hover card for a host. Built as nodes, so scan text is shown as text, never run. */
function hostCard(p: Record<string, string>): HTMLElement {
  const card = document.createElement("div");
  card.style.font = "12px 'Outfit Variable',sans-serif";
  const row = (text: string, css: string) => {
    const el = document.createElement("div");
    el.style.cssText = css;
    el.textContent = text;
    card.append(el);
  };
  row(p.label ?? "", "font-weight:600");
  row(`${p.where ?? ""}${p.org ? ` · ${p.org}` : ""}`, "color:#7f9c98");
  row(`Ports: ${p.ports || "—"}`, "color:#7f9c98");
  if (p.note) row(p.note, "color:#ff5a6a");
  return card;
}

/** Recolour the basemap roads and buildings into Lattice's teal-cyan. */
function tintBasemap(map: MlMap) {
  for (const layer of map.getStyle()?.layers ?? []) {
    if (layer.id === "building" && layer.type === "fill") {
      map.setPaintProperty(layer.id, "fill-color", "#0c1c1b");
      continue;
    }
    if (layer.type !== "line") continue;
    const id = layer.id;
    if (id.startsWith("highway_motorway_inner")) map.setPaintProperty(id, "line-color", "#b8fff6");
    else if (id.startsWith("highway_motorway_casing") || id.startsWith("highway_motorway_subtle"))
      map.setPaintProperty(id, "line-color", "#146860");
    else if (id.startsWith("highway_major_inner") || id.startsWith("highway_major_subtle"))
      map.setPaintProperty(id, "line-color", "#3ce8dc");
    else if (id.startsWith("highway_major_casing"))
      map.setPaintProperty(id, "line-color", "#0e3a38");
    else if (id.startsWith("highway_minor") || id.startsWith("highway_path"))
      map.setPaintProperty(id, "line-color", "#1f7a74");
    else if (id === "waterway") map.setPaintProperty(id, "line-color", "#1a4a4e");
  }
}

function toFeatures(hosts: GeoHost[]) {
  return hosts.map((h) => ({
    type: "Feature" as const,
    id: h.id,
    geometry: { type: "Point" as const, coordinates: [h.lon, h.lat] },
    properties: {
      hostId: h.id,
      label: h.label,
      color: hostColor(h),
      where: [h.city, h.region, h.country].filter(Boolean).join(", "),
      org: [h.org, h.cdn && `${h.cdn} edge`].filter(Boolean).join(" · "),
      ports: h.ports.join(", "),
      note: h.notes?.[0] ?? "",
    },
  }));
}

export function MapView({
  hosts,
  selectedId,
  radius,
  onSelect,
  onPick,
  handle,
}: {
  hosts: GeoHost[];
  selectedId: string | null;
  /** Radius circle to draw: a centre and a distance in km. */
  radius?: { lat: number; lon: number; km: number } | null;
  onSelect: (host: GeoHost | null) => void;
  /** Click on the map background (sets the radius centre). */
  onPick?: (lat: number, lon: number) => void;
  handle?: Ref<MapHandle>;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const readyRef = useRef(false);
  const hostsRef = useRef(hosts);
  hostsRef.current = hosts;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  /** How far to zoom when a host is picked; set once the map exists. */
  const focusZoomRef = useRef<() => number>(() => 6);

  useImperativeHandle(handle, () => ({
    zoomIn: () =>
      mapRef.current?.easeTo({ zoom: (mapRef.current?.getZoom() ?? 1) + 1, duration: 200 }),
    zoomOut: () =>
      mapRef.current?.easeTo({ zoom: (mapRef.current?.getZoom() ?? 1) - 1, duration: 200 }),
    reset: () => mapRef.current?.easeTo({ center: [8, 18], zoom: 1.35, duration: 650 }),
    flyTo: (lat, lon) =>
      mapRef.current?.easeTo({
        center: [lon, lat],
        zoom: focusZoomRef.current(),
        duration: 700,
      }),
  }));

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let disposed = false;
    let map: MlMap | null = null;
    const clusterMarkers = new Map<number, Marker>();
    const ro = new ResizeObserver(() => map?.resize());
    ro.observe(el);

    void import("maplibre-gl").then((maplibregl) => {
      if (disposed || !containerRef.current) return;
      maplibregl.setWorkerUrl(maplibreWorkerUrl);
      map = new maplibregl.Map({
        container: containerRef.current,
        style: BASE_STYLE,
        center: [8, 18],
        zoom: 1.35,
        minZoom: 0.8,
        maxZoom: 19,
        attributionControl: false,
      });
      map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
      map.scrollZoom.setWheelZoomRate(1 / 90);
      mapRef.current = map;

      // Street detail, fetched the first time you zoom in past country level.
      let streets: "off" | "loading" | "on" = "off";
      let retryAt = 0;
      const loadStreets = async () => {
        if (streets !== "off" || Date.now() < retryAt) return;
        streets = "loading";
        try {
          const res = await fetch(STREET_STYLE);
          if (!res.ok) throw new Error(String(res.status));
          const style = (await res.json()) as StyleSpecification;
          if (disposed || !map) return;
          if (style.glyphs) map.setGlyphs(style.glyphs);
          if (typeof style.sprite === "string") map.setSprite(style.sprite);
          else for (const s of style.sprite ?? []) map.addSprite(s.id, s.url);
          for (const [id, source] of Object.entries(style.sources ?? {})) {
            if (!map.getSource(id)) map.addSource(id, source);
          }
          // Under the country outlines, as before: they fade out as the streets fade in.
          const under = map.getLayer("country-fill") ? "country-fill" : undefined;
          for (const layer of style.layers ?? []) {
            if (layer.type === "background" || map.getLayer(layer.id)) continue;
            try {
              map.addLayer(layer, under);
            } catch {
              /* a layer this version can't draw: leave it out */
            }
          }
          tintBasemap(map);
          // Let the outlines fade as you zoom in, but only once a street tile has really
          // arrived. The style can come from the browser's cache while the tiles can't be
          // fetched; then the outlines must stay.
          const streetSources = new Set(Object.keys(style.sources ?? {}));
          const onTile = (e: MapSourceDataEvent) => {
            const tile = e.tile as { state?: string } | undefined;
            if (!map || !tile || tile.state === "errored" || !streetSources.has(e.sourceId)) return;
            map.off("sourcedata", onTile);
            if (map.getLayer("country-fill")) {
              map.setPaintProperty("country-fill", "fill-opacity", FILL_FADE);
              map.setPaintProperty("country-line", "line-opacity", LINE_FADE);
            }
          };
          map.on("sourcedata", onTile);
          streets = "on";
        } catch {
          // Offline, or the tile server is down: the outlines and hosts still work.
          streets = "off";
          retryAt = Date.now() + STREET_RETRY_MS;
        }
      };
      map.on("zoom", () => {
        if (map && map.getZoom() >= STREET_ZOOM) void loadStreets();
      });
      // Picking a host centres on it. It only zooms into street level once streets are on
      // (you zoomed in yourself); before that it stops short, so a click fetches nothing.
      focusZoomRef.current = () => {
        const z = map?.getZoom() ?? 1;
        return Math.max(z, streets !== "off" || z >= STREET_ZOOM ? 6 : STREET_ZOOM - 0.25);
      };

      map.on("load", () => {
        if (disposed || !map) return;

        // Offline country outlines: dark-teal land with cyan borders, as on the globe. They
        // stay solid until street detail has loaded, so the map still reads without network.
        map.addSource("countries", { type: "geojson", data: getCountriesGeo().collection });
        map.addLayer({
          id: "country-fill",
          type: "fill",
          source: "countries",
          paint: {
            "fill-color": "#0e2e2c",
            "fill-opacity": 1,
          },
        });
        map.addLayer({
          id: "country-line",
          type: "line",
          source: "countries",
          paint: {
            "line-color": "#3ce8dc",
            "line-opacity": 0.5,
            "line-width": ["interpolate", ["linear"], ["zoom"], 1, 0.6, 6, 1],
          },
        });

        // Hosts, clustered when dense and split into individual dots as you zoom in.
        map.addSource("hosts", {
          type: "geojson",
          data: { type: "FeatureCollection", features: toFeatures(hostsRef.current) },
          cluster: true,
          clusterRadius: 48,
          clusterMaxZoom: 9,
        });
        map.addLayer({
          id: "clusters",
          type: "circle",
          source: "hosts",
          filter: ["has", "point_count"],
          paint: {
            "circle-color": "#0e3a38",
            "circle-stroke-color": "#3ce8dc",
            "circle-stroke-width": 1.5,
            "circle-opacity": 0.85,
            "circle-radius": [
              "interpolate",
              ["linear"],
              ["get", "point_count"],
              2,
              14,
              25,
              24,
              150,
              34,
            ],
          },
        });
        map.addLayer({
          id: "host-glow",
          type: "circle",
          source: "hosts",
          filter: ["!", ["has", "point_count"]],
          paint: {
            "circle-color": ["get", "color"],
            "circle-opacity": 0.2,
            "circle-blur": 1,
            "circle-radius": 11,
          },
        });
        // Radius circle, drawn under the hosts.
        map.addSource("radius", { type: "geojson", data: emptyFc() });
        map.addLayer(
          {
            id: "radius-fill",
            type: "fill",
            source: "radius",
            paint: { "fill-color": "#3ce8dc", "fill-opacity": 0.06 },
          },
          "clusters",
        );
        map.addLayer(
          {
            id: "radius-line",
            type: "line",
            source: "radius",
            paint: { "line-color": "#3ce8dc", "line-width": 1.2, "line-dasharray": [2, 2] },
          },
          "clusters",
        );

        map.addLayer({
          id: "hosts-point",
          type: "circle",
          source: "hosts",
          filter: ["!", ["has", "point_count"]],
          paint: {
            "circle-color": ["get", "color"],
            "circle-radius": ["case", ["==", ["get", "hostId"], selectedId ?? ""], 7, 4.5],
            "circle-stroke-color": "#05080c",
            "circle-stroke-width": 1,
          },
        });

        // Cluster counts as HTML markers (offline — a blank style has no text glyphs).
        const syncClusters = () => {
          if (!map) return;
          const feats = map.querySourceFeatures("hosts", { filter: ["has", "point_count"] });
          const seen = new Set<number>();
          for (const f of feats) {
            const id = f.properties?.cluster_id as number | undefined;
            if (id == null || seen.has(id)) continue;
            seen.add(id);
            const [lon, lat] = (f.geometry as GeoJSON.Point).coordinates as [number, number];
            let marker = clusterMarkers.get(id);
            if (!marker) {
              const el = document.createElement("div");
              el.style.cssText =
                "color:#b8fff6;font:600 12px 'Outfit Variable',system-ui,sans-serif;pointer-events:none;text-shadow:0 1px 2px #05080c";
              marker = new maplibregl.Marker({ element: el }).setLngLat([lon, lat]).addTo(map);
              clusterMarkers.set(id, marker);
            }
            marker.setLngLat([lon, lat]);
            marker.getElement().textContent = String(f.properties?.point_count_abbreviated ?? "");
          }
          for (const [id, marker] of clusterMarkers) {
            if (!seen.has(id)) {
              marker.remove();
              clusterMarkers.delete(id);
            }
          }
        };
        map.on("moveend", syncClusters);
        map.on("sourcedata", (e) => {
          if (e.sourceId === "hosts" && e.isSourceLoaded) syncClusters();
        });
        syncClusters();

        // A click on the map background (not a host or cluster) sets the radius centre.
        map.on("click", (e) => {
          const hit = map!.queryRenderedFeatures(e.point, {
            layers: ["hosts-point", "clusters"],
          });
          if (hit.length === 0) onPickRef.current?.(e.lngLat.lat, e.lngLat.lng);
        });

        map.on("click", "clusters", (e) => {
          const f = map!.queryRenderedFeatures(e.point, { layers: ["clusters"] })[0];
          const clusterId = f?.properties?.cluster_id;
          const src = map!.getSource("hosts") as GeoJSONSource;
          if (clusterId == null) return;
          void src.getClusterExpansionZoom(clusterId).then((zoom) => {
            const geom = f.geometry as GeoJSON.Point;
            map!.easeTo({ center: geom.coordinates as [number, number], zoom, duration: 500 });
          });
        });
        map.on("click", "hosts-point", (e) => {
          const id = e.features?.[0]?.properties?.hostId as string | undefined;
          const host = hostsRef.current.find((h) => h.id === id) ?? null;
          onSelectRef.current(host);
          if (host)
            map!.easeTo({
              center: [host.lon, host.lat],
              zoom: focusZoomRef.current(),
              duration: 500,
            });
        });
        for (const layer of ["clusters", "hosts-point"]) {
          map.on("mouseenter", layer, () => (map!.getCanvas().style.cursor = "pointer"));
          map.on("mouseleave", layer, () => (map!.getCanvas().style.cursor = ""));
        }
        let cardFor: string | undefined;
        map.on("mousemove", "hosts-point", (e) => {
          const p = e.features?.[0]?.properties as Record<string, string> | undefined;
          if (!p) return;
          popup.setLngLat(e.lngLat);
          // Rebuild only when what it shows changed: another host, or this one updated live.
          const shown = [p.hostId, p.label, p.where, p.org, p.ports, p.note].join("\u0000");
          if (cardFor !== shown || !popup.isOpen()) {
            cardFor = shown;
            popup.setDOMContent(hostCard(p)).addTo(map!);
          }
        });
        map.on("mouseleave", "hosts-point", () => {
          cardFor = undefined;
          popup.remove();
        });

        readyRef.current = true;
      });

      const popup = new maplibregl.Popup({
        closeButton: false,
        closeOnClick: false,
        offset: 10,
        className: "lattice-map-popup",
      });
    });

    return () => {
      disposed = true;
      ro.disconnect();
      for (const marker of clusterMarkers.values()) marker.remove();
      clusterMarkers.clear();
      map?.remove();
      mapRef.current = null;
      readyRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Push host changes to the live source.
  useEffect(() => {
    const src = mapRef.current?.getSource("hosts") as GeoJSONSource | undefined;
    if (readyRef.current && src)
      src.setData({ type: "FeatureCollection", features: toFeatures(hosts) });
  }, [hosts]);

  // Draw (or clear) the radius circle.
  useEffect(() => {
    const src = mapRef.current?.getSource("radius") as GeoJSONSource | undefined;
    if (!readyRef.current || !src) return;
    src.setData(
      radius
        ? {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: {
                  type: "Polygon",
                  coordinates: [circlePolygon(radius.lat, radius.lon, radius.km)],
                },
                properties: {},
              },
            ],
          }
        : emptyFc(),
    );
  }, [radius]);

  // Grow the selected dot.
  useEffect(() => {
    const map = mapRef.current;
    if (readyRef.current && map?.getLayer("hosts-point")) {
      map.setPaintProperty("hosts-point", "circle-radius", [
        "case",
        ["==", ["get", "hostId"], selectedId ?? ""],
        7,
        4.5,
      ]);
    }
  }, [selectedId]);

  return <div ref={containerRef} className="h-full w-full" />;
}
