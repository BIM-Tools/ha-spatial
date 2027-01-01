// Turns a press and the pointer after it, or a typed length, into one gesture, so what an edit does is decided apart from the map.
// Custom: these are the editor's own drag rules; no library has them.

import type { Polygon } from "geojson";
import { type Rings, type Side, axisOf, nearestOnSegment, oriented, overlapAlong, sidesOf, spanOf, onSegment, type LatticePoint } from "./lattice";
import { type AreaEntry, BUILDING } from "./areas";
import type { PressZone } from "./press-zone";
import { type FloorPlan, type Gesture, type NoChange, type Outcome, applyGesture, stopBeforeOpposite } from "./room-push";
import { MIN_WIDTH_UNITS, type PlanFrame } from "./site-frame";
import { type SnapCandidates, type SnapOptions, type SnapSource, snapLine, snapMove, snapPoint } from "./snap";

type Point = readonly [number, number];

export interface DragInput {
  zone: PressZone;
  areaId: string;
  press: Point;
  pointer: Point;
  plan: FloorPlan;
  candidates: SnapCandidates;
  options: Omit<SnapOptions, "free">;
  alt: boolean;
}

export interface DragGesture {
  gesture: Gesture;
  sources: SnapSource[];
}

export function onNearestWall(point: Point, rings: Rings): [number, number] {
  const onSides = sidesOf(rings).map(({ from, to }) => nearestOnSegment(point, [from, to]));
  const away = ([x, y]: [number, number]) => Math.hypot(x - point[0], y - point[1]);
  return onSides.reduce((nearest, at) => (away(at) < away(nearest) ? at : nearest));
}

function withCornersOfReshapedRoom(candidates: SnapCandidates, rings: Rings, sides: readonly Side[], step: number): SnapCandidates {
  const moving = new Set(sides.flatMap(({ from, to }) => [String(from), String(to)]));
  const still = rings.flat().filter((corner) => !moving.has(String(corner)));
  const linesAcross = (axis: 0 | 1) =>
    sides
      .filter((side) => axisOf(side).across === axis)
      .flatMap((side) => {
        const [low, high] = spanOf(side);
        const { along, inward } = axisOf(side);
        const wallsNotSharedAtPress = [...candidates.roomEdges, ...candidates.outlineEdges].filter(([from, to]) => from[axis] === to[axis] && from[axis] !== side.from[axis]);
        const leavesSliver = (value: number) =>
          wallsNotSharedAtPress.some(([from, to]) => {
            const gap = (value - from[axis]) * inward;
            return gap > 0 && gap < step && Math.min(from[along], to[along]) < high && Math.max(from[along], to[along]) > low;
          });
        const away = (corner: LatticePoint) => Math.max(low - corner[along], corner[along] - high);
        const longestGuideFirst = (one: LatticePoint, other: LatticePoint) => away(other) - away(one);
        return still
          .filter((corner) => stopBeforeOpposite(rings, side, corner[axis], step) === corner[axis] && !leavesSliver(corner[axis]))
          .sort(longestGuideFirst);
      })
      .filter((corner, index, all) => all.findIndex((other) => other[axis] === corner[axis]) === index);
  return { ...candidates, firstCornersByAxis: [linesAcross(0), linesAcross(1)] };
}

export function dragGesture({ zone, areaId, press, pointer, plan, candidates, options, alt }: DragInput): DragGesture | undefined {
  const snapping: SnapOptions = { ...options, free: alt };
  const by: Point = [pointer[0] - press[0], pointer[1] - press[1]];
  const carried = ([x, y]: LatticePoint): Point => [x + by[0], y + by[1]];
  const reshaping = (areaId: string, sides: readonly Side[]) => withCornersOfReshapedRoom(candidates, plan.rooms.get(areaId)!, sides, plan.unitsPerStep);
  switch (zone.kind) {
    case "pan":
      return undefined;
    case "draw":
    case "add": {
      const from = zone.kind === "add" && !alt ? onNearestWall(press, plan.rooms.get(zone.areaId)!) : press;
      const start = snapPoint(from, candidates, snapping).point;
      const { point: end, sources } = snapPoint(pointer, candidates, snapping);
      return { gesture: { kind: "box", areaId, start, end, exact: alt }, sources };
    }
    case "side": {
      const { side } = zone;
      const { across } = axisOf(side);
      const { value, sources } = snapLine(carried(side.from)[across], across, reshaping(zone.areaId, [side]), snapping, spanOf(side));
      return { gesture: { kind: "stretch", areaId: zone.areaId, sides: [{ side, to: value }], exact: alt }, sources };
    }
    case "corner": {
      const { point, sources } = snapPoint(carried(zone.sides[0].to), reshaping(zone.areaId, zone.sides), snapping);
      const sides = zone.sides.map((side) => ({ side, to: point[axisOf(side).across] }));
      return { gesture: { kind: "stretch", areaId: zone.areaId, sides, exact: alt }, sources };
    }
    case "move": {
      const { delta, sources } = snapMove(plan.rooms.get(zone.areaId)!, by, candidates, snapping);
      return { gesture: { kind: "move", areaId: zone.areaId, delta, exact: alt }, sources };
    }
  }
}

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

export function floorPlansOf(
  frame: PlanFrame,
  areas: readonly Pick<AreaEntry, "area_id" | "floor_id">[],
  footprints: ReadonlyMap<string, Polygon>,
  usCustomary: boolean,
): FloorPlan[] {
  const floorOf = new Map(areas.map((area) => [area.area_id, area.floor_id]));
  const floors = new Map<string | null, string[]>();
  for (const areaId of footprints.keys()) {
    if (areaId === BUILDING) continue;
    const floorId = floorOf.get(areaId) ?? null;
    floors.set(floorId, [...(floors.get(floorId) ?? []), areaId]);
  }
  return [...floors.values()].map((areaIds) => floorPlanOf(frame, areaIds, footprints, usCustomary));
}

export interface TypedSide {
  side: Side;
  wall: Side;
}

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

function typedPosition({ side, wall }: TypedSide, units: number): number {
  const { along } = axisOf(side);
  const [moved, kept] = side.from[along] === wall.from[along] ? [side.from, side.to] : [side.to, side.from];
  return kept[along] + Math.sign(moved[along] - kept[along]) * units;
}

export function typedMove(typed: TypedSide, units: number): (corner: LatticePoint) => LatticePoint {
  const to = typedPosition(typed, units);
  const { from, to: end } = typed.wall;
  const { across } = axisOf(typed.wall);
  return (corner) => (!onSegment(corner, [from, end]) ? corner : across === 0 ? [to, corner[1]] : [corner[0], to]);
}

export function typedOutline(frame: PlanFrame, outline: Polygon, typed: TypedSide, units: number): Polygon {
  return frame.polygonOf([frame.ringsOf(outline)[0].map(typedMove(typed, units))]);
}

export function applyLength(plan: FloorPlan, areaId: string, { side, wall }: TypedSide, units: number): { result: Outcome | NoChange; stopped?: "outline" | "wall" } {
  const { across, inward } = axisOf(wall);
  const to = typedPosition({ side, wall }, units);
  const result = applyGesture(plan, { kind: "stretch", areaId, sides: [{ side: wall, to }], exact: true });
  const [start, end] = spanOf(wall);
  const reached =
    typeof result !== "string" &&
    sidesOf(result.shapes.get(areaId) ?? []).some(
      (other) => other.from[across] === to && other.to[across] === to && spanOf(other)[0] < end && spanOf(other)[1] > start,
    );
  return { result, stopped: reached ? undefined : plan.outline && (to - wall.from[across]) * inward < 0 ? "outline" : "wall" };
}
