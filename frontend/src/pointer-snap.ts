// Snaps the pointer on the map to the plan and lights what it snapped to, so drags, handles and clicked corners snap alike.

import type { Map as MapLibreMap } from "maplibre-gl";
import type { Pixel } from "./screen";
import type { LayerColours } from "./map-paint";
import type { Rings, LatticePoint } from "./lattice";
import type { PlanFrame } from "./site-frame";
import { type SnapCandidates, type SnapOptions, type SnapSource, drawnCandidates, snapCandidatesFor, snapPoint } from "./snap";
import { SnapHighlight, snapMarks } from "./snap-highlight";

export interface Snapping {
  frame: PlanFrame;
  candidates: SnapCandidates;
  radiusPx: number;
}

export interface Lit {
  sources: readonly SnapSource[];
  points: readonly LatticePoint[];
  pointer: readonly [number, number];
  options: SnapOptions;
  marker?: LatticePoint;
  own?: Rings;
}

export interface SnapPlan {
  readonly floorAreaIds: readonly string[];
  readonly footprints: ReadonlyMap<string, GeoJSON.Polygon>;
  readonly mapGuide: GeoJSON.Polygon | undefined;
  readonly selected: string | undefined;
}

export const snapRadiusPx = (coarse: boolean) => (coarse ? 12 : 8);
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

  snapping(frame: PlanFrame, coarse: boolean, exclude?: string): Snapping {
    const { floorAreaIds, footprints, mapGuide } = this._plan();
    return { frame, candidates: snapCandidatesFor(frame, floorAreaIds, footprints, exclude, mapGuide), radiusPx: snapRadiusPx(coarse) };
  }

  drawSnapping(frame: PlanFrame, coarse: boolean, exclude?: string): Snapping {
    const snapping = this.snapping(frame, coarse, exclude);
    return { ...snapping, candidates: drawnCandidates(snapping.candidates) };
  }

  optionsAt({ x, y }: Pixel, free: boolean, { frame, radiusPx }: { frame: PlanFrame; radiusPx: number }): SnapOptions {
    const at = (px: number, py: number) => this.latticeAt({ x: px, y: py }, frame);
    const [fromX, fromY] = at(x, y);
    const units = ([toX, toY]: [number, number]) => Math.hypot(toX - fromX, toY - fromY);
    const radiusUnits = Math.max(units(at(x + radiusPx, y)), units(at(x, y + radiusPx)));
    return { radiusUnits, gridUnits: frame.unitsPerStep, free };
  }

  cornerAt(pixel: Pixel, free: boolean, snapping: Snapping, marked = false, from?: [number, number]): LatticePoint {
    const pointer = from ?? this.latticeAt(pixel, snapping.frame);
    const options = this.optionsAt(pixel, free, snapping);
    const { point, sources } = snapPoint(pointer, snapping.candidates, options);
    this.show(snapping, { sources, points: [point], pointer, options, marker: marked ? point : undefined });
    return point;
  }

  show({ frame, radiusPx }: { frame: PlanFrame; radiusPx: number }, { sources, points, pointer, options: { radiusUnits }, marker, own = this._selectedRings(frame) }: Lit) {
    this._highlight.show(frame, snapMarks(sources, points, pointer, (radiusUnits * SNAP_MARK_HALF_PX) / radiusPx, own), marker);
  }

  private _selectedRings(frame: PlanFrame) {
    const { selected, footprints } = this._plan();
    const footprint = selected === undefined ? undefined : footprints.get(selected);
    return footprint && frame.ringsOf(footprint);
  }
}
