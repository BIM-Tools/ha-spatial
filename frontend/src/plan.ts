// Plan geometry on the site lattice: rings of corners, side lengths, the changes they make, and the outline a map building offers.
// Custom: the map outline clean-up and the ring rules; booleans are turf's.

import difference from "@turf/difference";
import { polygon } from "@turf/helpers";
import type { Polygon, Position } from "geojson";
import type { Change } from "./history";
import { type LatticeEdge, areaOf, boundsOf, doubleArea, isSimpleRing, lengthOf, withoutSpareCorners, type LatticePoint } from "./lattice";
import type { PlanFrame } from "./site-frame";
import { type HassUnits, type Refusal, formatArea, formatLength } from "./units";

type Ring = LatticePoint[];

const outerCorners = (frame: PlanFrame, shape: Polygon): Ring => frame.ringsOf(shape)[0];

export function edgeLengths(frame: PlanFrame, shape: Polygon): number[] {
  const corners = outerCorners(frame, shape);
  return corners.map((corner, index) => lengthOf([corner, corners[(index + 1) % corners.length]]) * frame.unitM);
}

const OUTER_FACE_TO_WALL_AXIS_M = 0.15;
const MAP_NOISE_TANGENT = Math.tan((3 * Math.PI) / 180);
const EQUATOR_M = 40075016.686;
const JOG_MAX_M = 0.5;
const JOG_PARALLEL_SINE = 0.35;

// Vector map tiles carry buildings up to zoom 14, 4096 units across.
const mapTileUnitM = (latitude: number): number => (EQUATOR_M * Math.cos((latitude * Math.PI) / 180)) / 2 ** 14 / 4096;

type FloatRing = [number, number][];

const nearAxisOf = (from: LatticePoint, to: LatticePoint, tileUnits: number): 0 | 1 | undefined => {
  const [dx, dy] = [Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1])];
  if (dy <= dx && (dy <= dx * MAP_NOISE_TANGENT || dy <= tileUnits)) return 0;
  if (dx <= dy && (dx <= dy * MAP_NOISE_TANGENT || dx <= tileUnits)) return 1;
  return undefined;
};

function withoutShortEdges(corners: FloatRing, shortest: number): FloatRing {
  let ring = corners;
  for (;;) {
    const short = ring.findIndex((corner, index) => lengthOf([corner, ring[(index + 1) % ring.length]]) < shortest);
    if (short < 0 || ring.length < 3) return ring;
    ring = ring.filter((_, index) => index !== (short + 1) % ring.length);
  }
}

function withoutJogs(corners: FloatRing, longest: number): FloatRing {
  const skipped = new Set<string>();
  for (;;) {
    const count = corners.length;
    if (count < 6) return corners;
    const at = (index: number) => corners[(index + count) % count];
    const found = corners.findIndex((from, i) => {
      const [to, before, next] = [at(i + 1), at(i - 1), at(i + 2)];
      const [jog, p, n] = [lengthOf([from, to]), lengthOf([before, from]), lengthOf([to, next])];
      if (!jog || !p || !n || jog >= longest || skipped.has(`${from}|${to}`)) return false;
      const cross = (a: number[], b: number[]) => Math.abs(a[0] * b[1] - a[1] * b[0]);
      const [jv, pv, nv] = [[to[0] - from[0], to[1] - from[1]], [from[0] - before[0], from[1] - before[1]], [next[0] - to[0], next[1] - to[1]]];
      return pv[0] * nv[0] + pv[1] * nv[1] > 0 && cross(pv, nv) < JOG_PARALLEL_SINE * p * n && cross(jv, pv) > JOG_PARALLEL_SINE * jog * p;
    });
    if (found < 0) return corners;
    const [from, to] = [at(found), at(found + 1)];
    const pLonger = lengthOf([at(found - 1), from]) >= lengthOf([to, at(found + 2)]);
    const [dropped, moved, by] = pLonger
      ? [[found, found + 1], found + 2, [from[0] - to[0], from[1] - to[1]]]
      : [[found, found + 1], found - 1, [to[0] - from[0], to[1] - from[1]]];
    const merged = corners.map((c, i): [number, number] => (i === (moved + count) % count ? [c[0] + by[0], c[1] + by[1]] : c));
    const result = merged.filter((_, i) => !dropped.map((d) => d % count).includes(i));
    const movedAt = result.findIndex((c) => c[0] === corners[(moved + count) % count][0] + by[0] && c[1] === corners[(moved + count) % count][1] + by[1]);
    const rest = result[(movedAt + (pLonger ? 1 : -1) + result.length) % result.length];
    const shortened = lengthOf([result[movedAt], rest]) < longest;
    if (result.length < 4 || shortened || !isSimpleRing(result)) skipped.add(`${from}|${to}`);
    else corners = result;
  }
}

function straighten(corners: FloatRing, tileUnits: number): FloatRing {
  const count = corners.length;
  const axes = corners.map((corner, index) => nearAxisOf(corner, corners[(index + 1) % count], tileUnits));
  const result = corners.map(([x, y]): [number, number] => [x, y]);
  const start = axes.findIndex((axis, index) => axis !== axes[(index + count - 1) % count]);
  if (start < 0) return result;
  for (let offset = 0; offset < count; ) {
    const first = (start + offset) % count;
    const axis = axes[first];
    let length = 1;
    while (offset + length < count && axes[(first + length) % count] === axis) length++;
    offset += length;
    if (axis === undefined) continue;
    const across = axis === 0 ? 1 : 0;
    let [weighted, total] = [0, 0];
    for (let step = 0; step < length; step++) {
      const [from, to] = [corners[(first + step) % count], corners[(first + step + 1) % count]];
      const edge = lengthOf([from, to]);
      weighted += (edge * (from[across] + to[across])) / 2;
      total += edge;
    }
    for (let step = 0; step <= length; step++) result[(first + step) % count][across] = weighted / total;
  }
  return result;
}

const closedRing = (corners: FloatRing): Position[] => [...corners, corners[0]];

function insetShell(corners: FloatRing, distance: number): FloatRing | undefined {
  const band = (from: [number, number], to: [number, number]) => {
    const length = lengthOf([from, to]);
    const [nx, ny] = [((from[1] - to[1]) / length) * distance, ((to[0] - from[0]) / length) * distance];
    return polygon([closedRing([[from[0] + nx, from[1] + ny], [to[0] + nx, to[1] + ny], [to[0] - nx, to[1] - ny], [from[0] - nx, from[1] - ny]])]);
  };
  const square = ([x, y]: [number, number]) =>
    polygon([closedRing([[x - distance, y - distance], [x + distance, y - distance], [x + distance, y + distance], [x - distance, y + distance]])]);
  const cuts = corners.flatMap((corner, index) => [band(corner, corners[(index + 1) % corners.length]), square(corner)]);
  const left = difference({ type: "FeatureCollection", features: [polygon([closedRing(corners)]), ...cuts] })?.geometry;
  if (!left) return undefined;
  const shells = (left.type === "Polygon" ? [left.coordinates] : left.coordinates).map((rings) =>
    rings[0].slice(0, -1).map(([x, y]): [number, number] => [x, y]),
  );
  return shells.reduce((largest, shell) => (Math.abs(doubleArea(shell)) > Math.abs(doubleArea(largest)) ? shell : largest));
}

export function mapOutline(frame: PlanFrame, building: Polygon): Polygon | undefined {
  const corners: FloatRing = building.coordinates[0].slice(0, -1).map((corner) => frame.toLatticeUnits(corner));
  const kept = withoutJogs(withoutShortEdges(corners, frame.unitsPerStep), JOG_MAX_M / frame.unitM);
  if (kept.length < 3) return undefined;
  const tileUnits = mapTileUnitM(building.coordinates[0][0][1]) / frame.unitM;
  const inset = insetShell(straighten(kept, tileUnits), OUTER_FACE_TO_WALL_AXIS_M / frame.unitM);
  if (!inset) return undefined;
  const outline = withoutSpareCorners(inset.map(([x, y]) => [Math.round(x) + 0, Math.round(y) + 0]));
  if (outline.length < 3) return undefined;
  const edgesLongEnough = outline.every((from, index) => lengthOf([from, outline[(index + 1) % outline.length]]) >= frame.unitsPerStep);
  if (!edgesLongEnough || !isSimpleRing(outline)) return undefined;
  return frame.polygonOf([outline]);
}

export function sideLabels(
  frame: PlanFrame,
  shape: Polygon,
  units: HassUnits,
): { at: Position; edgeIndex: number; text: string }[] {
  const corners = outerCorners(frame, shape);
  return edgeLengths(frame, shape).map((length, edgeIndex) => {
    const [x, y] = corners[edgeIndex];
    const [nextX, nextY] = corners[(edgeIndex + 1) % corners.length];
    return { at: frame.fromLattice([(x + nextX) / 2, (y + nextY) / 2]), edgeIndex, text: formatLength(length, units) };
  });
}

export type AxisSide = "bottom" | "right" | "top" | "left";

export function axisSides(corners: readonly LatticePoint[]): AxisSide[] {
  const left = Math.min(...corners.map(([x]) => x));
  const bottom = Math.min(...corners.map(([, y]) => y));
  return corners.map(([x, y], index) => {
    const [, nextY] = corners[(index + 1) % corners.length];
    if (y === nextY) return y === bottom ? "bottom" : "top";
    return x === left ? "left" : "right";
  });
}

const sharesWall = ([from, to]: LatticeEdge, walls: readonly LatticeEdge[]): boolean => {
  const across = from[0] === to[0] ? 0 : 1;
  const along = across === 0 ? 1 : 0;
  const [start, end] = [Math.min(from[along], to[along]), Math.max(from[along], to[along])];
  return walls.some(
    ([a, b]) =>
      a[across] === from[across] &&
      b[across] === from[across] &&
      Math.min(end, Math.max(a[along], b[along])) - Math.max(start, Math.min(a[along], b[along])) > 0,
  );
};

export function sideHandles(corners: readonly LatticePoint[], roomEdges: readonly LatticeEdge[]): boolean[] {
  const sides = axisSides(corners);
  const shared = corners.map((from, index) => sharesWall([from, corners[(index + 1) % corners.length]], roomEdges));
  const isShared = (side: AxisSide) => shared[sides.indexOf(side)];
  const lengthOn = (usual: AxisSide, opposite: AxisSide) => (isShared(usual) && !isShared(opposite) ? opposite : usual);
  const carriers = [lengthOn("bottom", "top"), lengthOn("left", "right")];
  return sides.map((side) => carriers.includes(side));
}

export function areaLabel(frame: PlanFrame, shape: Polygon, units: HassUnits): string {
  const squareUnits = areaOf([frame.ringsOf(shape)]);
  return formatArea(squareUnits * frame.unitM * frame.unitM, units);
}

const latticeBounds = (frame: PlanFrame, shape: Polygon) => boundsOf(outerCorners(frame, shape));

export function centreOf(frame: PlanFrame, shape: Polygon): Position {
  const { left, bottom, right, top } = latticeBounds(frame, shape);
  return frame.fromLattice([(left + right) / 2, (bottom + top) / 2]);
}

export function overallSize(frame: PlanFrame, shape: Polygon): [number, number] {
  const { left, bottom, right, top } = latticeBounds(frame, shape);
  return [(right - left) * frame.unitM, (top - bottom) * frame.unitM];
}

export function isAxisRectangle(frame: PlanFrame, shape: Polygon): boolean {
  const corners = outerCorners(frame, shape);
  return (
    shape.coordinates.length === 1 &&
    corners.length === 4 &&
    corners.every(([x, y], index) => {
      const [nextX, nextY] = corners[(index + 1) % 4];
      return x === nextX || y === nextY;
    })
  );
}

export type ChangeOrRefusal = { change: Change } | { refusal: Refusal };

const footprintChange = (areaId: string, before: Polygon | null, after: Polygon | null): Change => ({
  before: { [areaId]: before },
  after: { [areaId]: after },
});

export function addCorner(corners: readonly LatticePoint[], point: LatticePoint): LatticePoint[] {
  const last = corners[corners.length - 1];
  return last && last[0] === point[0] && last[1] === point[1] ? [...corners] : [...corners, point];
}

export function closesRing(corners: readonly LatticePoint[], pointer: readonly [number, number], radius: number): boolean {
  const [first] = corners;
  return first !== undefined && Math.hypot(pointer[0] - first[0], pointer[1] - first[1]) <= radius;
}

export function ringChange(frame: PlanFrame, areaId: string, corners: readonly LatticePoint[]): ChangeOrRefusal {
  if (corners.length < 3) return { refusal: "too_few_corners" };
  const ring = [...corners];
  const refusal = ringRefusal(frame, ring);
  if (refusal) return { refusal };
  if (doubleArea(ring) < 0) ring.reverse();
  return { change: footprintChange(areaId, null, frame.polygonOf([ring])) };
}

function ringRefusal(frame: PlanFrame, ring: Ring): Refusal | undefined {
  if (ring.some((corner, index) => lengthOf([corner, ring[(index + 1) % ring.length]]) < frame.unitsPerStep)) return "too_small";
  return isSimpleRing(ring) ? undefined : "crossing";
}

export function reshapeChange(frame: PlanFrame, areaId: string, before: Polygon, after: Polygon): ChangeOrRefusal {
  const refusal = ringRefusal(frame, outerCorners(frame, after));
  return refusal ? { refusal } : { change: footprintChange(areaId, before, after) };
}
