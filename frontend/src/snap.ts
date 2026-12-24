// Picks where a drawn or moved point lands, so rooms drawn side by side share their walls exactly and stop at the outline and each other.

import type { Polygon } from "geojson";
import type { LatticePoint, PlanFrame } from "./site-frame";
import { distinctSources } from "./snap-highlight";
import { type Rings, stopMoveAtWalls } from "./wall-stop";

/** An edge in lattice units. */
export type LatticeEdge = readonly [LatticePoint, LatticePoint];

/**
 * Room and guide edges run along a site axis; outline edges are all of them. `roomRings` are the rooms
 * that stop a move, each whole; snapping does not read them. The guide, the map's building while no
 * outline is stored, only snaps and never stops a move, as the map is only about 0.4 m accurate.
 * `lineCorners` are the corners whose site axis lines snap however far along (`withAxisLinesThrough`).
 */
export interface SnapCandidates {
  roomCorners: LatticePoint[];
  roomEdges: LatticeEdge[];
  outlineCorners: LatticePoint[];
  outlineEdges: LatticeEdge[];
  lineCorners: LatticePoint[];
  guideCorners: LatticePoint[];
  guideEdges: LatticeEdge[];
  roomRings: Rings[];
}

/**
 * What a snap lights up: a corner as a dot, a wall as a line, and a site axis line through a corner
 * as the line from that corner (`edge[0]`) to the snapped point. The grid and the lattice light up nothing.
 */
export type SnapSource = { kind: "corner"; at: LatticePoint } | { kind: "edge"; edge: LatticeEdge } | { kind: "aligned"; edge: LatticeEdge };

/** `radius` in lattice units; `free` places on the lattice without snapping. */
export interface SnapOptions {
  radius: number;
  gridUnits: number;
  free: boolean;
}

/**
 * A wall or a corner across an axis that a coordinate can land on, within the radius of `reach` along
 * the other axis; or the axis line `through` a corner, which reaches everywhere along it.
 */
type Guide = { value: number; reach: readonly [number, number]; source: SnapSource } | { value: number; through: LatticePoint };

/** A coordinate looking for a guide, and the span it covers along the other axis. */
interface Probe {
  value: number;
  along: readonly [number, number];
}

// Adding 0 turns -0 into 0, so equal points compare equal.
const whole = (value: number) => Math.round(value) + 0;
const toGrid = (value: number, gridUnits: number) => whole(value / gridUnits) * gridUnits + 0;
const otherAxis = (axis: 0 | 1): 0 | 1 => (axis === 0 ? 1 : 0);
const spanAt = (value: number): [number, number] => [value, value];
const isAxisEdge = ([from, to]: LatticeEdge) => from[0] === to[0] || from[1] === to[1];
// How far apart two spans lie, 0 when they overlap.
const gapBetween = (a: readonly [number, number], b: readonly [number, number]) => Math.max(0, a[0] - b[1], b[0] - a[1]);
// The point at `value` across `axis` and `along` on the other axis.
const pointAt = (axis: 0 | 1, value: number, along: number): LatticePoint => (axis === 0 ? [value, along] : [along, value]);

/**
 * What a guide across `axis` lights up when a line spanning `along` on the other axis lands on it: a
 * wall or a corner itself, an axis line from its corner to the nearest point of that line.
 */
function sourceOf(guide: Guide, axis: 0 | 1, along: readonly [number, number]): SnapSource {
  if ("source" in guide) return guide.source;
  const nearest = Math.min(Math.max(guide.through[otherAxis(axis)], along[0]), along[1]);
  return { kind: "aligned", edge: [guide.through, pointAt(axis, guide.value, nearest)] };
}

/**
 * Every corner of every ring, outer and inner; of rooms only the edges that run along a site axis,
 * of the outline every edge, since every outline edge stops a moved or resized room; and each room's
 * rings, since a room stops one too. Of the `guide` every corner and the edges along a site axis.
 */
export function candidatesOf(frame: PlanFrame, rooms: Polygon[], outline: Polygon | undefined, guide?: Polygon): SnapCandidates {
  const ringsOf = (shape: Polygon): Rings => shape.coordinates.map((ring) => ring.slice(0, -1).map((corner) => frame.toLattice(corner)));
  const of = (shapes: Polygon[]) => {
    const corners: LatticePoint[] = [];
    const edges: LatticeEdge[] = [];
    for (const points of shapes.flatMap(ringsOf)) {
      corners.push(...points);
      points.forEach((point, index) => edges.push([point, points[(index + 1) % points.length]]));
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
    roomRings: rooms.map(ringsOf),
  };
}

/**
 * The candidates of a gesture: the footprints of the floor's areas and the outline, stored under
 * `outlineId`, without the shape `exclude` names, so a moved or resized shape does not snap to itself.
 * The outline snaps to rooms but no room stops it, since it is the limit and not a room. `guide` is
 * the map's building, which snaps after the outline and stops nothing.
 */
export function snapCandidatesFor(
  frame: PlanFrame,
  floorAreaIds: readonly string[],
  footprints: ReadonlyMap<string, Polygon>,
  outlineId: string,
  exclude?: string,
  guide?: Polygon,
): SnapCandidates {
  const rooms = floorAreaIds.filter((areaId) => areaId !== exclude).flatMap((areaId) => footprints.get(areaId) ?? []);
  if (exclude === outlineId) return { ...candidatesOf(frame, rooms, undefined, guide), roomRings: [] };
  return candidatesOf(frame, rooms, footprints.get(outlineId), guide);
}

/**
 * Custom, like the smart guides of drawing programs. The candidates with the site axis lines through
 * each of `corners`, so a point lines up with a corner however far along the line it lies, and walls
 * drawn by corners far apart come out straight. The lines snap after the walls and corners of the
 * rooms and the outline, which lie where the shape touches them, and before the map's building, which
 * is less accurate than a corner on the plan; they never stop a move. Known limits: lines run along the
 * site axes only, not along a slanted wall; with many corners nearly every point lies near one of them.
 */
export function withAxisLinesThrough(candidates: SnapCandidates, corners: readonly LatticePoint[]): SnapCandidates {
  return { ...candidates, lineCorners: [...candidates.lineCorners, ...corners] };
}

/**
 * The candidates while the outline is drawn by its corners: the corners placed so far and the sides
 * between them snap in the outline's tier, as the outline is not stored yet, and the axis lines
 * through each corner (`withAxisLinesThrough`), so the walls come out straight and the ring closes square.
 */
export function withOpenRing(candidates: SnapCandidates, corners: readonly LatticePoint[]): SnapCandidates {
  const sides = corners.slice(1).map((corner, index): LatticeEdge => [corners[index], corner]);
  return withAxisLinesThrough(
    { ...candidates, outlineCorners: [...candidates.outlineCorners, ...corners], outlineEdges: [...candidates.outlineEdges, ...sides] },
    corners,
  );
}

/**
 * The guides across `axis` in tiers, rooms, then the outline, then the axis lines through corners, then
 * the map's building: each wall that runs across `axis` and each corner. Walls list first, so on a tie
 * with their own end corner the wall lights up.
 */
function guidesAcross(axis: 0 | 1, candidates: SnapCandidates): Guide[][] {
  const along = otherAxis(axis);
  const walls = (edges: readonly LatticeEdge[]) =>
    edges
      .filter((edge) => edge[0][axis] === edge[1][axis])
      .map((edge): Guide => {
        const reach = [Math.min(edge[0][along], edge[1][along]), Math.max(edge[0][along], edge[1][along])] as const;
        return { value: edge[0][axis], reach, source: { kind: "edge", edge } };
      });
  const corners = (points: readonly LatticePoint[]) =>
    points.map((at): Guide => ({ value: at[axis], reach: spanAt(at[along]), source: { kind: "corner", at } }));
  return [
    [...walls(candidates.roomEdges), ...corners(candidates.roomCorners)],
    [...walls(candidates.outlineEdges), ...corners(candidates.outlineCorners)],
    candidates.lineCorners.map((through): Guide => ({ value: through[axis], through })),
    [...walls(candidates.guideEdges), ...corners(candidates.guideCorners)],
  ];
}

/**
 * Custom. In the first tier that has one, the guide nearest any of `probes` across, within `radius`
 * across and along, then nearest along, so the corner nearest the pointer lights up; a tie keeps the
 * earlier guide and probe. An axis line counts however far along, and ranks by its corner's distance
 * along, so the nearest corner on it lights up. `probe` is the index of the probe it snaps.
 * `acrossLimit` replaces `radius` across.
 */
function nearestGuide(
  tiers: Guide[][],
  axis: 0 | 1,
  probes: readonly Probe[],
  radius: number,
  acrossLimit = radius,
): { guide: Guide; probe: number } | undefined {
  for (const guides of tiers) {
    let best: { guide: Guide; probe: number; across: number; along: number } | undefined;
    probes.forEach(({ value, along: span }, probe) => {
      for (const guide of guides) {
        const across = Math.abs(value - guide.value);
        const along = gapBetween("reach" in guide ? guide.reach : spanAt(guide.through[otherAxis(axis)]), span);
        if (across > acrossLimit || ("reach" in guide && along > radius)) continue;
        if (!best || across < best.across || (across === best.across && along < best.along)) best = { guide, probe, across, along };
      }
    });
    if (best) return best;
  }
  return undefined;
}

/**
 * Custom. The wall or corner of a room or the outline that lies less than one grid step from a probe
 * already rounded to the grid, so rounding leaves no sliver; none when a probe already lies on one.
 * Guides are whole lattice units, so "less than a step" is at most a step minus one.
 */
function gapGuide(candidates: SnapCandidates, axis: 0 | 1, rounded: readonly Probe[], options: SnapOptions) {
  const walls = guidesAcross(axis, candidates).slice(0, 2);
  const hit = nearestGuide(walls, axis, rounded, options.radius, options.gridUnits - 1);
  return hit && hit.guide.value !== rounded[hit.probe].value ? hit : undefined;
}

/**
 * Custom, per axis like the smart guides of drawing programs. Where a pointer lands: each coordinate
 * on its own, as `snapLine` puts it, so x may rest on one wall and y on another. `sources` is what
 * lights up: the guide of each axis, once. Near a corner both its walls light up, inside or outside
 * it, since a wall wins a tie with its own end corner; a corner lights up as a dot only for an axis
 * that no wall through it reaches, as at the end of a diagonal wall. Nothing lights up on the grid.
 * Known limit: `radius` is in lattice units, so the caller converts its pixel radius at the pointer.
 */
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

/**
 * Custom. The delta for a room, given by its rings, moved by `delta`: per axis, the guide nearest
 * any moved corner (tier, then distance, as in `snapLine`) sets the delta; an axis without one moves
 * by whole grid steps, so the room keeps its offset to the grid, unless that leaves a corner under one
 * step from a wall (`gapGuide`). A room pushed into a corner thus
 * rests against both walls. Then the move stops at the outline and the neighbours (`stopMoveAtWalls`),
 * with Alt too.
 * `sources` is what lights up, as in `snapPoint`.
 */
export function snapMove(
  rings: readonly (readonly LatticePoint[])[],
  delta: readonly [number, number],
  candidates: SnapCandidates,
  options: SnapOptions,
): { delta: LatticePoint; sources: SnapSource[] } {
  const aligned = alignMove(rings, delta, candidates, options);
  return stopMoveAtWalls(rings, aligned.delta, candidates) ?? aligned;
}

function alignMove(
  rings: readonly (readonly LatticePoint[])[],
  delta: readonly [number, number],
  candidates: SnapCandidates,
  options: SnapOptions,
): { delta: LatticePoint; sources: SnapSource[] } {
  if (options.free) return { delta: [whole(delta[0]), whole(delta[1])], sources: [] };
  const corners = rings.flat();
  const moved: [number, number] = [0, 0];
  const hits = ([0, 1] as const).map((axis) => {
    const along = otherAxis(axis);
    const probes = corners.map((corner) => ({ value: corner[axis] + delta[axis], along: spanAt(corner[along] + delta[along]) }));
    const stepped = toGrid(delta[axis], options.gridUnits);
    const hit =
      nearestGuide(guidesAcross(axis, candidates), axis, probes, options.radius) ??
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

// Where a line across `axis` lands, as `snapLine` says, and the guide it lands on.
function landOn(
  value: number,
  axis: 0 | 1,
  candidates: SnapCandidates,
  options: SnapOptions,
  along: readonly [number, number],
): { value: number; guide?: Guide } {
  if (options.free) return { value: whole(value) };
  const rounded = toGrid(value, options.gridUnits);
  const hit =
    nearestGuide(guidesAcross(axis, candidates), axis, [{ value, along }], options.radius) ??
    gapGuide(candidates, axis, [{ value: rounded, along }], options);
  return hit ? { value: hit.guide.value, guide: hit.guide } : { value: rounded };
}

/**
 * Custom. Where a line across `axis` at `value`, spanning `along` on the other axis, lands: on the
 * nearest guide within `radius` (`guidesAcross`), a room's before the outline's before an axis line's
 * (`withAxisLinesThrough`) before the map building's; a wall or corner counts only where it comes within
 * `radius` of `along`, an axis line however far along. Else on a grid line, or on a wall or corner less
 * than a step from that line (`gapGuide`); with `free` on the lattice.
 * Walls at other angles never count, their corners do.
 */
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
