// Draws what a drag or a ring of corners is making before it is saved, so the map shows its result and what it changes beside it.

import { feature } from "@turf/helpers";
import type { Feature, FeatureCollection, LineString, Point, Polygon, Position } from "geojson";
import { type GeoJSONSource, Marker, type Map as MapLibreMap } from "maplibre-gl";
import { placeChips, placeLabels } from "./draft-labels";
import { type DragChip, dragChips } from "./drop-message";
import { type Rings, spanOf } from "./lattice";
import { HATCH, HATCH_RATIO, type LayerColours, hatchImage } from "./map-paint";
import { EMPTY } from "./panel-state";
import { areaLabel, centreOf, sideLabels } from "./plan";
import { type FloorPlan, type Outcome, stripOf } from "./room-push";
import { type ScreenBox, screenShape, viewportOf } from "./screen";
import type { PlanFrame } from "./site-frame";
import { planPill, planTooltip } from "./styles";
import type { HassUnits } from "./units";

type Role = "dragged" | "lost" | "gained" | "start";

/** What a drag changes, by the property `role`: the dragged room, and what others lose and gain. */
export function previewFeatures(outcome: Outcome, frame: PlanFrame): FeatureCollection {
  const marked = (role: Role, areaId: string, rings: Rings) => feature(frame.polygonOf(rings), { role, areaId });
  const parts = (role: Role, changed: Outcome["lost"]) => [...changed].flatMap(([areaId, list]) => list.map((rings) => marked(role, areaId, rings)));
  const dragged = outcome.shapes.get(outcome.areaId);
  return {
    type: "FeatureCollection",
    features: [...(dragged ? [marked("dragged", outcome.areaId, dragged)] : []), ...parts("lost", outcome.lost), ...parts("gained", outcome.gained)],
  };
}

/** What a drag's outcome is read against. */
export interface DragView {
  plan: FloorPlan;
  frame: PlanFrame;
  drawing: boolean;
  // A drop that is not saved: dashed as a draft in place of the dragged room.
  kept?: boolean;
}

// Each kind of chip, over the plain pill; a gap is dashed as bare floor has no fill.
const CHIP_STYLES: Record<DragChip["kind"], string> = {
  lost: "border: 1.5px solid var(--warning-color); font-weight: 400",
  follow: "border: 1.5px solid var(--primary-color); font-weight: 400",
  gap: "border: 1.5px dashed var(--warning-color); font-weight: 400",
  alt: planTooltip,
};

export interface DraftOptions {
  // Given, a polygon gets its lengths and area as labels.
  frame?: PlanFrame;
  // Shown in the warning colour, as the save would refuse it.
  apart?: boolean;
  // Side controls that carry the lengths, so the labels keep to the area and clear of them.
  controls?: readonly ScreenBox[];
  drawing?: boolean;
}

// Where a chip is wanted: in its gap, else in the middle of its room as the drag leaves it, or as it was when nothing is left.
function anchor(frame: PlanFrame, plan: FloorPlan, outcome: Outcome, areaId: string, gap: DragChip["gap"]): [number, number] {
  const rings = gap ? stripOf(gap.side, gap.to, ...spanOf(gap.side)) : (outcome.shapes.get(areaId) ?? plan.rooms.get(areaId)!);
  return centreOf(frame, frame.polygonOf(rings)) as [number, number];
}

// A chip on the plan, as a marker with its own element.
const pill = (style = "") => {
  const element = document.createElement("span");
  element.style.cssText = `${planPill}; ${style}; pointer-events: none`;
  return new Marker({ element });
};

// Read after the text is set, so each chip's own size keeps it clear of its edge.
const sizeOf = (marker: Marker) => {
  const { offsetWidth: width, offsetHeight: height } = marker.getElement();
  return { width, height };
};

export class DraftPreview {
  private _labels: Marker[] = [];
  private _chips: Marker[] = [];
  private _marks: FeatureCollection = EMPTY;
  // Kept for a new style, which drops the sources.
  private _draft: ReturnType<typeof feature> | FeatureCollection = EMPTY;

  constructor(
    private readonly _map: MapLibreMap,
    private readonly _state: () => { units: HassUnits; nameOf: (areaId: string) => string },
  ) {}

  addLayers(colours: LayerColours) {
    this._map.addSource("spatial-draft", { type: "geojson", data: this._draft });
    this._map.addLayer({ id: "spatial-draft-fill", type: "fill", source: "spatial-draft", paint: colours["spatial-draft-fill"] });
    this._map.addLayer({
      id: "spatial-draft",
      type: "line",
      source: "spatial-draft",
      paint: { ...colours["spatial-draft"], "line-width": 2, "line-dasharray": [2, 1] },
    });
    // The start of a box that is still under one grid step: 14 px across with a 2 px ring.
    this._map.addLayer({
      id: "spatial-draft-point",
      type: "circle",
      source: "spatial-draft",
      filter: ["==", ["geometry-type"], "Point"],
      paint: { ...colours["spatial-draft-point"], "circle-radius": 7, "circle-stroke-width": 2 },
    });
    this._addMarkLayers(colours);
  }

  // Under the corner handles, which stay on top of the shape they reshape.
  private _addMarkLayers(colours: LayerColours) {
    const map = this._map;
    const below = map.getLayer("spatial-handles") && "spatial-handles";
    map.addImage(HATCH, hatchImage(String(colours["spatial-preview-lost"]["fill-color"])), { pixelRatio: HATCH_RATIO });
    map.addSource("spatial-preview", { type: "geojson", data: this._marks });
    const of = (...roles: Role[]) => ({ source: "spatial-preview", filter: ["in", ["get", "role"], ["literal", roles]] as ["in", ["get", string], ["literal", Role[]]] });
    const line = (id: string, role: Role, width: number, dashed: boolean) =>
      // Dashes are in line widths: 4 px on, 3 px off.
      map.addLayer({ id, type: "line", ...of(role), paint: { ...colours[id], "line-width": width, ...(dashed && { "line-dasharray": [4 / width, 3 / width] }) } }, below);
    map.addLayer({ id: "spatial-preview-fill", type: "fill", ...of("dragged", "gained"), paint: colours["spatial-preview-fill"] }, below);
    map.addLayer({ id: "spatial-preview-lost", type: "fill", ...of("lost"), paint: { "fill-pattern": HATCH } }, below);
    line("spatial-preview-old", "lost", 1.5, true);
    line("spatial-preview-gained", "gained", 1.5, true);
    // Last, so the wall being dragged stays solid where it runs along the others.
    line("spatial-preview-dragged", "dragged", 2.5, false);
    map.addLayer(
      { id: "spatial-preview-start", type: "circle", ...of("start"), paint: { ...colours["spatial-preview-start"], "circle-radius": 5, "circle-stroke-width": 2 } },
      below,
    );
  }

  /** The dot where a box would start, before the press; undefined takes it off. */
  start(position: Position | undefined) {
    // The other marks stay, as a hover must not take a kept draft's own.
    const features: Feature[] = this._marks.features.filter(({ properties }) => properties!.role !== "start");
    if (position) features.push(feature({ type: "Point", coordinates: position }, { role: "start" }));
    this._mark({ type: "FeatureCollection", features });
  }

  /** A drag's outcome: the dragged room with its lengths, what it changes beside it, and a chip for each change. */
  drag(outcome: Outcome, { plan, frame, drawing, kept }: DragView) {
    const { units, nameOf } = this._state();
    const rings = outcome.shapes.get(outcome.areaId);
    const shape = rings ? frame.polygonOf(rings) : undefined;
    const marks = previewFeatures(outcome, frame);
    this._clearChips();
    this._chips = dragChips(outcome, nameOf, frame.unitM, units).map(({ areaId, kind, text, gap }) => {
      const chip = pill(CHIP_STYLES[kind]);
      chip.getElement().textContent = text;
      // Not read out on every move; the toast after the drop says what changed.
      chip.getElement().setAttribute("aria-hidden", "true");
      return chip.setLngLat(anchor(frame, plan, outcome, areaId, gap)).addTo(this._map);
    });
    this._setDraft(kept && shape ? feature(shape, { apart: false }) : EMPTY);
    this._mark(kept ? { ...marks, features: marks.features.filter(({ properties }) => properties!.role !== "dragged") } : marks);
    this._label(shape, { frame, drawing });
  }

  // An outline resize leaves the side lengths to its side controls.
  show(draft: Polygon | LineString | Point | undefined, { apart = false, ...options }: DraftOptions = {}) {
    this._clearChips();
    this._setDraft(draft ? feature(draft, { apart }) : EMPTY);
    this._mark(EMPTY);
    this._label(draft?.type === "Polygon" ? draft : undefined, options);
  }

  private _setDraft(draft: ReturnType<typeof feature> | FeatureCollection) {
    this._draft = draft;
    this._map.getSource<GeoJSONSource>("spatial-draft")?.setData(draft);
  }

  private _mark(marks: FeatureCollection) {
    this._marks = marks;
    this._map.getSource<GeoJSONSource>("spatial-preview")?.setData(marks);
  }

  private _clearChips() {
    for (const chip of this._chips) chip.remove();
    this._chips = [];
  }

  // Labels a polygon with its lengths and area, then moves the chips clear of what that took.
  private _label(shape: Polygon | undefined, { frame, controls, drawing }: DraftOptions) {
    const map = this._map;
    const viewport = viewportOf(map.getContainer());
    let taken: readonly ScreenBox[] = [];
    if (!shape || !frame) {
      for (const label of this._labels) label.remove();
      this._labels = [];
    } else {
      const { units } = this._state();
      const labels = [...(controls ? [] : sideLabels(frame, shape, units)), { at: centreOf(frame, shape), text: areaLabel(frame, shape, units) }];
      if (!this._labels.length) this._labels = labels.map(() => pill().setLngLat([0, 0]).addTo(map));
      labels.forEach(({ at, text }, index) => {
        this._labels[index].setLngLat(at as [number, number]);
        this._labels[index].getElement().textContent = text;
      });
      const onScreen = screenShape(shape.coordinates[0].slice(0, -1).map((corner) => map.project(corner as [number, number])));
      const sides = controls ? [] : onScreen.sides;
      const sizes = this._labels.map(sizeOf);
      const area = { centre: onScreen.centre, size: sizes[sides.length] };
      const places = placeLabels({ sides, sideSizes: sizes, box: onScreen.box, area, controls, viewport, drawing });
      [...places.sides, places.area].forEach((offset, index) => {
        this._labels[index].setOffset(offset ? [offset.x, offset.y] : [0, 0]);
        this._labels[index].getElement().style.visibility = offset ? "" : "hidden";
      });
      taken = places.taken;
    }
    const chips = this._chips.map((chip) => ({ centre: map.project(chip.getLngLat()), size: sizeOf(chip) }));
    placeChips(chips, [...(controls ?? []), ...taken], viewport).forEach(({ x, y }, index) => this._chips[index].setOffset([x, y]));
  }
}
