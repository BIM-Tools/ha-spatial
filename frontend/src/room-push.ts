// Decides what one drag does to every room of a floor, so the dragged room wins and every outcome can be stored.

import booleanPointInPolygon from "@turf/boolean-point-in-polygon";
import difference from "@turf/difference";
import { polygon } from "@turf/helpers";
import union from "@turf/union";
import type { Polygon } from "geojson";
import { type LatticeEdge, type Rings, boundsOf, doubleArea, edgesOf, onSegment, overlapAlong, properlyCross } from "./lattice";
import { isSimpleRing, withoutSpareCorners } from "./plan";
import type { LatticePoint } from "./site-frame";

/** One straight, unbroken stretch of wall of an outer or inner ring, with the room on its left. */
export interface Side {
  from: LatticePoint;
  to: LatticePoint;
}

export interface FloorPlan {
  rooms: ReadonlyMap<string, Rings>; // the shapes at drag start
  outline: Rings | undefined;
  unitsPerStep: number;
  minWidthUnits: number; // at or under this a leftover has no floor inside its walls
}

/** With `exact`, as with Alt or a typed size, no neighbour follows and no leftover joins the dragged room. */
export type Gesture =
  | { kind: "box"; areaId: string; start: LatticePoint; end: LatticePoint; exact: boolean } // joins a shape the area has
  | { kind: "move"; areaId: string; delta: LatticePoint; exact: boolean }
  | { kind: "stretch"; areaId: string; sides: readonly { side: Side; to: number }[]; exact: boolean };

export interface Outcome {
  shapes: ReadonlyMap<string, Rings | null>; // changed rooms only, null when covered
  lost: ReadonlyMap<string, readonly Rings[]>; // per neighbour, for the hatch and the chip
  gained: ReadonlyMap<string, readonly Rings[]>; // per neighbour that followed
  covered: readonly string[];
  split: readonly string[];
  gaps: readonly { side: Side; to: number }[]; // of an exact inward stretch: what each neighbour shared, and where it went
}

/** Why a gesture gives no outcome; on `unstorable` the last outcome still holds. */
export type NoChange = "unchanged" | "too_small" | "apart" | "unstorable";

// Booleans leave coordinates a hair off the lattice points they mean.
const NOISE = 1e-6;
// A cut that keeps making a new short edge must not hang a drag.
const TRIM_LIMIT = 20;

const rectangle = (a: LatticePoint, b: LatticePoint): Rings => {
  const [left, right, bottom, top] = [Math.min(a[0], b[0]), Math.max(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  return [
    [
      [left, bottom],
      [right, bottom],
      [right, top],
      [left, top],
    ],
  ];
};

// With the room on the left, holes count negative.
const areaOf = (parts: readonly Rings[]) => parts.reduce((sum, rings) => sum + rings.reduce((area, ring) => area + doubleArea(ring) / 2, 0), 0);

const oriented = (rings: Rings): Rings => rings.map((ring, index) => (doubleArea(ring) > 0 === (index === 0) ? ring : [...ring].reverse()));

const snapped = (value: number) => (Math.abs(value - Math.round(value)) < NOISE ? Math.round(value) + 0 : value);

const toFeature = (rings: Rings) => polygon(rings.map((ring) => [...ring, ring[0]].map(([x, y]) => [x, y])));

// Custom. A cut can leave an extra point on a slanted wall, a hair off it: part way along it, or at the tip of a sliver of no width.
const withoutNoise = (ring: LatticePoint[]) =>
  ring.filter(([x, y], at) => {
    if (Number.isInteger(x) && Number.isInteger(y)) return true;
    const [[px, py], [nx, ny]] = [ring[(at + ring.length - 1) % ring.length], ring[(at + 1) % ring.length]];
    const cross = (x - px) * (ny - y) - (y - py) * (nx - x);
    return Math.abs(cross) > NOISE * Math.hypot(nx - px, ny - py);
  });

const fromGeometry = (geometry: Polygon | { type: "MultiPolygon"; coordinates: Polygon["coordinates"][] } | undefined): Rings[] => {
  if (!geometry) return [];
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return polygons
    .map((coordinates) =>
      oriented(coordinates.map((ring) => withoutSpareCorners(withoutNoise(ring.slice(0, -1).map(([x, y]) => [snapped(x), snapped(y)] as const))))),
    )
    .filter((rings) => areaOf([rings]) > NOISE);
};

// What is left of each shape once the cuts are taken out.
const subtract = (from: readonly Rings[], cuts: readonly Rings[]): Rings[] =>
  cuts.length
    ? from.flatMap((rings) => fromGeometry(difference({ type: "FeatureCollection", features: [rings, ...cuts].map(toFeature) })?.geometry))
    : [...from];

const merge = (shapes: readonly Rings[]): Rings[] =>
  shapes.length > 1 ? fromGeometry(union({ type: "FeatureCollection", features: shapes.map(toFeature) })?.geometry) : [...shapes];

// Custom. The largest part; of equal ones the lowest left, then lowest bottom, so a drag never flickers.
const bySize = (a: Rings, b: Rings) => {
  const [one, two] = [boundsOf(a.flat()), boundsOf(b.flat())];
  const larger = areaOf([b]) - areaOf([a]);
  return Math.abs(larger) > NOISE ? larger : one.left - two.left || one.bottom - two.bottom;
};
const largest = (parts: readonly Rings[]): Rings | undefined => [...parts].sort(bySize)[0];

/**
 * Custom. Whether floor is left inside the walls of a shape: `net_area` of `geometry.py` with one inset,
 * half of `minWidth`, on every wall. Known limit: the corner term is exact for right angles only.
 */
function hasFloor(rings: Rings, minWidth: number): boolean {
  const { left, bottom, right, top } = boundsOf(rings.flat());
  if (Math.min(right - left, top - bottom) <= minWidth) return false;
  const inset = minWidth / 2;
  const perimeter = rings.flatMap(edgesOf).reduce((sum, [from, to]) => sum + Math.hypot(to[0] - from[0], to[1] - from[1]), 0);
  const holes = rings.length - 1;
  return areaOf([rings]) - inset * perimeter + 4 * inset * inset * (1 - holes) > 0;
}

export function sidesOf(rings: Rings): Side[] {
  return oriented(tidy(rings)).flatMap((ring) => edgesOf(ring).map(([from, to]) => ({ from, to })));
}

// The coordinate a side along a site axis keeps, 0 for x, and the sign of the way into the room along it.
const axisOf = ({ from, to }: Side) => {
  const across = from[0] === to[0] ? 0 : 1;
  const inward = across === 0 ? -Math.sign(to[1] - from[1]) : Math.sign(to[0] - from[0]);
  return { across: across as 0 | 1, along: (1 - across) as 0 | 1, inward };
};

const point = (across: 0 | 1, value: number, other: number): LatticePoint => (across === 0 ? [value, other] : [other, value]);

// The strip between a stretch of a side, from `start` to `end` along it, and the coordinate `to`.
const stripOf = (side: Side, to: number, start: number, end: number): Rings => {
  const { across } = axisOf(side);
  return rectangle(point(across, side.from[across], start), point(across, to, end));
};
const spanOf = (side: Side): [number, number] => {
  const { along } = axisOf(side);
  return [Math.min(side.from[along], side.to[along]), Math.max(side.from[along], side.to[along])];
};

// Custom. `to`, stopped one step before the nearest wall of the room that faces the side from inside.
function stopBeforeOpposite(rings: Rings, side: Side, to: number, step: number): number {
  const { across, inward } = axisOf(side);
  const [start, end] = spanOf(side);
  const depths = sidesOf(rings)
    .filter((other) => other.from[across] === other.to[across] && axisOf(other).inward === -inward)
    .filter((other) => Math.min(end, spanOf(other)[1]) > Math.max(start, spanOf(other)[0]))
    .map((other) => (other.from[across] - side.from[across]) * inward)
    .filter((depth) => depth > 0);
  const limit = Math.max(Math.min(...depths) - step, 0);
  return (to - side.from[across]) * inward > limit ? side.from[across] + limit * inward : to;
}

/** A vacated strip: the side that left it and where it went. */
interface Vacated {
  side: Side;
  to: number;
}

interface Dragged {
  parts: Rings[];
  vacated: Vacated[];
}

// Custom. The dragged room as the gesture alone would leave it.
function draggedShape(plan: FloorPlan, gesture: Gesture): Dragged | NoChange {
  const current = plan.rooms.get(gesture.areaId);
  const shape = current && oriented(current);
  if (gesture.kind === "box") {
    const { start, end } = gesture;
    if (Math.abs(end[0] - start[0]) < plan.unitsPerStep || Math.abs(end[1] - start[1]) < plan.unitsPerStep) return "too_small";
    const added = rectangle(start, end);
    const parts = shape ? merge([shape, added]) : [added];
    return parts.length === 1 ? { parts, vacated: [] } : "apart";
  }
  if (!shape) return "unchanged";
  if (gesture.kind === "move") {
    const [dx, dy] = gesture.delta;
    return { parts: [shape.map((ring) => ring.map(([x, y]) => [x + dx, y + dy] as const))], vacated: [] };
  }
  let parts = [shape];
  const vacated: Vacated[] = [];
  const moved: { corner: LatticePoint; across: 0 | 1; to: number }[] = [];
  for (const stretch of gesture.sides) {
    // A corner drag: an end shared with a side already stretched went along with it.
    const follow = (corner: LatticePoint) =>
      moved.reduce((at, one) => (one.corner[0] === corner[0] && one.corner[1] === corner[1] ? point(one.across, one.to, at[1 - one.across]) : at), corner);
    const side = { from: follow(stretch.side.from), to: follow(stretch.side.to) };
    if (side.from[0] !== side.to[0] && side.from[1] !== side.to[1]) continue;
    const { across, inward } = axisOf(side);
    const to = stopBeforeOpposite(shape, stretch.side, stretch.to, plan.unitsPerStep);
    const depth = (to - side.from[across]) * inward;
    if (!depth) continue;
    const strip = stripOf(side, to, ...spanOf(side));
    parts = depth > 0 ? subtract(parts, [strip]) : merge([...parts, strip]);
    for (const corner of [stretch.side.from, stretch.side.to]) moved.push({ corner, across, to });
    if (depth > 0) vacated.push({ side: stretch.side, to });
  }
  return { parts, vacated };
}

// Custom. The part of the shapes inside the outline, or outside it.
function clip(parts: readonly Rings[], outline: Rings | undefined, inside: boolean): Rings[] {
  if (!outline || !parts.length) return [...parts];
  if (!inside) return subtract(parts, [oriented(outline)]);
  const { left, bottom, right, top } = boundsOf([...parts, outline].flat(2));
  const beyond: Rings = [...rectangle([left - 1, bottom - 1], [right + 1, top + 1]), outline[0]];
  return subtract(parts, [oriented(beyond), ...outline.slice(1).map((hole) => oriented([hole]))]);
}

const isInside = (rings: Rings, outline: Rings | undefined) => !outline || areaOf(clip([rings], outline, false)) < areaOf([rings]) / 2;

const covers = (outline: Rings, at: readonly [number, number]) => booleanPointInPolygon([at[0], at[1]], toFeature(outline));

// Which side of the outline the gesture started on. A shape the area has decides: it may not cross the outline.
function startsInside(plan: FloorPlan, gesture: Gesture): boolean {
  const { outline } = plan;
  const current = plan.rooms.get(gesture.areaId);
  if (!outline) return true;
  if (current) return isInside(oriented(current), outline);
  if (gesture.kind !== "box") return true;
  const { start, end } = gesture;
  const walls = outline.flatMap(edgesOf);
  // From a start on a wall, look half a unit the way the box was drawn.
  const nudged = [start[0] + Math.sign(end[0] - start[0]) / 2, start[1] + Math.sign(end[1] - start[1]) / 2] as const;
  const probe = [start, nudged].find((at) => !walls.some((wall) => onSegment(at, wall))) ?? nudged;
  return covers(outline, probe);
}

/** A pushed or pulled neighbour on its way to its outcome. */
interface Neighbour {
  parts: Rings[];
  leftovers: Rings[];
  split: boolean;
  minWidth: number; // 0 for a room that had no floor inside its walls at drag start: it stays while anything is left
  pushed: boolean;
  followed: boolean;
}

// Splits what is left of a neighbour into the part that stays and the parts with no floor to keep.
function keep(parts: readonly Rings[], before: Neighbour): Neighbour {
  const wide = parts.filter((part) => hasFloor(part, before.minWidth));
  const main = largest(wide);
  return {
    ...before,
    parts: main ? [main] : [],
    leftovers: [...before.leftovers, ...parts.filter((part) => !wide.includes(part))],
    split: before.split || wide.length > 1,
  };
}

// Custom. The stretches of a side that walls of a room run along from the other side, as spans along it.
const sharedSpans = (rings: Rings, side: Side): [number, number][] => {
  const { across } = axisOf(side);
  return sidesOf(rings)
    .filter((other) => overlapAlong([side.from, side.to], [other.from, other.to]) < 0 && other.from[across] === side.from[across])
    .map((other) => [Math.max(spanOf(side)[0], spanOf(other)[0]), Math.min(spanOf(side)[1], spanOf(other)[1])]);
};

// Custom. What a neighbour shared of each side that moved in, running the way the side does.
const gapsOf = (neighbours: readonly Rings[], vacated: readonly Vacated[]): Outcome["gaps"] =>
  vacated.flatMap(({ side, to }) => {
    const { across, along } = axisOf(side);
    const forward = side.to[along] > side.from[along];
    const at = (value: number) => point(across, side.from[across], value);
    return neighbours
      .flatMap((rings) => sharedSpans(rings, side))
      .map(([start, end]) => ({ side: { from: at(forward ? start : end), to: at(forward ? end : start) }, to }));
  });

// Custom. The neighbour gets the vacated strip along the stretch of wall it shares with the side.
function pulled(plan: FloorPlan, rings: Rings, was: Rings, dragged: Rings, vacated: readonly Vacated[]): Rings[] {
  const inside = isInside(rings, plan.outline);
  const gains = vacated.flatMap(({ side, to }) => {
    const others = vacated.filter((other) => other.side !== side).map((other) => stripOf(other.side, other.to, ...spanOf(other.side)));
    return sharedSpans(rings, side).flatMap(([start, end]) =>
      // Where two vacated strips meet in a corner, neither neighbour gets it.
      subtract([stripOf(side, to, start, end)], others),
    );
  });
  // A strip can reach past a slanted wall of the dragged room; only floor that room had is vacated.
  const hadFloor = subtract(gains, subtract(gains, [was]));
  return subtract(clip(hadFloor, plan.outline, inside), [dragged]);
}

// Custom. One cut that moves a wall in to the far end of a short edge, so no floor is added; undefined when
// there is none. Only a wall square to the short edge moves: an oblique cut leaves a new short edge, without end.
function trimCut(ring: readonly LatticePoint[], at: number): Rings | undefined {
  const corner = (offset: number) => ring[(at + offset + ring.length) % ring.length];
  const [before, start, end, after] = [corner(-1), corner(0), corner(1), corner(2)];
  const isSquareWall = (from: LatticePoint, to: LatticePoint) =>
    (from[0] === to[0] || from[1] === to[1]) &&
    Math.abs((to[0] - from[0]) * (end[0] - start[0]) + (to[1] - from[1]) * (end[1] - start[1])) < NOISE;
  const walls = [
    { from: before, to: start, farEnd: end },
    { from: end, to: after, farEnd: start },
  ];
  const cuts = walls.flatMap(({ from, to, farEnd }): Rings[] => {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const [inwardX, inwardY] = [(from[1] - to[1]) / length, (to[0] - from[0]) / length];
    const depth = (farEnd[0] - from[0]) * inwardX + (farEnd[1] - from[1]) * inwardY;
    if (!isSquareWall(from, to) || depth <= NOISE) return [];
    const [dx, dy] = [inwardX * depth, inwardY * depth];
    return [oriented([[from, to, [to[0] + dx, to[1] + dy], [from[0] + dx, from[1] + dy]]])];
  });
  return cuts.sort((one, two) => areaOf([one]) - areaOf([two]))[0];
}

function firstTrimCut(parts: readonly Rings[], step: number): Rings | undefined {
  for (const ring of parts.flat()) {
    for (const [at, [from, to]] of edgesOf(ring).entries()) {
      const cut = Math.hypot(to[0] - from[0], to[1] - from[1]) < step - NOISE ? trimCut(ring, at) : undefined;
      if (cut) return cut;
    }
  }
  return undefined;
}

// Custom. The shape loses, never gains, until no edge is under one step or nothing more can be cut.
function trimmed(rings: Rings, step: number): Rings[] {
  let parts = [rings];
  for (let turn = 0; turn < TRIM_LIMIT; turn++) {
    const cut = firstTrimCut(parts, step);
    if (!cut) return parts;
    parts = subtract(parts, [cut]);
  }
  return parts;
}

// Custom. The nearest lattice point, on the given side of the outline.
function rounded(at: LatticePoint, outline: Rings | undefined, inside: boolean): LatticePoint {
  if (Number.isInteger(at[0]) && Number.isInteger(at[1])) return at;
  const candidates = [Math.floor(at[0]), Math.ceil(at[0])]
    .flatMap((x) => [Math.floor(at[1]), Math.ceil(at[1])].map((y): LatticePoint => [x + 0, y + 0]))
    .sort((a, b) => Math.hypot(a[0] - at[0], a[1] - at[1]) - Math.hypot(b[0] - at[0], b[1] - at[1]));
  if (!outline) return candidates[0];
  const walls = outline.flatMap(edgesOf);
  return candidates.find((candidate) => walls.some((wall) => onSegment(candidate, wall)) || covers(outline, candidate) === inside) ?? candidates[0];
}

const isOnEdge = (at: LatticePoint, [from, to]: LatticeEdge) => {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const length = Math.hypot(dx, dy);
  const along = ((at[0] - from[0]) * dx + (at[1] - from[1]) * dy) / length;
  return along > NOISE && along < length - NOISE && Math.abs(dx * (at[1] - from[1]) - dy * (at[0] - from[0])) / length < NOISE;
};

// Custom. A point off the lattice on a slanted wall is a corner of every room on that wall, so they keep sharing it.
const withCorners = (rings: Rings, points: readonly LatticePoint[]): Rings =>
  rings.map((ring) =>
    edgesOf(ring).flatMap(([from, to]) => {
      if (from[0] === to[0] || from[1] === to[1]) return [from];
      const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
      return [from, ...points.filter((at) => isOnEdge(at, [from, to])).sort((a, b) => (a[0] - b[0]) * dx + (a[1] - b[1]) * dy)];
    }),
  );

const tidy = (rings: Rings): Rings =>
  rings.map((ring) => {
    let corners = [...ring];
    for (;;) {
      const next = withoutSpareCorners(corners);
      if (next.length === corners.length) return next;
      corners = next;
    }
  });

// Custom. Whether rings only touch in points that leave the inside in one piece: no cycle of rings and touch points.
function touchesSplit(rings: Rings): boolean {
  const parent = new Map<string, string>();
  const root = (node: string): string => (parent.has(node) ? root(parent.get(node)!) : node);
  const seen = new Set<string>();
  return rings.some((ring, index) =>
    rings.slice(index + 1).some((other, offset) => {
      const touches = [
        ...ring.filter((corner) => edgesOf(other).some((edge) => onSegment(corner, edge))),
        ...other.filter((corner) => edgesOf(ring).some((edge) => onSegment(corner, edge))),
      ];
      return touches.some((touch) =>
        [index, index + 1 + offset].some((which) => {
          const incidence = `${which} ${touch}`;
          if (seen.has(incidence)) return false;
          seen.add(incidence);
          const [a, b] = [root(`ring ${which}`), root(`point ${touch}`)];
          if (a === b) return true;
          parent.set(a, b);
          return false;
        }),
      );
    }),
  );
}

/**
 * Custom. Whether rings pass `validate_lattice_polygon` of the integration. Known limits: neither its corner
 * maximum nor a hole outside the outer ring is checked; a difference cannot make such a hole.
 */
export function isStorable(rings: Rings, step: number): boolean {
  const ringIsStorable = (ring: readonly LatticePoint[]) =>
    ring.length >= 3 &&
    isSimpleRing([...ring]) &&
    ring.every((corner, at) => {
      const [previous, next] = [ring[(at + ring.length - 1) % ring.length], ring[(at + 1) % ring.length]];
      const [ux, uy, wx, wy] = [corner[0] - previous[0], corner[1] - previous[1], next[0] - corner[0], next[1] - corner[1]];
      const dot = ux * wx + uy * wy;
      return ux * ux + uy * uy >= step * step && !(dot < 0 && 2 * dot * dot > (ux * ux + uy * uy) * (wx * wx + wy * wy));
    });
  const apart = rings.every((ring, index) =>
    rings.slice(index + 1).every((other) =>
      edgesOf(ring).every((a) => edgesOf(other).every((b) => !properlyCross(a, b) && !overlapAlong(a, b))),
    ),
  );
  return rings.every(ringIsStorable) && apart && !touchesSplit(rings);
}

// Custom. The same rings whatever corner each starts at.
const signature = (rings: Rings) =>
  rings
    .map((ring) => {
      const corners = ring.map(String);
      const first = corners.indexOf([...corners].sort()[0]);
      return [...corners.slice(first), ...corners.slice(0, first)].join(" ");
    })
    .sort()
    .join("|");

/** What every step of one gesture reads. */
interface Drag {
  plan: FloorPlan;
  gesture: Gesture;
  inside: boolean; // of the outline
  originals: ReadonlyMap<string, Rings>; // the other rooms at drag start
}

// The width a room needs to keep floor: none for one that had no floor at drag start.
const floorWidth = (plan: FloorPlan, areaId: string) => {
  const current = plan.rooms.get(areaId);
  return current && !hasFloor(oriented(current), plan.minWidthUnits) ? 0 : plan.minWidthUnits;
};

const untouched = (drag: Drag, areaId: string, parts: Rings[]): Neighbour => ({
  parts,
  leftovers: [],
  split: false,
  minWidth: floorWidth(drag.plan, areaId),
  pushed: false,
  followed: false,
});

// Every room the dragged one overlaps gives way.
function pushNeighbours(drag: Drag, dragged: Rings): Map<string, Neighbour> {
  const neighbours = new Map<string, Neighbour>();
  for (const [id, rings] of drag.originals) {
    const left = subtract([rings], [dragged]);
    if (Math.abs(areaOf(left) - areaOf([rings])) < NOISE) continue;
    neighbours.set(id, keep(left, { ...untouched(drag, id, []), pushed: true }));
  }
  return neighbours;
}

// Rooms that shared a wall with a side that moved in follow it, from one step on.
function pullNeighbours(drag: Drag, neighbours: Map<string, Neighbour>, dragged: Rings, vacated: readonly Vacated[]) {
  const { plan, gesture } = drag;
  const followable = vacated.filter(({ side, to }) => Math.abs(to - side.from[axisOf(side).across]) >= plan.unitsPerStep);
  if (gesture.kind !== "stretch" || gesture.exact || !followable.length) return;
  const was = oriented(plan.rooms.get(gesture.areaId)!);
  for (const [id, rings] of drag.originals) {
    const gains = pulled(plan, rings, was, dragged, followable);
    if (!gains.length) continue;
    const before = neighbours.get(id) ?? untouched(drag, id, [rings]);
    const joined = largest(merge([...before.parts, ...gains]));
    neighbours.set(id, { ...before, parts: joined ? [joined] : [], followed: true });
  }
}

// Undefined when trimming leaves nothing of the dragged room.
function trimAll(drag: Drag, neighbours: Map<string, Neighbour>, dragged: Rings): Rings | undefined {
  const { unitsPerStep, minWidthUnits } = drag.plan;
  for (const [id, neighbour] of neighbours) {
    if (!neighbour.parts.length) continue;
    const parts = trimmed(neighbour.parts[0], unitsPerStep);
    const next = keep(parts, neighbour);
    // What the trim cut off a pushed room; a smaller part of a split is not a leftover.
    const cut = neighbour.pushed ? subtract([neighbour.parts[0]], parts) : [];
    neighbours.set(id, { ...next, leftovers: [...next.leftovers, ...cut] });
  }
  return largest(trimmed(dragged, unitsPerStep));
}

// The dragged room takes each leftover it can hold without breaking a ring rule.
function joinLeftovers(drag: Drag, neighbours: ReadonlyMap<string, Neighbour>, dragged: Rings): Rings {
  const { plan, gesture, inside } = drag;
  if (gesture.exact) return dragged;
  const isStorableRounded = (rings: Rings) =>
    isStorable(tidy(rings.map((ring) => ring.map((at) => rounded(at, plan.outline, inside)))), plan.unitsPerStep);
  let result = dragged;
  for (const leftover of [...neighbours.values()].flatMap((neighbour) => neighbour.leftovers)) {
    const joined = merge([result, leftover]);
    if (joined.length === 1 && isStorableRounded(joined[0])) result = joined[0];
  }
  return result;
}

// Puts every changed room, and every room that gains a corner from one, back on the lattice.
function roundCorners(drag: Drag, neighbours: ReadonlyMap<string, Neighbour>, dragged: Rings): Map<string, Rings | null> {
  const { plan, gesture, inside, originals } = drag;
  const changed = new Map<string, Rings | null>([[gesture.areaId, dragged]]);
  for (const [id, neighbour] of neighbours) changed.set(id, neighbour.parts[0] ?? null);
  const offLattice = [...changed.values()].flatMap((rings) => rings?.flat() ?? []).filter((at) => !at.every(Number.isInteger));
  if (!offLattice.length) return changed;
  for (const [id, rings] of originals) if (!changed.has(id)) changed.set(id, rings);
  const walls = plan.outline?.flatMap(edgesOf) ?? [];
  for (const [id, rings] of changed) {
    if (!rings) continue;
    const original = originals.get(id);
    const side = original ? isInside(original, plan.outline) : inside;
    // A room beyond the outline takes no corner from it: rounded to the other side, it would cross the outline.
    const points = offLattice.filter((at) => side === inside || !walls.some((wall) => isOnEdge(at, wall)));
    changed.set(
      id,
      withCorners(rings, points).map((ring) => ring.map((at) => rounded(at, plan.outline, side))),
    );
  }
  return changed;
}

function outcomeOf(
  drag: Drag,
  neighbours: ReadonlyMap<string, Neighbour>,
  changed: ReadonlyMap<string, Rings | null>,
  vacated: readonly Vacated[],
): Outcome | NoChange {
  const { plan, gesture, originals } = drag;
  const shapes = new Map<string, Rings | null>();
  const lost = new Map<string, Rings[]>();
  const gained = new Map<string, Rings[]>();
  for (const id of [...changed.keys()].sort()) {
    const rings = changed.get(id);
    const current = plan.rooms.get(id);
    const result = rings && tidy(rings);
    if (result && current && signature(result) === signature(oriented(tidy(current)))) continue;
    if (result && !isStorable(result, plan.unitsPerStep)) return "unstorable";
    // A dragged room with no floor inside its walls would be refused.
    if (result && id === gesture.areaId && !hasFloor(result, floorWidth(plan, id))) return "too_small";
    shapes.set(id, result ?? null);
    const neighbour = neighbours.get(id);
    if (!neighbour) continue;
    const before = [originals.get(id)!];
    const now = result ? [result] : [];
    const gone = subtract(before, now);
    // A neighbour that was not pulled cannot have gained.
    const won = neighbour.followed ? subtract(now, before) : [];
    if (gone.length) lost.set(id, gone);
    if (won.length) gained.set(id, won);
  }
  if (!shapes.size) return "unchanged";
  return {
    shapes,
    lost,
    gained,
    covered: [...shapes].filter(([, rings]) => !rings).map(([id]) => id),
    split: [...neighbours].filter(([id, neighbour]) => neighbour.split && shapes.get(id)).map(([id]) => id),
    gaps: gesture.kind === "stretch" && gesture.exact ? gapsOf([...originals.values()], vacated) : [],
  };
}

/**
 * Custom. What a gesture does to the rooms of a floor, always from their shapes at drag start: the
 * dragged room wins, the outline clips it, rooms it meets give way and, on an inward stretch, follow.
 * Every shape returned passes the ring rules of the integration and none overlaps another (rounding
 * at a slanted wall aside). Says why when there is no storable change. Turf booleans throughout.
 * Known limits: slanted room walls cannot be stretched; rooms reaching up from another floor are not
 * pushed; at a slanted outline a corner cut there is not a corner of the outline or of a room beyond
 * it, so facade and adjacency along that wall can be lost.
 */
export function applyGesture(plan: FloorPlan, gesture: Gesture): Outcome | NoChange {
  const moved = draggedShape(plan, gesture);
  if (typeof moved === "string") return moved;
  const inside = startsInside(plan, gesture);
  const clipped = largest(clip(moved.parts, plan.outline, inside));
  if (!clipped) return "unstorable";
  const ids = [...plan.rooms.keys()].filter((id) => id !== gesture.areaId).sort();
  const originals = new Map(ids.map((id) => [id, oriented(plan.rooms.get(id)!)]));
  const drag: Drag = { plan, gesture, inside, originals };

  const neighbours = pushNeighbours(drag, clipped);
  pullNeighbours(drag, neighbours, clipped, moved.vacated);
  const trimmedRoom = trimAll(drag, neighbours, clipped);
  if (!trimmedRoom) return "unstorable";
  const dragged = joinLeftovers(drag, neighbours, trimmedRoom);
  const changed = roundCorners(drag, neighbours, dragged);
  return outcomeOf(drag, neighbours, changed, moved.vacated);
}
