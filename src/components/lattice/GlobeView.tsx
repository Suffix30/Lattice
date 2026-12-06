import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import * as THREE from "three";
import type { GlobeInstance } from "globe.gl";
import { getCountriesGeo } from "@/lib/geo/countries";
import { hostColor, type GeoHost } from "@/lib/geo/types";
import type { GeoMenuAt } from "@/components/lattice/MapView";

export type GlobeHandle = {
  /** Fly the camera to face a point and zoom in. Used by the corner mini-map. */
  focus: (lat: number, lon: number, altitude?: number) => void;
  /** Turn to face every host, from far enough out to see them all. */
  fit: () => void;
};

/** Camera distance (globe radii) above which single dots merge into density clusters. */
const CLUSTER_ABOVE = 1.5;
/** Only cluster once there are enough hosts that individual dots would overlap. */
const CLUSTER_MIN_HOSTS = 150;

function shouldCluster(altitude: number, count: number): boolean {
  return altitude > CLUSTER_ABOVE && count > CLUSTER_MIN_HOSTS;
}

export function GlobeView({
  hosts,
  spin,
  selectedId,
  center,
  onSelect,
  onPick,
  onView,
  onMenu,
  handle,
}: {
  hosts: GeoHost[];
  spin: boolean;
  selectedId: string | null;
  /** Radius centre, ringed on the globe. */
  center?: { lat: number; lon: number } | null;
  onSelect: (host: GeoHost | null) => void;
  /** Click on empty globe (sets the radius centre). */
  onPick?: (lat: number, lon: number) => void;
  /** The point the globe is facing, as it moves (for the mini-map marker). */
  onView?: (lat: number, lon: number) => void;
  /** Right-click: open the menu there. */
  onMenu?: (at: GeoMenuAt) => void;
  handle?: Ref<GlobeHandle>;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<GlobeInstance | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clustered, setClustered] = useState(false);
  // Keep the latest props reachable from globe.gl callbacks without re-creating the globe.
  const hostsRef = useRef(hosts);
  hostsRef.current = hosts;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const onViewRef = useRef(onView);
  onViewRef.current = onView;
  const onMenuRef = useRef(onMenu);
  onMenuRef.current = onMenu;

  useImperativeHandle(handle, () => ({
    focus: (lat, lon, altitude = 0.6) =>
      worldRef.current?.pointOfView({ lat, lng: lon, altitude }, 900),
    fit: () => {
      const list = hostsRef.current;
      // Face the middle of the hosts (averaged on the sphere), far enough out to see them all.
      let x = 0;
      let y = 0;
      let z = 0;
      for (const h of list) {
        const la = (h.lat * Math.PI) / 180;
        const lo = (h.lon * Math.PI) / 180;
        x += Math.cos(la) * Math.cos(lo);
        y += Math.cos(la) * Math.sin(lo);
        z += Math.sin(la);
      }
      const lat = list.length ? (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI : 20;
      const lng = list.length ? (Math.atan2(y, x) * 180) / Math.PI : 0;
      worldRef.current?.pointOfView({ lat, lng, altitude: 2.4 }, 900);
    },
  }));

  // Create the globe once.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let world: GlobeInstance | null = null;
    let disposed = false;
    let ro: ResizeObserver | null = null;

    void import("globe.gl")
      .then(({ default: Globe }) => {
        if (disposed || !containerRef.current) return;
        world = new Globe(containerRef.current, { animateIn: true });
        worldRef.current = world;

        world
          .backgroundColor("rgba(0,0,0,0)")
          .showGlobe(true)
          .showGraticules(true)
          .showAtmosphere(true)
          .atmosphereColor("#3ce8dc")
          .atmosphereAltitude(0.22)
          .pointLat((d) => (d as GeoHost).lat)
          .pointLng((d) => (d as GeoHost).lon)
          .pointColor((d) => hostColor(d as GeoHost))
          .pointAltitude(0.012)
          .pointRadius(0.26)
          .pointsMerge(false)
          .pointLabel((d) => tooltip(d as GeoHost))
          .onPointClick((d) => {
            const h = d as GeoHost;
            onSelectRef.current(h);
            world?.pointOfView({ lat: h.lat, lng: h.lon, altitude: 0.7 }, 900);
          })
          .hexBinPointLat((d) => (d as GeoHost).lat)
          .hexBinPointLng((d) => (d as GeoHost).lon)
          .hexBinResolution(3)
          .hexMargin(0.2)
          .hexTopColor(() => "#3ce8dc")
          .hexSideColor(() => "rgba(60,232,220,0.35)")
          .hexBinMerge(true)
          .hexAltitude((d) => Math.min(0.5, (d as { points: unknown[] }).points.length * 0.03))
          .hexLabel((d) => `${(d as { points: unknown[] }).points.length} hosts`);

        // Landmasses: dark-teal countries with glowing cyan borders, so it reads as Earth.
        world
          .polygonsData(getCountriesGeo().collection.features as object[])
          .polygonCapColor(() => "#0e2e2c")
          .polygonSideColor(() => "rgba(0,0,0,0)")
          .polygonStrokeColor(() => "#3ce8dc")
          .polygonAltitude(() => 0.007);

        // Cyberpunk globe surface: near-black with a faint neon glow, no texture (offline).
        const mat = world.globeMaterial() as THREE.MeshPhongMaterial;
        mat.color = new THREE.Color("#070b10");
        mat.emissive = new THREE.Color("#0b2e2e");
        mat.emissiveIntensity = 0.35;
        mat.shininess = 2;

        const controls = world.controls() as unknown as {
          autoRotate: boolean;
          autoRotateSpeed: number;
          enableDamping: boolean;
          minDistance: number;
          maxDistance: number;
        };
        controls.autoRotate = spin;
        controls.autoRotateSpeed = 0.45;
        controls.enableDamping = true;

        world.pointOfView({ lat: 20, lng: 0, altitude: 2.4 }, 0);
        const initCluster = shouldCluster(2.4, hostsRef.current.length);
        setClustered(initCluster);
        applyData(world, hostsRef.current, initCluster);

        // Switch between dots and density clusters by how far out the camera is.
        world.onZoom((pov) => {
          const next = shouldCluster(pov.altitude ?? 0, hostsRef.current.length);
          setClustered((cur) => (cur === next ? cur : next));
          applyData(world!, hostsRef.current, next);
          if (typeof pov.lat === "number" && typeof pov.lng === "number")
            onViewRef.current?.(pov.lat, pov.lng);
        });

        // Click empty globe → set the radius centre.
        world.onGlobeClick(({ lat, lng }) => onPickRef.current?.(lat, lng));

        // Right-click → Lattice's menu: on a host, or on the globe (a country counts as globe).
        const menu = (hostId: string | null, e: MouseEvent, lat: number, lon: number) => {
          e.preventDefault();
          onMenuRef.current?.({ x: e.clientX, y: e.clientY, hostId, lat, lon });
        };
        world
          .onPointRightClick((d, e) => {
            const h = d as GeoHost;
            menu(h.id, e, h.lat, h.lon);
          })
          .onGlobeRightClick(({ lat, lng }, e) => menu(null, e, lat, lng))
          .onPolygonRightClick((_p, e, { lat, lng }) => menu(null, e, lat, lng))
          .onHexRightClick((_h, e, { lat, lng }) => menu(null, e, lat, lng));

        const resize = () => {
          const r = containerRef.current?.getBoundingClientRect();
          if (r && world) world.width(r.width).height(r.height);
        };
        resize();
        ro = new ResizeObserver(resize);
        ro.observe(containerRef.current);
      })
      .catch(() =>
        setError(
          "This browser couldn't start WebGL, so the globe can't draw. The graph view still works.",
        ),
      );

    return () => {
      disposed = true;
      ro?.disconnect();
      world?._destructor?.();
      worldRef.current = null;
      if (el) el.innerHTML = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Push new hosts and spin changes to the live globe.
  useEffect(() => {
    const world = worldRef.current;
    if (world) applyData(world, hosts, clustered);
  }, [hosts, clustered]);

  useEffect(() => {
    const controls = worldRef.current?.controls() as unknown as { autoRotate: boolean } | undefined;
    if (controls) controls.autoRotate = spin;
  }, [spin]);

  // Ring the selected host, and mark the radius centre, so both stand out.
  useEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    const sel = hosts.find((h) => h.id === selectedId);
    type Ring = { lat: number; lon: number; kind: "sel" | "center" };
    const rings: Ring[] = [];
    if (sel) rings.push({ lat: sel.lat, lon: sel.lon, kind: "sel" });
    if (center) rings.push({ lat: center.lat, lon: center.lon, kind: "center" });
    world
      .ringsData(rings)
      .ringLat((d) => (d as Ring).lat)
      .ringLng((d) => (d as Ring).lon)
      .ringColor((d: object) => ((d as Ring).kind === "center" ? "#3ce8dc" : "#b8fff6"))
      .ringMaxRadius((d: object) => ((d as Ring).kind === "center" ? 6 : 3))
      .ringPropagationSpeed(2)
      .ringRepeatPeriod(700);
  }, [selectedId, hosts, center]);

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" onContextMenu={(e) => e.preventDefault()} />
      {/* Vignette: fade the edges into the background for depth, like the Meridian atlas. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse at center, transparent 55%, color-mix(in srgb, var(--color-bg) 85%, transparent) 100%)",
        }}
      />
      {error && (
        <div className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-muted">
          {error}
        </div>
      )}
      {clustered && !error && (
        <p className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full border border-line bg-surface/80 px-3 py-1 text-[11px] text-muted">
          Clustered — zoom in to see individual hosts
        </p>
      )}
    </div>
  );
}

function applyData(world: GlobeInstance, hosts: GeoHost[], clustered: boolean) {
  world.pointsData(clustered ? [] : hosts).hexBinPointsData(clustered ? hosts : []);
}

function tooltip(h: GeoHost): string {
  const where = [h.city, h.region, h.country].filter(Boolean).join(", ");
  const note = h.notes?.[0] ? `<div style="color:#ff5a6a">${esc(h.notes[0])}</div>` : "";
  return `
    <div style="font:12px 'Outfit Variable',sans-serif;color:#ebe6dc;background:#0c1419;border:1px solid #1a3334;border-radius:10px;padding:8px 10px;max-width:220px">
      <div style="font-weight:600">${esc(h.label)}</div>
      <div style="color:#8e9288">${esc(where)}${h.org ? " · " + esc(h.org) : ""}${h.cdn ? " · " + esc(h.cdn) + " edge" : ""}</div>
      <div style="color:#8e9288">Ports: ${h.ports.join(", ") || "—"}</div>
      ${note}
    </div>`;
}

function esc(s: string): string {
  return s.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!,
  );
}
