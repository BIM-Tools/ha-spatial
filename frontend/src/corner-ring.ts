// Places the Building's outline corner by corner while none is stored, so a home can be drawn without the map's building.

import type { LineString, Point } from "geojson";
import type { MapMouseEvent } from "maplibre-gl";
import { addCorner, closesRing } from "./plan";
import type { PointerSnap, Snapping } from "./pointer-snap";
import type { LatticePoint } from "./lattice";
import type { PlanFrame } from "./site-frame";
import { withOpenRing } from "./snap";

// The corners placed so far, on the lattice, so a pan or zoom between clicks does not move them.
interface OpenRing extends Snapping {
  corners: LatticePoint[];
}

export interface CornerRingCallbacks {
  readonly onRing: (corners: readonly LatticePoint[], frame: PlanFrame) => boolean;
  readonly onCornersChanged: () => void;
  readonly draw: (draft: LineString | Point | undefined) => void;
}

export class CornerRing {
  private _ring?: OpenRing;

  constructor(
    private readonly _snap: PointerSnap,
    private readonly _callbacks: CornerRingCallbacks,
  ) {}

  get open() {
    return Boolean(this._ring);
  }

  clear() {
    this._ring = undefined;
  }

  /** Before the first corner a marker shows where a click would land; on an open ring the line ends there. */
  hover(event: MapMouseEvent, frame: PlanFrame) {
    const ring = this._ring;
    if (ring) this._draw(ring, this._cornerAt(event, ring, true).point);
    else this._snap.cornerAt(event.point, event.originalEvent.altKey, this._snap.drawSnapping(frame, false), true);
  }

  /** `coarse` for a finger; the ring keeps the radius of its first click. */
  click(event: MapMouseEvent, frame: PlanFrame, coarse: boolean) {
    const ring = this._ring ?? { ...this._snap.drawSnapping(frame, coarse), corners: [] };
    const { point, closes } = this._cornerAt(event, ring);
    if (closes) {
      if (!this._callbacks.onRing(ring.corners, ring.frame)) return;
      this._ring = undefined;
      this._callbacks.draw(undefined);
      this._snap.clear();
    } else {
      this._ring = { ...ring, corners: addCorner(ring.corners, point) };
      this._draw(this._ring, point);
    }
    this._callbacks.onCornersChanged();
  }

  /** Takes back the last corner of an open ring, the ring with its only one; false when no ring is open. */
  dropCorner(): boolean {
    const ring = this._ring;
    if (!ring) return false;
    const corners = ring.corners.slice(0, -1);
    this._ring = corners.length ? { ...ring, corners } : undefined;
    this._snap.clear();
    if (this._ring) this._draw(this._ring, corners[corners.length - 1]);
    else this._callbacks.draw(undefined);
    this._callbacks.onCornersChanged();
    return true;
  }

  // Where a click on an open ring lands: on its first corner within the snap radius, which closes it;
  // else snapped as any corner, the placed corners and sides included.
  private _cornerAt(event: MapMouseEvent, ring: OpenRing, marked = false): { point: LatticePoint; closes: boolean } {
    const snapping = { ...ring, candidates: withOpenRing(ring.candidates, ring.corners) };
    const pointer = ring.frame.toLatticeUnits([event.lngLat.lng, event.lngLat.lat]);
    const options = this._snap.options(event.point, event.originalEvent.altKey, snapping);
    if (!closesRing(ring.corners, pointer, options.radius)) return { point: this._snap.cornerAt(event.point, event.originalEvent.altKey, snapping, marked), closes: false };
    const first = ring.corners[0];
    this._snap.show(snapping, { sources: [{ kind: "corner", at: first }], points: [first], pointer, options, marker: marked ? first : undefined });
    return { point: first, closes: true };
  }

  // The placed sides and the line on to `point` as one line; a lone corner as a dot.
  private _draw({ frame, corners }: OpenRing, point: LatticePoint) {
    const line = addCorner(corners, point).map((corner) => frame.fromLattice(corner));
    this._callbacks.draw(line.length > 1 ? { type: "LineString", coordinates: line } : { type: "Point", coordinates: line[0] });
  }
}
