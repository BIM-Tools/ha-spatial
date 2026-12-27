// Names the rooms on the plan with their Home Assistant icon and name, sized to the room as it appears on screen.

import booleanPointInPolygon from "@turf/boolean-point-in-polygon";
import type { Feature, Polygon } from "geojson";
import { css } from "lit";
import { Marker, type Map as MapLibreMap } from "maplibre-gl";
import polylabel from "polylabel";
import { isSmall, placeLabels } from "./draft-labels";
import { type ScreenBox, type Size, screenShape, viewportOf } from "./screen";
import { type HassUnits, formatArea } from "./units";

type Point = [number, number];

interface ChipPlace {
  x: number;
  y: number;
}

export type LabelStep = "size" | "name" | "icon" | "none";

const TAP_MS = 2000;
const chipSize = (element: HTMLElement | null, name: string): Size => ({
  width: element?.offsetWidth || name.length * 7 + 16,
  height: element?.offsetHeight || 24,
});

const FALLBACK_ICON = "mdi:home-outline";
const BUILDING_INSET: Point = [10, 8];
const STEP_SPACE: [LabelStep, number, number][] = [
  ["size", 90, 62],
  ["name", 72, 42],
  ["icon", 22, 22],
];

export const labelStep = (rings: Point[][], at: Point, withSize: boolean): LabelStep => {
  const room: Polygon = { type: "Polygon", coordinates: rings };
  const inside = ([x, y]: Point) => booleanPointInPolygon([x, y], room);
  for (const [step, width, height] of STEP_SPACE) {
    const [halfWidth, halfHeight] = [width / 2, height / 2];
    const corners: Point[] = [
      [at[0] - halfWidth, at[1] - halfHeight],
      [at[0] + halfWidth, at[1] - halfHeight],
      [at[0] + halfWidth, at[1] + halfHeight],
      [at[0] - halfWidth, at[1] + halfHeight],
    ];
    if (corners.every(inside)) return step === "size" && !withSize ? "name" : step;
  }
  return "none";
};

const halfWidthAt = (rings: Point[][], at: Point): number => {
  let nearest = Infinity;
  for (const ring of rings) {
    for (let index = 0; index < ring.length - 1; index++) {
      const [from, to] = [ring[index], ring[index + 1]];
      if (from[1] === to[1] || (at[1] - from[1]) * (at[1] - to[1]) > 0) continue;
      const crossing = from[0] + ((at[1] - from[1]) * (to[0] - from[0])) / (to[1] - from[1]);
      nearest = Math.min(nearest, Math.abs(crossing - at[0]));
    }
  }
  return nearest;
};

export const labelSpace = (rings: Point[][]): { at: Point; width: number } => {
  const pole = polylabel(rings, 1);
  const at: Point = [pole[0], pole[1]];
  return { at, width: 2 * halfWidthAt(rings, at) };
};

export interface AreaInfo {
  name: string;
  icon?: string | null;
}

export const roomLabelStyles = css`
  /* MapLibre positions the marker absolutely, which also anchors the chip. */
  .room-label {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1px;
    pointer-events: none;
    color: var(--primary-text-color);
    text-shadow:
      0 0 3px var(--card-background-color),
      0 0 3px var(--card-background-color);
  }
  .room-label ha-icon {
    --mdc-icon-size: 18px;
    color: var(--secondary-text-color);
    filter: drop-shadow(0 0 2px var(--card-background-color));
  }
  .room-label[data-step="size"] ha-icon {
    --mdc-icon-size: 20px;
  }
  .room-label .name,
  .room-label .size {
    max-width: var(--label-width);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .room-label .name,
  .room-label .chip,
  .building-label {
    font-size: var(--ha-font-size-s);
    font-weight: var(--ha-font-weight-medium);
    line-height: 14px;
  }
  .room-label .size {
    font-size: 11px;
    line-height: 13px;
    color: var(--secondary-text-color);
  }
  .room-label .size.live {
    color: var(--primary-text-color);
  }
  .room-label .chip {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(calc(-50% + var(--chip-x)), calc(-50% + var(--chip-y)));
    padding: 0 var(--ha-space-2);
    height: 24px;
    border-radius: var(--ha-border-radius-lg);
    background: var(--card-background-color);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.18);
    line-height: 24px;
    text-shadow: none;
    white-space: nowrap;
  }
  .building-label {
    pointer-events: none;
    color: var(--primary-text-color);
    text-shadow:
      0 0 3px var(--card-background-color),
      0 0 3px var(--card-background-color);
  }
`;

interface MeasuredRoom {
  room: Feature<Polygon>;
  areaId: string;
  rings: Point[][];
  space: ReturnType<typeof labelSpace>;
  text: string | undefined;
  step: LabelStep;
  labelSize: Size;
}

interface Label {
  marker: Marker;
  writtenContent: string;
}

export class RoomLabels {
  private _rooms: Feature<Polygon>[] = [];
  private _outline?: Polygon;
  private _areas: Record<string, AreaInfo> = {};
  private _texts: Record<string, string> = {};
  private _pointed?: string;
  private _active?: string;
  private _tapTimer?: ReturnType<typeof setTimeout>;
  private _boxes: ScreenBox[] = [];
  private _hidden = new Set<string>();
  private _labels = new Map<string, Label>();
  private _building?: Marker;

  constructor(
    private readonly _map: MapLibreMap,
    private readonly _withSize: boolean,
    private readonly _units: () => HassUnits,
    private readonly _buildingName: () => string,
  ) {
    _map.on("move", this.update);
    _map.on("resize", this.update);
  }

  destroy() {
    this._map.off("move", this.update);
    this._map.off("resize", this.update);
    clearTimeout(this._tapTimer);
    this.show([], undefined, {});
  }

  show(rooms: Feature<Polygon>[], outline: Polygon | undefined, areas: Record<string, AreaInfo>, texts: Record<string, string> = {}) {
    this._rooms = rooms;
    this._texts = texts;
    this._outline = outline;
    this._areas = areas;
    this.update();
  }

  point(areaId: string | undefined) {
    clearTimeout(this._tapTimer);
    this._setPointed(areaId);
  }

  tap(areaId: string) {
    clearTimeout(this._tapTimer);
    this._setPointed(areaId);
    this._tapTimer = setTimeout(() => this._setPointed(undefined), TAP_MS);
  }

  activate(areaId: string | undefined) {
    if (areaId === this._active) return;
    this._active = areaId;
    this.update();
  }

  boxes(): ScreenBox[] {
    return this._boxes;
  }

  private _setPointed(areaId: string | undefined) {
    if (areaId === this._pointed) return;
    this._pointed = areaId;
    this.update();
  }

  hide(areaIds: readonly string[]) {
    this._hidden = new Set(areaIds);
    this.update();
  }

  update = () => {
    const kept = new Set<string>();
    const chipBoxes: ScreenBox[] = [];
    const { rooms, labelBoxes } = this._measureRooms();
    for (const measured of rooms) {
      const { room, areaId, step } = measured;
      const area = this._areas[areaId];
      const name = area?.name ?? String(room.properties?.name ?? areaId);
      const chip = this._placeChip(measured, name, labelBoxes, chipBoxes);
      if (step === "none" && !chip) continue;
      kept.add(areaId);
      this._showLabel(measured, name, area?.icon || FALLBACK_ICON, chip);
    }
    this._removeLabelsExcept(kept);
    this._boxes = [...[...labelBoxes].filter(([id]) => id !== this._active).map(([, labelBox]) => labelBox), ...chipBoxes];
    this._placeBuildingLabel();
  };

  private _measureRooms() {
    const rooms: MeasuredRoom[] = [];
    const labelBoxes = new Map<string, ScreenBox>();
    for (const room of this._rooms) {
      const areaId = String(room.properties?.area_id ?? room.id);
      if (this._hidden.has(areaId)) continue;
      const rings = room.geometry.coordinates.map((ring) => ring.map((position) => this._toScreen(position)));
      const space = labelSpace(rings);
      const text = this._texts[areaId];
      const step = labelStep(rings, space.at, this._withSize || text !== undefined);
      const [, width, height] = STEP_SPACE.find(([name]) => name === step) ?? [step, 0, 0];
      if (step !== "none") labelBoxes.set(areaId, { centre: { x: space.at[0], y: space.at[1] }, size: { width, height } });
      rooms.push({ room, areaId, rings, space, text, step, labelSize: { width, height } });
    }
    return { rooms, labelBoxes };
  }

  private _placeChip({ areaId, rings, space, step, labelSize }: MeasuredRoom, name: string, labelBoxes: ReadonlyMap<string, ScreenBox>, chipBoxes: ScreenBox[]): ChipPlace | undefined {
    const { sides, box, centre } = screenShape(rings[0].slice(0, -1).map(([x, y]) => ({ x, y })));
    const small = isSmall(box);
    const named = step === "size" || step === "name";
    const wantChip = (areaId === this._pointed && !named) || (areaId === this._active && small);
    if (!wantChip) return undefined;
    const label = this._labels.get(areaId)?.marker.getElement().querySelector<HTMLElement>(".chip") ?? null;
    const size = chipSize(label, name);
    const own = [...labelBoxes].filter(([id]) => id !== areaId).map(([, labelBox]) => labelBox);
    const { name: offset } = placeLabels({
      sides,
      sideSizes: sides.map(() => ({ width: 0, height: 0 })),
      box,
      area: { centre, size: labelSize },
      controls: [...own, ...chipBoxes],
      name: size,
      viewport: viewportOf(this._map.getContainer()),
    });
    if (!offset) return undefined;
    chipBoxes.push({ centre: { x: centre.x + offset.x, y: centre.y + offset.y }, size });
    return { x: centre.x - space.at[0] + offset.x, y: centre.y - space.at[1] + offset.y };
  }

  private _showLabel({ room, areaId, space, text, step }: MeasuredRoom, name: string, icon: string, chip: ChipPlace | undefined) {
    const label = this._labels.get(areaId) ?? this._newLabel(areaId);
    const size = step !== "size" ? "" : (text ?? formatArea(Number(room.properties?.area_m2), this._units()));
    const shown = JSON.stringify([step, name, icon, size, text !== undefined, chip, Math.floor(space.width)]);
    if (shown !== label.writtenContent) {
      label.writtenContent = shown;
      this._fill(label.marker.getElement(), { step, name, icon, size, live: text !== undefined, chip, width: space.width });
    }
    label.marker.setLngLat(this._map.unproject(space.at));
  }

  private _removeLabelsExcept(kept: ReadonlySet<string>) {
    for (const [areaId, label] of this._labels) {
      if (kept.has(areaId)) continue;
      label.marker.remove();
      this._labels.delete(areaId);
    }
  }

  private _toScreen(position: number[]): Point {
    const { x, y } = this._map.project([position[0], position[1]]);
    return [x, y];
  }

  private _newLabel(areaId: string): Label {
    const element = document.createElement("div");
    element.className = "room-label";
    element.dataset.area = areaId;
    const label = { marker: new Marker({ element }).setLngLat([0, 0]).addTo(this._map), writtenContent: "" };
    this._labels.set(areaId, label);
    return label;
  }

  private _fill(
    element: HTMLElement,
    { step, name, icon, size, live, chip, width }: { step: LabelStep; name: string; icon: string; size: string; live: boolean; chip?: ChipPlace; width: number },
  ) {
    element.dataset.step = step;
    element.setAttribute("role", "img");
    element.setAttribute("aria-label", size ? `${name}, ${size}` : name);
    element.style.setProperty("--label-width", `${Math.max(0, Math.floor(width) - 8)}px`);
    const iconElement = document.createElement("ha-icon");
    iconElement.setAttribute("icon", icon);
    const parts: HTMLElement[] = step === "none" ? [] : [iconElement];
    const text = (className: string, content: string) =>
      Object.assign(document.createElement("span"), { className, textContent: content });
    if (step !== "icon") parts.push(text("name", name));
    if (size) parts.push(text(live ? "size live" : "size", size));
    if (chip) {
      const chipElement = text("chip", name);
      chipElement.style.setProperty("--chip-x", `${chip.x}px`);
      chipElement.style.setProperty("--chip-y", `${chip.y}px`);
      parts.unshift(chipElement);
    }
    element.replaceChildren(...parts);
  }

  private _placeBuildingLabel() {
    const outline = this._rooms.length ? undefined : this._outline;
    if (!outline) {
      this._building?.remove();
      this._building = undefined;
      return;
    }
    const corners = outline.coordinates[0].map((position) => this._toScreen(position));
    const left = Math.min(...corners.map(([x]) => x)) + BUILDING_INSET[0];
    const top = Math.min(...corners.map(([, y]) => y)) + BUILDING_INSET[1];
    if (!this._building) {
      const element = Object.assign(document.createElement("div"), { className: "building-label" });
      this._building = new Marker({ element, anchor: "top-left" }).setLngLat([0, 0]).addTo(this._map);
    }
    const element = this._building.getElement();
    const name = this._buildingName();
    if (element.textContent !== name) element.textContent = name;
    this._building.setLngLat(this._map.unproject([left, top]));
  }
}
