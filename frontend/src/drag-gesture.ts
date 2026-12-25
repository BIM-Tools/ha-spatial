// Turns a press and the pointer after it into one gesture, so what a drag does is decided apart from the map.

import { axisOf, spanOf } from "./lattice";
import type { PressZone } from "./press-zone";
import type { FloorPlan, Gesture } from "./room-push";
import type { LatticePoint } from "./site-frame";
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
