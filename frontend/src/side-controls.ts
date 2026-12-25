// The lengths of the selected shape as fields that take a typed size, and on a touch screen the grips that mark the walls that drag.

import type { Polygon, Position } from "geojson";
import { type Map as MapLibreMap, Marker } from "maplibre-gl";
import { type TypedSide, movedSide } from "./drag-gesture";
import { isSmall, placeLabels } from "./draft-labels";
import { type Editing, type SideActions, lengthButton, lengthField, showLength } from "./length-field";
import { type ResizeTarget, coarsePointer, type ScreenBox, type Size, screenShape, viewportOf } from "./screen";
import { type AxisSide, axisSides, edgeLengths, isAxisRectangle, sideHandles, sideLabels } from "./plan";
import type { PlanFrame } from "./site-frame";
import { type LatticeEdge, type Rings, type Side, axisOf, edgesOf, overlapAlong, sideAt } from "./lattice";
import { BUILDING } from "./areas";
import { planPill, planPillHeld } from "./styles";
import type { HassUnits } from "./units";

/** The selected room or outline whose sides show their lengths, with the frame and units they are built in. */
export interface SideRoom {
  areaId: string;
  name: string;
  footprint: Polygon;
  frame: PlanFrame;
  units: HassUnits;
  // The axis edges of the floor's other rooms: a length stays off a side it shares with one.
  roomEdges: readonly LatticeEdge[];
  outline: Rings | undefined; // of a room, whose walls on it stay
}

/** The Markers of the side controls. */
export interface SideControls {
  // The ends of the wall the open field will move.
  moving: [Position, Position] | undefined;
  /**
   * Moves each length to its side of a resize draft and counts it, as a plain label; the held edge's gets
   * a primary ring. Returns where the visible lengths now sit on the map.
   */
  follow(draft: Polygon, held: ResizeTarget): ScreenBox[];
  // Out of sight while a drag shows other shapes, and passed through by presses.
  hide(hidden: boolean): void;
  // Returns the side whose button had the focus.
  remove(): Side | undefined;
}

export interface SideOptions {
  map: MapLibreMap;
  room: SideRoom;
  editing: Editing | undefined;
  actions: SideActions;
  // Other rooms' label boxes on screen, in map container pixels, which the lengths keep clear of.
  avoid?: () => readonly ScreenBox[];
}

// Lies along its wall: 28 x 20 px on a wall across the screen, 20 x 28 px on one down it.
const gripStyle = (across: boolean) =>
  `${planPill}; width: ${across ? 28 : 20}px; height: ${across ? 20 : 28}px; padding: 0; border: 1.5px solid var(--primary-color)`;
// A control sits on the map, inside a Marker that would block focus; its presses, touches and keys stay
// its own, but a closed field's touches, which a hold on it needs. Mouse moves and releases still reach the map,
// so a move dragged across a control goes on.
const MAP_EVENTS = ["mousedown", "touchstart", "touchmove", "touchend", "click", "dblclick", "keydown"];

const marker = (map: MapLibreMap, control: HTMLElement, at: readonly number[]) => {
  const element = document.createElement("span");
  element.style.pointerEvents = control.style.pointerEvents;
  element.append(control);
  return new Marker({ element }).setLngLat(at as [number, number]).addTo(map);
};

// A span that only shows: a press on it is the map's.
const mark = (className: string, style: string) => {
  const element = Object.assign(document.createElement("span"), { className });
  element.style.cssText = `${style}; pointer-events: none`;
  return element;
};

/** An edge of the outer ring: what its control is. */
interface ShownSide {
  across: boolean; // over the screen, which its grip lies along
  place?: AxisSide; // on a rectangle, whose draft may start its ring at another corner
  shows: boolean; // a length; a rectangle shows each once
  typed?: TypedSide;
  drags: boolean;
}

// A room's walls along the site axes drag and take a typed length. Of the outline every edge of a single ring
// drags, but only a rectangle has a rule for which corners a typed length moves.
function sidesShown({ areaId, footprint, frame, outline, roomEdges }: SideRoom): ShownSide[] {
  const rings: Rings = frame.ringsOf(footprint);
  const isOutline = areaId === BUILDING;
  const rectangle = isAxisRectangle(frame, footprint);
  const places = rectangle ? axisSides(rings[0]) : [];
  const handles = rectangle ? sideHandles(rings[0], roomEdges) : [];
  return edgesOf(rings[0]).map(([from, to], edgeIndex) => {
    const straight = from[0] === to[0] || from[1] === to[1];
    const shows = !rectangle || handles[edgeIndex];
    const side = shows && straight && (rectangle || !isOutline) ? sideAt(rings, edgeIndex) : undefined;
    const wall = side && movedSide(rings, side, outline);
    return {
      across: from[1] === to[1],
      place: places[edgeIndex],
      shows,
      typed: wall && { side, wall },
      drags: isOutline ? rings.length === 1 : straight,
    };
  });
}

// The edge whose typed side runs the same way and has its middle nearest that of the edited one. It has to share
// some of its wall, unless a save just moved it.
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

/**
 * A Marker per length of the shape: on a rectangle one per axis, on the side of the pair that shares no
 * wall; else one per side. A side that takes a typed length is a field, any other a plain label.
 * `placeLabels` puts them outside their sides; on a shape under 60 px at the bottom and right, or the
 * sides opposite. An unmeasured map container gives no viewport, so nothing is flipped by its edge. A
 * finger also gets a grip on every wall that drags, hidden on a small shape.
 */
export function showSideControls({ map, room, editing, actions, avoid }: SideOptions): SideControls {
  const sides = sidesShown(room);
  const rectangle = sides[0].place !== undefined;
  const labels = sideLabels(room.frame, room.footprint, room.units);
  const open = editing && nearestEdge(editing, sides);
  if (open !== undefined) Object.assign(editing!, { side: sides[open].typed!.side, moved: false });
  const next = (back: boolean) => {
    const fields = sides.flatMap(({ typed }, edgeIndex) => (typed ? [edgeIndex] : []));
    const step = fields.indexOf(open!) + (back ? fields.length - 1 : 1);
    return fields.length > 1 ? sides[fields[step % fields.length]].typed!.side : undefined;
  };
  const openEdge = editing?.closed ? undefined : open;
  let field: ReturnType<typeof lengthField> | undefined;
  // By edge, with a hole where a side shows no length.
  const controls: (HTMLElement | undefined)[] = sides.map(({ shows, typed }, edgeIndex) => {
    if (!shows) return undefined;
    if (!typed) return mark("side-length", planPill);
    if (edgeIndex !== openEdge) return lengthButton(() => actions.edit(typed.side));
    field = lengthField(room.name, room.units, editing!, typed, edgeLengths(room.frame, room.footprint)[edgeIndex], actions, next);
    return field.element;
  });
  const markers = controls.map((control, edgeIndex) => {
    if (!control) return undefined;
    if (!control.style.pointerEvents) {
      const closed = control instanceof HTMLButtonElement;
      if (closed) {
        control.addEventListener("touchstart", () => (control.dataset.touched = ""));
        for (const type of ["touchend", "touchcancel"]) control.addEventListener(type, () => delete control.dataset.touched);
      }
      for (const type of MAP_EVENTS) {
        if (closed && type.startsWith("touch")) continue;
        control.addEventListener(type, (event) => {
          // A middle button drag pans from anywhere.
          if (type === "mousedown" && (event as MouseEvent).button === 1) return;
          // Undo and redo work from a focused length.
          if (control instanceof HTMLButtonElement && ((event as KeyboardEvent).ctrlKey || (event as KeyboardEvent).metaKey) && type === "keydown") return;
          event.stopPropagation();
        });
      }
    }
    return marker(map, control, labels[edgeIndex].at);
  });

  // With a mouse the wall itself says it drags.
  const grips = coarsePointer()
    ? sides.map(({ drags, across }, edgeIndex) => (drags ? marker(map, mark("side-grip", gripStyle(across)), labels[edgeIndex].at) : undefined))
    : [];
  // A length lies over a grip it meets, and the open field over the lengths.
  markers.forEach((each, edgeIndex) => each && (each.getElement().style.zIndex = edgeIndex === openEdge ? "2" : "1"));
  const all = [...markers, ...grips].filter((each) => each !== undefined);
  const endsOf = ({ from, to }: Side): [Position, Position] => [room.frame.fromLattice(from), room.frame.fromLattice(to)];
  let drawn = room.footprint;
  // A resize draft shows plain labels; the save builds the fields again.
  let plain = false;
  // Where each control stands for a draft: its text set, each measured, `placeLabels` asked for the spots.
  // `drawn` is the draft the map's own moves re-place.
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
    // In the room's own side order, which the draft's ring may not start with.
    const drawnIndex = (edgeIndex: number) => now.indexOf(labelOf(edgeIndex));
    // A rectangle's opposite sides are a pair that shows one length.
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
      viewport: viewportOf(map.getContainer()),
    }).sides;
    markers.forEach((each, edgeIndex) => {
      if (!each) return;
      // The rule may put a small shape's length on the opposite side of its pair.
      const stands = given[edgeIndex] ? edgeIndex : opposite(edgeIndex);
      // An open field always shows. A button lies on no corner or other wall, whose presses it would take.
      let offset = given[stands] ?? (edgeIndex === openEdge ? { x: 0, y: 0 } : undefined);
      if (offset && !plain && controls[edgeIndex] instanceof HTMLButtonElement) {
        const own = shape.sides[drawnIndex(stands)];
        const [x, y] = [own.midpoint.x + offset.x, own.midpoint.y + offset.y];
        const { width, height } = sizeOf(edgeIndex);
        const walls = shape.sides.filter((side) => side !== own).map(({ midpoint }) => midpoint);
        if ([...corners, ...walls].some((at) => Math.abs(at.x - x) < width / 2 && Math.abs(at.y - y) < height / 2)) offset = undefined;
      }
      each.setLngLat(labelOf(stands).at as [number, number]);
      each.setOffset(offset ? [offset.x, offset.y] : [0, 0]);
      each.getElement().style.visibility = offset ? "" : "hidden";
    });
    const small = isSmall(shape.box);
    grips.forEach((grip, edgeIndex) => {
      grip?.setLngLat(labelOf(edgeIndex).at as [number, number]);
      if (grip) grip.getElement().style.visibility = small ? "hidden" : "";
    });
    if (field?.error) keepOnMap(field.error);
  }
  // An error under a field near the edge of a phone would run off it.
  function keepOnMap(error: HTMLElement) {
    error.style.transform = "translateX(-50%)";
    const [own, view] = [error.getBoundingClientRect(), map.getContainer().getBoundingClientRect()];
    const shift = Math.max(view.left + 8 - own.left, 0) + Math.min(view.right - 8 - own.right, 0);
    error.style.transform = `translateX(calc(-50% + ${shift}px))`;
  }
  place(room.footprint);
  const onMove = () => place(drawn);
  map.on("move", onMove);
  field?.input.focus();
  if (editing?.selection) field?.input.setSelectionRange(...editing.selection);
  else field?.input.select();
  // Only when nothing else took it.
  if (editing?.closed && document.activeElement === document.body) controls[open!]?.focus();
  return {
    moving: openEdge === undefined ? undefined : endsOf(sides[openEdge].typed!.wall),
    follow(draft, held) {
      plain = true;
      controls.forEach((control, edgeIndex) => {
        // The open field too: the outline under it is moving, so it takes no size.
        if (!control || !(control instanceof HTMLButtonElement || control === field?.element)) return;
        control.style.cssText = planPill;
        if (held.kind === "edge" && held.index === edgeIndex) Object.assign(control.style, planPillHeld);
      });
      field = undefined;
      place(draft);
      const mapBox = map.getContainer().getBoundingClientRect();
      return controls.flatMap((control, edgeIndex) => {
        if (!control || markers[edgeIndex]!.getElement().style.visibility === "hidden") return [];
        const { left, top, width, height } = control.getBoundingClientRect();
        return [{ centre: { x: left + width / 2 - mapBox.left, y: top + height / 2 - mapBox.top }, size: { width, height } }];
      });
    },
    hide(hidden) {
      // Not on the Marker element, whose visibility `place` sets.
      for (const each of all) (each.getElement().firstElementChild as HTMLElement).style.visibility = hidden ? "hidden" : "";
    },
    remove() {
      if (field) editing!.selection = [field.input.selectionStart!, field.input.selectionEnd!];
      const focused = sides[controls.findIndex((control) => control instanceof HTMLButtonElement && control.matches(":focus"))]?.typed?.side;
      map.off("move", onMove);
      for (const each of all) {
        const control = each.getElement().firstElementChild as HTMLElement;
        if (!("touched" in control.dataset)) each.remove();
        else {
          // A touch's events stop at an element that left the page, and the map would never see the finger lift.
          control.style.visibility = "hidden";
          for (const type of ["touchend", "touchcancel"]) control.addEventListener(type, () => each.remove());
        }
      }
      return focused;
    },
  };
}
