// Checks the stack of floors and the camera that frames it, as pure functions in the site frame.
import type { Feature, Polygon } from "geojson";
import { expect, test } from "vitest";
import {
  CARD_FIELD_OF_VIEW_DEG,
  FIT_MARGIN,
  FLOOR_SPACING_M,
  type StackPoint,
  type StackScreen,
  fitStack,
  floorLabel,
  floorStack,
  labelSide,
  edgeStrips,
  labelAnchor,
  pixelsPerMetre,
  projectPoint,
  roomCount,
  stackFloors,
  stackView,
  turnFromFrame,
} from "../src/floor-stack";
import { PlanFrame } from "../src/site-frame";
import { siteFrameData } from "./site-frame-fixture";

const FRAME = PlanFrame.fromSite(siteFrameData([5, 52], 30));

const rectangle = (west: number, south: number, east: number, north: number): Polygon => {
  const at = (x: number, y: number) => FRAME.fromLattice([x / FRAME.unitM, y / FRAME.unitM]);
  return { type: "Polygon", coordinates: [[at(west, south), at(east, south), at(east, north), at(west, north), at(west, south)]] };
};

const millimetres = (metres: number) => Math.round(metres * 1000) / 1000 + 0;

const room = (geometry: Polygon, floor_id: string | null, floor_ids?: string[]): Feature<Polygon> => ({
  type: "Feature",
  geometry,
  properties: { floor_id, floor_ids: floor_ids ?? (floor_id ? [floor_id] : []) },
});

const LEVELS: Record<string, number | null> = { cellar: -1, ground: 0, first: 1, attic: null };
const levelOf = (floorId: string) => LEVELS[floorId] ?? null;

test.each([
  { name: "by level, lowest first", rooms: [room(rectangle(0, 0, 1, 1), "first"), room(rectangle(0, 0, 1, 1), "cellar")], floors: ["cellar", "first"] },
  { name: "a floor without a level above those with one", rooms: [room(rectangle(0, 0, 1, 1), "attic"), room(rectangle(0, 0, 1, 1), "ground")], floors: ["ground", "attic"] },
  { name: "a floor a room only reaches into", rooms: [room(rectangle(0, 0, 1, 1), "ground", ["ground", "first"])], floors: ["ground", "first"] },
  { name: "No floor is not in the stack", rooms: [room(rectangle(0, 0, 1, 1), null)], floors: [] },
])("stackFloors orders the floors $name", ({ rooms, floors }) => {
  expect(stackFloors(rooms, levelOf)).toEqual(floors);
});

const ONE_CM_PIXEL_M = 0.01;

const bases = (rooms: Feature<Polygon>[], outline: Polygon | undefined, floors: string[]): string[] => [
  ...new Set(
    floorStack(rooms, outline, floors, FRAME, ONE_CM_PIXEL_M).features.features.map(
      (feature) => `${feature.properties!.kind} ${millimetres(feature.properties!.base_m)}`,
    ),
  ),
];

const upper = FLOOR_SPACING_M;

test.each([
  {
    name: "the outline lies on the ground under the lowest floor only, each room on its own floor",
    rooms: [room(rectangle(0, 0, 4, 4), "ground"), room(rectangle(0, 0, 4, 4), "first")],
    outline: rectangle(0, 0, 8, 6),
    expected: ["outline 0", "room 0", "edge 0", `room ${upper}`, `edge ${upper}`],
  },
  {
    name: "without an outline only the rooms",
    rooms: [room(rectangle(0, 0, 4, 4), "ground")],
    outline: undefined,
    expected: ["room 0", "edge 0"],
  },
  {
    name: "a room on two floors lies on both",
    rooms: [room(rectangle(0, 0, 4, 4), "ground", ["ground", "first"])],
    outline: undefined,
    expected: ["room 0", "edge 0", `room ${upper}`, `edge ${upper}`],
  },
  {
    name: "a room on No floor lies on the ground with the outline",
    rooms: [room(rectangle(1, 1, 3, 3), null)],
    outline: rectangle(0, 0, 8, 6),
    expected: ["outline 0", "room 0", "edge 0"],
  },
])("floorStack: $name", ({ rooms, outline, expected }) => {
  expect(bases(rooms, outline, stackFloors(rooms, levelOf))).toEqual(expected);
});

test("floorStack gives each floor its room count and the corners drawn on it, the outline's on the lowest, and frames them all", () => {
  const rooms = [room(rectangle(0, 0, 4, 3), "ground"), room(rectangle(4, 0, 8, 3), "ground", ["ground", "first"])];
  const stack = floorStack(rooms, rectangle(0, 0, 8, 6), ["ground", "first"], FRAME, ONE_CM_PIXEL_M);
  expect(stack.floors.map((floor) => [floor.floorId, floor.rooms])).toEqual([["ground", 2], ["first", 1]]);
  const rounded = (corners: StackPoint[]) => [...new Set(corners.map((corner) => corner.map(millimetres).join(" ")))].sort();
  const plan = (z: number, corners: [number, number][]) => corners.map(([x, y]) => [x, y, millimetres(z)].join(" "));
  const ground = plan(0, [[0, 0], [8, 0], [8, 6], [0, 6], [4, 0], [4, 3], [0, 3], [8, 3]]);
  const first = plan(upper, [[4, 0], [8, 0], [8, 3], [4, 3]]);
  expect(rounded(stack.floors[0].corners)).toEqual([...ground].sort());
  expect(rounded(stack.floors[1].corners)).toEqual([...first].sort());
  expect(rounded(stack.corners)).toEqual([...ground, ...first].sort());
});

test("edgeStrips draws each edge as a strip of the given width that runs past both corners by half that", () => {
  const strips = edgeStrips(rectangle(0, 0, 4, 3), FRAME, 0.1);
  expect(strips).toHaveLength(4);
  const metres = strips[0].coordinates[0].map((position) => FRAME.toLatticeUnits(position).map((unit) => millimetres(unit * FRAME.unitM)));
  const xs = metres.map(([x]) => x);
  const ys = metres.map(([, y]) => y);
  expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([-0.05, 4.05, -0.05, 0.05]);
});

test.each([
  [1, "1 room"],
  [4, "4 rooms"],
])("a floor with %i rooms is labelled %s", (rooms, text) => {
  expect(roomCount(rooms)).toBe(text);
});

test.each([
  { zoom: 0, latitude: 60, expected: 1024 / (2 * Math.PI * 6371008.8) },
])("pixelsPerMetre at zoom $zoom and latitude $latitude", ({ zoom, latitude, expected }) => {
  expect(pixelsPerMetre(zoom, latitude)).toBeCloseTo(expected, 12);
});

const SCREEN: StackScreen = { width: 800, height: 600, fovDeg: 36.87, latitude: 0 };
const PIXELS_PER_METRE_AT_ZOOM_20 = pixelsPerMetre(20, 0);
const camera = (turnDeg: number, pitchDeg: number) => ({ centre: [10, 20] as [number, number], zoom: 20, turnDeg, pitchDeg });

test.each([
  { name: "the centre is the middle of the screen", point: [10, 20, 0], turn: 0, pitch: 55, expected: [400, 300] },
  { name: "x runs right at turn 0", point: [11, 20, 0], turn: 0, pitch: 0, expected: [400 + PIXELS_PER_METRE_AT_ZOOM_20, 300] },
  { name: "y runs up at turn 0", point: [10, 21, 0], turn: 0, pitch: 0, expected: [400, 300 - PIXELS_PER_METRE_AT_ZOOM_20] },
  { name: "x runs up at turn 90", point: [11, 20, 0], turn: 90, pitch: 0, expected: [400, 300 - PIXELS_PER_METRE_AT_ZOOM_20] },
  { name: "x runs down to the right at turn -45", point: [10 + Math.SQRT2, 20, 0], turn: -45, pitch: 0, expected: [400 + PIXELS_PER_METRE_AT_ZOOM_20, 300 + PIXELS_PER_METRE_AT_ZOOM_20] },
])("projectPoint: $name", ({ point, turn, pitch, expected }) => {
  const [x, y] = projectPoint(point as StackPoint, camera(turn, pitch), SCREEN)!;
  expect(x).toBeCloseTo(expected[0], 6);
  expect(y).toBeCloseTo(expected[1], 6);
});

test("projectPoint: a raised point rises on screen under a tilted camera and looms nearer under a flat one", () => {
  const raised: StackPoint = [11, 20, 3];
  const tilted = projectPoint(raised, camera(0, 55), SCREEN)!;
  expect(tilted[1]).toBeLessThan(300);
  const flat = projectPoint(raised, camera(0, 0), SCREEN)!;
  expect(flat[1]).toBeCloseTo(300, 9);
  expect(flat[0]).toBeGreaterThan(400 + PIXELS_PER_METRE_AT_ZOOM_20);
});

test("projectPoint: a point behind the camera has no pixel", () => {
  expect(projectPoint([10, -1e6, 0], camera(0, 80), SCREEN)).toBeUndefined();
});

test.each([
  [270, 0, 0],
  [225, 0, -45],
  [0, 90, 0],
])("turnFromFrame: map bearing %i over a frame bearing %i is a turn of %i", (mapBearingDeg, frameBearingDeg, turn) => {
  expect(turnFromFrame(mapBearingDeg, frameBearingDeg)).toBe(turn);
});

const THREE_FLOOR_HOUSE: StackPoint[] = [0, 5, 10, 10.3].flatMap((z) =>
  [[0, 0], [9, 0], [9, 7], [0, 7]].map(([x, y]) => [x, y, z] as StackPoint),
);

test.each([
  { name: "a wide card from the front corner", screen: { width: 800, height: 400 }, padding: { top: 0, right: 0, bottom: 0, left: 0 }, turn: -45, fov: CARD_FIELD_OF_VIEW_DEG },
  { name: "a phone with controls on top and bottom", screen: { width: 390, height: 700 }, padding: { top: 120, right: 0, bottom: 90, left: 0 }, turn: -45, fov: 36.87 },
  { name: "a panel with labels on the right", screen: { width: 1440, height: 800 }, padding: { top: 80, right: 200, bottom: 100, left: 0 }, turn: 30, fov: 36.87 },
])("fitStack fits the whole stack in the free space with its margin: $name", ({ screen, padding, turn, fov }) => {
  const full: StackScreen = { ...screen, fovDeg: fov, latitude: 52 };
  const fit = fitStack(THREE_FLOOR_HOUSE, turn, 55, full, padding)!;
  const pixels = THREE_FLOOR_HOUSE.map((point) => projectPoint(point, { ...fit, turnDeg: turn, pitchDeg: 55 }, full)!);
  const xs = pixels.map(([x]) => x);
  const ys = pixels.map(([, y]) => y);
  const freeWidth = screen.width - padding.left - padding.right;
  const freeHeight = screen.height - padding.top - padding.bottom;
  const [width, height] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  expect(Math.max(width / freeWidth, height / freeHeight)).toBeCloseTo(1 / (1 + FIT_MARGIN), 2);
  expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(padding.left + freeWidth / 2, 0);
  expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(padding.top + freeHeight / 2, 0);
});

test("fitStack has nothing to fit without points", () => {
  expect(fitStack([], 0, 55, SCREEN, { top: 0, right: 0, bottom: 0, left: 0 })).toBeUndefined();
});

test("labelAnchor is the floor's rightmost corner on screen", () => {
  const corners: StackPoint[] = [[0, 0, 0.3], [9, 0, 0.3], [9, 7, 0.3], [0, 7, 0.3]];
  const view = { centre: [4.5, 3.5] as [number, number], zoom: 20, turnDeg: -45, pitchDeg: 55 };
  const pixels = corners.map((corner) => projectPoint(corner, view, SCREEN)!);
  expect(labelAnchor(corners, view, SCREEN)).toEqual(pixels[2]);
});

test("stackView looks from 45 degrees left of the site axis, 35 degrees above the horizon", () => {
  const stack = floorStack([room(rectangle(0, 0, 4, 3), "ground")], undefined, ["ground"], FRAME, ONE_CM_PIXEL_M);
  const view = stackView(stack, FRAME, 30, { width: 800, height: 600, fovDeg: 36.87 }, { top: 0, right: 0, bottom: 0, left: 0 })!;
  expect(view).toMatchObject({ bearing: 255, pitch: 55 });
});

test.each([
  { name: "a drawn floor", rooms: 2, expected: { name: "Ground", count: "2 rooms", dashed: false } },
  { name: "an undrawn floor", rooms: 0, expected: { name: "Ground \u00b7 not drawn", count: undefined, dashed: true } },
])("floorLabel names $name", ({ rooms, expected }) => {
  expect(floorLabel("Ground", rooms)).toEqual(expected);
});

test.each([
  { right: 119, left: 500, side: "left" },
  { right: 119, left: 20, side: "right" },
  { right: 120, left: 500, side: "right" },
])("labels go with $right px free right and $left left: $side", ({ right, left, side }) => {
  expect(labelSide(right, left)).toBe(side);
});

test("an undrawn floor joins the stack at its level and is labelled at the outline", () => {
  const rooms = [room(rectangle(0, 0, 4, 3), "ground"), room(rectangle(0, 0, 4, 3), "attic")];
  const floors = stackFloors(rooms, levelOf, ["first"]);
  expect(floors).toEqual(["ground", "first", "attic"]);
  const stack = floorStack(rooms, rectangle(0, 0, 8, 6), floors, FRAME, ONE_CM_PIXEL_M);
  const first = stack.floors[1];
  expect(first.rooms).toBe(0);
  expect(first.corners.length).toBeGreaterThan(0);
  expect(first.corners.every((corner) => millimetres(corner[2]) === FLOOR_SPACING_M)).toBe(true);
});

test("an undrawn first floor counts the outline's corners once", () => {
  const outline = rectangle(0, 0, 8, 6);
  const stack = floorStack([], outline, ["ground"], FRAME, ONE_CM_PIXEL_M);
  expect(stack.corners).toHaveLength(outline.coordinates[0].length);
  expect(stack.floors[0].corners).toHaveLength(outline.coordinates[0].length);
});
