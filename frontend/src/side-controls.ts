// The lengths of the selected shape as fields that take a typed size, and on a touch screen the grips that mark the walls that drag.
// Limit: an outline wall with a corner in line takes no typed size.

import type { Polygon, Position } from "geojson";
import { type Map as MapLibreMap, Marker } from "maplibre-gl";
import { type TypedSide, movedSide } from "./drag-gesture";
import { isSmall, placeLabels } from "./draft-labels";
import { type Editing, type SideActions, lengthButton, lengthField, showLength } from "./length-field";
import { type ResizeTarget, coarsePointer, type ScreenBox, type Size, screenShape, viewportOf } from "./screen";
import { type AxisSide, axisSides, edgeLengths, isAxisRectangle, sideHandles, sideLabels } from "./plan";
import type { PlanFrame } from "./site-frame";
import { type LatticeEdge, type Rings, type Side, axisOf, edgesOf, lengthOf, overlapAlong, sideAt } from "./lattice";
import { BUILDING } from "./areas";
import { planPill, planPillHeld } from "./styles";
import type { HassUnits } from "./units";

export interface SideRoom {
  areaId: string;
  name: string;
  footprint: Polygon;
  frame: PlanFrame;
  units: HassUnits;
  roomEdges: readonly LatticeEdge[];
  outline: Rings | undefined;
}

export interface SideControls {
  moving: [Position, Position] | undefined;
  typing: Side | undefined;
  follow(draft: Polygon, held: ResizeTarget): ScreenBox[];
  place(): void;
  hide(hidden: boolean): void;
  remove(): Side | undefined;
}

export interface SideOptions {
  map: MapLibreMap;
  room: SideRoom;
  editing: Editing | undefined;
  actions: SideActions;
  avoid?: () => readonly ScreenBox[];
}

const GRIP_LONG_PX = 28;
const GRIP_ACROSS_PX = 20;
const gripStyle = (across: boolean) =>
  `${planPill}; width: ${across ? GRIP_LONG_PX : GRIP_ACROSS_PX}px; height: ${across ? GRIP_ACROSS_PX : GRIP_LONG_PX}px; padding: 0; border: 1.5px solid var(--primary-color)`;
// Mouse moves and releases are not listed, so a drag goes on across a control.
const MAP_EVENTS = ["mousedown", "touchstart", "touchmove", "touchend", "click", "dblclick", "keydown"];

const marker = (map: MapLibreMap, control: HTMLElement, at: readonly number[]) => {
  const element = document.createElement("span");
  element.style.pointerEvents = control.style.pointerEvents;
  element.append(control);
  return new Marker({ element }).setLngLat(at as [number, number]).addTo(map);
};

const keepEventsFromMap = (control: HTMLElement) => {
  const closed = control instanceof HTMLButtonElement;
  if (closed) {
    control.addEventListener("touchstart", () => (control.dataset.touched = ""));
    for (const type of ["touchend", "touchcancel"]) control.addEventListener(type, () => delete control.dataset.touched);
  }
  for (const type of MAP_EVENTS) {
    if (closed && type.startsWith("touch")) continue;
    control.addEventListener(type, (event) => {
      if (type === "mousedown" && (event as MouseEvent).button === 1) return;
      if (control instanceof HTMLButtonElement && ((event as KeyboardEvent).ctrlKey || (event as KeyboardEvent).metaKey) && type === "keydown") return;
      event.stopPropagation();
    });
  }
};

const mark = (className: string, style: string) => {
  const element = Object.assign(document.createElement("span"), { className });
  element.style.cssText = `${style}; pointer-events: none`;
  return element;
};

interface ShownSide {
  across: boolean;
  place?: AxisSide;
  shows: boolean;
  typed?: TypedSide;
  drags: boolean;
}

function sidesShown({ areaId, footprint, frame, outline, roomEdges }: Omit<SideRoom, "name" | "units">): ShownSide[] {
  const rings: Rings = frame.ringsOf(footprint);
  const isOutline = areaId === BUILDING;
  // A corner drag can slant the outline, so it is no box here: every wall shows its own length.
  const rectangle = !isOutline && isAxisRectangle(frame, footprint);
  const places = rectangle ? axisSides(rings[0]) : [];
  const handles = rectangle ? sideHandles(rings[0], roomEdges) : [];
  return edgesOf(rings[0]).map(([from, to], edgeIndex) => {
    const straight = from[0] === to[0] || from[1] === to[1];
    const shows = !rectangle || handles[edgeIndex];
    const drags = isOutline ? rings.length === 1 : straight;
    const side = shows && straight && drags ? sideAt(rings, edgeIndex) : undefined;
    const wall = side && movedSide(rings, side, outline);
    const whole = !isOutline || (side && lengthOf([side.from, side.to]) === lengthOf([from, to]));
    return {
      across: from[1] === to[1],
      place: places[edgeIndex],
      shows,
      typed: wall && whole ? { side, wall } : undefined,
      drags,
    };
  });
}

export const outlineTakesLength = (frame: PlanFrame, outline: Polygon) =>
  outline.coordinates.length === 1 && sidesShown({ areaId: BUILDING, footprint: outline, frame, outline: undefined, roomEdges: [] }).some(({ typed }) => typed);

const nearestEdge = ({ side, moved }: Editing, sides: readonly ShownSide[]) => {
  const off = (other: Side) => Math.hypot(other.from[0] + other.to[0] - side.from[0] - side.to[0], other.from[1] + other.to[1] - side.from[1] - side.to[1]);
  let best: number | undefined;
  sides.forEach(({ typed }, index) => {
    const other = typed?.side;
    if (!other || axisOf(other).across !== axisOf(side).across || !(moved || overlapAlong([side.from, side.to], [other.from, other.to]) > 0)) return;
    if (best === undefined || off(other) < off(sides[best].typed!.side)) best = index;
  });
  return best;
};

const neighbouringField = (sides: readonly ShownSide[], open: number, back: boolean) => {
  const fields = sides.flatMap(({ typed }, edgeIndex) => (typed ? [edgeIndex] : []));
  const step = fields.indexOf(open) + (back ? fields.length - 1 : 1);
  return fields.length > 1 ? sides[fields[step % fields.length]].typed!.side : undefined;
};

const coversAny = ({ centre, size }: ScreenBox, points: readonly { x: number; y: number }[]) =>
  points.some((at) => Math.abs(at.x - centre.x) < size.width / 2 && Math.abs(at.y - centre.y) < size.height / 2);

function keepOnMap(map: MapLibreMap, error: HTMLElement) {
  error.style.transform = "translateX(-50%)";
  const [own, view] = [error.getBoundingClientRect(), map.getContainer().getBoundingClientRect()];
  const shift = Math.max(view.left + 8 - own.left, 0) + Math.min(view.right - 8 - own.right, 0);
  error.style.transform = `translateX(calc(-50% + ${shift}px))`;
}

function visibleBoxes(map: MapLibreMap, controls: readonly (HTMLElement | undefined)[], markers: readonly (Marker | undefined)[]): ScreenBox[] {
  const mapBox = map.getContainer().getBoundingClientRect();
  return controls.flatMap((control, edgeIndex) => {
    if (!control || markers[edgeIndex]!.getElement().style.visibility === "hidden") return [];
    const { left, top, width, height } = control.getBoundingClientRect();
    return [{ centre: { x: left + width / 2 - mapBox.left, y: top + height / 2 - mapBox.top }, size: { width, height } }];
  });
}

function removeControl(each: Marker) {
  const control = each.getElement().firstElementChild as HTMLElement;
  if (!("touched" in control.dataset)) {
    each.remove();
    return;
  }
  // A touch's events stop at an element that left the page, and the map would never see the finger lift.
  control.style.visibility = "hidden";
  for (const type of ["touchend", "touchcancel"]) control.addEventListener(type, () => each.remove());
}

export function showSideControls({ map, room, editing, actions, avoid }: SideOptions): SideControls {
  const sides = sidesShown(room);
  const rectangle = sides[0].place !== undefined;
  const labels = sideLabels(room.frame, room.footprint, room.units);
  const open = editing && nearestEdge(editing, sides);
  if (open !== undefined) Object.assign(editing!, { side: sides[open].typed!.side, moved: false });
  const next = (back: boolean) => neighbouringField(sides, open!, back);
  const openEdge = editing?.closed ? undefined : open;
  let field: ReturnType<typeof lengthField> | undefined;
  const controls: (HTMLElement | undefined)[] = sides.map(({ shows, typed }, edgeIndex) => {
    if (!shows) return undefined;
    if (!typed) return mark("side-length", planPill);
    if (edgeIndex !== openEdge) return lengthButton((text) => actions.edit(typed.side, text));
    field = lengthField(room.name, room.units, editing!, typed, edgeLengths(room.frame, room.footprint)[edgeIndex], actions, next);
    return field.element;
  });
  const markers = controls.map((control, edgeIndex) => {
    if (!control) return undefined;
    if (!control.style.pointerEvents) keepEventsFromMap(control);
    return marker(map, control, labels[edgeIndex].at);
  });

  const grips = coarsePointer()
    ? sides.map(({ drags, across }, edgeIndex) => (drags ? marker(map, mark("side-grip", gripStyle(across)), labels[edgeIndex].at) : undefined))
    : [];
  markers.forEach((each, edgeIndex) => each && (each.getElement().style.zIndex = edgeIndex === openEdge ? "2" : "1"));
  const all = [...markers, ...grips].filter((each) => each !== undefined);
  const endsOf = ({ from, to }: Side): [Position, Position] => [room.frame.fromLattice(from), room.frame.fromLattice(to)];
  let drawn = room.footprint;
  let plain = false;
  function place(draft: Polygon) {
    drawn = draft;
    const draftPlaces = rectangle ? axisSides(room.frame.ringsOf(draft)[0]) : [];
    const now = sideLabels(room.frame, draft, room.units);
    const labelOf = (edgeIndex: number) => now[rectangle ? draftPlaces.indexOf(sides[edgeIndex].place!) : edgeIndex];
    controls.forEach((control, edgeIndex) => {
      if (!control || control === field?.element) return;
      const { text } = labelOf(edgeIndex);
      if (plain || !(control instanceof HTMLButtonElement)) {
        control.textContent = text;
        return;
      }
      showLength(control, sides[edgeIndex].typed!.side, room.name, text);
    });
    const corners = draft.coordinates[0].slice(0, -1).map((corner) => map.project(corner as [number, number]));
    const shape = screenShape(corners);
    const drawnIndex = (edgeIndex: number) => now.indexOf(labelOf(edgeIndex));
    const opposite = (edgeIndex: number) => (rectangle ? (edgeIndex + 2) % 4 : edgeIndex);
    const sizeOf = (edgeIndex: number): Size => {
      const control = (controls[edgeIndex] ?? controls[opposite(edgeIndex)])!;
      return { width: control.offsetWidth, height: control.offsetHeight };
    };
    const given = placeLabels({
      sides: controls.map((_, edgeIndex) => shape.sides[drawnIndex(edgeIndex)]),
      sideSizes: controls.map((_, edgeIndex) => sizeOf(edgeIndex)),
      box: shape.box,
      area: { centre: shape.centre, size: { width: 0, height: 0 } },
      controls: avoid?.(),
      open: field && openEdge,
      viewport: viewportOf(map.getContainer()),
    }).sides;
    markers.forEach((each, edgeIndex) => {
      if (!each) return;
      const stands = given[edgeIndex] ? edgeIndex : opposite(edgeIndex);
      let offset = given[stands] ?? (edgeIndex === openEdge ? { x: 0, y: 0 } : undefined);
      if (offset && !plain && controls[edgeIndex] instanceof HTMLButtonElement) {
        const own = shape.sides[drawnIndex(stands)];
        const [x, y] = [own.midpoint.x + offset.x, own.midpoint.y + offset.y];
        const { width, height } = sizeOf(edgeIndex);
        const walls = shape.sides.filter((side) => side !== own).map(({ midpoint }) => midpoint);
        if (coversAny({ centre: { x, y }, size: { width, height } }, [...corners, ...walls])) offset = undefined;
      }
      each.setLngLat(labelOf(stands).at as [number, number]);
      each.setOffset(offset ? [offset.x, offset.y] : [0, 0]);
      each.getElement().style.visibility = offset ? "" : "hidden";
    });
    const small = isSmall(shape.box);
    grips.forEach((grip, edgeIndex) => {
      if (!grip) return;
      grip.setLngLat(labelOf(edgeIndex).at as [number, number]);
      const { edge } = shape.sides[drawnIndex(edgeIndex)];
      const short = Math.hypot(edge.x, edge.y) < GRIP_LONG_PX + GRIP_ACROSS_PX;
      grip.getElement().style.visibility = small || short ? "hidden" : "";
    });
    if (field?.error) keepOnMap(map, field.error);
  }
  place(room.footprint);
  const onMove = () => place(drawn);
  map.on("move", onMove);
  field?.input.focus();
  if (editing?.selection) field?.input.setSelectionRange(...editing.selection);
  else field?.input.select();
  if (editing?.closed && document.activeElement === document.body) controls[open!]?.focus();
  const fields = sides.flatMap(({ typed }) => (typed ? [typed.side] : []));
  return {
    place: onMove,
    typing: fields.find((side) => axisOf(side).along === 0) ?? fields[0],
    moving: openEdge === undefined ? undefined : endsOf(sides[openEdge].typed!.wall),
    follow(draft, held) {
      plain = true;
      controls.forEach((control, edgeIndex) => {
        if (!control || !(control instanceof HTMLButtonElement || control === field?.element)) return;
        control.style.cssText = planPill;
        if (held.kind === "edge" && held.index === edgeIndex) Object.assign(control.style, planPillHeld);
      });
      field = undefined;
      place(draft);
      return visibleBoxes(map, controls, markers);
    },
    hide(hidden) {
      for (const each of all) (each.getElement().firstElementChild as HTMLElement).style.visibility = hidden ? "hidden" : "";
    },
    remove() {
      if (field) editing!.selection = [field.input.selectionStart!, field.input.selectionEnd!];
      const focused = sides[controls.findIndex((control) => control instanceof HTMLButtonElement && control.matches(":focus"))]?.typed?.side;
      map.off("move", onMove);
      all.forEach(removeControl);
      return focused;
    },
  };
}
