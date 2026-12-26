// All floors at a glance: an exploded stack of each floor's rooms over the building outline and the camera that frames it, worked out without a map so both can be tested.
// Custom: MapLibre cannot raise a line or fit its camera to raised geometry.

import type { Feature, FeatureCollection, Polygon, Position } from "geojson";
import { css } from "lit";
import { Marker, type Map as MapLibreMap } from "maplibre-gl";
import { byLevel, mapBearing } from "./map-view";
import type { PlanFrame } from "./site-frame";

export type StackPoint = [number, number, number];

export const FLOOR_SPACING_M = 3.2;
const OUTLINE_RAISE_PX = 0.3;
const ROOM_FILL_RAISE_PX = 0.6;
const ROOM_EDGE_RAISE_PX = 0.9;
export const OUTLINE_PX = 1.5;
export const ROOM_EDGE_PX = 1.2;

export const VIEW_TURN_DEG = -45;
export const VIEW_PITCH_DEG = 55;
// MapLibre's fixed near plane loses depth precision with distance: at 2 degrees the rooms break up in stripes.
export const CARD_FIELD_OF_VIEW_DEG = 6;
export const FIT_MARGIN = 0.15;

const MAPLIBRE_TILE_SIZE_PX = 512;
const EARTH_RADIUS_M = 6371008.8;
const RADIANS = Math.PI / 180;

const floorsOf = (room: Feature): (string | null)[] => {
  const occupied = room.properties?.floor_ids;
  return Array.isArray(occupied) && occupied.length ? occupied : [room.properties?.floor_id ?? null];
};

export const stackFloors = (
  rooms: Feature[],
  levelOf: (floorId: string) => number | null,
  undrawn: string[] = [],
): string[] => {
  const floorIds = new Set<string>(undrawn);
  for (const room of rooms) for (const floorId of floorsOf(room)) if (floorId !== null) floorIds.add(floorId);
  return [...floorIds]
    .map((floor_id) => ({ floor_id, level: levelOf(floor_id) }))
    .sort(byLevel)
    .map((floor) => floor.floor_id);
};

export const floorBase = (index: number): number => index * FLOOR_SPACING_M;

export interface StackFloor {
  floorId: string;
  rooms: number;
  corners: StackPoint[];
}

export interface FloorStack {
  features: FeatureCollection<Polygon>;
  floors: StackFloor[];
  corners: StackPoint[];
}

const toMetres = (frame: PlanFrame, position: Position): [number, number] => {
  const [x, y] = frame.toLatticeUnits(position);
  return [x * frame.unitM, y * frame.unitM];
};

const fromMetres = (frame: PlanFrame, [x, y]: [number, number]): Position =>
  frame.fromLattice([x / frame.unitM, y / frame.unitM]);

export const metresForPixels = (pixels: number, zoom: number, latitude: number): number =>
  pixels / pixelsPerMetre(zoom, latitude);

export const edgeStrips = (polygon: Polygon, frame: PlanFrame, widthM: number): Polygon[] =>
  polygon.coordinates.flatMap((ring) =>
    ring.slice(1).flatMap((end, index) => {
      const [ax, ay] = toMetres(frame, ring[index]);
      const [bx, by] = toMetres(frame, end);
      const length = Math.hypot(bx - ax, by - ay);
      if (!length) return [];
      const half = widthM / 2;
      const [dx, dy] = [((bx - ax) / length) * half, ((by - ay) / length) * half];
      const corners: [number, number][] = [
        [ax - dx - dy, ay - dy + dx],
        [bx + dx - dy, by + dy + dx],
        [bx + dx + dy, by + dy - dx],
        [ax - dx + dy, ay - dy - dx],
      ];
      const positions = corners.map((corner) => fromMetres(frame, corner));
      return [{ type: "Polygon", coordinates: [[...positions, positions[0]]] } as Polygon];
    }),
  );

export const floorStack = (
  rooms: Feature<Polygon>[],
  outline: Polygon | undefined,
  floors: string[],
  frame: PlanFrame,
  pixelM: number,
): FloorStack => {
  const features: Feature<Polygon>[] = [];
  const corners: StackPoint[] = [];
  const cornersOnFloor = new Map<string | null, StackPoint[]>(floors.map((floorId) => [floorId, []]));
  const add = (kind: string, geometry: Polygon, base: number, top: number) =>
    features.push({ type: "Feature", geometry, properties: { kind, base_m: base, top_m: top } });
  const addCorners = (geometry: Polygon, floorId: string | null, z: number) => {
    for (const position of geometry.coordinates[0] ?? []) {
      const corner: StackPoint = [...toMetres(frame, position), z];
      corners.push(corner);
      cornersOnFloor.get(floorId)?.push(corner);
    }
  };
  if (outline) {
    for (const strip of edgeStrips(outline, frame, OUTLINE_PX * pixelM)) add("outline", strip, 0, OUTLINE_RAISE_PX * pixelM);
    addCorners(outline, floors[0] ?? null, 0);
  }
  for (const room of rooms) {
    for (const floorId of floorsOf(room)) {
      const index = floorId === null ? -1 : floors.indexOf(floorId);
      const base = index < 0 ? 0 : floorBase(index);
      add("room", room.geometry, base, base + ROOM_FILL_RAISE_PX * pixelM);
      for (const strip of edgeStrips(room.geometry, frame, ROOM_EDGE_PX * pixelM)) {
        add("edge", strip, base, base + ROOM_EDGE_RAISE_PX * pixelM);
      }
      addCorners(room.geometry, floorId, base);
    }
  }
  floors.forEach((floorId, index) => {
    if (outline && index > 0 && !rooms.some((room) => floorsOf(room).includes(floorId))) addCorners(outline, floorId, floorBase(index));
  });
  const floorsWithCorners = floors.map((floorId) => ({
    floorId,
    rooms: rooms.filter((room) => floorsOf(room).includes(floorId)).length,
    corners: cornersOnFloor.get(floorId)!,
  }));
  return { features: { type: "FeatureCollection", features }, floors: floorsWithCorners, corners };
};

export interface StackCamera {
  centre: [number, number];
  zoom: number;
  turnDeg: number;
  pitchDeg: number;
}

export interface StackScreen {
  width: number;
  height: number;
  fovDeg: number;
  latitude: number;
}

export interface Padding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const turnFromFrame = (mapBearingDeg: number, frameBearingDeg: number): number =>
  mapBearingDeg - mapBearing(frameBearingDeg);

export const pixelsPerMetre = (zoom: number, latitude: number): number =>
  (MAPLIBRE_TILE_SIZE_PX * 2 ** zoom) / (2 * Math.PI * EARTH_RADIUS_M * Math.cos(latitude * RADIANS));

export const projectPoint = (
  [x, y, z]: StackPoint,
  { centre, zoom, turnDeg, pitchDeg }: StackCamera,
  { width, height, fovDeg, latitude }: StackScreen,
): [number, number] | undefined => {
  const scale = pixelsPerMetre(zoom, latitude);
  const [turn, pitch] = [turnDeg * RADIANS, pitchDeg * RADIANS];
  const [dx, dy] = [x - centre[0], y - centre[1]];
  const right = (dx * Math.cos(turn) - dy * Math.sin(turn)) * scale;
  const ahead = (dx * Math.sin(turn) + dy * Math.cos(turn)) * scale;
  const up = z * scale;
  const distance = height / 2 / Math.tan((fovDeg * RADIANS) / 2);
  const depth = distance + ahead * Math.sin(pitch) - up * Math.cos(pitch);
  if (depth <= 0) return undefined;
  const raised = ahead * Math.cos(pitch) + up * Math.sin(pitch);
  return [width / 2 + (right * distance) / depth, height / 2 - (raised * distance) / depth];
};

const FIT_STEPS = 24;

export const fitStack = (
  points: StackPoint[],
  turnDeg: number,
  pitchDeg: number,
  screen: StackScreen,
  padding: Padding,
): { centre: [number, number]; zoom: number } | undefined => {
  if (!points.length) return undefined;
  const freeWidth = Math.max(screen.width - padding.left - padding.right, screen.width / 2);
  const freeHeight = Math.max(screen.height - padding.top - padding.bottom, screen.height / 2);
  const target = [
    Math.min(padding.left, screen.width - freeWidth) + freeWidth / 2,
    Math.min(padding.top, screen.height - freeHeight) + freeHeight / 2,
  ];
  const [turn, pitch] = [turnDeg * RADIANS, pitchDeg * RADIANS];
  let centre: [number, number] = [
    points.reduce((sum, point) => sum + point[0], 0) / points.length,
    points.reduce((sum, point) => sum + point[1], 0) / points.length,
  ];
  let zoom = 20;
  for (let step = 0; step < FIT_STEPS; step++) {
    const camera = { centre, zoom, turnDeg, pitchDeg };
    const projected = points.map((point) => projectPoint(point, camera, screen));
    if (projected.some((pixel) => !pixel)) {
      zoom -= 1;
      continue;
    }
    const xs = projected.map((pixel) => pixel![0]);
    const ys = projected.map((pixel) => pixel![1]);
    const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const scale = pixelsPerMetre(zoom, screen.latitude);
    const along = ((left + right) / 2 - target[0]) / scale;
    const ahead = -((top + bottom) / 2 - target[1]) / (scale * Math.cos(pitch));
    centre = [
      centre[0] + along * Math.cos(turn) + ahead * Math.sin(turn),
      centre[1] - along * Math.sin(turn) + ahead * Math.cos(turn),
    ];
    const room = Math.min(freeWidth / Math.max(right - left, 1), freeHeight / Math.max(bottom - top, 1));
    zoom += Math.log2(room / (1 + FIT_MARGIN));
  }
  return { centre, zoom };
};

export const labelAnchor = (
  corners: StackPoint[],
  camera: StackCamera,
  screen: StackScreen,
  side: LabelSide = "right",
): [number, number] | undefined => {
  const pixels = corners.map((corner) => projectPoint(corner, camera, screen));
  if (!pixels.length || pixels.some((pixel) => !pixel)) return undefined;
  const beyond = side === "right" ? (a: number, b: number) => a > b : (a: number, b: number) => a < b;
  return pixels.reduce((edge, pixel) => (beyond(pixel![0], edge![0]) ? pixel : edge))!;
};

export type LabelSide = "left" | "right";

export const LABEL_SIDE_FREE_PX = 120;

export const labelSide = (freeRightPx: number, freeLeftPx: number): LabelSide =>
  freeRightPx < LABEL_SIDE_FREE_PX && freeLeftPx > freeRightPx ? "left" : "right";

export const floorLabel = (name: string, rooms: number): { name: string; count?: string; dashed: boolean } =>
  rooms ? { name, count: roomCount(rooms), dashed: false } : { name: `${name} \u00b7 not drawn`, dashed: true };

export const roomCount = (rooms: number): string => (rooms === 1 ? "1 room" : `${rooms} rooms`);

export const floorLabelStyles = css`
  .floor-label {
    display: flex;
    flex-direction: column;
    padding: 0 var(--ha-space-3);
    pointer-events: none;
    color: var(--secondary-text-color);
    font-size: 13px;
    line-height: 16px;
    white-space: nowrap;
    text-shadow:
      0 0 3px var(--card-background-color),
      0 0 3px var(--card-background-color);
  }
  .floor-label.dashed {
    border: 1px dashed var(--secondary-text-color);
    border-radius: 8px;
  }
  .floor-label .count {
    font-size: 11px;
    line-height: 14px;
  }
`;

const cameraOf = (map: MapLibreMap, frame: PlanFrame): { camera: StackCamera; screen: StackScreen } => {
  const { lng, lat } = map.getCenter();
  const container = map.getContainer();
  return {
    camera: {
      centre: toMetres(frame, [lng, lat]),
      zoom: map.getZoom(),
      turnDeg: turnFromFrame(map.getBearing(), frame.bearingDeg),
      pitchDeg: map.getPitch(),
    },
    screen: { width: container.clientWidth, height: container.clientHeight, fovDeg: map.getVerticalFieldOfView(), latitude: lat },
  };
};

export class FloorLabels {
  private _floors: { floor: StackFloor; element: HTMLElement; marker: Marker; side: LabelSide }[] = [];
  private _frame?: PlanFrame;

  constructor(private readonly _map: MapLibreMap) {
    _map.on("move", this.update);
    _map.on("resize", this.update);
  }

  destroy() {
    this._map.off("move", this.update);
    this._map.off("resize", this.update);
    this.show([], undefined, () => "");
  }

  // A Marker's anchor cannot change after creation, so a new side needs a new Marker.
  private _marker(element: HTMLElement, side: LabelSide) {
    return new Marker({ element, anchor: side === "right" ? "left" : "right" }).setLngLat([0, 0]).addTo(this._map);
  }

  show(floors: StackFloor[], frame: PlanFrame | undefined, floorName: (floorId: string) => string) {
    for (const { marker } of this._floors) marker.remove();
    this._frame = frame;
    this._floors = floors.map((floor) => {
      const element = Object.assign(document.createElement("div"), { className: "floor-label" });
      const line = (className: string, text: string) =>
        Object.assign(document.createElement("span"), { className, textContent: text });
      const { name, count, dashed } = floorLabel(floorName(floor.floorId), floor.rooms);
      element.classList.toggle("dashed", dashed);
      element.append(line("name", name), ...(count ? [line("count", count)] : []));
      return { floor, element, marker: this._marker(element, "right"), side: "right" as LabelSide };
    });
    this.update();
  }

  get width(): number {
    return Math.max(0, ...this._floors.map(({ element }) => element.offsetWidth));
  }

  update = () => {
    const frame = this._frame;
    if (!frame || !this._floors.length) return;
    const { camera, screen } = cameraOf(this._map, frame);
    const anchors = this._floors.map(({ floor }) => labelAnchor(floor.corners, camera, screen));
    const stackRight = Math.max(0, ...anchors.map((anchor) => anchor?.[0] ?? 0));
    const stackLeft = Math.min(
      ...this._floors.map(({ floor }) => labelAnchor(floor.corners, camera, screen, "left")?.[0] ?? Infinity),
    );
    const side = labelSide(screen.width - stackRight, stackLeft);
    this._floors.forEach((entry, index) => {
      const anchor = side === "right" ? anchors[index] : labelAnchor(entry.floor.corners, camera, screen, side);
      entry.element.hidden = !anchor;
      if (entry.side !== side) {
        entry.marker.remove();
        Object.assign(entry, { marker: this._marker(entry.element, side), side });
      }
      if (anchor) entry.marker.setLngLat(this._map.unproject(anchor));
    });
  };
}

export const stackView = (
  stack: FloorStack,
  frame: PlanFrame,
  siteAxisDeg: number,
  screen: Omit<StackScreen, "latitude">,
  padding: Padding,
): { center: [number, number]; zoom: number; bearing: number; pitch: number } | undefined => {
  const bearing = mapBearing(siteAxisDeg + VIEW_TURN_DEG);
  const latitude = frame.fromLattice([0, 0])[1];
  const fit = fitStack(stack.corners, turnFromFrame(bearing, frame.bearingDeg), VIEW_PITCH_DEG, { ...screen, latitude }, padding);
  if (!fit) return undefined;
  const [lon, lat] = fromMetres(frame, fit.centre);
  return { center: [lon, lat], zoom: fit.zoom, bearing, pitch: VIEW_PITCH_DEG };
};
