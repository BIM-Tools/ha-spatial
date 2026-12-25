// Turns a press and the pointer after it, or a typed length, into one gesture, so what an edit does is decided apart from the map.

import type { Polygon } from "geojson";
import { type Rings, axisOf, oriented, sidesOf, spanOf } from "./lattice";
import type { PressZone } from "./press-zone";
import type { FloorPlan, Gesture } from "./room-push";
import { type LatticePoint, MIN_WIDTH_UNITS, type PlanFrame } from "./site-frame";
import { type SnapCandidates, type SnapOptions, type SnapSource, snapLine, snapMove, snapPoint, withAxisLinesThrough } from "./snap";

/** A point in lattice units, not rounded. */
type Point = readonly [number, number];

export interface DragInput {
  zone: PressZone; // as pressed
  areaId: string; // of a box: the next room when drawing, the selected room when adding
  press: Point;
  pointer: Point;
  plan: FloorPlan; // at drag start
  candidatesWithout: (areaId?: string) => SnapCandidates; // every snap candidate but the shape of `areaId`
  options: Omit<SnapOptions, "free">;
  alt: boolean;
}

export interface DragGesture {
  gesture: Gesture;
  sources: SnapSource[]; // what lights up
}

/** Custom. What a drag from the pressed zone does, snapped unless Alt; undefined for a pan, which the map takes. */
export function dragGesture({ zone, areaId, press, pointer, plan, candidatesWithout, options, alt }: DragInput): DragGesture | undefined {
  const snapping: SnapOptions = { ...options, free: alt };
  const by: Point = [pointer[0] - press[0], pointer[1] - press[1]];
  // A grabbed point of a wall moves as far as the pointer, so the wall does not jump to the pointer.
  const carried = ([x, y]: LatticePoint): Point => [x + by[0], y + by[1]];
  switch (zone.kind) {
    case "pan":
      return undefined;
    case "draw":
    case "add": {
      // A drawn corner also lines up with the corners of the rooms and the outline, however far along.
      const all = candidatesWithout();
      const candidates = withAxisLinesThrough(all, [...all.roomCorners, ...all.outlineCorners]);
      const start = snapPoint(press, candidates, snapping).point;
      const { point: end, sources } = snapPoint(pointer, candidates, snapping);
      return { gesture: { kind: "box", areaId, start, end, exact: alt }, sources };
    }
    case "side": {
      const { side } = zone;
      const { across } = axisOf(side);
      const { value, sources } = snapLine(carried(side.from)[across], across, candidatesWithout(zone.areaId), snapping, spanOf(side));
      return { gesture: { kind: "stretch", areaId: zone.areaId, sides: [{ side, to: value }], exact: alt }, sources };
    }
    case "corner": {
      const { point, sources } = snapPoint(carried(zone.sides[0].to), candidatesWithout(zone.areaId), snapping);
      const sides = zone.sides.map((side) => ({ side, to: point[axisOf(side).across] }));
      return { gesture: { kind: "stretch", areaId: zone.areaId, sides, exact: alt }, sources };
    }
    case "move": {
      const { delta, sources } = snapMove(plan.rooms.get(zone.areaId)!, by, candidatesWithout(zone.areaId), snapping);
      return { gesture: { kind: "move", areaId: zone.areaId, delta, exact: alt }, sources };
    }
  }
}

/** What a drag or a typed length starts from: the floor's shaped rooms, turned one way, and the outline. */
export function floorPlanOf(
  frame: PlanFrame,
  areaIds: readonly string[],
  footprints: ReadonlyMap<string, Polygon>,
  outlineId: string,
  usCustomary: boolean,
): FloorPlan {
  const outline = footprints.get(outlineId);
  const shaped = areaIds.filter((areaId) => footprints.has(areaId));
  return {
    rooms: new Map(shaped.map((areaId) => [areaId, oriented(frame.ringsOf(footprints.get(areaId)!))])),
    outline: outline && frame.ringsOf(outline),
    unitsPerStep: frame.unitsPerStep,
    minWidthUnits: MIN_WIDTH_UNITS[usCustomary ? "usCustomary" : "metric"],
  };
}

/**
 * A typed length of the edge from corner `edgeIndex` of a rectangle's ring: that corner stays and the
 * wall at the edge's other end moves, without pulling any neighbour along.
 */
export function lengthGesture(areaId: string, rings: Rings, edgeIndex: number, units: number): Gesture {
  const ring = rings[0];
  const [start, end] = [ring[edgeIndex], ring[(edgeIndex + 1) % ring.length]];
  const across = end[0] !== start[0] ? 0 : 1;
  const atEnd = (corner: LatticePoint) => corner[0] === end[0] && corner[1] === end[1];
  const side = sidesOf(rings).find(({ from, to }) => (atEnd(from) || atEnd(to)) && from[across] === to[across])!;
  const to = start[across] + Math.sign(end[across] - start[across]) * units;
  return { kind: "stretch", areaId, sides: [{ side, to }], exact: true };
}
