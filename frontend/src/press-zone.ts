// Decides what a press at the pointer will do, so the cursor, the hint, the touch label and the drag cannot disagree.
// Custom: the editor's own zones.

import booleanPointInPolygon from "@turf/boolean-point-in-polygon";
import { type Pixel, resizeCursor, distanceToSegment } from "./screen";
import { type Rings, type Side, sidesOf, type LatticePoint } from "./lattice";

export type PressZone =
  | { kind: "corner"; areaId: string; sides: readonly [endingAtCorner: Side, startingAtCorner: Side] }
  | { kind: "side"; areaId: string; side: Side }
  | { kind: "add"; areaId: string }
  | { kind: "draw" }
  | { kind: "move"; areaId: string }
  | { kind: "pan"; areaId: string };

type Project = (point: LatticePoint) => Pixel;

export interface ZoneInput {
  pixel: Pixel;
  coarse: boolean;
  rooms: ReadonlyMap<string, Rings>;
  selected: string | undefined;
  addBand: boolean;
  drawInsideRooms: boolean;
  project: Project;
}

interface Names {
  room: (id: string) => string;
  next: string | undefined;
}

const MOUSE_REACH_PX = { inside: 10, outside: 8, addFrom: 0, addTo: 28, addToOverOtherRoom: 12 };
const TOUCH_REACH_PX = { inside: 22, outside: 22, addFrom: 22, addTo: 46, addToOverOtherRoom: 46 };
const DRAW_BAND_PX = 12;

const isAlongAxis = ({ from, to }: Side) => from[0] === to[0] || from[1] === to[1];

export function zoneAt({ pixel, coarse, rooms, selected, addBand, drawInsideRooms, project }: ZoneInput): PressZone {
  const reach = coarse ? TOUCH_REACH_PX : MOUSE_REACH_PX;
  const wallsOf = (rings: Rings) =>
    sidesOf(rings).map((side) => ({ side, distance: distanceToSegment(pixel, project(side.from), project(side.to)) }));
  const isInside = (rings: Rings) =>
    booleanPointInPolygon([pixel.x, pixel.y], {
      type: "Polygon",
      coordinates: rings.map((ring) => [...ring, ring[0]].map(project).map(({ x, y }) => [x, y])),
    });

  const room = selected === undefined ? undefined : rooms.get(selected);
  const inside = room !== undefined && isInside(room);
  const walls = room && wallsOf(room);
  const otherRoomHere = [...rooms].find(([id, shape]) => id !== selected && isInside(shape))?.[0];
  const outside = addBand ? reach.outside : 0;
  if (selected !== undefined && walls) {
    const [nearest, ...others] = walls
      .filter(({ side, distance }) => isAlongAxis(side) && distance <= (inside ? reach.inside : outside))
      .sort((one, two) => one.distance - two.distance)
      .map(({ side }) => side);
    if (nearest) {
      const met = others.find((other) => other.from === nearest.to || other.to === nearest.from);
      if (!met) return { kind: "side", areaId: selected, side: nearest };
      return { kind: "corner", areaId: selected, sides: met.from === nearest.to ? [nearest, met] : [met, nearest] };
    }
    const away = Math.min(...walls.map(({ distance }) => distance));
    const addTo = otherRoomHere === undefined ? reach.addTo : reach.addToOverOtherRoom;
    if (addBand && !inside && away > reach.addFrom && away <= addTo) return { kind: "add", areaId: selected };
  }

  const areaId = inside ? selected : otherRoomHere;
  if (areaId === undefined) return { kind: "draw" };
  const nearby = areaId === selected ? walls! : wallsOf(rooms.get(areaId)!);
  if (nearby.some(({ distance }) => distance <= DRAW_BAND_PX)) return { kind: "draw" };
  if (areaId === selected) return { kind: "move", areaId };
  return drawInsideRooms ? { kind: "draw" } : { kind: "pan", areaId };
}

export function zoneHint(zone: PressZone, { room, next }: Names): string {
  switch (zone.kind) {
    case "corner":
      return "Drag to resize";
    case "side":
      return "Drag to stretch";
    case "add":
      return `Drag to add to ${room(zone.areaId)}`;
    case "draw":
      return `Drag to draw ${next ?? "a new room"}`;
    case "move":
      return `Drag to move ${room(zone.areaId)}`;
    case "pan":
      return `Click to select ${room(zone.areaId)}`;
  }
}

export function touchLabel(zone: PressZone, { room, next }: Names): string | undefined {
  switch (zone.kind) {
    case "add":
      return `Add to ${room(zone.areaId)}`;
    case "draw":
      return next ?? "New room";
    case "move":
      return `Move ${room(zone.areaId)}`;
    default:
      return undefined;
  }
}

export function zoneCursor(zone: PressZone, project: Project): string {
  switch (zone.kind) {
    case "side":
      return resizeCursor({ kind: "edge", index: 0 }, [project(zone.side.from), project(zone.side.to)]);
    case "corner": {
      const [first, second] = zone.sides;
      const [before, at, after] = [first.from, first.to, second.to].map(project);
      const opposite = { x: before.x + after.x - at.x, y: before.y + after.y - at.y };
      return resizeCursor({ kind: "corner", index: 0 }, [at, before, opposite, after]);
    }
    case "add":
    case "draw":
      return "crosshair";
    case "move":
      return "move";
    case "pan":
      return "";
  }
}
