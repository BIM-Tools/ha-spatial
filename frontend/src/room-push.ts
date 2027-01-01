// Decides what one drag does to every room of a floor, so the dragged room wins and every outcome can be stored.
// Custom: these rules are the editor's own; booleans are turf's.
// Limits: slanted room walls cannot be stretched; rooms reaching up from another floor are not pushed; at a slanted
// outline a corner cut there is not a corner of the outline or of a room beyond it, so facade and adjacency can be lost.

import booleanPointInPolygon from "@turf/boolean-point-in-polygon";
import {
  type LatticeEdge,
  type Rings,
  type Side,
  projectionAlong,
  areaOf,
  axisOf,
  boundsOf,
  edgesOf,
  lengthOf,
  onSegment,
  oriented,
  overlapAlong,
  sidesOf,
  spanOf,
  tidy,
  type LatticePoint,
} from "./lattice";
import { NOISE, hasFloor, isStorable, largest, merge, rectangle, sameShape, subtract, toFeature, trimmed } from "./room-shape";
import type { Refusal } from "./units";

export interface FloorPlan {
  rooms: ReadonlyMap<string, Rings>;
  outline: Rings | undefined;
  unitsPerStep: number;
  minWidthUnits: number;
}

export interface MovedSide {
  side: Side;
  to: number;
}

export type Gesture =
  | { kind: "box"; areaId: string; start: LatticePoint; end: LatticePoint; exact: boolean }
  | { kind: "move"; areaId: string; delta: LatticePoint; exact: boolean }
  | { kind: "stretch"; areaId: string; sides: readonly MovedSide[]; exact: boolean };

export interface Outcome {
  areaId: string;
  shapes: ReadonlyMap<string, Rings | null>;
  lost: ReadonlyMap<string, readonly Rings[]>;
  gained: ReadonlyMap<string, readonly Rings[]>;
  covered: readonly string[];
  split: readonly string[];
  gaps: readonly MovedSide[];
}

export type NoChange = "unchanged" | "too_small" | "no_floor" | "apart" | "unstorable";

export const isRefusal = (result: NoChange): result is Extract<NoChange, Refusal> =>
  result === "too_small" || result === "no_floor" || result === "apart";

const point = (across: 0 | 1, value: number, other: number): LatticePoint => (across === 0 ? [value, other] : [other, value]);

export const stripOf = (side: Side, to: number, start: number, end: number): Rings => {
  const { across } = axisOf(side);
  return rectangle(point(across, side.from[across], start), point(across, to, end));
};

export function stopBeforeOpposite(rings: Rings, side: Side, to: number, step: number): number {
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

interface Dragged {
  parts: Rings[];
  vacated: MovedSide[];
}

function draggedShape(plan: FloorPlan, gesture: Gesture): Dragged | NoChange {
  const shape = plan.rooms.get(gesture.areaId);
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
  const vacated: MovedSide[] = [];
  const moved: { corner: LatticePoint; across: 0 | 1; to: number }[] = [];
  for (const stretch of gesture.sides) {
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

function clip(parts: readonly Rings[], outline: Rings | undefined, inside: boolean): Rings[] {
  if (!outline || !parts.length) return [...parts];
  if (!inside) return subtract(parts, [outline]);
  const { left, bottom, right, top } = boundsOf([...parts, outline].flat(2));
  const beyond: Rings = [...rectangle([left - 1, bottom - 1], [right + 1, top + 1]), outline[0]];
  return subtract(parts, [oriented(beyond), ...outline.slice(1).map((hole) => oriented([hole]))]);
}

const isInside = (rings: Rings, outline: Rings | undefined) => !outline || areaOf(clip([rings], outline, false)) < areaOf([rings]) / 2;

const covers = (outline: Rings, at: readonly [number, number]) => booleanPointInPolygon([at[0], at[1]], toFeature(outline));

function startsInside(plan: FloorPlan, gesture: Gesture): boolean {
  const { outline } = plan;
  const current = plan.rooms.get(gesture.areaId);
  if (!outline) return true;
  if (current) return isInside(current, outline);
  if (gesture.kind !== "box") return true;
  const { start, end } = gesture;
  const walls = outline.flatMap(edgesOf);
  const nudged = [start[0] + Math.sign(end[0] - start[0]) / 2, start[1] + Math.sign(end[1] - start[1]) / 2] as const;
  const probe = [start, nudged].find((at) => !walls.some((wall) => onSegment(at, wall))) ?? nudged;
  return covers(outline, probe);
}

interface Neighbour {
  parts: Rings[];
  leftovers: Rings[];
  split: boolean;
  minWidth: number;
  followed: boolean;
}

function keep(plan: FloorPlan, parts: readonly Rings[], before: Neighbour): Neighbour {
  const wide = parts.filter((part) => hasFloor(part, plan, before.minWidth));
  const main = largest(wide);
  return {
    ...before,
    parts: main ? [main] : [],
    leftovers: [...before.leftovers, ...parts.filter((part) => !wide.includes(part))],
    split: before.split || wide.length > 1,
  };
}

const sharedSpans = (rings: Rings, side: Side): [number, number][] => {
  const { across } = axisOf(side);
  return sidesOf(rings)
    .filter((other) => overlapAlong([side.from, side.to], [other.from, other.to]) < 0 && other.from[across] === side.from[across])
    .map((other) => [Math.max(spanOf(side)[0], spanOf(other)[0]), Math.min(spanOf(side)[1], spanOf(other)[1])]);
};

const gapsOf = (neighbours: readonly Rings[], vacated: readonly MovedSide[]): Outcome["gaps"] =>
  vacated.flatMap(({ side, to }) => {
    const { across, along } = axisOf(side);
    const forward = side.to[along] > side.from[along];
    const at = (value: number) => point(across, side.from[across], value);
    return neighbours
      .flatMap((rings) => sharedSpans(rings, side))
      .map(([start, end]) => ({ side: { from: at(forward ? start : end), to: at(forward ? end : start) }, to }));
  });

// The spans of the strips end at the corner as it was, so the square between two sides that left is in neither.
function cornerBetween(rings: Rings, vacated: readonly MovedSide[]): Rings[] {
  const [one, other] = vacated;
  if (!other) return [];
  const [first, second] = [axisOf(one.side).across, axisOf(other.side).across];
  if (first === second) return [];
  const corner = point(first, one.side.from[first], other.side.from[second]);
  const reaches = (side: Side, at: number) => sharedSpans(rings, side).some((span) => span.includes(at));
  if (!reaches(one.side, corner[second]) || !reaches(other.side, corner[first])) return [];
  return [rectangle(corner, point(first, one.to, other.to))];
}

function pulled(plan: FloorPlan, rings: Rings, was: Rings, dragged: Rings, vacated: readonly MovedSide[]): Rings[] {
  const gains = vacated.flatMap(({ side, to }) => {
    const others = vacated.filter((other) => other.side !== side).map((other) => stripOf(other.side, other.to, ...spanOf(other.side)));
    return sharedSpans(rings, side).flatMap(([start, end]) =>
      subtract([stripOf(side, to, start, end)], others),
    );
  });
  gains.push(...cornerBetween(rings, vacated));
  if (!gains.length) return [];
  const hadFloor = subtract(gains, subtract(gains, [was]));
  return subtract(clip(hadFloor, plan.outline, isInside(rings, plan.outline)), [dragged]);
}

function rounded(at: LatticePoint, outline: Rings | undefined, inside: boolean): LatticePoint {
  if (Number.isInteger(at[0]) && Number.isInteger(at[1])) return at;
  const candidates = [Math.floor(at[0]), Math.ceil(at[0])]
    .flatMap((x) => [Math.floor(at[1]), Math.ceil(at[1])].map((y): LatticePoint => [x + 0, y + 0]))
    .sort((a, b) => Math.hypot(a[0] - at[0], a[1] - at[1]) - Math.hypot(b[0] - at[0], b[1] - at[1]));
  if (!outline) return candidates[0];
  const walls = outline.flatMap(edgesOf);
  return candidates.find((candidate) => walls.some((wall) => onSegment(candidate, wall)) || covers(outline, candidate) === inside) ?? candidates[0];
}

const isOnEdge = (at: LatticePoint, edge: LatticeEdge) => {
  const [from, to] = edge;
  const length = lengthOf(edge);
  const position = projectionAlong(at, edge);
  const off = Math.abs((to[0] - from[0]) * (at[1] - from[1]) - (to[1] - from[1]) * (at[0] - from[0]));
  return position > NOISE * length && position < length * (length - NOISE) && off < NOISE * length;
};

const withCorners = (rings: Rings, points: readonly LatticePoint[]): Rings =>
  rings.map((ring) =>
    edgesOf(ring).flatMap(([from, to]) => {
      if (from[0] === to[0] || from[1] === to[1]) return [from];
      const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
      return [from, ...points.filter((at) => isOnEdge(at, [from, to])).sort((a, b) => (a[0] - b[0]) * dx + (a[1] - b[1]) * dy)];
    }),
  );

interface Drag {
  plan: FloorPlan;
  gesture: Gesture;
  inside: boolean;
  originals: ReadonlyMap<string, Rings>;
}

function filledSurroundingRoom(plan: FloorPlan, gesture: Gesture, originals: ReadonlyMap<string, Rings>): [string, Rings] | undefined {
  if (gesture.kind !== "move" || gesture.exact) return undefined;
  const room = plan.rooms.get(gesture.areaId)!;
  const footprint = tidy([room[0]]);
  for (const [id, rings] of originals) {
    if (!rings.slice(1).some((hole) => sameShape(oriented(tidy([hole])), footprint))) continue;
    const floor = clip([room], plan.outline, isInside(rings, plan.outline));
    return floor.length ? [id, merge([rings, ...floor])[0]] : undefined;
  }
  return undefined;
}

const floorWidth = (plan: FloorPlan, areaId: string) => {
  const current = plan.rooms.get(areaId);
  return current && !hasFloor(current, plan) ? 0 : plan.minWidthUnits;
};

const untouched = (drag: Drag, areaId: string, parts: Rings[]): Neighbour => ({
  parts,
  leftovers: [],
  split: false,
  minWidth: floorWidth(drag.plan, areaId),
  followed: false,
});

function pushNeighbours(drag: Drag, dragged: Rings): Map<string, Neighbour> {
  const neighbours = new Map<string, Neighbour>();
  for (const [id, rings] of drag.originals) {
    const left = subtract([rings], [dragged]);
    const followed = rings !== drag.plan.rooms.get(id);
    if (!followed && Math.abs(areaOf(left) - areaOf([rings])) < NOISE) continue;
    neighbours.set(id, keep(drag.plan, left, { ...untouched(drag, id, []), followed }));
  }
  return neighbours;
}

function pullNeighbours(drag: Drag, neighbours: Map<string, Neighbour>, dragged: Rings, vacated: readonly MovedSide[]) {
  const { plan, gesture } = drag;
  const followable = vacated.filter(({ side, to }) => Math.abs(to - side.from[axisOf(side).across]) >= plan.unitsPerStep);
  if (gesture.kind !== "stretch" || gesture.exact || !followable.length) return;
  const was = plan.rooms.get(gesture.areaId)!;
  for (const [id, rings] of drag.originals) {
    const gains = pulled(plan, rings, was, dragged, followable);
    if (!gains.length) continue;
    const before = neighbours.get(id) ?? untouched(drag, id, [rings]);
    const joined = largest(merge([...before.parts, ...gains]));
    neighbours.set(id, { ...before, parts: joined ? [joined] : [], followed: true });
  }
}

function trimAll(drag: Drag, neighbours: Map<string, Neighbour>, dragged: Rings): Rings | undefined {
  const { unitsPerStep } = drag.plan;
  for (const [id, neighbour] of neighbours) {
    if (!neighbour.parts.length) continue;
    const parts = trimmed(neighbour.parts[0], unitsPerStep);
    const next = keep(drag.plan, parts, neighbour);
    const cut = subtract([neighbour.parts[0]], parts);
    neighbours.set(id, { ...next, leftovers: [...next.leftovers, ...cut] });
  }
  return largest(trimmed(dragged, unitsPerStep));
}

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
  vacated: readonly MovedSide[],
): Outcome | NoChange {
  const { plan, gesture, originals } = drag;
  const shapes = new Map<string, Rings | null>();
  const lost = new Map<string, Rings[]>();
  const gained = new Map<string, Rings[]>();
  for (const id of [...changed.keys()].sort()) {
    const rings = changed.get(id);
    const current = plan.rooms.get(id);
    const result = rings && tidy(rings);
    if (result && current && sameShape(result, tidy(current))) continue;
    if (result && !isStorable(result, plan.unitsPerStep)) return "unstorable";
    if (result && id === gesture.areaId && !hasFloor(result, plan, floorWidth(plan, id))) return "no_floor";
    shapes.set(id, result ?? null);
    const neighbour = neighbours.get(id);
    if (!neighbour) continue;
    const before = [current!];
    const now = result ? [result] : [];
    const gone = subtract(before, now);
    const won = neighbour.followed ? subtract(now, before) : [];
    if (gone.length) lost.set(id, gone);
    if (won.length) gained.set(id, won);
  }
  if (!shapes.size) return "unchanged";
  return {
    areaId: gesture.areaId,
    shapes,
    lost,
    gained,
    covered: [...shapes].filter(([, rings]) => !rings).map(([id]) => id),
    split: [...neighbours].filter(([id, neighbour]) => neighbour.split && shapes.get(id)).map(([id]) => id),
    gaps: gesture.kind === "stretch" && gesture.exact ? gapsOf([...originals.values()], vacated) : [],
  };
}

export function applyGesture(given: FloorPlan, gesture: Gesture): Outcome | NoChange {
  const plan: FloorPlan = {
    ...given,
    rooms: new Map([...given.rooms].map(([id, rings]) => [id, oriented(rings)])),
    outline: given.outline && oriented(given.outline),
  };
  const moved = draggedShape(plan, gesture);
  if (typeof moved === "string") return moved;
  const inside = startsInside(plan, gesture);
  const clipped = largest(clip(moved.parts, plan.outline, inside));
  if (!clipped) return "unstorable";
  const ids = [...plan.rooms.keys()].filter((id) => id !== gesture.areaId).sort();
  const originals = new Map(ids.map((id) => [id, plan.rooms.get(id)!]));
  const filled = filledSurroundingRoom(plan, gesture, originals);
  if (filled) originals.set(...filled);
  const drag: Drag = { plan, gesture, inside, originals };

  const neighbours = pushNeighbours(drag, clipped);
  pullNeighbours(drag, neighbours, clipped, moved.vacated);
  const trimmedRoom = trimAll(drag, neighbours, clipped);
  if (!trimmedRoom) return "unstorable";
  const dragged = joinLeftovers(drag, neighbours, trimmedRoom);
  const changed = roundCorners(drag, neighbours, dragged);
  return outcomeOf(drag, neighbours, changed, moved.vacated);
}
