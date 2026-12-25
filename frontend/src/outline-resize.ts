// Drags an edge or a corner of the Building's outline by its handle: a drag of its own beside the rooms'.

import type { Polygon, Position } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import { BUILDING } from "./areas";
import type { DraftPreview } from "./drag-preview";
import { isResizable, resizePolygon, resizeTargetAt } from "./edge-drag";
import { isAxisRectangle, reshapeChange } from "./plan";
import { type PointerSnap, type Snapping, snapRadiusPx } from "./pointer-snap";
import { type Pixel, type ResizeTarget, resizeCursor, type ScreenBox, leftPress } from "./screen";
import type { PlanFrame } from "./site-frame";

/** The editor's state as a resize reads it. */
export interface OutlineState {
  readonly selected: string | undefined;
  readonly siteFrame: PlanFrame | undefined;
  readonly footprints: ReadonlyMap<string, Polygon>;
}

// A corner or edge of the outline takes a finger from this far, a 44 px target.
const FINGER_REACH_PX = 22;

export interface OutlineResizeCallbacks {
  readonly onResize: (outline: Polygon, resized: Polygon, frame: PlanFrame) => void;
  // Each move of an outline handle, from the first that leaves the press, with what is held and the
  // draft; undefined when it ends. The draft shows only its area, so the side controls count the lengths;
  // the reply is where those controls now sit on screen, so the area label keeps clear of them.
  readonly onResizing: (resizing: { target: ResizeTarget; draft: Polygon } | undefined) => readonly ScreenBox[];
  readonly onStateChanged: () => void;
}

interface Resize extends Snapping {
  outline: Polygon; // as at the press
  target: ResizeTarget;
  // From the pointer to the grabbed edge or corner, so it does not jump to the pointer.
  offset: [number, number];
  press: Pixel;
  moved: boolean;
}

export class OutlineResize {
  private _resize?: Resize;

  constructor(
    private readonly _map: MapLibreMap,
    private readonly _snap: PointerSnap,
    private readonly _preview: DraftPreview,
    private readonly _state: () => OutlineState,
    private readonly _callbacks: OutlineResizeCallbacks,
  ) {}

  get held() {
    return Boolean(this._resize);
  }

  get moved() {
    return Boolean(this._resize?.moved);
  }

  /** The corner, else the edge, of the selected outline near a pixel: within the snap radius of a mouse, or a finger's reach. */
  targetAt(pixel: Pixel, coarse: boolean, { selected, siteFrame: frame, footprints }: OutlineState = this._state()): ResizeTarget | undefined {
    const footprint = footprints.get(BUILDING);
    if (selected !== BUILDING || !frame || !footprint || !isResizable(frame, footprint, true)) return undefined;
    const project = (position: Position) => this._map.project(position as [number, number]);
    return resizeTargetAt(pixel, footprint, project, coarse ? FINGER_REACH_PX : snapRadiusPx(false));
  }

  cursorOf(target: ResizeTarget): string {
    const { footprints, siteFrame } = this._state();
    const footprint = footprints.get(BUILDING)!;
    const corners = footprint.coordinates[0].map((corner) => this._map.project(corner as [number, number]));
    return resizeCursor(target, corners, Boolean(siteFrame && !isAxisRectangle(siteFrame, footprint)));
  }

  start(target: ResizeTarget, pixel: Pixel, coarse: boolean): boolean {
    const { siteFrame: frame, footprints } = this._state();
    const footprint = footprints.get(BUILDING);
    if (!frame || !footprint || !isResizable(frame, footprint, true)) return false;
    const [anchorX, anchorY] = frame.toLattice(footprint.coordinates[0][target.index]);
    const [x, y] = this._snap.latticeAt(pixel, frame);
    this._resize = {
      // The outline's corners line up with the rooms' corners as drawn corners do.
      ...this._snap.drawSnapping(frame, coarse, BUILDING),
      outline: footprint,
      target,
      offset: [anchorX - x, anchorY - y],
      press: pixel,
      moved: false,
    };
    return true;
  }

  move(pixel: Pixel, free: boolean) {
    const resize = this._resize;
    if (!resize || (!resize.moved && !leftPress(resize.press, pixel))) return;
    if (!resize.moved) {
      resize.moved = true;
      this._callbacks.onStateChanged();
    }
    const { shape, sources, pointer, options } = this._resized(resize, pixel, free);
    const controls = this._callbacks.onResizing({ target: resize.target, draft: shape });
    // A ring the save would refuse shows in the warning colour while it is dragged.
    const refused = "refusal" in reshapeChange(resize.frame, BUILDING, resize.outline, shape);
    this._preview.show(shape, { frame: resize.frame, apart: refused, controls });
    // The outline's own walls that stay are snap guides, so they light up too.
    this._snap.show(resize, { sources, points: resize.frame.ringsOf(shape)[0], pointer, options, own: [] });
  }

  /** Saves the resize and says whether the press became one; a drag back to the start saves nothing. */
  end(pixel: Pixel, free: boolean): boolean {
    const resize = this._resize;
    this._resize = undefined;
    if (!resize?.moved) return false;
    const { shape, changed } = this._resized(resize, pixel, free);
    this._preview.show(undefined);
    this._snap.clear();
    if (changed) this._callbacks.onResize(resize.outline, shape, resize.frame);
    this._callbacks.onResizing(undefined);
    this._callbacks.onStateChanged();
    return true;
  }

  cancel() {
    const resize = this._resize;
    this._resize = undefined;
    if (!resize) return;
    this._preview.show(undefined);
    this._snap.clear();
    if (!resize.moved) return;
    this._callbacks.onResizing(undefined);
    this._callbacks.onStateChanged();
  }

  private _resized(resize: Resize, pixel: Pixel, free: boolean) {
    const [x, y] = this._snap.latticeAt(pixel, resize.frame);
    const pointer: [number, number] = [x + resize.offset[0], y + resize.offset[1]];
    const options = this._snap.options(pixel, free, resize);
    return { ...resizePolygon(resize.frame, resize.outline, resize.target, pointer, resize.candidates, options), pointer, options };
  }
}
