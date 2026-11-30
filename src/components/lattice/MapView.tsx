import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import type { GeoJSONSource, Map as MlMap, Marker } from "maplibre-gl";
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

// OpenFreeMap dark tiles bring roads and buildings when you zoom in. At world zoom the
// offline country outlines below cover them, so the flat map matches the globe. Tiles load
// lazily — the detail only arrives once you zoom in. Scan data never goes there.
const STYLE = "https://tiles.openfreemap.org/styles/dark";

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
      where: [h.city, h.country].filter(Boolean).join(", "),
      org: h.org ?? "",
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

  useImperativeHandle(handle, () => ({
    zoomIn: () =>
      mapRef.current?.easeTo({ zoom: (mapRef.current?.getZoom() ?? 1) + 1, duration: 200 }),
    zoomOut: () =>
      mapRef.current?.easeTo({ zoom: (mapRef.current?.getZoom() ?? 1) - 1, duration: 200 }),
    reset: () => mapRef.current?.easeTo({ center: [8, 18], zoom: 1.35, duration: 650 }),
    flyTo: (lat, lon) =>
      mapRef.current?.easeTo({
        center: [lon, lat],
        zoom: Math.max(mapRef.current.getZoom(), 6),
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
        style: STYLE,
        center: [8, 18],
        zoom: 1.35,
        minZoom: 0.8,
        maxZoom: 19,
        attributionControl: false,
      });
      map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
      map.scrollZoom.setWheelZoomRate(1 / 90);
      mapRef.current = map;

      map.on("load", () => {
        if (disposed || !map) return;
        tintBasemap(map);

        // Offline country outlines: dark-teal land with cyan borders that cover the tiles at
        // world zoom (so the map matches the globe) and fade as you zoom in, revealing streets.
        map.addSource("countries", { type: "geojson", data: getCountriesGeo().collection });
        map.addLayer({
          id: "country-fill",
          type: "fill",
          source: "countries",
          paint: {
            "fill-color": "#0e2e2c",
            "fill-opacity": ["interpolate", ["linear"], ["zoom"], 4, 1, 6, 0],
          },
        });
        map.addLayer({
          id: "country-line",
          type: "line",
          source: "countries",
          paint: {
            "line-color": "#3ce8dc",
            "line-opacity": ["interpolate", ["linear"], ["zoom"], 1, 0.5, 6, 0.15, 10, 0],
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
              zoom: Math.max(map!.getZoom(), 6),
              duration: 500,
            });
        });
        for (const layer of ["clusters", "hosts-point"]) {
          map.on("mouseenter", layer, () => (map!.getCanvas().style.cursor = "pointer"));
          map.on("mouseleave", layer, () => (map!.getCanvas().style.cursor = ""));
        }
        map.on("mousemove", "hosts-point", (e) => {
          const p = e.features?.[0]?.properties as Record<string, string> | undefined;
          if (!p) return;
          popup
            .setLngLat(e.lngLat)
            .setHTML(
              `<div style="font:12px 'Outfit Variable',sans-serif">
                 <div style="font-weight:600">${p.label}</div>
                 <div style="color:#7f9c98">${p.where}${p.org ? " · " + p.org : ""}</div>
                 <div style="color:#7f9c98">Ports: ${p.ports || "—"}</div>
                 ${p.note ? `<div style="color:#ff5a6a">${p.note}</div>` : ""}
               </div>`,
            )
            .addTo(map!);
        });
        map.on("mouseleave", "hosts-point", () => popup.remove());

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
