// Puts what is selected or offered on the map, so the room editor only says what that is.

import { lineString, point } from "@turf/helpers";
import type { FeatureCollection, Polygon, Position } from "geojson";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { BUILDING } from "./areas";
import type { LayerColours } from "./map-paint";
import { EMPTY } from "./panel-state";

export interface SelectionView {
  // The selected room or Building; undefined on All and without a selection.
  areaId: string | undefined;
  footprint: Polygon | undefined;
  // The map's outline as the guide's question, or as a snap guide.
  offered: Polygon | undefined;
  guide: Polygon | undefined;
  // The wall a typed length will move.
  moving: Position[] | undefined;
}

const activeFilter = ({ areaId }: SelectionView): ["==", ["get", string], string] => ["==", ["get", "area_id"], areaId ?? ""];

const buildingVisibility = ({ areaId }: SelectionView): "visible" | "none" => (areaId === BUILDING ? "visible" : "none");

const wallData = (ends?: Position[]): FeatureCollection => (ends ? { type: "FeatureCollection", features: [lineString(ends)] } : EMPTY);

// The corners of the outer ring.
const cornerData = (footprint?: Polygon): FeatureCollection => ({
  type: "FeatureCollection",
  features: (footprint?.coordinates[0].slice(0, -1) ?? []).map((corner) => point(corner)),
});

/** The selected room or Building, strongly filled and edged, with round handles on its corners. */
export function addSelectionLayers(map: MapLibreMap, colours: LayerColours, view: SelectionView) {
  const filter = activeFilter(view);
  const building = { visibility: buildingVisibility(view) };
  // Under the rooms, so they stay readable on an active Building.
  map.addLayer(
    {
      id: "spatial-active-building-fill",
      type: "fill",
      source: "outline",
      layout: building,
      paint: colours["spatial-active-building-fill"],
    },
    "areas-2d",
  );
  map.addLayer({ id: "spatial-active-fill", type: "fill", source: "areas", filter, paint: colours["spatial-active-fill"] });
  map.addLayer({
    id: "spatial-active",
    type: "line",
    source: "areas",
    filter,
    paint: { ...colours["spatial-active"], "line-width": 2 },
  });
  map.addLayer({
    id: "spatial-active-building",
    type: "line",
    source: "outline",
    layout: building,
    paint: { ...colours["spatial-active-building"], "line-width": 2.5 },
  });
  map.addSource("spatial-map-outline", { type: "geojson", data: view.offered ?? EMPTY });
  map.addLayer({
    id: "spatial-map-outline",
    type: "line",
    source: "spatial-map-outline",
    paint: { ...colours["spatial-map-outline"], "line-width": 2, "line-dasharray": [2, 1] },
  });
  map.addSource("spatial-map-guide", { type: "geojson", data: view.guide ?? EMPTY });
  map.addLayer({
    id: "spatial-map-guide",
    type: "line",
    source: "spatial-map-guide",
    paint: { ...colours["spatial-map-guide"], "line-width": 1, "line-dasharray": [1, 2] },
  });
  map.addSource("spatial-moving-wall", { type: "geojson", data: wallData(view.moving) });
  map.addLayer({ id: "spatial-moving-wall", type: "line", source: "spatial-moving-wall", paint: { ...colours["spatial-moving-wall"], "line-width": 4 } });
  map.addSource("spatial-handles", { type: "geojson", data: cornerData(view.footprint) });
  map.addLayer({
    id: "spatial-handles",
    type: "circle",
    source: "spatial-handles",
    // 12 px across: a 4 px radius inside a 2 px ring.
    paint: { ...colours["spatial-handles"], "circle-radius": 4, "circle-stroke-width": 2 },
  });
}

export function showCorners(map: MapLibreMap | undefined, footprint: Polygon | undefined) {
  map?.getSource<GeoJSONSource>("spatial-handles")?.setData(cornerData(footprint));
}

export function showMapOutline(map: MapLibreMap | undefined, { offered, guide }: SelectionView) {
  map?.getSource<GeoJSONSource>("spatial-map-outline")?.setData(offered ?? EMPTY);
  map?.getSource<GeoJSONSource>("spatial-map-guide")?.setData(guide ?? EMPTY);
}

export function showMovingWall(map: MapLibreMap | undefined, ends?: Position[]) {
  map?.getSource<GeoJSONSource>("spatial-moving-wall")?.setData(wallData(ends));
}

export function showSelection(map: MapLibreMap | undefined, view: SelectionView) {
  showCorners(map, view.footprint);
  showMapOutline(map, view);
  if (!map?.getLayer("spatial-active")) return;
  for (const layerId of ["spatial-active", "spatial-active-fill"]) map.setFilter(layerId, activeFilter(view));
  for (const layerId of ["spatial-active-building", "spatial-active-building-fill"]) {
    map.setLayoutProperty(layerId, "visibility", buildingVisibility(view));
  }
}
