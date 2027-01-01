// Finds a building in Home Assistant's map tiles, whole where tile edges cut it, and the bearing of the wall the rooms follow,
// taken from that building or from two points where the map has none.
// Custom: turf cannot tell which tile parts are one building.
// Limit: neighbours whose shared wall lies on a tile edge join as one building.

import bearing from "@turf/bearing";
import booleanPointInPolygon from "@turf/boolean-point-in-polygon";
import { featureCollection, lineString, point, polygon } from "@turf/helpers";
import nearestPointOnLine from "@turf/nearest-point-on-line";
import rewind from "@turf/rewind";
import union from "@turf/union";
import type { MultiPolygon, Polygon, Position } from "geojson";
import polylabel from "polylabel";
import { mapBearing } from "./map-view";

export interface TileBuildings {
  z: number;
  x: number;
  y: number;
  geometry: Polygon | MultiPolygon;
}

const SEAM_TOLERANCE = 1 / 4096;

// Slippy map tile names to WGS84 and back: https://wiki.openstreetmap.org/wiki/Slippy_map_tilenames
const tileLng = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const tileLat = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
const tileX = (lng: number, z: number) => ((lng + 180) / 360) * 2 ** z;
const tileY = (lat: number, z: number) => {
  const phi = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2) * 2 ** z;
};

const tileKey = (x: number, y: number) => `${x}/${y}`;

interface Part {
  tile: TileBuildings;
  rings: Position[][];
  box: [west: number, south: number, east: number, north: number];
}

const partOf = (tile: TileBuildings, rings: Position[][]): Part => {
  const [lngs, lats] = [rings[0].map((p) => p[0]), rings[0].map((p) => p[1])];
  return { tile, rings, box: [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)] };
};

interface Seam {
  axis: 0 | 1;
  at: number;
  tolerance: number;
  tileBelowSeam: boolean;
  neighbour: string;
}

const seamsOf = ({ z, x, y }: TileBuildings): Seam[] => {
  const lngTolerance = (SEAM_TOLERANCE / 2 ** z) * 360;
  const latTolerance = tileLat(y, z) - tileLat(y + SEAM_TOLERANCE, z);
  return [
    { axis: 0, at: tileLng(x + 1, z), tolerance: lngTolerance, tileBelowSeam: true, neighbour: tileKey(x + 1, y) },
    { axis: 0, at: tileLng(x, z), tolerance: lngTolerance, tileBelowSeam: false, neighbour: tileKey(x - 1, y) },
    { axis: 1, at: tileLat(y, z), tolerance: latTolerance, tileBelowSeam: true, neighbour: tileKey(x, y - 1) },
    { axis: 1, at: tileLat(y + 1, z), tolerance: latTolerance, tileBelowSeam: false, neighbour: tileKey(x, y + 1) },
  ];
};

const reachesSeam = (box: Part["box"], seam: Seam, tileBelowSeam: boolean) =>
  tileBelowSeam ? box[seam.axis + 2] >= seam.at - seam.tolerance : box[seam.axis] <= seam.at + seam.tolerance;

const snapToSeam = (rings: Position[][], box: Part["box"], seam: Seam, tileBelowSeam: boolean): Position[][] => {
  const runsOn = tileBelowSeam ? box[seam.axis + 2] >= seam.at + seam.tolerance : box[seam.axis] <= seam.at - seam.tolerance;
  if (runsOn) return rings;
  const onSeam = (p: Position): Position => (seam.axis === 0 ? [seam.at, p[1]] : [p[0], seam.at]);
  return rings.map((ring) => ring.map((p) => (Math.abs(p[seam.axis] - seam.at) <= seam.tolerance ? onSeam(p) : p)));
};

const crossings = (rings: Position[][], axis: 0 | 1, at: number): [number, number][] => {
  const other = 1 - axis;
  const hits: number[] = [];
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const [a, b] = [ring[i - 1], ring[i]];
      if (a[axis] < at === b[axis] < at) continue;
      hits.push(a[other] + ((b[other] - a[other]) * (at - a[axis])) / (b[axis] - a[axis]));
    }
  }
  hits.sort((first, second) => first - second);
  const intervals: [number, number][] = [];
  for (let i = 0; i + 1 < hits.length; i += 2) intervals.push([hits[i], hits[i + 1]]);
  return intervals;
};

const overlapping = (first: [number, number][], second: [number, number][]) =>
  first.some(([a0, a1]) => second.some(([b0, b1]) => Math.min(a1, b1) > Math.max(a0, b0)));

export function buildingAt(tiles: TileBuildings[], at: Position, zoom: number): Polygon | undefined {
  const byTile = new Map<string, Part[]>();
  for (const tile of tiles) {
    const key = tileKey(tile.x, tile.y);
    if (tile.z !== zoom || byTile.has(key)) continue;
    const polygons = tile.geometry.type === "Polygon" ? [tile.geometry.coordinates] : tile.geometry.coordinates;
    byTile.set(key, polygons.map((rings) => partOf(tile, rings)));
  }
  const hits = [...byTile.values()].flat().filter((part) => booleanPointInPolygon(at, { type: "Polygon", coordinates: part.rings }));
  if (!hits.length) return undefined;
  const joined = new Map<Part, Position[][]>(hits.map((part) => [part, part.rings]));
  const queue = [...hits];
  while (queue.length) {
    const part = queue.shift()!;
    for (const seam of seamsOf(part.tile)) {
      if (!reachesSeam(part.box, seam, seam.tileBelowSeam)) continue;
      const own = snapToSeam(joined.get(part)!, part.box, seam, seam.tileBelowSeam);
      const inside = seam.tileBelowSeam ? -seam.tolerance / 2 : seam.tolerance / 2;
      const ownStretch = crossings(own, seam.axis, seam.at + inside);
      const other = 1 - seam.axis;
      for (const candidate of byTile.get(seam.neighbour) ?? []) {
        const alongside = candidate.box[other] <= part.box[other + 2] && candidate.box[other + 2] >= part.box[other];
        if (joined.has(candidate) || !alongside || !reachesSeam(candidate.box, seam, !seam.tileBelowSeam)) continue;
        const theirs = snapToSeam(candidate.rings, candidate.box, seam, !seam.tileBelowSeam);
        if (!overlapping(ownStretch, crossings(theirs, seam.axis, seam.at - inside))) continue;
        joined.set(part, own);
        joined.set(candidate, theirs);
        queue.push(candidate);
      }
    }
  }
  if (joined.size === 1) return { type: "Polygon", coordinates: hits[0].rings };
  const whole = union(featureCollection([...joined.values()].map((rings) => polygon(rings))))?.geometry;
  if (whole?.type !== "MultiPolygon") return whole;
  const containing = whole.coordinates.find((coordinates) => booleanPointInPolygon(at, { type: "Polygon", coordinates }));
  return containing && { type: "Polygon", coordinates: containing };
}

const INSIDE_PRECISION_DEG = 1e-7;

export function nearestBuilding(tiles: TileBuildings[], at: Position, maxM: number, zoom: number): Polygon | undefined {
  const inside = buildingAt(tiles, at, zoom);
  if (inside || maxM <= 0) return inside;
  let nearest: { metres: number; rings: Position[][] } | undefined;
  for (const tile of tiles) {
    if (tile.z !== zoom) continue;
    const polygons = tile.geometry.type === "Polygon" ? [tile.geometry.coordinates] : tile.geometry.coordinates;
    for (const rings of polygons) {
      for (const ring of rings) {
        const metres = nearestPointOnLine(lineString(ring), point(at), { units: "meters" }).properties.dist;
        if (metres <= maxM && (!nearest || metres < nearest.metres)) nearest = { metres, rings };
      }
    }
  }
  return nearest && buildingAt(tiles, polylabel(nearest.rings as [number, number][][], INSIDE_PRECISION_DEG), zoom);
}

export function reachesUnreadTiles(building: Polygon, tiles: TileBuildings[], zoom: number): boolean {
  const read = new Set(tiles.filter((tile) => tile.z === zoom).map((tile) => tileKey(tile.x, tile.y)));
  const xs = building.coordinates[0].map((p) => Math.floor(tileX(p[0], zoom)));
  const ys = building.coordinates[0].map((p) => Math.floor(tileY(p[1], zoom)));
  for (let x = Math.min(...xs); x <= Math.max(...xs); x++) {
    for (let y = Math.min(...ys); y <= Math.max(...ys); y++) if (!read.has(tileKey(x, y))) return true;
  }
  return false;
}

export function wallAt(building: Polygon, at: Position): [Position, Position] {
  const ring = (rewind(building) as Polygon).coordinates[0];
  const index = nearestPointOnLine(lineString(ring), point(at)).properties.segmentIndex;
  return [ring[index], ring[index + 1]];
}

const bearingAlong = (from: Position, to: Position): number => (bearing(point(from), point(to)) + 360) % 360;

export function wallBearingAt(building: Polygon, at: Position): number {
  return bearingAlong(...wallAt(building, at));
}

export interface AlignFields {
  bearing_deg: number;
  origin?: Position;
}

export function alignFields(building: Polygon, at: Position, planHasShapes: boolean): AlignFields {
  const bearing_deg = wallBearingAt(building, at);
  return planHasShapes ? { bearing_deg } : { bearing_deg, origin: wallAt(building, at)[0] };
}

export function alignFieldsFromPoints(from: Position, to: Position, viewBearingDeg: number, planHasShapes: boolean): AlignFields {
  const turn = Math.abs(((mapBearing(bearingAlong(from, to)) - viewBearingDeg + 540) % 360) - 180);
  const [start, end] = turn <= 90 ? [from, to] : [to, from];
  const bearing_deg = bearingAlong(start, end);
  return planHasShapes ? { bearing_deg } : { bearing_deg, origin: start };
}
