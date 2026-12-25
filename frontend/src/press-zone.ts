// Decides what a press at the pointer will do, so the cursor, the hint, the touch label and the drag cannot disagree.

import booleanPointInPolygon from "@turf/boolean-point-in-polygon";
import { type Pixel, resizeCursor, toSegment } from "./screen";
import { type Rings, type Side, sidesOf, type LatticePoint } from "./lattice";

export type PressZone =
  | { kind: "corner"; areaId: string; sides: readonly [Side, Side] } // the first ends where the second starts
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
  project: Project;
}

interface Names {
  room: (id: string) => string;
  next: string | undefined; // the name of the next room to place
}

// Pixels from a wall: how far a side is a handle on either hand of it, and where the add band outside ends.
const MOUSE = { inside: 10, outside: 0, addTo: 12 };
const TOUCH = { inside: 22, outside: 22, addTo: 46 };
// Within this inside any wall a drag still draws, so the next room can start on a neighbour.
const DRAW_DEPTH = 12;

const isAlongAxis = ({ from, to }: Side) => from[0] === to[0] || from[1] === to[1];

/** Custom. The selected room's handles, then its add band, then draw near or off any wall, then move or pan. */
export function zoneAt({ pixel, coarse, rooms, selected, addBand, project }: ZoneInput): PressZone {
  const reach = coarse ? TOUCH : MOUSE;
  const wallsOf = (rings: Rings) =>
    sidesOf(rings).map((side) => ({ side, distance: toSegment(pixel, project(side.from), project(side.to)) }));
  const isInside = (rings: Rings) =>
    booleanPointInPolygon([pixel.x, pixel.y], {
      type: "Polygon",
      coordinates: rings.map((ring) => [...ring, ring[0]].map(project).map(({ x, y }) => [x, y])),
    });

  const room = selected === undefined ? undefined : rooms.get(selected);
  // Read once: the move below asks the same of the selected room.
  const inside = room !== undefined && isInside(room);
  const walls = room && wallsOf(room);
  // A room just drawn keeps its handles in, so a finger just outside it starts the next one.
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
    if (addBand && !inside && away > reach.outside && away <= reach.addTo) return { kind: "add", areaId: selected };
  }

  // Stored rooms may overlap; the selected one is then the one to move.
  const areaId = inside ? selected : [...rooms].find(([id, shape]) => id !== selected && isInside(shape))?.[0];
  if (areaId === undefined) return { kind: "draw" };
  const nearby = areaId === selected ? walls! : wallsOf(rooms.get(areaId)!);
  if (nearby.some(({ distance }) => distance <= DRAW_DEPTH)) return { kind: "draw" };
  return { kind: areaId === selected ? "move" : "pan", areaId };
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

/** What a finger held here will do; none where a drag starts at once or a hold does nothing. */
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

/** The CSS cursor for the map; "" leaves MapLibre's own grab for a pan. */
export function zoneCursor(zone: PressZone, project: Project): string {
  switch (zone.kind) {
    case "side":
      return resizeCursor({ kind: "edge", index: 0 }, [project(zone.side.from), project(zone.side.to)]);
    case "corner": {
      const [first, second] = zone.sides;
      const [before, at, after] = [first.from, first.to, second.to].map(project);
      // The corner of a rectangle with these two sides, so its opposite corner is where `resizeCursor` looks.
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
