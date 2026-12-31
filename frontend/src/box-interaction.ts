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
import { type Pixel, type ResizeTarget, movedToDrag } from "./screen";
import type { PlanFrame } from "./site-frame";
import type { SnapOptions } from "./snap";
import { type Aim, HOLD_MS, TouchPress, type TouchTarget } from "./touch-press";
import { type HassUnits, type Refusal, isUsCustomary } from "./units";

export interface EditorSnapshot {
  readonly aligning: boolean;
  readonly floorPicked: boolean;
  readonly saving: boolean;
  readonly selected: string | undefined;
  readonly addBand: boolean;
  readonly drawInsideRooms: boolean;
  readonly next: string;
  readonly siteBearing: number;
  readonly siteFrame: PlanFrame | undefined;
  readonly units: HassUnits;
  readonly nameOf: (areaId: string) => string;
  readonly floorAreaIds: readonly string[];
  readonly footprints: ReadonlyMap<string, Polygon>;
  readonly mapGuide: Polygon | undefined;
  readonly outlineByCorners: boolean;
}

export interface Drop {
  outcome: Outcome;
  frame: PlanFrame;
}

export interface BoxInteractionCallbacks extends OutlineResizeCallbacks {
  readonly snapshot: () => EditorSnapshot;
  readonly onDrop: (outcome: Outcome, frame: PlanFrame) => void;
  readonly onPreview: (outcome: Outcome | undefined, frame: PlanFrame) => void;
  readonly onRefused: (refusal: Refusal) => void;
  readonly onPickRoom: (areaId: string | undefined) => void;
  readonly onRing: (corners: readonly LatticePoint[], frame: PlanFrame) => boolean;
  readonly onCursor: () => void;
}

interface Drag extends Snapping {
  zone: PressZone;
  areaId: string;
  plan: FloorPlan;
  press: [number, number];
  pressPixel: Pixel;
  moved: boolean;
  pointer?: { pixel: Pixel; free: boolean };
  gestureKey?: string;
  shownOutcome?: Outcome;
  result: Outcome | NoChange;
}

const nameToDraw = (next: string, nameOf: (areaId: string) => string) => (next === NEW_ROOM ? undefined : nameOf(next));

const roomToDraw = (next: string) => (next === BUILDING ? undefined : next);

const dragAreaOf = (zone: PressZone, next: string) =>
  zone.kind === "pan" ? undefined : zone.kind === "draw" ? roomToDraw(next) : zone.areaId;

const preventAutoscroll = (event: MouseEvent) => event.preventDefault();

function panByMiddleButton(map: MapLibreMap, { originalEvent }: MapMouseEvent): () => void {
  preventAutoscroll(originalEvent);
  let { clientX, clientY } = originalEvent;
  const pan = (move: MouseEvent) => {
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
  private _kept?: Drop & { plan: FloorPlan };
  private readonly _outline: OutlineResize;
  private readonly _touch: TouchPress;
  private _lastPointerWasTouch = false;
  private _heldByFinger = false;
  private _pressDuringSave?: { press: Pixel; free: boolean; coarse: boolean };
  private _aimedRoom?: string;
  private _endPan?: () => void;
  private _dragFrame?: number;
  private _heldPixel?: Pixel;
  private _swallowNextClick = false;
  private _spaceHeld = false;
  private _altInMove = false;
  private _cursor = "";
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
    this.discardKeptDrop();
    this._touch.stop();
    if (this._pressDuringSave) {
      this.release(this._heldPixel!, false);
      this._swallowNextClick = true;
    }
    this.clearHover();
    this._ring.clear();
    this._preview.show(undefined);
    if (!this.holding) return;
    this._swallowNextClick = true;
    const drag = this._drag;
    this._outline.cancel();
    this._endDrag();
    if (drag) this._callbacks.onPreview(undefined, drag.frame);
    if (drag?.moved) this._callbacks.onStateChanged();
  }

  keepDrop({ outcome, frame }: Drop) {
    if (this._drag || this._ring.open) return;
    this._kept = { outcome, frame, plan: this._floorPlan(frame, this._callbacks.snapshot()) };
    this.showPreview();
  }

  get kept(): Drop | undefined {
    return this._kept;
  }

  get pendingNewRoom(): Drop | undefined {
    return this._kept?.outcome.areaId === NEW_ROOM ? this._kept : undefined;
  }

  discardKeptDrop() {
    const frame = this._kept?.frame;
    if (!frame) return;
    this.forgetKeptDrop();
    this._callbacks.onPreview(undefined, frame);
  }

  forgetKeptDrop() {
    if (!this._kept) return;
    this._kept = undefined;
    this._preview.show(undefined);
    this._callbacks.onStateChanged();
  }

  modeChanged() {
    this.cancel();
    this._spaceHeld = false;
    this._listenToKeys(this._editable());
    this._applyInput();
  }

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
    // Keyup always passes: Space can be let go inside a field that opened while it was held.
    if (event.type === "keydown" && event.composedPath()[0] instanceof HTMLInputElement) return;
    const dragging = this.held;
    if (event.key === "Alt") {
      if (dragging && event.type === "keydown") this._altInMove = true;
      // Firefox on Windows opens its menu bar when Alt is released on its own.
      if (this._editable() || this._altInMove) event.preventDefault();
      if (event.type === "keyup") this._altInMove = false;
    }
    if (event.key === "Escape" && event.type === "keydown" && !this.dropCorner()) this.cancel();
    if (event.key !== " ") return;
    event.preventDefault();
    const held = event.type === "keydown";
    if (held === this._spaceHeld) return;
    this._spaceHeld = held;
    if (!held) return;
    if (dragging) this.cancel();
    this.clearHover();
  };

  private _blur = () => {
    if (this.held || this._touch.pending) this.cancel();
    this._spaceHeld = false;
  };

  private _pointer = ({ pointerType }: PointerEvent) => {
    this._lastPointerWasTouch = pointerType === "touch";
  };

  private get _ignoresMouse() {
    return this._lastPointerWasTouch || (this.held && this._heldByFinger);
  }

  private _down = (event: MapMouseEvent) => {
    if (this._ignoresMouse) return;
    const { button, altKey } = event.originalEvent;
    if (button === 1) {
      this._endPan?.();
      this._endPan = panByMiddleButton(this._map, event);
    }
    if (button !== 0 || !this._editable()) return;
    this._swallowNextClick = false;
    if (this._spaceHeld) return;
    this._hideHints();
    if (this.press(event.point, altKey, false)) event.preventDefault();
  };

  press(pixel: Pixel, free: boolean, coarse: boolean): boolean {
    const state = this._callbacks.snapshot();
    if (coarse && this._aimedRoom !== undefined && !state.footprints.has(this._aimedRoom)) return false;
    if (state.saving) {
      this._pressDuringSave = { press: pixel, free, coarse };
      this._hold(pixel, free, coarse);
      return true;
    }
    const frame = state.siteFrame;
    if (this.pendingNewRoom) {
      this.discardKeptDrop();
      this._swallowNextClick = true;
      const zone = frame && this._zoneAt(pixel, frame, coarse, state);
      if (zone?.kind === "draw") this._startDrag(zone, pixel, free, coarse);
      return true;
    }
    if (!frame || this._drawsCorners()) return false;
    const handle = this._outline.targetAt(pixel, coarse);
    return handle ? this._startResize(handle, pixel, free, coarse) : this._startDrag(this._zoneAt(pixel, frame, coarse), pixel, free, coarse);
  }

  aim(pixel: Pixel): Aim | undefined {
    this._swallowNextClick = false;
    this._aimedRoom = undefined;
    this.clearHover();
    const state = this._callbacks.snapshot();
    const frame = state.siteFrame;
    if (!this._editable(state) || !frame || state.outlineByCorners) return undefined;
    if (this._outline.targetAt(pixel, true, state)) return "at once";
    const zone = this._zoneAt(pixel, frame, true, state);
    if (dragAreaOf(zone, state.next) === undefined || (this.pendingNewRoom && zone.kind !== "draw")) return undefined;
    if (zone.kind === "side" || zone.kind === "corner") return "at once";
    this._hint.ring(pixel, HOLD_MS);
    if (zone.kind !== "draw") this._aimedRoom = zone.areaId;
    if (zone.kind !== "move") this._preview.showStartDot(this._boxStart(zone, pixel, false, true, frame, state));
    return "after a hold";
  }

  resume() {
    const waiting = this._pressDuringSave;
    if (!waiting) return;
    const pointer = this._heldPixel!;
    this._pressDuringSave = undefined;
    this._heldPixel = undefined;
    if (this._editable() && this.press(waiting.press, waiting.free, waiting.coarse)) this.dragTo(pointer, waiting.free);
  }

  showPreview() {
    if (this._drag?.shownOutcome) this._callbacks.onPreview(this._drag.shownOutcome, this._drag.frame);
    else if (!this._drag && this._kept) {
      const { outcome, frame, plan } = this._kept;
      this._callbacks.onPreview(outcome, frame);
      this._preview.showDrag(outcome, { plan, frame, drawing: true, kept: true });
    }
  }

  private _startDrag(zone: PressZone, pixel: Pixel, free: boolean, coarse: boolean): boolean {
    const state = this._callbacks.snapshot();
    const { siteFrame: frame, next } = state;
    const areaId = dragAreaOf(zone, next);
    if (!frame || areaId === undefined) return false;
    this.discardKeptDrop();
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

  private _showHeld(drag: Drag, label: string, pixel: Pixel, free: boolean) {
    this._swallowNextClick = true;
    const { gesture } = dragGesture({ ...drag, pointer: drag.press, options: this._snap.optionsAt(pixel, free, drag), alt: free })!;
    if (gesture.kind === "box") this._preview.showStartDot(drag.frame.fromLattice(gesture.start));
    this._hint.ring(pixel);
    this._hint.above(label, pixel);
  }

  private _hold(pixel: Pixel, free: boolean, coarse: boolean) {
    this._stopHover();
    this._heldPixel = pixel;
    this._heldByFinger = coarse;
    if (free) this._altInMove = true;
  }

  private _upOutside = (event: MouseEvent) => {
    if (event.button === 0 && this._heldPixel && !this._ignoresMouse) this.release(this._heldPixel, event.altKey);
  };

  dragTo(pixel: Pixel, free: boolean) {
    if (this.held) this._heldPixel = pixel;
    if (this._pressDuringSave) this._pressDuringSave.free = free;
    this._outline.move(pixel, free);
    const drag = this._drag;
    if (!drag || (!drag.moved && !movedToDrag(drag.pressPixel, pixel))) return;
    if (!drag.moved) {
      drag.moved = true;
      this._hint.hide();
      this._callbacks.onStateChanged();
    }
    const scheduled = drag.pointer !== undefined;
    drag.pointer = { pixel, free };
    if (!scheduled) this._dragFrame = requestAnimationFrame(this._applyDragPointer);
  }

  release(pixel: Pixel, free: boolean): boolean {
    this._hideHints();
    if (this._pressDuringSave) {
      this._swallowNextClick ||= movedToDrag(this._pressDuringSave.press, pixel);
      this._pressDuringSave = undefined;
      this._heldPixel = undefined;
    }
    if (this._outline.held) {
      this._heldPixel = undefined;
      this._cursor = "";
      const resized = this._outline.end(pixel, free);
      if (resized) this._swallowNextClick = true;
      return resized;
    }
    const drag = this._drag;
    if (!drag) return false;
    if (drag.moved) {
      drag.pointer = { pixel, free };
      this._applyDragPointer();
    }
    this._endDrag();
    if (!drag.moved) return false;
    this._callbacks.onStateChanged();
    this._swallowNextClick = true;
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
    this._heldPixel = undefined;
    this._drag = undefined;
    this._preview.show(undefined);
    this._snap.clear();
    this._cursor = "";
  }

  private _applyDragPointer = () => {
    const drag = this._drag;
    const pointer = drag?.pointer;
    if (!drag || !pointer) return;
    drag.pointer = undefined;
    const { zone, areaId, frame, plan, press, candidates } = drag;
    const at = this._snap.latticeAt(pointer.pixel, frame);
    const options = this._snap.optionsAt(pointer.pixel, pointer.free, drag);
    const dragged = dragGesture({ zone, areaId, press, pointer: at, plan, candidates, options, alt: pointer.free })!;
    const key = JSON.stringify(dragged.gesture);
    if (key !== drag.gestureKey) {
      drag.gestureKey = key;
      const result = applyGesture(plan, dragged.gesture);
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
      drag.shownOutcome = undefined;
      this._callbacks.onPreview(undefined, frame);
      if (!drawing) return this._preview.show(undefined);
      const { start, end } = gesture;
      if ([0, 1].some((axis) => Math.abs(end[axis] - start[axis]) < frame.unitsPerStep)) {
        return this._preview.show({ type: "Point", coordinates: frame.fromLattice(start) });
      }
      return this._preview.show(frame.polygonOf(rectangle(start, end)), { frame, apart: result !== "unchanged", drawing });
    }
    drag.shownOutcome = result;
    this._callbacks.onPreview(result, frame);
    this._preview.showDrag(result, { plan: drag.plan, frame, drawing });
  }

  private _showDragSnap(drag: Drag, { gesture, sources }: DragGesture, pointer: [number, number], options: SnapOptions) {
    const { areaId, plan, result } = drag;
    const start = plan.rooms.get(areaId);
    const now = typeof result === "string" ? start : (result.shapes.get(areaId) ?? start);
    const points = gesture.kind === "box" ? [gesture.end] : (now?.flat() ?? []);
    this._snap.show(drag, { sources, points, pointer, options, own: start });
  }

  private _move = (event: MapMouseEvent) => {
    if (this._ignoresMouse) return;
    if (this.held) this.dragTo(event.point, event.originalEvent.altKey);
    else this._scheduleHover(event);
  };

  private _up = (event: MapMouseEvent) => {
    if (!this._ignoresMouse && event.originalEvent.button === 0) this.release(event.point, event.originalEvent.altKey);
  };

  private _zoneAt(pixel: Pixel, frame: PlanFrame, coarse: boolean, state = this._callbacks.snapshot()): PressZone {
    const { selected, addBand, drawInsideRooms } = state;
    const { rooms } = this._floorPlan(frame, state);
    return zoneAt({ pixel, coarse, rooms, selected, addBand, drawInsideRooms, project: this._projectOn(frame) });
  }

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

  private _out = () => {
    if (this.holding || this._ring.open) return;
    this.clearHover();
  };

  get holding() {
    return Boolean(this._drag) || this._outline.held;
  }

  get held() {
    return this.holding || Boolean(this._pressDuringSave);
  }

  get dragging() {
    return Boolean(this._drag?.moved) || this._outline.moved;
  }

  get ringOpen() {
    return this._ring.open;
  }

  dropCorner(): boolean {
    return this._ring.dropCorner();
  }

  get cursor(): string {
    return this._cursor;
  }

  private _startResize(target: ResizeTarget, pixel: Pixel, free: boolean, coarse: boolean): boolean {
    if (!this._outline.start(target, pixel, coarse)) return false;
    this.discardKeptDrop();
    this._cursor = this._outline.cursorOf(target);
    this._hideHints();
    this._hold(pixel, free, coarse);
    return true;
  }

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
    this._preview.showStartDot(undefined);
  }

  planChanged() {
    if (!this._touch.pending && !this.held) this.clearHover();
  }

  clearHover() {
    this._stopHover();
    this._hideHints();
    this._snap.clear();
    this._cursor = "";
  }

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
      const held = Boolean(event.originalEvent.buttons);
      const handle = this._outline.targetAt(event.point, false, state);
      const under = handle ? undefined : this._zoneAt(event.point, frame, false, state);
      const zone = this.pendingNewRoom && under?.kind !== "draw" ? undefined : under;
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
    this._preview.showStartDot(dot);
    if (hint) this._hint.show(hint, event.point);
    else this._hint.hide();
    this._callbacks.onCursor();
  };

  private _hintFor(zone: PressZone, { originalEvent: { target } }: MapMouseEvent, { nameOf, next }: EditorSnapshot) {
    if (target instanceof Element && target.closest("button, input")) return undefined;
    return zoneHint(zone, { room: nameOf, next: nameToDraw(next, nameOf) });
  }

  private _click = (event: MapMouseEvent) => {
    if (event.defaultPrevented || this._swallowNextClick || this._spaceHeld || !this._editable()) return;
    this._stopHover();
    if (this.pendingNewRoom) return this.discardKeptDrop();
    if (!this._drawsCorners()) {
      const [room] = this._map.queryRenderedFeatures(event.point, { layers: ["areas-2d"] });
      this._callbacks.onPickRoom(room && String(room.properties.area_id));
      return;
    }
    const { siteFrame: frame, saving } = this._callbacks.snapshot();
    if (!frame || saving) return;
    this.discardKeptDrop();
    this._ring.click(event, frame, this._lastPointerWasTouch);
  };
}
