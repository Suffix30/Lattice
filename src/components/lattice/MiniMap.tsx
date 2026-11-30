import { useMemo } from "react";
import { getCountriesGeo } from "@/lib/geo/countries";
import type { GeoHost } from "@/lib/geo/types";
import { exposureColor, exposureOf } from "@/lib/geo/types";

const W = 200;
const H = 100;

/** Equirectangular: longitude/latitude straight onto the little rectangle. */
function px(lon: number, lat: number): [number, number] {
  return [((lon + 180) / 360) * W, ((90 - lat) / 180) * H];
}

/** One SVG path for every coastline, decimated so the thumbnail stays light. Built once. */
let landPath: string | null = null;
function getLandPath(): string {
  if (landPath != null) return landPath;
  const parts: string[] = [];
  for (const f of getCountriesGeo().collection.features) {
    const polys =
      f.geometry.type === "Polygon"
        ? [f.geometry.coordinates]
        : f.geometry.type === "MultiPolygon"
          ? f.geometry.coordinates
          : [];
    for (const poly of polys) {
      for (const ring of poly as number[][][]) {
        if (ring.length < 4) continue;
        let d = "";
        for (let i = 0; i < ring.length; i += 2) {
          const [x, y] = px(ring[i][0], ring[i][1]);
          d += (d ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
        }
        parts.push(d + "Z");
      }
    }
  }
  landPath = parts.join("");
  return landPath;
}

/** A small flat world you click to fly the globe. Shows where each host is and the current look. */
export function MiniMap({
  hosts,
  lookAt,
  onPick,
}: {
  hosts: GeoHost[];
  /** The point the globe is currently facing, marked with a ring. */
  lookAt?: { lat: number; lon: number } | null;
  onPick: (lat: number, lon: number) => void;
}) {
  const land = useMemo(getLandPath, []);
  const marker = lookAt ? px(lookAt.lon, lookAt.lat) : null;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="h-[88px] w-44 cursor-crosshair rounded-lg border border-line bg-surface/80"
      role="img"
      aria-label="Mini-map: click to fly the globe there"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const lon = ((e.clientX - r.left) / r.width) * 360 - 180;
        const lat = 90 - ((e.clientY - r.top) / r.height) * 180;
        onPick(lat, lon);
      }}
    >
      <path d={land} fill="#0e3a38" stroke="#1f6b66" strokeWidth={0.3} />
      {hosts.map((h) => {
        const [x, y] = px(h.lon, h.lat);
        return (
          <circle key={h.id} cx={x} cy={y} r={0.9} fill={exposureColor(exposureOf(h.ports))} />
        );
      })}
      {marker && (
        <circle cx={marker[0]} cy={marker[1]} r={3} fill="none" stroke="#b8fff6" strokeWidth={1} />
      )}
    </svg>
  );
}
