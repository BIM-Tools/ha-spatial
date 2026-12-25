// Turns mouse, finger and key input on the map into drags of rooms, outline corners and handles, and room picks, so the room editor only edits and saves.

import type { Polygon, Position } from "geojson";
import type { MapMouseEvent, Map as MapLibreMap } from "maplibre-gl";
import { BUILDING, NEW_ROOM } from "./areas";
import { CornerRing } from "./corner-ring";
import { type DragGesture, dragGesture, floorPlanOf, onNearestWall } from "./drag-gesture";
import { DraftPreview } from "./drag-preview";
import type { LatticePoint } from "./lattice";
import type { LayerColours } from "./map-paint";
import { mapBearing } from "./map-view";
import { PointerHint } from "./pointer-hint";
import { OutlineResize, type OutlineResizeCallbacks } from "./outline-resize";
import { PointerSnap, type Snapping } from "./pointer-snap";
import { type PressZone, touchLabel, zoneAt, zoneCursor, zoneHint } from "./press-zone";
import { type FloorPlan, type Gesture, type NoChange, type Outcome, applyGesture, isRefusal } from "./room-push";
import { rectangle } from "./room-shape";
import { type Pixel, type ResizeTarget, leftPress } from "./screen";
import type { PlanFrame } from "./site-frame";
import type { SnapOptions } from "./snap";
import { type Aim, HOLD_MS, TouchPress, type TouchTarget } from "./touch-press";
import { type HassUnits, type Refusal, isUsCustomary } from "./units";

/** The editor's state as the interaction reads it at each event. */
export interface EditorSnapshot {
  readonly aligning: boolean;
  readonly floorPicked: boolean;
  readonly saving: boolean;
  // A room with a shape on the floor, or the Building.
  readonly selected: string | undefined;
  readonly addBand: boolean;
  // The room the next box draws, or NEW_ROOM with every area of the floor placed.
  readonly next: string;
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

/** A drop that is not saved, in the frame its drag started in. */
export interface Drop {
  outcome: Outcome;
  frame: PlanFrame;
}

export interface BoxInteractionCallbacks extends OutlineResizeCallbacks {
  readonly snapshot: () => EditorSnapshot;
  // In the frame the drag started in, as is every shape below.
  readonly onDrop: (outcome: Outcome, frame: PlanFrame) => void;
  // The outcome of a drag in progress; undefined shows the stored shapes again.
  readonly onPreview: (outcome: Outcome | undefined, frame: PlanFrame) => void;
  readonly onRefused: (refusal: Refusal) => void;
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

// NEW_ROOM has no name yet.
const nameToDraw = (next: string, nameOf: (areaId: string) => string) => (next === NEW_ROOM ? undefined : nameOf(next));

// The outline is never a box: it is drawn by its corners.
const roomToDraw = (next: string) => (next === BUILDING ? undefined : next);

// The room a drag from this zone would change; none where the press is left to the map.
const dragAreaOf = (zone: PressZone, next: string) =>
  zone.kind === "pan" ? undefined : zone.kind === "draw" ? roomToDraw(next) : zone.areaId;

// MapLibre pans with the left button only. The reply ends the pan before its release does.
function panByMiddleButton(map: MapLibreMap, { originalEvent }: MapMouseEvent): () => void {
  // Keeps the browser's autoscroll from starting.
  originalEvent.preventDefault();
  let { clientX, clientY } = originalEvent;
  const pan = (move: MouseEvent) => {
    // A release in another window never arrives.
    if (!(move.buttons & 4)) return end();
    map.panBy([clientX - move.clientX, clientY - move.clientY], { duration: 0 });
    ({ clientX, clientY } = move);
  };
  const end = () => {
    window.removeEventListener("mousemove", pan);
    window.removeEventListener("mouseup", end);
  };
  window.addEventListener("mousemove", pan);
  window.addEventListener("mouseup", end);
  return end;
}

export class BoxInteraction implements TouchTarget {
  private readonly _ring: CornerRing;
  private readonly _snap: PointerSnap;
  private readonly _preview: DraftPreview;
  private readonly _hint: PointerHint;
  private _drag?: Drag;
  // A drop not saved, shown until it saves or is discarded; with the plan it was made on.
  private _kept?: Drop & { plan: FloorPlan };
  private readonly _outline: OutlineResize;
  private readonly _touch: TouchPress;
  // The latest pointer was a finger, so mouse events are the ones the browser makes up after a tap.
  private _finger = false;
  // The held drag or waiting press is a finger's.
  private _byFinger = false;
  // A press made while a save ran, which becomes its drag when the save ends.
  private _waiting?: { press: Pixel; free: boolean; coarse: boolean };
  // The room a finger's hold is for.
  private _aimed?: string;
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
    this._outline = new OutlineResize(_map, this._snap, this._preview, _callbacks.snapshot, _callbacks);
    this._touch = new TouchPress(_map, this);
    window.addEventListener("pointerdown", this._pointer, true);
    window.addEventListener("pointermove", this._pointer, true);
    // Also a release outside the map, which the map's own `mouseup` does not see.
    window.addEventListener("mouseup", this._upOutside);
    _map.on("mousedown", this._down);
    _map.on("mousemove", this._move);
    _map.on("mouseup", this._up);
    _map.on("click", this._click);
    _map.on("mouseout", this._out);
    this.modeChanged();
  }

  destroy() {
    this.cancel();
    this._touch.destroy();
    window.removeEventListener("pointerdown", this._pointer, true);
    window.removeEventListener("pointermove", this._pointer, true);
    this._endPan?.();
    this._listenToKeys(false);
    window.removeEventListener("mouseup", this._upOutside);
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
    this.discard();
    this._touch.stop();
    if (this._waiting) {
      this.release(this._held!, false);
      this._dragged = true;
    }
    this.clearHover();
    this._ring.clear();
    this._preview.show(undefined);
    if (!this.holding) return;
    this._dragged = true;
    const drag = this._drag;
    this._outline.cancel();
    this._endDrag();
    if (drag) this._callbacks.onPreview(undefined, drag.frame);
    if (drag?.moved) this._callbacks.onStateChanged();
  }

  keepShape({ outcome, frame }: Drop) {
    if (this._drag || this._ring.open) return;
    this._kept = { outcome, frame, plan: this._floorPlan(frame, this._callbacks.snapshot()) };
    this.showPreview();
  }

  get kept(): Drop | undefined {
    return this._kept;
  }

  /** The drawn box that waits to become a room: a press drops it, and only a drag on empty floor draws. */
  get question(): Drop | undefined {
    return this._kept?.outcome.areaId === NEW_ROOM ? this._kept : undefined;
  }

  /** Takes the kept drop off the map and shows the stored shapes. */
  discard() {
    const frame = this._kept?.frame;
    if (!frame) return;
    this.dropShape();
    this._callbacks.onPreview(undefined, frame);
  }

  /** Lets go of a kept drop once saved: its neighbours stay as shown until the reload draws the stored ones. */
  dropShape() {
    if (!this._kept) return;
    this._kept = undefined;
    this._preview.show(undefined);
    this._callbacks.onStateChanged();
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
    const dragging = this.held;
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
    if (this.held || this._touch.pending) this.cancel();
    this._spaceHeld = false;
  };

  private _pointer = ({ pointerType }: PointerEvent) => {
    this._finger = pointerType === "touch";
  };

  // Neither what a tap leaves behind nor a mouse moved while a finger drags is the mouse's to act on.
  private get _notMouse() {
    return this._finger || (this.held && this._byFinger);
  }

  private _down = (event: MapMouseEvent) => {
    if (this._notMouse) return;
    const { button, altKey } = event.originalEvent;
    if (button === 1) {
      this._endPan?.();
      this._endPan = panByMiddleButton(this._map, event);
    }
    if (button !== 0 || !this._editable()) return;
    this._dragged = false;
    if (this._spaceHeld) return;
    this._hideHints();
    // Keeps MapLibre from panning the map under the drag.
    if (this.press(event.point, altKey, false)) event.preventDefault();
  };

  /** A press of a mouse or a finger, on the plan as it is now: its drag, or the wait for a running save; false where it is the map's. */
  press(pixel: Pixel, free: boolean, coarse: boolean): boolean {
    const state = this._callbacks.snapshot();
    // What a finger was held for is gone: the hold does not turn into something else.
    if (coarse && this._aimed !== undefined && !state.footprints.has(this._aimed)) return false;
    if (state.saving) {
      this._waiting = { press: pixel, free, coarse };
      this._hold(pixel, free, coarse);
      return true;
    }
    const frame = state.siteFrame;
    if (this.question) {
      // This press answers the question and does nothing else, but a drag from empty floor draws again.
      this.discard();
      this._dragged = true;
      const zone = frame && this._zoneAt(pixel, frame, coarse, state);
      if (zone?.kind === "draw") this._startDrag(zone, pixel, free, coarse);
      return true;
    }
    // Until the first site reply there is no lattice to draw on. Corners are placed by clicks alone.
    if (!frame || this._drawsCorners()) return false;
    const handle = this._outline.targetAt(pixel, coarse);
    return handle ? this._startResize(handle, pixel, free, coarse) : this._startDrag(this._zoneAt(pixel, frame, coarse), pixel, free, coarse);
  }

  /** Shows what a finger that just touched the map could edit there, and says when its drag starts; nothing where it only pans or taps. */
  aim(pixel: Pixel): Aim | undefined {
    this._dragged = false;
    this._aimed = undefined;
    this.clearHover();
    const state = this._callbacks.snapshot();
    const frame = state.siteFrame;
    // Corners are placed by taps, which arrive as clicks.
    if (!this._editable(state) || !frame || state.outlineByCorners) return undefined;
    if (this._outline.targetAt(pixel, true, state)) return "at once";
    const zone = this._zoneAt(pixel, frame, true, state);
    // While asking a tap discards and a pan keeps, so only a hold to draw starts anything.
    if (dragAreaOf(zone, state.next) === undefined || (this.question && zone.kind !== "draw")) return undefined;
    if (zone.kind === "side" || zone.kind === "corner") return "at once";
    this._hint.ring(pixel, HOLD_MS);
    if (zone.kind !== "draw") this._aimed = zone.areaId;
    if (zone.kind !== "move") this._preview.start(this._boxStart(zone, pixel, false, true, frame, state));
    return "after a hold";
  }

  /** Turns a press made while a save ran, if still held, into its drag from the press point on the plan as it is now. */
  resume() {
    const waiting = this._waiting;
    if (!waiting) return;
    const pointer = this._held!;
    this._waiting = undefined;
    this._held = undefined;
    if (this._editable() && this.press(waiting.press, waiting.free, waiting.coarse)) this.dragTo(pointer, waiting.free);
  }

  /** Shows the preview of a held drag or a kept drop again, after a reload has drawn the stored shapes. */
  showPreview() {
    if (this._drag?.shown) this._callbacks.onPreview(this._drag.shown, this._drag.frame);
    else if (!this._drag && this._kept) {
      const { outcome, frame, plan } = this._kept;
      this._callbacks.onPreview(outcome, frame);
      this._preview.drag(outcome, { plan, frame, drawing: true, kept: true });
    }
  }

  // Whether the press is one a drag takes; a pan is left to the map.
  private _startDrag(zone: PressZone, pixel: Pixel, free: boolean, coarse: boolean): boolean {
    const state = this._callbacks.snapshot();
    const { siteFrame: frame, next } = state;
    const areaId = dragAreaOf(zone, next);
    if (!frame || areaId === undefined) return false;
    // The draft of a failed save gives way to the next one.
    this.discard();
    this._snap.clear();
    this._drag = {
      ...(zone.kind === "draw" || zone.kind === "add" ? this._snap.drawSnapping(frame, coarse) : this._snap.snapping(frame, coarse, areaId)),
      zone,
      areaId,
      plan: this._floorPlan(frame, state),
      press: this._snap.latticeAt(pixel, frame),
      pressPixel: pixel,
      moved: false,
      result: "unchanged",
    };
    this._cursor = zoneCursor(zone, this._projectOn(frame));
    this._hideHints();
    this._hold(pixel, free, coarse);
    const label = coarse ? touchLabel(zone, { room: state.nameOf, next: nameToDraw(areaId, state.nameOf) }) : undefined;
    if (label) this._showHeld(this._drag, label, pixel, free);
    return true;
  }

  // Until a held finger moves: the dot where a box starts, and over the finger what it will do.
  private _showHeld(drag: Drag, label: string, pixel: Pixel, free: boolean) {
    // After a hold no click selects.
    this._dragged = true;
    const { gesture } = dragGesture({ ...drag, pointer: drag.press, options: this._snap.options(pixel, free, drag), alt: free })!;
    if (gesture.kind === "box") this._preview.start(drag.frame.fromLattice(gesture.start));
    this._hint.ring(pixel);
    this._hint.above(label, pixel);
  }

  private _hold(pixel: Pixel, free: boolean, coarse: boolean) {
    // Also drops a hover still waiting for its frame, which would draw over the press.
    this._stopHover();
    this._held = pixel;
    this._byFinger = coarse;
    if (free) this._altInMove = true;
  }

  // Inside the map its own `mouseup` has ended the drag before this one arrives.
  private _upOutside = (event: MouseEvent) => {
    if (event.button === 0 && this._held && !this._notMouse) this.release(this._held, event.altKey);
  };

  /** Follows the pointer of a held drag once it is a few pixels from the press; nothing when none is held. */
  dragTo(pixel: Pixel, free: boolean) {
    if (this.held) this._held = pixel;
    if (this._waiting) this._waiting.free = free;
    this._outline.move(pixel, free);
    const drag = this._drag;
    if (!drag || (!drag.moved && !leftPress(drag.pressPixel, pixel))) return;
    if (!drag.moved) {
      drag.moved = true;
      this._hint.hide();
      this._callbacks.onStateChanged();
    }
    const scheduled = drag.pointer !== undefined;
    drag.pointer = { pixel, free };
    if (!scheduled) this._dragFrame = requestAnimationFrame(this._step);
  }

  /** Ends a held drag and says whether the press became one; a press that did not move saves nothing. */
  release(pixel: Pixel, free: boolean): boolean {
    // Also a hold that is lifted where it was.
    this._hideHints();
    if (this._waiting) {
      // Released before the save ended: a drag does nothing, a click still picks a room.
      this._dragged ||= leftPress(this._waiting.press, pixel);
      this._waiting = undefined;
      this._held = undefined;
    }
    if (this._outline.held) {
      this._held = undefined;
      this._cursor = "";
      const resized = this._outline.end(pixel, free);
      if (resized) this._dragged = true;
      return resized;
    }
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
    this._held = undefined;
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
    if (this._notMouse) return;
    if (this.held) this.dragTo(event.point, event.originalEvent.altKey);
    else this._scheduleHover(event);
  };

  private _up = (event: MapMouseEvent) => {
    if (!this._notMouse && event.originalEvent.button === 0) this.release(event.point, event.originalEvent.altKey);
  };

  private _zoneAt(pixel: Pixel, frame: PlanFrame, coarse: boolean, state = this._callbacks.snapshot()): PressZone {
    const { selected, addBand } = state;
    const { rooms } = this._floorPlan(frame, state);
    return zoneAt({ pixel, coarse, rooms, selected, addBand, project: this._projectOn(frame) });
  }

  // Where a box from this zone would start, lit on what it snaps to: as the drag does, on the room's wall for a piece to add.
  private _boxStart(zone: PressZone, pixel: Pixel, free: boolean, coarse: boolean, frame: PlanFrame, state: EditorSnapshot): Position {
    const wall = zone.kind === "add" && !free ? this._floorPlan(frame, state).rooms.get(zone.areaId) : undefined;
    const from = wall && onNearestWall(this._snap.latticeAt(pixel, frame), wall);
    return frame.fromLattice(this._snap.cornerAt(pixel, free, this._snap.drawSnapping(frame, coarse), false, from));
  }

  private _floorPlan(frame: PlanFrame, { floorAreaIds, footprints, units }: EditorSnapshot): FloorPlan {
    return floorPlanOf(frame, floorAreaIds, footprints, isUsCustomary(units));
  }

  private _projectOn(frame: PlanFrame) {
    return (point: LatticePoint): Pixel => this._map.project(frame.fromLattice(point) as [number, number]);
  }

  // Leaving the map ends a hover, not a drag or a ring of corners in progress.
  private _out = () => {
    if (this.holding || this._ring.open) return;
    this.clearHover();
  };

  /** Whether a room, a box, an edge or a corner is held, from its press to its release. */
  get holding() {
    return Boolean(this._drag) || this._outline.held;
  }

  // Also a press that waits for a save.
  get held() {
    return this.holding || Boolean(this._waiting);
  }

  /** Whether a held drag has left its press, so it changes what is on the map. */
  get dragging() {
    return Boolean(this._drag?.moved) || this._outline.moved;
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

  private _startResize(target: ResizeTarget, pixel: Pixel, free: boolean, coarse: boolean): boolean {
    if (!this._outline.start(target, pixel, coarse)) return false;
    this.discard();
    this._cursor = this._outline.cursorOf(target);
    this._hideHints();
    this._hold(pixel, free, coarse);
    return true;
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

  /** After a save the hint and dot under a resting pointer speak of the plan as it was; a held finger's stay. */
  planChanged() {
    if (!this._touch.pending && !this.held) this.clearHover();
  }

  /** Takes away what the last hover showed. */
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
      const handle = this._outline.targetAt(event.point, false, state);
      const under = handle ? undefined : this._zoneAt(event.point, frame, false, state);
      // While asking, a press on a room only discards, so it announces nothing.
      const zone = this.question && under?.kind !== "draw" ? undefined : under;
      const draws = zone?.kind === "add" || (zone?.kind === "draw" && roomToDraw(state.next) !== undefined);
      if (handle) cursor = this._outline.cursorOf(handle);
      else if (zone && (draws || zone.kind !== "draw")) {
        cursor = zoneCursor(zone, this._projectOn(frame));
        if (!held) hint = this._hintFor(zone, event, state);
      }
      if (draws && !held) dot = this._boxStart(zone, event.point, event.originalEvent.altKey, false, frame, state);
      else this._snap.clear();
    }
    this._cursor = cursor;
    this._preview.start(dot);
    if (hint) this._hint.show(hint, event.point);
    else this._hint.hide();
    this._callbacks.onCursor();
  };

  // None over a control on the map.
  private _hintFor(zone: PressZone, { originalEvent: { target } }: MapMouseEvent, { nameOf, next }: EditorSnapshot) {
    if (target instanceof Element && target.closest("button, input")) return undefined;
    return zoneHint(zone, { room: nameOf, next: nameToDraw(next, nameOf) });
  }

  // A click the panel used to pick a map building, which it marks with preventDefault, neither places a
  // corner nor picks a room.
  private _click = (event: MapMouseEvent) => {
    if (event.defaultPrevented || this._dragged || this._spaceHeld || !this._editable()) return;
    this._stopHover();
    // A finger's tap makes no press.
    if (this.question) return this.discard();
    if (!this._drawsCorners()) {
      const [room] = this._map.queryRenderedFeatures(event.point, { layers: ["areas-2d"] });
      this._callbacks.onPickRoom(room && String(room.properties.area_id));
      return;
    }
    const { siteFrame: frame, saving } = this._callbacks.snapshot();
    if (!frame || saving) return;
    this.discard();
    this._ring.click(event, frame, this._finger);
  };
}
