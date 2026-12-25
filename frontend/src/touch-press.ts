// Tells a finger that pans or pinches the map from one that edits: a handle drags at once, anything else after a hold.

import type { MapTouchEvent, Map as MapLibreMap } from "maplibre-gl";
import { type Pixel, pixelOn } from "./screen";

export const HOLD_MS = 300;
// A finger that moved further than this before the hold ran out is panning.
const HOLD_SLOP_PX = 8;

/** When the drag of a finger that just touched the map starts. */
export type Aim = "at once" | "after a hold";

export interface TouchTarget {
  // Shows what a finger could edit there; nothing where it only pans or taps.
  aim(pixel: Pixel): Aim | undefined;
  // Starts the drag on the plan as it is now; false when there is nothing to hold.
  press(pixel: Pixel, free: boolean, coarse: boolean): boolean;
  // Whether anything is held, a press that waits for a save included.
  readonly held: boolean;
  dragTo(pixel: Pixel, free: boolean): void;
  release(pixel: Pixel, free: boolean): boolean;
  cancel(): void;
  // Takes away what `aim` showed.
  clearHover(): void;
}

export class TouchPress {
  private _timer?: ReturnType<typeof setTimeout>;
  // Where the finger came down.
  private _from: Pixel = { x: 0, y: 0 };
  // And when, on the clock of its events.
  private _downAt = 0;
  // This finger drags something.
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

  /** Lets go of the finger: no hold fires and its moves drag nothing. */
  stop() {
    clearTimeout(this._timer);
    this._timer = undefined;
    this._editing = false;
  }

  // MapLibre's points count every finger on the page, so the ones on the map are read here.
  private _fingers({ originalEvent }: MapTouchEvent) {
    const container = this._map.getContainer();
    return Array.from(originalEvent.touches).filter(({ target }) => container.contains(target as Node));
  }

  // The finger this event is about.
  private _pixel({ originalEvent }: MapTouchEvent) {
    return pixelOn(this._map, originalEvent.changedTouches[0]);
  }

  private _start = (event: MapTouchEvent) => {
    if (this._fingers(event).length > 1) return this._abort();
    this._lift();
    this._afterHold = false;
    const pixel = this._pixel(event);
    const aim = this._target.aim(pixel);
    // A tap on a closed length field opens it, so a touch that begins there never drags at once.
    const onField = (event.originalEvent.changedTouches[0].target as Element).closest(".side-field");
    if (!aim || (aim === "at once" && onField)) return;
    this._from = pixel;
    this._downAt = event.originalEvent.timeStamp;
    if (aim === "at once") {
      // Keeps MapLibre from panning the map under the drag.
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

  // The drag starts where the finger came down, as the ring and the dot do.
  private _press() {
    if (!this._target.press(this._from, false, true)) return this._target.clearHover();
    this._editing = true;
    // MapLibre already follows this touch; this is what stops it from panning on.
    this._map.dragPan.disable();
  }

  private _move = (event: MapTouchEvent) => {
    const pixel = this._pixel(event);
    const panning = Math.hypot(pixel.x - this._from.x, pixel.y - this._from.y) > HOLD_SLOP_PX;
    if (this._editing) {
      // A busy page can run the hold's timer before a move the finger made in time reaches it.
      if (this._afterHold && panning && event.originalEvent.timeStamp - this._downAt < HOLD_MS) this._abort();
      else this._target.dragTo(pixel, event.originalEvent.altKey);
    } else if (this.pending && panning) this._letGo();
  };

  // A second finger on the map has let go of the first already, so what lifts here is the finger that edits.
  private _end = (event: MapTouchEvent) => {
    const editing = this._editing;
    this._letGo();
    const dragged = editing && this._target.release(this._pixel(event), event.originalEvent.altKey);
    // After a hold or a drag the browser's mouse events and click would pick or draw again; a tap keeps them,
    // and so does a length field held still, which the click opens.
    const onField = (event.originalEvent.changedTouches[0].target as Element).closest(".side-field");
    if (dragged || (this._afterHold && !onField)) event.originalEvent.preventDefault();
    if (editing || !this._fingers(event).length) this._lift();
  };

  private _cancel = () => {
    this._abort();
    this._lift();
  };

  // No hold fires any more, and what announced it goes.
  private _letGo() {
    if (this.pending) this._target.clearHover();
    this.stop();
  }

  // A second finger makes it a pinch, and a cancelled touch was never meant: both take back what the first was doing.
  private _abort() {
    this._letGo();
    if (this._target.held) this._target.cancel();
  }

  private _lift() {
    this._map.dragPan.enable();
  }
}
