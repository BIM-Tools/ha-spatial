// Turns mouse input and keys on the map into drags of rooms, outline corners and handles, and room picks, so the room editor only edits and saves.

import type { Polygon, Position } from "geojson";
import type { MapMouseEvent, Map as MapLibreMap } from "maplibre-gl";
import { BUILDING } from "./areas";
import { CornerRing } from "./corner-ring";
import { type DragGesture, dragGesture, floorPlanOf } from "./drag-gesture";
import { DraftPreview } from "./drag-preview";
import { isResizable, resizePolygon, resizeTargetAt } from "./edge-drag";
import { sidesOf, type LatticePoint } from "./lattice";
import type { LayerColours } from "./map-paint";
import { mapBearing } from "./map-view";
import { isAxisRectangle, reshapeChange } from "./plan";
import { PointerHint } from "./pointer-hint";
import { PointerSnap, type Snapping, coarsePointer, snapRadiusPx } from "./pointer-snap";
import { type PressZone, zoneAt, zoneCursor, zoneHint } from "./press-zone";
import { type FloorPlan, type Gesture, type NoChange, type Outcome, applyGesture, isRefusal } from "./room-push";
import { rectangle } from "./room-shape";
import { type Pixel, type ResizeTarget, resizeCursor, type ScreenBox } from "./screen";
import type { PlanFrame } from "./site-frame";
import type { SnapOptions } from "./snap";
import { type HassUnits, type Refusal, isUsCustomary } from "./units";

/** A shape a resize holds: the Building's outline. */
export interface ActiveRoom {
  areaId: string;
  footprint: Polygon;
}

/** The editor's state as the interaction reads it at each event. */
export interface EditorSnapshot {
  readonly aligning: boolean;
  readonly floorPicked: boolean;
  readonly saving: boolean;
  // A room with a shape on the floor, or the Building.
  readonly selected: string | undefined;
  readonly addBand: boolean;
  // The room the next box draws; undefined when every room has a shape.
  readonly next: string | undefined;
  readonly siteBearing: number;
  readonly siteFrame: PlanFrame | undefined;
  readonly units: HassUnits;
  readonly nameOf: (areaId: string) => string;
  // The current floor's areas, and every footprint with the outline under BUILDING: what a gesture snaps to.
  readonly floorAreaIds: readonly string[];
  readonly footprints: ReadonlyMap<string, Polygon>;
  // The map's building while no outline is stored: it snaps after the rooms and the outline, and stops nothing.
  readonly mapGuide: Polygon | undefined;
  // The Building's pill is pressed without an outline: clicks place its corners.
  readonly outlineByCorners: boolean;
}

export interface BoxInteractionCallbacks {
  readonly snapshot: () => EditorSnapshot;
  // In the frame the drag started in, as is every shape below.
  readonly onDrop: (outcome: Outcome, frame: PlanFrame) => void;
  // The outcome of a drag in progress; undefined shows the stored shapes again.
  readonly onPreview: (outcome: Outcome | undefined, frame: PlanFrame) => void;
  // What `dragging` or `ringOpen` says may have changed.
  readonly onStateChanged: () => void;
  readonly onRefused: (refusal: Refusal) => void;
  readonly onResize: (outline: ActiveRoom, resized: Polygon, frame: PlanFrame) => void;
  // Each move of an outline handle, from the first that leaves the press, with what is held and the
  // draft; undefined when it ends. The draft shows only its area, so the side controls count the lengths;
  // the reply is where those controls now sit on screen, so the area label keeps clear of them.
  readonly onResizing: (resizing: { target: ResizeTarget; draft: Polygon } | undefined) => readonly ScreenBox[];
  // A click: the room under it, or undefined on empty floor.
  readonly onPickRoom: (areaId: string | undefined) => void;
  // A click on the first corner closes the ring; false refuses it and keeps the ring open.
  readonly onRing: (corners: readonly LatticePoint[], frame: PlanFrame) => boolean;
  // A hover found another cursor, a frame after the pointer moved.
  readonly onCursor: () => void;
}

// A drag of a room, or of a box, from its press: the zone and the shapes it started with stay fixed.
interface Drag extends Snapping {
  zone: PressZone;
  areaId: string;
  plan: FloorPlan;
  press: [number, number];
  pressPixel: Pixel;
  moved: boolean;
  // The pointer the next animation frame reads.
  pointer?: { pixel: Pixel; free: boolean };
  // The last gesture applied, so a pointer that snaps to the same one costs nothing.
  gesture?: string;
  // The preview in force, shown again after a reload has drawn the stored shapes over it.
  shown?: Outcome;
  result: Outcome | NoChange;
}

interface Resize extends Snapping {
  room: ActiveRoom;
  target: ResizeTarget;
  // From the pointer to the grabbed edge or corner, so it does not jump to the pointer.
  offset: [number, number];
  press: Pixel;
  moved: boolean;
}

// The outline is never a box: it is drawn by its corners.
const roomToDraw = (next: string | undefined) => (next === BUILDING ? undefined : next);

const DRAG_MIN_PX = 5;

export class BoxInteraction {
  private readonly _ring: CornerRing;
  private readonly _snap: PointerSnap;
  private readonly _preview: DraftPreview;
  private readonly _hint: PointerHint;
  private _drag?: Drag;
  private _resize?: Resize;
  // A press made while a save ran, which becomes its drag when the save ends.
  private _waiting?: { press: Pixel; free: boolean };
  private _endPan?: () => void;
  private _dragFrame?: number;
  // The latest pointer of a held drag, where a release outside the map lands.
  private _held?: Pixel;
  // The last press became a drag, or was cancelled, so the click that may follow it is none.
  private _dragged = false;
  private _spaceHeld = false;
  // Alt was held during a drag, so its release must not reach the browser either.
  private _altInMove = false;
  private _cursor = "";
  // The latest pointer of a hover, read once per animation frame.
  private _hoverEvent?: MapMouseEvent;
  private _hoverFrame?: number;

  constructor(
    private readonly _map: MapLibreMap,
    private readonly _callbacks: BoxInteractionCallbacks,
  ) {
    this._snap = new PointerSnap(_map, _callbacks.snapshot);
    this._preview = new DraftPreview(_map, _callbacks.snapshot);
    this._hint = new PointerHint(_map.getContainer());
    this._ring = new CornerRing(this._snap, {
      onRing: _callbacks.onRing,
      onCornersChanged: _callbacks.onStateChanged,
      draw: (draft) => this._preview.show(draft),
    });
    _map.on("mousedown", this._down);
    _map.on("mousemove", this._move);
    _map.on("mouseup", this._up);
    _map.on("click", this._click);
    _map.on("mouseout", this._out);
    this.modeChanged();
  }

  destroy() {
    this.cancel();
    this._endPan?.();
    this._listenToKeys(false);
    this._map.off("mousedown", this._down);
    this._map.off("mousemove", this._move);
    this._map.off("mouseup", this._up);
    this._map.off("click", this._click);
    this._map.off("mouseout", this._out);
  }

  addLayers(colours: LayerColours) {
    this._preview.addLayers(colours);
    this._snap.addLayers(colours);
  }

  cancel() {
    if (this._waiting) {
      this.release(this._held!, false);
      this._dragged = true;
    }
    this.clearHover();
    this._ring.clear();
    this._preview.show(undefined);
    const [drag, resize] = [this._drag, this._resize];
    if (!drag && !resize) return;
    this._dragged = true;
    this._resize = undefined;
    this._endDrag();
    if (drag) this._callbacks.onPreview(undefined, drag.frame);
    if (resize?.moved) this._callbacks.onResizing(undefined);
    if (drag?.moved || resize?.moved) this._callbacks.onStateChanged();
  }

  keepShape(shape: Polygon) {
    if (this._drag || this._ring.open) return;
    this._preview.keep(shape);
  }

  dropShape() {
    this._preview.dropKept();
  }

  // Also called on a floor change, since All does not edit.
  modeChanged() {
    this.cancel();
    this._spaceHeld = false;
    this._listenToKeys(this._editable());
    this._applyInput();
  }

  // Boxes run along the site axes, so the map must be flat and turned to them.
  private _applyInput() {
    const map = this._map;
    if (this._editable()) {
      map.jumpTo({ bearing: mapBearing(this._callbacks.snapshot().siteBearing), pitch: 0 });
      map.dragRotate.disable();
      map.touchZoomRotate.disableRotation();
      map.touchPitch.disable();
    } else {
      map.dragRotate.enable();
      map.touchZoomRotate.enableRotation();
      map.touchPitch.enable();
    }
  }

  // Align picks a wall on the map, and All is a view only.
  private _editable({ aligning, floorPicked } = this._callbacks.snapshot()) {
    return floorPicked && !aligning;
  }

  private _drawsCorners() {
    return this._editable() && this._callbacks.snapshot().outlineByCorners;
  }

  private _listenToKeys(listen: boolean) {
    if (listen) {
      window.addEventListener("keydown", this._key);
      window.addEventListener("keyup", this._key);
      window.addEventListener("blur", this._blur);
    } else {
      window.removeEventListener("keydown", this._key);
      window.removeEventListener("keyup", this._key);
      window.removeEventListener("blur", this._blur);
    }
  }

  private _key = (event: KeyboardEvent) => {
    if (event.composedPath()[0] instanceof HTMLInputElement) return;
    const dragging = this.holding || Boolean(this._waiting);
    // Firefox on Windows opens its menu bar when Alt is released alone; a drag made with Alt keeps
    // it from doing so until Alt is released, also after the mouse.
    if (event.key === "Alt") {
      if (dragging && event.type === "keydown") this._altInMove = true;
      if (this._editable() || this._altInMove) event.preventDefault();
      if (event.type === "keyup") this._altInMove = false;
    }
    // On an open ring Escape takes back the last corner, once per press.
    if (event.key === "Escape" && event.type === "keydown" && !this.dropCorner()) this.cancel();
    if (event.key !== " ") return;
    // Keeps Space from pressing the focused toolbar button.
    event.preventDefault();
    const held = event.type === "keydown";
    if (held === this._spaceHeld) return;
    this._spaceHeld = held;
    if (!held) return;
    if (dragging) this.cancel();
    this.clearHover();
  };

  // A release or a keyup that happens in another window never arrives.
  private _blur = () => {
    if (this.holding || this._waiting) this.cancel();
    this._spaceHeld = false;
  };

  private _down = (event: MapMouseEvent) => {
    const { button, altKey } = event.originalEvent;
    if (button === 1) this._startPan(event);
    if (button !== 0 || !this._editable()) return;
    this._dragged = false;
    if (this._spaceHeld) return;
    this._hideHints();
    if (this._callbacks.snapshot().saving) {
      this._waiting = { press: event.point, free: altKey };
      this._hold(event.point, altKey);
    } else if (!this._take(event.point, altKey)) return;
    // Keeps MapLibre from panning the map under the drag.
    event.preventDefault();
  };

  private _take(pixel: Pixel, free: boolean): boolean {
    const frame = this._callbacks.snapshot().siteFrame;
    // Until the first site reply there is no lattice to draw on. Corners are placed by clicks alone.
    if (!frame || this._drawsCorners()) return false;
    const handle = this._resizeTarget(pixel);
    return handle ? this._startResize(handle, pixel, free) : this._startDrag(this._zoneAt(pixel, frame), pixel, free);
  }

  /** Turns a press made while a save ran, if still held, into its drag from the press point on the plan as it is now. */
  resume() {
    const waiting = this._waiting;
    if (!waiting) return;
    const pointer = this._held!;
    this._waiting = undefined;
    this._unhold();
    if (this._editable() && this._take(waiting.press, waiting.free)) this.dragTo(pointer, waiting.free);
  }

  /** Shows the preview of a held drag again, after a reload has drawn the stored shapes. */
  showPreview() {
    if (this._drag?.shown) this._callbacks.onPreview(this._drag.shown, this._drag.frame);
  }

  // MapLibre pans with the left button only.
  private _startPan(event: MapMouseEvent) {
    // Keeps the browser's autoscroll from starting.
    event.originalEvent.preventDefault();
    this._endPan?.();
    let { clientX, clientY } = event.originalEvent;
    const pan = (move: MouseEvent) => {
      // A release in another window never arrives.
      if (!(move.buttons & 4)) return end();
      this._map.panBy([clientX - move.clientX, clientY - move.clientY], { duration: 0 });
      ({ clientX, clientY } = move);
    };
    const end = () => {
      window.removeEventListener("mousemove", pan);
      window.removeEventListener("mouseup", end);
    };
    window.addEventListener("mousemove", pan);
    window.addEventListener("mouseup", end);
    this._endPan = end;
  }

  // Whether the press is one a drag takes; a pan is left to the map.
  private _startDrag(zone: PressZone, pixel: Pixel, free: boolean): boolean {
    const state = this._callbacks.snapshot();
    const { siteFrame: frame, next } = state;
    const areaId = zone.kind === "pan" ? undefined : zone.kind === "draw" ? roomToDraw(next) : zone.areaId;
    if (!frame || areaId === undefined) return false;
    this._snap.clear();
    this._drag = {
      ...(zone.kind === "draw" || zone.kind === "add" ? this._snap.drawSnapping(frame) : this._snap.snapping(frame, areaId)),
      zone,
      areaId,
      plan: this._floorPlan(frame, state),
      press: this._snap.latticeAt(pixel, frame),
      pressPixel: pixel,
      moved: false,
      result: "unchanged",
    };
    this._cursor = zoneCursor(zone, this._projectOn(frame));
    this._hold(pixel, free);
    return true;
  }

  private _hold(pixel: Pixel, free: boolean) {
    // Also drops a hover still waiting for its frame, which would draw over the press.
    this._stopHover();
    this._hideHints();
    this._held = pixel;
    if (free) this._altInMove = true;
    window.addEventListener("mouseup", this._upOutside);
  }

  private _unhold() {
    window.removeEventListener("mouseup", this._upOutside);
    this._held = undefined;
  }

  // Inside the map its own `mouseup` has ended the drag before this one arrives.
  private _upOutside = (event: MouseEvent) => {
    if (event.button === 0 && this._held) this.release(this._held, event.altKey);
  };

  /** Presses the side of the selected shape that starts at corner `edgeIndex`, as a side control does; false when none can be held. */
  pressSide(edgeIndex: number, pixel: Pixel, free: boolean): boolean {
    const { selected, saving, siteFrame: frame, footprints } = this._callbacks.snapshot();
    const footprint = selected === undefined ? undefined : footprints.get(selected);
    if (!this._editable() || saving || !frame || !footprint) return false;
    this._dragged = false;
    if (selected === BUILDING) return this._startResize({ kind: "edge", index: edgeIndex }, pixel, free);
    const rings = frame.ringsOf(footprint);
    const ends = [rings[0][edgeIndex], rings[0][(edgeIndex + 1) % rings[0].length]];
    const side = sidesOf(rings).find(({ from, to }) => ends.every((end) => [from, to].some(([x, y]) => x === end[0] && y === end[1])));
    return Boolean(side) && this._startDrag({ kind: "side", areaId: selected!, side: side! }, pixel, free);
  }

  /** Follows the pointer of a held drag once it is a few pixels from the press; nothing when none is held. */
  dragTo(pixel: Pixel, free: boolean) {
    if (this.holding || this._waiting) this._held = pixel;
    if (this._waiting) this._waiting.free = free;
    if (this._resize) this._resizeTo(pixel, free);
    const drag = this._drag;
    if (!drag || (!drag.moved && !this._left(drag.pressPixel, pixel))) return;
    if (!drag.moved) {
      drag.moved = true;
      this._callbacks.onStateChanged();
    }
    const scheduled = drag.pointer !== undefined;
    drag.pointer = { pixel, free };
    if (!scheduled) this._dragFrame = requestAnimationFrame(this._step);
  }

  private _left(press: Pixel, pixel: Pixel) {
    return Math.hypot(pixel.x - press.x, pixel.y - press.y) >= DRAG_MIN_PX;
  }

  /** Ends a held drag and says whether the press became one; a press that did not move saves nothing. */
  release(pixel: Pixel, free: boolean): boolean {
    if (this._waiting) {
      // Released before the save ended: a drag does nothing, a click still picks a room.
      this._dragged = this._left(this._waiting.press, pixel);
      this._waiting = undefined;
      this._unhold();
    }
    if (this._resize) return this._endResize(pixel, free);
    const drag = this._drag;
    if (!drag) return false;
    if (drag.moved) {
      drag.pointer = { pixel, free };
      this._step();
    }
    this._endDrag();
    if (!drag.moved) return false;
    this._callbacks.onStateChanged();
    this._dragged = true;
    const { result, frame } = drag;
    if (typeof result !== "string") {
      this._callbacks.onDrop(result, frame);
      return true;
    }
    this._callbacks.onPreview(undefined, frame);
    if (isRefusal(result)) this._callbacks.onRefused(result);
    return true;
  }

  private _endDrag() {
    if (this._dragFrame !== undefined) cancelAnimationFrame(this._dragFrame);
    this._unhold();
    this._drag = undefined;
    this._preview.show(undefined);
    this._snap.clear();
    this._cursor = "";
  }

  private _step = () => {
    const drag = this._drag;
    const pointer = drag?.pointer;
    if (!drag || !pointer) return;
    drag.pointer = undefined;
    const { zone, areaId, frame, plan, press, candidates } = drag;
    const at = this._snap.latticeAt(pointer.pixel, frame);
    const options = this._snap.options(pointer.pixel, pointer.free, drag);
    const dragged = dragGesture({ zone, areaId, press, pointer: at, plan, candidates, options, alt: pointer.free })!;
    const key = JSON.stringify(dragged.gesture);
    if (key !== drag.gesture) {
      drag.gesture = key;
      const result = applyGesture(plan, dragged.gesture);
      // An unstorable gesture leaves the last outcome standing.
      if (result !== "unstorable") {
        drag.result = result;
        this._showResult(drag, dragged.gesture);
      }
    }
    this._showDragSnap(drag, dragged, at, options);
  };

  private _showResult(drag: Drag, gesture: Gesture) {
    const { frame, result } = drag;
    const drawing = gesture.kind === "box";
    if (typeof result === "string") {
      drag.shown = undefined;
      this._callbacks.onPreview(undefined, frame);
      if (!drawing) return this._preview.show(undefined);
      const { start, end } = gesture;
      // A box under one grid step shows only its start, as a dot.
      if ([0, 1].some((axis) => Math.abs(end[axis] - start[axis]) < frame.unitsPerStep)) {
        return this._preview.show({ type: "Point", coordinates: frame.fromLattice(start) });
      }
      return this._preview.show(frame.polygonOf(rectangle(start, end)), { frame, apart: result !== "unchanged", drawing });
    }
    drag.shown = result;
    this._callbacks.onPreview(result, frame);
    this._preview.drag(result, { plan: drag.plan, frame, drawing });
  }

  // A box lights what its end corner rests on, a room what its own corners do.
  private _showDragSnap(drag: Drag, { gesture, sources }: DragGesture, pointer: [number, number], options: SnapOptions) {
    const { areaId, plan, result } = drag;
    const start = plan.rooms.get(areaId);
    const now = typeof result === "string" ? start : (result.shapes.get(areaId) ?? start);
    const points = gesture.kind === "box" ? [gesture.end] : (now?.flat() ?? []);
    this._snap.show(drag, { sources, points, pointer, options, own: start });
  }

  private _move = (event: MapMouseEvent) => {
    if (this.holding || this._waiting) this.dragTo(event.point, event.originalEvent.altKey);
    else this._scheduleHover(event);
  };

  private _up = (event: MapMouseEvent) => {
    if (event.originalEvent.button === 0) this.release(event.point, event.originalEvent.altKey);
  };

  private _zoneAt(pixel: Pixel, frame: PlanFrame, state = this._callbacks.snapshot()): PressZone {
    const { selected, addBand } = state;
    const { rooms } = this._floorPlan(frame, state);
    return zoneAt({ pixel, coarse: coarsePointer(), rooms, selected, addBand, project: this._projectOn(frame) });
  }

  private _floorPlan(frame: PlanFrame, { floorAreaIds, footprints, units }: EditorSnapshot): FloorPlan {
    return floorPlanOf(frame, floorAreaIds, footprints, isUsCustomary(units));
  }

  private _projectOn(frame: PlanFrame) {
    return (point: LatticePoint): Pixel => this._map.project(frame.fromLattice(point) as [number, number]);
  }

  // Leaving the map ends a hover, not a drag or a ring of corners in progress.
  private _out = () => {
    if (this._drag || this._resize || this._ring.open) return;
    this.clearHover();
  };

  /** Whether a room, a box, an edge or a corner is held, from its press to its release. */
  get holding() {
    return Boolean(this._drag || this._resize);
  }

  /** Whether a held drag has left its press, so it changes what is on the map. */
  get dragging() {
    return Boolean(this._drag?.moved || this._resize?.moved);
  }

  /** Whether the outline's corners are being placed, so Undo and Escape take back the last one. */
  get ringOpen() {
    return this._ring.open;
  }

  dropCorner(): boolean {
    return this._ring.dropCorner();
  }

  /** The CSS cursor for what a press here would do, or what is held; "" leaves the map's own. */
  get cursor(): string {
    return this._cursor;
  }

  private _startResize(target: ResizeTarget, pixel: Pixel, free: boolean): boolean {
    const { siteFrame: frame, footprints } = this._callbacks.snapshot();
    const footprint = footprints.get(BUILDING);
    if (!frame || !footprint || !isResizable(frame, footprint, true)) return false;
    const [anchorX, anchorY] = frame.toLattice(footprint.coordinates[0][target.index]);
    const [x, y] = this._snap.latticeAt(pixel, frame);
    this._resize = {
      // The outline's corners line up with the rooms' corners as drawn corners do.
      ...this._snap.drawSnapping(frame, BUILDING),
      room: { areaId: BUILDING, footprint },
      target,
      offset: [anchorX - x, anchorY - y],
      press: pixel,
      moved: false,
    };
    this._cursor = this._cursorOf(target);
    this._hold(pixel, free);
    return true;
  }

  // The corner, else the edge, of the selected Building's outline within the snap radius of a pixel.
  private _resizeTarget(pixel: Pixel, { selected, saving, siteFrame: frame, footprints } = this._callbacks.snapshot()): ResizeTarget | undefined {
    const footprint = footprints.get(BUILDING);
    if (selected !== BUILDING || saving || !frame || !footprint || !isResizable(frame, footprint, true)) return undefined;
    const project = (position: Position) => this._map.project(position as [number, number]);
    return resizeTargetAt(pixel, footprint, project, snapRadiusPx());
  }

  private _resizeTo(pixel: Pixel, free: boolean) {
    const resize = this._resize!;
    if (!resize.moved && !this._left(resize.press, pixel)) return;
    if (!resize.moved) {
      resize.moved = true;
      this._callbacks.onStateChanged();
    }
    const { shape, sources, pointer, options } = this._resized(resize, pixel, free);
    const controls = this._callbacks.onResizing({ target: resize.target, draft: shape });
    // A ring the save would refuse shows in the warning colour while it is dragged.
    const refused = "refusal" in reshapeChange(resize.frame, BUILDING, resize.room.footprint, shape);
    this._preview.show(shape, { frame: resize.frame, apart: refused, controls });
    // The outline's own walls that stay are snap guides, so they light up too.
    this._snap.show(resize, { sources, points: resize.frame.ringsOf(shape)[0], pointer, options, own: [] });
  }

  // A drag back to the start saves nothing.
  private _endResize(pixel: Pixel, free: boolean): boolean {
    const resize = this._resize!;
    this._resize = undefined;
    this._unhold();
    if (!resize.moved) return false;
    this._dragged = true;
    const { shape, changed } = this._resized(resize, pixel, free);
    this._preview.show(undefined);
    this._snap.clear();
    if (changed) this._callbacks.onResize(resize.room, shape, resize.frame);
    this._callbacks.onResizing(undefined);
    this._callbacks.onStateChanged();
    return true;
  }

  private _resized(resize: Resize, pixel: Pixel, free: boolean) {
    const [x, y] = this._snap.latticeAt(pixel, resize.frame);
    const pointer: [number, number] = [x + resize.offset[0], y + resize.offset[1]];
    const options = this._snap.options(pixel, free, resize);
    return { ...resizePolygon(resize.frame, resize.room.footprint, resize.target, pointer, resize.candidates, options), pointer, options };
  }

  private _cursorOf(target: ResizeTarget, { footprints, siteFrame } = this._callbacks.snapshot()): string {
    const footprint = footprints.get(BUILDING)!;
    const corners = footprint.coordinates[0].map((corner) => this._map.project(corner as [number, number]));
    return resizeCursor(target, corners, Boolean(siteFrame && !isAxisRectangle(siteFrame, footprint)));
  }

  // A hover reads every footprint, so it is read at most once per animation frame, at its latest pointer.
  private _scheduleHover(event: MapMouseEvent) {
    const scheduled = this._hoverEvent !== undefined;
    this._hoverEvent = event;
    if (!scheduled) this._hoverFrame = requestAnimationFrame(this._hover);
  }

  private _stopHover() {
    if (this._hoverFrame !== undefined) cancelAnimationFrame(this._hoverFrame);
    this._hoverFrame = undefined;
    this._hoverEvent = undefined;
  }

  private _hideHints() {
    this._hint.hide();
    this._preview.start(undefined);
  }

  /** Takes away what the last hover showed, as when the plan changes under a resting pointer. */
  clearHover() {
    this._stopHover();
    this._hideHints();
    this._snap.clear();
    this._cursor = "";
  }

  // What a press here would do, as the cursor and the hint say it; where a box would start, a dot shows where
  // and the highlight what it snaps to. On an open ring the marker ends the line from the last corner.
  private _hover = () => {
    const event = this._hoverEvent;
    this._hoverEvent = undefined;
    this._hoverFrame = undefined;
    if (!event || this.holding) return;
    const state = this._callbacks.snapshot();
    const frame = this._editable(state) && !this._spaceHeld ? state.siteFrame : undefined;
    let cursor = "";
    let hint: string | undefined;
    let dot: Position | undefined;
    if (frame && state.outlineByCorners) {
      cursor = "crosshair";
      this._ring.hover(event, frame);
    } else if (frame) {
      // While a button is held, as in a pan, no press is coming.
      const held = Boolean(event.originalEvent.buttons);
      const handle = this._resizeTarget(event.point, state);
      const zone = handle ? undefined : this._zoneAt(event.point, frame, state);
      const draws = zone?.kind === "add" || (zone?.kind === "draw" && roomToDraw(state.next) !== undefined);
      if (handle) cursor = this._cursorOf(handle, state);
      else if (zone && (draws || zone.kind !== "draw")) {
        cursor = zoneCursor(zone, this._projectOn(frame));
        if (!held) hint = this._hintFor(zone, event, state);
      }
      if (draws && !held) dot = frame.fromLattice(this._snap.cornerAt(event, this._snap.drawSnapping(frame)));
      else this._snap.clear();
    }
    this._cursor = cursor;
    this._preview.start(dot);
    if (hint) this._hint.show(hint, event.point);
    else this._hint.hide();
    this._callbacks.onCursor();
  };

  // None for a finger, which covers the spot, or over a control on the map.
  private _hintFor(zone: PressZone, { originalEvent: { target } }: MapMouseEvent, { nameOf, next }: EditorSnapshot) {
    if (coarsePointer() || (target instanceof Element && target.closest("button, input"))) return undefined;
    const room = roomToDraw(next);
    return zoneHint(zone, { room: nameOf, next: room && nameOf(room) });
  }

  // A click the panel used to pick a map building, which it marks with preventDefault, neither places a
  // corner nor picks a room.
  private _click = (event: MapMouseEvent) => {
    if (event.defaultPrevented || this._dragged || this._spaceHeld || !this._editable()) return;
    this._stopHover();
    if (!this._drawsCorners()) {
      const [room] = this._map.queryRenderedFeatures(event.point, { layers: ["areas-2d"] });
      this._callbacks.onPickRoom(room && String(room.properties.area_id));
      return;
    }
    const { siteFrame: frame, saving } = this._callbacks.snapshot();
    if (frame && !saving) this._ring.click(event, frame);
  };
}
