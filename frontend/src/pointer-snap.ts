// Snaps the pointer on the map to the plan and lights what it snapped to, so drags, handles and clicked corners snap alike.

import type { MapMouseEvent, Map as MapLibreMap } from "maplibre-gl";
import { BUILDING } from "./area-strip";
import type { Pixel } from "./edge-drag";
import type { LayerColours } from "./map-paint";
import type { Rings } from "./lattice";
import type { LatticePoint, PlanFrame } from "./site-frame";
import { type SnapCandidates, type SnapOptions, type SnapSource, snapCandidatesFor, snapPoint, withAxisLinesThrough } from "./snap";
import { SnapHighlight, snapMarks } from "./snap-highlight";

/** A gesture keeps the frame, the snap candidates and the pointer's radius it started with. */
export interface Snapping {
  frame: PlanFrame;
  candidates: SnapCandidates;
  radiusPx: number;
}

/** What the candidates are read from, as it is when a gesture starts. */
export interface SnapPlan {
  readonly floorAreaIds: readonly string[];
  readonly footprints: ReadonlyMap<string, GeoJSON.Polygon>;
  readonly mapGuide: GeoJSON.Polygon | undefined;
  readonly selected: string | undefined;
}

/** Whether the main pointer is a finger, as on a phone or a tablet. */
export const coarsePointer = () => window.matchMedia("(pointer: coarse)").matches;
// A finger covers more of the map than a mouse pointer.
export const snapRadiusPx = () => (coarsePointer() ? 12 : 8);
// A snapped wall lights this far either side of the snapped point on screen, so a whole wall never reads as a selection.
const SNAP_MARK_HALF_PX = 24;

export class PointerSnap {
  private readonly _highlight: SnapHighlight;

  constructor(
    private readonly _map: MapLibreMap,
    private readonly _plan: () => SnapPlan,
  ) {
    this._highlight = new SnapHighlight(_map);
  }

  addLayers(colours: LayerColours) {
    this._highlight.addLayers(colours);
  }

  clear() {
    this._highlight.clear();
  }

  latticeAt({ x, y }: Pixel, frame: PlanFrame): [number, number] {
    return frame.toLatticeUnits(this._map.unproject([x, y]).toArray());
  }

  /** The candidates of the current floor, without the shape of `exclude`. */
  snapping(frame: PlanFrame, exclude?: string): Snapping {
    const { floorAreaIds, footprints, mapGuide } = this._plan();
    return { frame, candidates: snapCandidatesFor(frame, floorAreaIds, footprints, BUILDING, exclude, mapGuide), radiusPx: snapRadiusPx() };
  }

  /** A drawn corner also lines up with the corners of the floor's rooms and the outline, however far along. */
  drawSnapping(frame: PlanFrame, exclude?: string): Snapping {
    const snapping = this.snapping(frame, exclude);
    const { roomCorners, outlineCorners } = snapping.candidates;
    return { ...snapping, candidates: withAxisLinesThrough(snapping.candidates, [...roomCorners, ...outlineCorners]) };
  }

  // The pixel radius in lattice units at the pointer, which differ with zoom; Alt places freely.
  // Measured across and down the screen, the larger of the two, so everything within the radius on screen snaps.
  options({ x, y }: Pixel, free: boolean, { frame, radiusPx }: { frame: PlanFrame; radiusPx: number }): SnapOptions {
    const at = (px: number, py: number) => this.latticeAt({ x: px, y: py }, frame);
    const [fromX, fromY] = at(x, y);
    const units = ([toX, toY]: [number, number]) => Math.hypot(toX - fromX, toY - fromY);
    const radius = Math.max(units(at(x + radiusPx, y)), units(at(x, y + radiusPx)));
    return { radius, gridUnits: frame.unitsPerStep, free };
  }

  /** Where a corner at the pointer lands; `marked` rings it, as before there is a shape. */
  cornerAt(event: MapMouseEvent, snapping: Snapping, marked = false): LatticePoint {
    const pointer = snapping.frame.toLatticeUnits([event.lngLat.lng, event.lngLat.lat]);
    const options = this.options(event.point, event.originalEvent.altKey, snapping);
    const { point, sources } = snapPoint(pointer, snapping.candidates, options);
    this.show(snapping, sources, [point], pointer, options, marked ? point : undefined);
    return point;
  }

  // Lights what a gesture snapped to near `points`, by default never the selected shape's own walls; the
  // stretch's half length in lattice units scales from the snap radius `options` converted at the pointer.
  show(
    { frame, radiusPx }: { frame: PlanFrame; radiusPx: number },
    sources: readonly SnapSource[],
    points: readonly LatticePoint[],
    pointer: readonly [number, number],
    { radius }: SnapOptions,
    marker?: LatticePoint,
    own: Rings | undefined = this._selectedRings(frame),
  ) {
    this._highlight.show(frame, snapMarks(sources, points, pointer, (radius * SNAP_MARK_HALF_PX) / radiusPx, own), marker);
  }

  private _selectedRings(frame: PlanFrame) {
    const { selected, footprints } = this._plan();
    const footprint = selected === undefined ? undefined : footprints.get(selected);
    return footprint && frame.ringsOf(footprint);
  }
}
