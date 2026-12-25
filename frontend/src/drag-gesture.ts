// Turns a press and the pointer after it, or a typed length, into one gesture, so what an edit does is decided apart from the map.

import type { Polygon } from "geojson";
import { type Rings, type Side, axisOf, nearestOnSegment, oriented, overlapAlong, sidesOf, spanOf, type LatticePoint } from "./lattice";
import { BUILDING } from "./areas";
import type { PressZone } from "./press-zone";
import { type FloorPlan, type Gesture, type NoChange, type Outcome, applyGesture } from "./room-push";
import { MIN_WIDTH_UNITS, type PlanFrame } from "./site-frame";
import { type SnapCandidates, type SnapOptions, type SnapSource, snapLine, snapMove, snapPoint } from "./snap";

/** A point in lattice units, not rounded. */
type Point = readonly [number, number];

export interface DragInput {
  zone: PressZone; // as pressed
  areaId: string; // of a box: the next room when drawing, the selected room when adding
  press: Point;
  pointer: Point;
  plan: FloorPlan; // at drag start
  candidates: SnapCandidates; // at the press: for a box the drawn ones, else without the dragged room
  options: Omit<SnapOptions, "free">;
  alt: boolean;
}

export interface DragGesture {
  gesture: Gesture;
  sources: SnapSource[]; // what lights up
}

/**
 * Custom. The point on a shape's walls nearest `point`: where a piece to add starts, as the band
 * it is pressed in reaches further out than a snap does.
 */
export function onNearestWall(point: Point, rings: Rings): [number, number] {
  const onSides = sidesOf(rings).map(({ from, to }) => nearestOnSegment(point, [from, to]));
  const away = ([x, y]: [number, number]) => Math.hypot(x - point[0], y - point[1]);
  return onSides.reduce((nearest, at) => (away(at) < away(nearest) ? at : nearest));
}

/** Custom. What a drag from the pressed zone does, snapped unless Alt; undefined for a pan, which the map takes. */
export function dragGesture({ zone, areaId, press, pointer, plan, candidates, options, alt }: DragInput): DragGesture | undefined {
  const snapping: SnapOptions = { ...options, free: alt };
  const by: Point = [pointer[0] - press[0], pointer[1] - press[1]];
  // A grabbed point of a wall moves as far as the pointer, so the wall does not jump to the pointer.
  const carried = ([x, y]: LatticePoint): Point => [x + by[0], y + by[1]];
  switch (zone.kind) {
    case "pan":
      return undefined;
    case "draw":
    case "add": {
      // With Alt it starts where it was pressed, so it can leave a gap.
      const from = zone.kind === "add" && !alt ? onNearestWall(press, plan.rooms.get(zone.areaId)!) : press;
      const start = snapPoint(from, candidates, snapping).point;
      const { point: end, sources } = snapPoint(pointer, candidates, snapping);
      return { gesture: { kind: "box", areaId, start, end, exact: alt }, sources };
    }
    case "side": {
      const { side } = zone;
      const { across } = axisOf(side);
      const { value, sources } = snapLine(carried(side.from)[across], across, candidates, snapping, spanOf(side));
      return { gesture: { kind: "stretch", areaId: zone.areaId, sides: [{ side, to: value }], exact: alt }, sources };
    }
    case "corner": {
      const { point, sources } = snapPoint(carried(zone.sides[0].to), candidates, snapping);
      const sides = zone.sides.map((side) => ({ side, to: point[axisOf(side).across] }));
      return { gesture: { kind: "stretch", areaId: zone.areaId, sides, exact: alt }, sources };
    }
    case "move": {
      const { delta, sources } = snapMove(plan.rooms.get(zone.areaId)!, by, candidates, snapping);
      return { gesture: { kind: "move", areaId: zone.areaId, delta, exact: alt }, sources };
    }
  }
}

/** What a drag or a typed length starts from: the floor's shaped rooms, turned one way, and the outline. */
export function floorPlanOf(
  frame: PlanFrame,
  areaIds: readonly string[],
  footprints: ReadonlyMap<string, Polygon>,
  usCustomary: boolean,
): FloorPlan {
  const outline = footprints.get(BUILDING);
  const shaped = areaIds.filter((areaId) => footprints.has(areaId));
  return {
    rooms: new Map(shaped.map((areaId) => [areaId, oriented(frame.ringsOf(footprints.get(areaId)!))])),
    outline: outline && frame.ringsOf(outline),
    unitsPerStep: frame.unitsPerStep,
    minWidthUnits: MIN_WIDTH_UNITS[usCustomary ? "usCustomary" : "metric"],
  };
}

/** A side that takes a typed length, and the wall that length moves. */
export interface TypedSide {
  side: Side;
  wall: Side;
}

/**
 * Custom. The wall a typed length of the axis side `side` moves: the one at its right end for a width, at
 * its bottom end for a depth; the one at the other end when that lies on the outline and this one does not.
 * Undefined when both ends run into slanted walls.
 */
export function movedSide(rings: Rings, side: Side, outline: Rings | undefined): Side | undefined {
  const { along } = axisOf(side);
  const [low, high] = spanOf(side);
  const corner = (value: number) => (side.from[along] === value ? side.from : side.to);
  const at = ([x, y]: LatticePoint, [px, py]: LatticePoint) => x === px && y === py;
  const walls = (along === 0 ? [high, low] : [low, high]).flatMap((value) =>
    sidesOf(rings).filter((wall) => wall.from[along] === value && wall.to[along] === value && (at(wall.from, corner(value)) || at(wall.to, corner(value)))),
  );
  const outlineSides = outline ? sidesOf(outline) : [];
  const free = walls.find((wall) => !outlineSides.some((other) => overlapAlong([wall.from, wall.to], [other.from, other.to])));
  return free ?? walls[0];
}

/**
 * Custom. A typed length of `side`, in lattice units: `wall`, which `movedSide` gave, goes there without pulling a
 * neighbour along. `stopped` when it did not get that far, by the outline or by a wall across.
 */
export function applyLength(plan: FloorPlan, areaId: string, { side, wall }: TypedSide, units: number): { result: Outcome | NoChange; stopped?: "outline" | "wall" } {
  const { along } = axisOf(side);
  const { across, inward } = axisOf(wall);
  const [moved, kept] = side.from[along] === wall.from[along] ? [side.from, side.to] : [side.to, side.from];
  const to = kept[along] + Math.sign(moved[along] - kept[along]) * units;
  const result = applyGesture(plan, { kind: "stretch", areaId, sides: [{ side: wall, to }], exact: true });
  const [start, end] = spanOf(wall);
  const reached =
    typeof result !== "string" &&
    sidesOf(result.shapes.get(areaId) ?? []).some(
      (other) => other.from[across] === to && other.to[across] === to && spanOf(other)[0] < end && spanOf(other)[1] > start,
    );
  return { result, stopped: reached ? undefined : plan.outline && (to - wall.from[across]) * inward < 0 ? "outline" : "wall" };
}
