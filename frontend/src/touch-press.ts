// Tells a finger that pans or pinches the map from one that edits: a handle drags at once, anything else after a hold.

import type { MapTouchEvent, Map as MapLibreMap } from "maplibre-gl";
import { type Pixel, pixelOn } from "./screen";

export const HOLD_MS = 300;
const HOLD_SLOP_PX = 8;

export type Aim = "at once" | "after a hold";

export interface TouchTarget {
  aim(pixel: Pixel): Aim | undefined;
  press(pixel: Pixel, free: boolean, coarse: boolean): boolean;
  readonly held: boolean;
  dragTo(pixel: Pixel, free: boolean): void;
  release(pixel: Pixel, free: boolean): boolean;
  cancel(): void;
  clearHover(): void;
}

export class TouchPress {
  private _timer?: ReturnType<typeof setTimeout>;
  private _from: Pixel = { x: 0, y: 0 };
  private _downAt = 0;
  private _editing = false;
  private _afterHold = false;

  constructor(
    private readonly _map: MapLibreMap,
    private readonly _target: TouchTarget,
  ) {
    _map.on("touchstart", this._start);
    _map.on("touchmove", this._move);
    _map.on("touchend", this._end);
    _map.on("touchcancel", this._cancel);
  }

  destroy() {
    this.stop();
    this._lift();
    this._map.off("touchstart", this._start);
    this._map.off("touchmove", this._move);
    this._map.off("touchend", this._end);
    this._map.off("touchcancel", this._cancel);
  }

  get pending() {
    return this._timer !== undefined;
  }

  stop() {
    clearTimeout(this._timer);
    this._timer = undefined;
    this._editing = false;
  }

  private _fingers({ originalEvent }: MapTouchEvent) {
    const container = this._map.getContainer();
    return Array.from(originalEvent.touches).filter(({ target }) => container.contains(target as Node));
  }

  private _pixel({ originalEvent }: MapTouchEvent) {
    return pixelOn(this._map, originalEvent.changedTouches[0]);
  }

  private _start = (event: MapTouchEvent) => {
    if (this._fingers(event).length > 1) return this._abort();
    this._lift();
    this._afterHold = false;
    const pixel = this._pixel(event);
    const aim = this._target.aim(pixel);
    const onField = (event.originalEvent.changedTouches[0].target as Element).closest(".side-field");
    if (!aim || (aim === "at once" && onField)) return;
    this._from = pixel;
    this._downAt = event.originalEvent.timeStamp;
    if (aim === "at once") {
      event.preventDefault();
      this._press();
      return;
    }
    this._timer = setTimeout(() => {
      this._timer = undefined;
      this._afterHold = true;
      this._press();
    }, HOLD_MS);
  };

  private _press() {
    if (!this._target.press(this._from, false, true)) return this._target.clearHover();
    this._editing = true;
    this._map.dragPan.disable();
  }

  private _move = (event: MapTouchEvent) => {
    const pixel = this._pixel(event);
    const panning = Math.hypot(pixel.x - this._from.x, pixel.y - this._from.y) > HOLD_SLOP_PX;
    if (this._editing) {
      // On a busy page the hold timer can fire before a move that the finger made in time arrives.
      if (this._afterHold && panning && event.originalEvent.timeStamp - this._downAt < HOLD_MS) this._abort();
      else this._target.dragTo(pixel, event.originalEvent.altKey);
    } else if (this.pending && panning) this._letGo();
  };

  private _end = (event: MapTouchEvent) => {
    const editing = this._editing;
    this._letGo();
    const dragged = editing && this._target.release(this._pixel(event), event.originalEvent.altKey);
    const onField = (event.originalEvent.changedTouches[0].target as Element).closest(".side-field");
    // Otherwise the mouse events and click that browsers derive from a touch pick or draw a second time.
    if (dragged || (this._afterHold && !onField)) event.originalEvent.preventDefault();
    if (editing || !this._fingers(event).length) this._lift();
  };

  private _cancel = () => {
    this._abort();
    this._lift();
  };

  private _letGo() {
    if (this.pending) this._target.clearHover();
    this.stop();
  }

  private _abort() {
    this._letGo();
    if (this._target.held) this._target.cancel();
  }

  private _lift() {
    this._map.dragPan.enable();
  }
}
