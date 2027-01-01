// Drags an edge or a corner of the Building's outline by its handle and works out what the rooms do: a drag of its own beside the rooms'.

import type { Polygon, Position } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import { type AreaEntry, BUILDING } from "./areas";
import { floorPlansOf } from "./drag-gesture";
import type { DraftPreview } from "./drag-preview";
import { isResizable, resizePolygon, resizeTargetAt } from "./edge-drag";
import { ringRefusal } from "./plan";
import { type PointerSnap, type Snapping, snapRadiusPx } from "./pointer-snap";
import { type FloorPlan, type Outcome, followOutline } from "./room-push";
import { type Pixel, type ResizeTarget, resizeCursor, type ScreenBox, movedToDrag } from "./screen";
import type { PlanFrame } from "./site-frame";
import { type HassUnits, type Refusal, isUsCustomary } from "./units";

export interface OutlineState {
  readonly selected: string | undefined;
  readonly siteFrame: PlanFrame | undefined;
  readonly footprints: ReadonlyMap<string, Polygon>;
  readonly areas: readonly Pick<AreaEntry, "area_id" | "floor_id">[];
  readonly units: HassUnits;
}

const FINGER_REACH_PX = 22;

export interface OutlineResizeCallbacks {
  readonly onDrop: (outcome: Outcome, frame: PlanFrame) => void;
  readonly onRefused: (refusal: Refusal) => void;
  readonly onUnfit: (areaId: string) => void;
  readonly onResizing: (
    resizing: { target: ResizeTarget; draft: Polygon; outcome: Outcome | undefined; frame: PlanFrame } | undefined,
  ) => readonly ScreenBox[];
  readonly onStateChanged: () => void;
}

export type OutlineResult = Outcome | { unfit: string } | { refusal: Refusal };

export function outlineResult(frame: PlanFrame, floors: readonly FloorPlan[], before: Polygon, after: Polygon, exact: boolean): OutlineResult {
  const refusal = ringRefusal(frame, frame.ringsOf(after)[0]);
  return refusal ? { refusal } : followOutline(floors, frame.ringsOf(before), frame.ringsOf(after), exact);
}

interface Resize extends Snapping {
  outline: Polygon;
  target: ResizeTarget;
  grabOffset: [number, number];
  press: Pixel;
  moved: boolean;
  floors: FloorPlan[];
  last?: { key: string; result: OutlineResult };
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

  targetAt(pixel: Pixel, coarse: boolean, { selected, siteFrame: frame, footprints }: OutlineState = this._state()): ResizeTarget | undefined {
    const footprint = footprints.get(BUILDING);
    if (selected !== BUILDING || !frame || !footprint || !isResizable(footprint)) return undefined;
    const project = (position: Position) => this._map.project(position as [number, number]);
    return resizeTargetAt(pixel, footprint, project, coarse ? FINGER_REACH_PX : snapRadiusPx(false));
  }

  cursorOf(target: ResizeTarget): string {
    if (target.kind === "corner") return "move";
    const corners = this._state().footprints.get(BUILDING)!.coordinates[0].map((corner) => this._map.project(corner as [number, number]));
    return resizeCursor(target, corners);
  }

  start(target: ResizeTarget, pixel: Pixel, coarse: boolean): boolean {
    const { siteFrame: frame, footprints, areas, units } = this._state();
    const footprint = footprints.get(BUILDING);
    if (!frame || !footprint || !isResizable(footprint)) return false;
    const [anchorX, anchorY] = frame.toLattice(footprint.coordinates[0][target.index]);
    const [x, y] = this._snap.latticeAt(pixel, frame);
    this._resize = {
      ...this._snap.drawSnapping(frame, coarse, BUILDING),
      outline: footprint,
      target,
      grabOffset: [anchorX - x, anchorY - y],
      press: pixel,
      moved: false,
      floors: floorPlansOf(frame, areas, footprints, isUsCustomary(units)),
    };
    return true;
  }

  move(pixel: Pixel, free: boolean) {
    const resize = this._resize;
    if (!resize || (!resize.moved && !movedToDrag(resize.press, pixel))) return;
    if (!resize.moved) {
      resize.moved = true;
      this._callbacks.onStateChanged();
    }
    const { shape, sources, pointer, options, result } = this._resized(resize, pixel, free);
    const outcome = "shapes" in result ? result : undefined;
    const controls = this._callbacks.onResizing({ target: resize.target, draft: shape, outcome, frame: resize.frame });
    this._preview.show(shape, { frame: resize.frame, apart: !outcome, controls });
    this._snap.show(resize, { sources, points: resize.frame.ringsOf(shape)[0], pointer, options, own: [] });
  }

  end(pixel: Pixel, free: boolean): boolean {
    const resize = this._resize;
    this._resize = undefined;
    if (!resize?.moved) return false;
    const { changed, result } = this._resized(resize, pixel, free);
    this._preview.show(undefined);
    this._snap.clear();
    if (changed) {
      if ("refusal" in result) this._callbacks.onRefused(result.refusal);
      else if ("unfit" in result) this._callbacks.onUnfit(result.unfit);
      else this._callbacks.onDrop(result, resize.frame);
    }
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
    const pointer: [number, number] = [x + resize.grabOffset[0], y + resize.grabOffset[1]];
    const options = this._snap.optionsAt(pixel, free, resize);
    const resized = resizePolygon(resize.frame, resize.outline, resize.target, pointer, resize.candidates, options);
    const key = JSON.stringify([resized.shape.coordinates, free]);
    if (resize.last?.key !== key) resize.last = { key, result: outlineResult(resize.frame, resize.floors, resize.outline, resized.shape, free) };
    return { ...resized, pointer, options, result: resize.last.result };
  }
}
