// Picks where a drawn or moved point lands, so rooms drawn side by side share their walls exactly.
// Custom, like the smart guides of drawing programs. Limits: guide lines run along the site axes only,
// and with many corners nearly every point lies near one.

import type { Polygon } from "geojson";
import { type LatticeEdge, type Rings, edgesOf, type LatticePoint } from "./lattice";
import type { PlanFrame } from "./site-frame";
import { BUILDING } from "./areas";

export interface SnapCandidates {
  roomCorners: LatticePoint[];
  roomEdges: LatticeEdge[];
  outlineCorners: LatticePoint[];
  outlineEdges: LatticeEdge[];
  lineCorners: LatticePoint[];
  guideCorners: LatticePoint[];
  guideEdges: LatticeEdge[];
  reshapedRoomCornersByAxis?: readonly [readonly LatticePoint[], readonly LatticePoint[]];
}

export type SnapSource = { kind: "corner"; at: LatticePoint } | { kind: "edge"; edge: LatticeEdge } | { kind: "aligned"; edge: LatticeEdge };

export interface SnapOptions {
  radiusUnits: number;
  gridUnits: number;
  free: boolean;
}

type Guide = { value: number; reach: readonly [number, number]; source: SnapSource } | { value: number; through: LatticePoint };

interface Probe {
  value: number;
  along: readonly [number, number];
}

function distinctSources(sources: readonly (SnapSource | undefined)[]): SnapSource[] {
  const keys = sources.map((source) => JSON.stringify(source));
  return sources.filter((source, index): source is SnapSource => source !== undefined && keys.indexOf(keys[index]) === index);
}

const roundToWhole = (value: number) => Math.round(value) + 0;
const toGrid = (value: number, gridUnits: number) => roundToWhole(value / gridUnits) * gridUnits + 0;
const otherAxis = (axis: 0 | 1): 0 | 1 => (axis === 0 ? 1 : 0);
const spanAt = (value: number): [number, number] => [value, value];
const isAxisEdge = ([from, to]: LatticeEdge) => from[0] === to[0] || from[1] === to[1];
const gapBetween = (a: readonly [number, number], b: readonly [number, number]) => Math.max(0, a[0] - b[1], b[0] - a[1]);
const pointAt = (axis: 0 | 1, value: number, along: number): LatticePoint => (axis === 0 ? [value, along] : [along, value]);

function sourceOf(guide: Guide, axis: 0 | 1, along: readonly [number, number]): SnapSource {
  if ("source" in guide) return guide.source;
  const nearest = Math.min(Math.max(guide.through[otherAxis(axis)], along[0]), along[1]);
  return { kind: "aligned", edge: [guide.through, pointAt(axis, guide.value, nearest)] };
}

export function candidatesOf(frame: PlanFrame, rooms: Polygon[], outline: Polygon | undefined, guide?: Polygon): SnapCandidates {
  const of = (shapes: Polygon[]) => {
    const corners: LatticePoint[] = [];
    const edges: LatticeEdge[] = [];
    for (const points of shapes.flatMap((shape) => frame.ringsOf(shape))) {
      corners.push(...points);
      edges.push(...edgesOf(points));
    }
    return { corners, edges };
  };
  const room = of(rooms);
  const building = of(outline ? [outline] : []);
  const map = of(guide ? [guide] : []);
  return {
    roomCorners: room.corners,
    roomEdges: room.edges.filter(isAxisEdge),
    outlineCorners: building.corners,
    outlineEdges: building.edges,
    lineCorners: [],
    guideCorners: map.corners,
    guideEdges: map.edges.filter(isAxisEdge),
  };
}

export function snapCandidatesFor(
  frame: PlanFrame,
  floorAreaIds: readonly string[],
  footprints: ReadonlyMap<string, Polygon>,
  exclude?: string,
  guide?: Polygon,
): SnapCandidates {
  const rooms = floorAreaIds.filter((areaId) => areaId !== exclude).flatMap((areaId) => footprints.get(areaId) ?? []);
  return candidatesOf(frame, rooms, exclude === BUILDING ? undefined : footprints.get(BUILDING), guide);
}

export function withAxisLinesThrough(candidates: SnapCandidates, corners: readonly LatticePoint[]): SnapCandidates {
  return { ...candidates, lineCorners: [...candidates.lineCorners, ...corners] };
}

export const drawnCandidates = (candidates: SnapCandidates): SnapCandidates =>
  withAxisLinesThrough(candidates, [...candidates.roomCorners, ...candidates.outlineCorners]);

export function withOpenRing(candidates: SnapCandidates, corners: readonly LatticePoint[]): SnapCandidates {
  const sides = corners.slice(1).map((corner, index): LatticeEdge => [corners[index], corner]);
  return withAxisLinesThrough(
    { ...candidates, outlineCorners: [...candidates.outlineCorners, ...corners], outlineEdges: [...candidates.outlineEdges, ...sides] },
    corners,
  );
}

function guidesOf(axis: 0 | 1, edges: readonly LatticeEdge[], points: readonly LatticePoint[]): Guide[] {
  const along = otherAxis(axis);
  const walls = edges
    .filter((edge) => edge[0][axis] === edge[1][axis])
    .map((edge): Guide => {
      const reach = [Math.min(edge[0][along], edge[1][along]), Math.max(edge[0][along], edge[1][along])] as const;
      return { value: edge[0][axis], reach, source: { kind: "edge", edge } };
    });
  return [...walls, ...points.map((at): Guide => ({ value: at[axis], reach: spanAt(at[along]), source: { kind: "corner", at } }))];
}

const wallTiersAcross = (axis: 0 | 1, candidates: SnapCandidates): Guide[][] => [
  guidesOf(axis, candidates.roomEdges, candidates.roomCorners),
  guidesOf(axis, candidates.outlineEdges, candidates.outlineCorners),
];

const guidesAcross = (axis: 0 | 1, candidates: SnapCandidates): Guide[][] => [
  (candidates.reshapedRoomCornersByAxis?.[axis] ?? []).map((through): Guide => ({ value: through[axis], through })),
  ...wallTiersAcross(axis, candidates),
  candidates.lineCorners.map((through): Guide => ({ value: through[axis], through })),
  guidesOf(axis, candidates.guideEdges, candidates.guideCorners),
];

function nearestGuide(
  tiers: Guide[][],
  axis: 0 | 1,
  probes: readonly Probe[],
  radiusUnits: number,
  acrossLimit = radiusUnits,
): { guide: Guide; probe: number } | undefined {
  for (const guides of tiers) {
    let best: { guide: Guide; probe: number; across: number; along: number } | undefined;
    probes.forEach(({ value, along: span }, probe) => {
      for (const guide of guides) {
        const across = Math.abs(value - guide.value);
        const along = gapBetween("reach" in guide ? guide.reach : spanAt(guide.through[otherAxis(axis)]), span);
        if (across > acrossLimit || ("reach" in guide && along > radiusUnits)) continue;
        if (!best || across < best.across || (across === best.across && along < best.along)) best = { guide, probe, across, along };
      }
    });
    if (best) return best;
  }
  return undefined;
}

function gapGuide(candidates: SnapCandidates, axis: 0 | 1, rounded: readonly Probe[], options: SnapOptions) {
  const walls = wallTiersAcross(axis, candidates);
  if (nearestGuide(walls, axis, rounded, options.radiusUnits, 0)) return undefined;
  return nearestGuide(walls, axis, rounded, options.radiusUnits, options.gridUnits - 1);
}

export function snapPoint(
  pointer: readonly [number, number],
  candidates: SnapCandidates,
  options: SnapOptions,
): { point: LatticePoint; sources: SnapSource[] } {
  const x = landOn(pointer[0], 0, candidates, options, spanAt(pointer[1]));
  const y = landOn(pointer[1], 1, candidates, options, spanAt(pointer[0]));
  const sources = [x.guide && sourceOf(x.guide, 0, spanAt(y.value)), y.guide && sourceOf(y.guide, 1, spanAt(x.value))];
  return { point: [x.value, y.value], sources: distinctSources(sources) };
}

export function snapMove(
  rings: Rings,
  delta: readonly [number, number],
  candidates: SnapCandidates,
  options: SnapOptions,
): { delta: LatticePoint; sources: SnapSource[] } {
  if (options.free) return { delta: [roundToWhole(delta[0]), roundToWhole(delta[1])], sources: [] };
  const corners = rings.flat();
  const moved: [number, number] = [0, 0];
  const hits = ([0, 1] as const).map((axis) => {
    const along = otherAxis(axis);
    const probes = corners.map((corner) => ({ value: corner[axis] + delta[axis], along: spanAt(corner[along] + delta[along]) }));
    const stepped = toGrid(delta[axis], options.gridUnits);
    const hit =
      nearestGuide(guidesAcross(axis, candidates), axis, probes, options.radiusUnits) ??
      gapGuide(candidates, axis, probes.map((probe, index) => ({ ...probe, value: corners[index][axis] + stepped })), options);
    moved[axis] = hit ? hit.guide.value - corners[hit.probe][axis] + 0 : stepped;
    return hit;
  });
  const sources = hits.map((hit, axis) => {
    const along = otherAxis(axis as 0 | 1);
    return hit && sourceOf(hit.guide, axis as 0 | 1, spanAt(corners[hit.probe][along] + moved[along]));
  });
  return { delta: moved, sources: distinctSources(sources) };
}

function landOn(
  value: number,
  axis: 0 | 1,
  candidates: SnapCandidates,
  options: SnapOptions,
  along: readonly [number, number],
): { value: number; guide?: Guide } {
  if (options.free) return { value: roundToWhole(value) };
  const rounded = toGrid(value, options.gridUnits);
  const hit =
    nearestGuide(guidesAcross(axis, candidates), axis, [{ value, along }], options.radiusUnits) ??
    gapGuide(candidates, axis, [{ value: rounded, along }], options);
  return hit ? { value: hit.guide.value, guide: hit.guide } : { value: rounded };
}

export function snapLine(
  value: number,
  axis: 0 | 1,
  candidates: SnapCandidates,
  options: SnapOptions,
  along: readonly [number, number],
): { value: number; sources: SnapSource[] } {
  const landed = landOn(value, axis, candidates, options, along);
  return { value: landed.value, sources: landed.guide ? [sourceOf(landed.guide, axis, along)] : [] };
}
