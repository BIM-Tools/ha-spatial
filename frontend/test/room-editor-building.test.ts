// @vitest-environment happy-dom
// Checks drawing, moving, resizing and reshaping the building outline with the Building pill.
import area from "@turf/area";
import type { Polygon } from "geojson";
import { afterEach, expect, test, vi } from "vitest";
import { buttonNamed, handlers, liveMarkers, settle, resetFakes, toasts, guideText } from "./panel-harness";
import {
  FRAME,
  mountEditor,
  chipNames,
  activeChip,
  chip,
  showFloor,
  mouse,
  tap,
  saves,
  typeSide,
  siteSaves,
  buildingHighlight,
  ctrlZ,
  key,
  pixelShape,
  sideField,
  sideError,
  sideButtons,
  enterSide,
  OUTLINE,
  feature,
  KITCHEN,
  pixelBox,
  expectCornersNear,
} from "./room-editor-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import { edgeLengths } from "../src/plan";
import "../src/spatial-panel";

afterEach(resetFakes);

const L_CORNERS: [number, number][] = [
  [100, 0],
  [140, 0],
  [140, 30],
  [120, 30],
  [120, 20],
  [100, 20],
];
const showOutline = async (panel: HTMLElement) => {
  await showFloor(panel);
  chip(panel, "Building").click();
  await settle(panel);
};
const placeCorners = (corners: [number, number][]) => corners.forEach(([x, y]) => tap(x, y));

test("without an outline the Building pill is active; clicking the first corner again saves the outline, which stays selected to check", async () => {
  const { panel, connection } = mountEditor(undefined, null);
  await showFloor(panel);
  await vi.waitFor(() => expect(chipNames(panel)).toEqual(["Building", "Kitchen", "Bath", "Hall", "New area"]));
  expect(activeChip(panel)).toBe("Bath");
  chip(panel, "Building").click();
  await settle(panel);
  expect(activeChip(panel)).toBe("Building");
  expect(chip(panel, "Building").getAttribute("data-linked")).toBe("false");
  expect(guideText(panel)).toContain("Click each corner, or click a building on the map.");
  placeCorners(L_CORNERS.slice(0, 2));
  await settle(panel);
  expect(guideText(panel)).toContain("Click each corner.");
  placeCorners(L_CORNERS.slice(2));
  await settle(panel);
  expect(guideText(panel)).toContain("Click the first corner to finish.");
  expect(siteSaves(connection)).toEqual([]);
  tap(101, 1);
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(1));
  const [saved] = siteSaves(connection);
  expect(Object.keys(saved)).toEqual(["outline"]);
  expect(saved.outline!.coordinates[0]).toHaveLength(7);
  expect(area(saved.outline!)).toBeCloseTo(10, 1);
  expect(saves(connection).map((save) => save.areas)).toEqual([{}]);
  await vi.waitFor(() => expect(guideText(panel)).toMatch(/^Check one length you know/));
  expect(activeChip(panel)).toBe("Building");
  expect(chip(panel, "Building").getAttribute("data-linked")).toBe("true");
});

test("undo of the first outline removes it", async () => {
  const { panel, connection } = mountEditor(undefined, null);
  await showOutline(panel);
  placeCorners([...L_CORNERS, L_CORNERS[0]]);
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(1));
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
  buttonNamed(panel, "Undo")!.click();
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(2));
  expect(siteSaves(connection)[1]).toEqual({ outline: null });
});

test.each<[string, (panel: HTMLElement) => void]>([
  ["Escape", () => key("keydown", "Escape")],
  ["Ctrl Z", () => ctrlZ()],
  ["the Undo button", (panel) => buttonNamed(panel, "Undo")!.click()],
])("%s drops the last corner while the outline is drawn", async (_name, takeBack) => {
  const { panel, connection } = mountEditor(undefined, null);
  await showOutline(panel);
  expect(buttonNamed(panel, "Undo")!.disabled).toBe(true);
  placeCorners([...L_CORNERS, [60, 60]]);
  await settle(panel);
  expect(buttonNamed(panel, "Undo")!.disabled).toBe(false);
  takeBack(panel);
  tap(...L_CORNERS[0]);
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(1));
  expect(area(siteSaves(connection)[0].outline!)).toBeCloseTo(10, 1);
});

test("Escape on the only corner ends the ring, so the next click starts a new one", async () => {
  const { panel, connection } = mountEditor(undefined, null);
  await showOutline(panel);
  tap(60, 60);
  key("keydown", "Escape");
  placeCorners([...L_CORNERS, L_CORNERS[0]]);
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(1));
  expect(area(siteSaves(connection)[0].outline!)).toBeCloseTo(10, 1);
});

test("a ring that crosses itself is refused with a toast and stays open", async () => {
  const { panel, connection } = mountEditor(undefined, null);
  await showOutline(panel);
  placeCorners([
    [100, 0],
    [140, 30],
    [140, 0],
    [100, 30],
    [100, 0],
  ]);
  await vi.waitFor(() => expect(toasts).toEqual([{ message: "The outline cannot cross itself" }]));
  expect(siteSaves(connection)).toEqual([]);
  key("keydown", "Escape");
  tap(100, 0);
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(1));
  expect(area(siteSaves(connection)[0].outline!)).toBeCloseTo(6, 1);
});

const SLANTED = pixelShape([0, 100], [100, 100], [105, 200], [0, 200]);
const latticeCorners = (shape: Polygon) => shape.coordinates[0].slice(0, -1).map((corner) => FRAME.toLattice(corner));
const sideLengths = () => liveMarkers().flatMap((marker) => (marker.element.firstElementChild?.className === "side-length" ? [marker.element.firstElementChild] : []));
const selectSlantedOutline = async () => {
  const mounted = mountEditor(undefined, SLANTED);
  await showFloor(mounted.panel);
  chip(mounted.panel, "Building").click();
  await settle(mounted.panel);
  return mounted;
};
test.each<[string, () => void, [number, number][]]>([
  [
    "its slanted wall's corner dragged onto the line of the others",
    () => {
      handlers.mousedown(mouse(105, 200));
      handlers.mousemove(mouse(98, 195));
      handlers.mouseup(mouse(100.2, 200));
    },
    [[0, -400], [400, -400], [400, -800], [0, -800]],
  ],
  [
    "its slanted wall dragged out, along the wall's normal",
    () => {
      handlers.mousedown(mouse(102.5, 150));
      handlers.mousemove(mouse(112.5, 150));
      handlers.mouseup(mouse(112.5, 150));
    },
    [[0, -400], [440, -398], [460, -798], [0, -800]],
  ],
])("a selected outline of another shape shows a length on every side, typed on all but the slanted one, and %s saves it once with one undo step", async (_name, drag, corners) => {
  const { panel, connection } = await selectSlantedOutline();
  expect(sideButtons().map((button) => button.textContent)).toEqual(["10.00 m", "10.50 m", "10.00 m"]);
  expect(sideLengths().map((length) => length.textContent)).toEqual(["10.01 m"]);
  drag();
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(1));
  expect(latticeCorners(siteSaves(connection)[0].outline!)).toEqual(corners);
  expect(sideField()).toBeUndefined();
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
  buttonNamed(panel, "Undo")!.click();
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(2));
  expect(siteSaves(connection)[1].outline).toEqual(SLANTED);
});

test("a corner of an outline of another shape dragged so that its walls cross is refused with a toast and saves nothing", async () => {
  const { panel, connection } = await selectSlantedOutline();
  handlers.mousedown(mouse(105, 200));
  handlers.mousemove(mouse(60, 180));
  handlers.mouseup(mouse(-30, 150));
  await settle(panel);
  expect(toasts).toEqual([{ message: "The outline cannot cross itself" }]);
  expect(siteSaves(connection)).toEqual([]);
});

test("a digit opens the width of an outline of another shape, and Enter saves the outline alone", async () => {
  const { connection } = await selectSlantedOutline();
  key("keydown", "9");
  enterSide("9");
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(1));
  expect(latticeCorners(siteSaves(connection)[0].outline!)).toEqual([[40, -400], [400, -400], [420, -800], [40, -800]]);
  expect(saves(connection).map((save) => save.areas)).toEqual([{}]);
});

test("Tab after a typed width of a stepped outline opens the wall that moved, not the step beside its old place", async () => {
  const stepped = FRAME.polygonOf([[[0, 0], [100, 0], [100, 40], [60, 40], [60, 100], [0, 100]]]);
  const { panel, connection } = mountEditor(undefined, stepped);
  await showFloor(panel);
  chip(panel, "Building").click();
  await settle(panel);
  sideButtons()[0].click();
  enterSide("5", "Tab");
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(1));
  await vi.waitFor(() => expect(sideField()?.value).toBe("1.00"));
});

test.each<[string, typeof selectSlantedOutline, number, string, string]>([
  ["makes the outline cross itself", selectSlantedOutline, 1, "0.1", "The outline cannot cross itself"],
  [
    "leaves a room a sharp corner",
    async () => {
      const mounted = mountEditor();
      mounted.setFeed([feature("bath", pixelShape([40, 100], [100, 100], [100, 200], [70, 200]))]);
      await showOutline(mounted.panel);
      return mounted;
    },
    0,
    "6",
    "Bath cannot take this shape",
  ],
])("a typed length that %s is refused in the field and saves nothing", async (_name, select, edge, length, message) => {
  const { panel, connection } = await select();
  typeSide(edge, length);
  await settle(panel);
  expect([sideField()?.value, sideError()]).toEqual([length, message]);
  expect([...siteSaves(connection), ...saves(connection)]).toEqual([]);
});

test.each<[string, number, Polygon]>([
  ["a courtyard", 0, { type: "Polygon", coordinates: [OUTLINE.coordinates[0], pixelShape([20, 120], [40, 120], [40, 140], [20, 140]).coordinates[0]] }],
  ["a corner in line in one wall", 3, pixelShape([0, 100], [50, 100], [100, 100], [100, 200], [0, 200])],
])("an outline with %s has %i fields", async (_name, fields, outline) => {
  const { panel } = mountEditor(undefined, outline);
  await showFloor(panel);
  chip(panel, "Building").click();
  await settle(panel);
  expect(sideButtons()).toHaveLength(fields);
});

test("the selected outline is highlighted, and typing a side resizes it without writing a room", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  expect(buildingHighlight()).toBe("none");
  await showOutline(panel);
  expect(buildingHighlight()).toBe("visible");
  typeSide(0, "12");
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(1));
  expect(edgeLengths(FRAME, siteSaves(connection)[0].outline!)[0]).toBeCloseTo(12, 3);
  expect(saves(connection).map((save) => save.areas)).toEqual([{}]);
  chip(panel, "Kitchen").click();
  await settle(panel);
  expect(buildingHighlight()).toBe("none");
});

test.each<[string, string, Record<string, [number, number][]>]>([
  ["shorter", "8", { bath: [[200, -400], [320, -400], [320, -800], [200, -800]] }],
  ["longer", "12", {}],
])("a typed %s length of the outline writes the rooms that made way for it", async (_name, length, rooms) => {
  const { panel, connection, setFeed } = mountEditor();
  setFeed([feature("bath", pixelShape([50, 100], [100, 100], [100, 200], [50, 200]))]);
  await showOutline(panel);
  typeSide(0, length);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  const written = Object.entries(saves(connection)[0].areas).map(([id, shape]) => [id, latticeCorners(shape).sort()]);
  expect(Object.fromEntries(written)).toEqual(Object.fromEntries(Object.entries(rooms).map(([id, corners]) => [id, [...corners].sort()])));
});

const cutKitchen = async (corners: [number, number][], kitchen?: Polygon) => {
  const mounted = mountEditor(undefined, null);
  if (kitchen) mounted.setFeed([feature("kitchen", kitchen)]);
  await showOutline(mounted.panel);
  placeCorners([...corners, corners[0]]);
  await settle(mounted.panel);
  return mounted;
};

test("an outline drawn through a room saves both at once, and one Undo takes both back", async () => {
  const { panel, connection } = await cutKitchen([
    [-20, -20],
    [40, -20],
    [40, 70],
    [-20, 70],
  ]);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  expect(siteSaves(connection)[0].outline).toBeDefined();
  expect(area(saves(connection)[0].areas.kitchen) / area(KITCHEN)).toBeCloseTo(0.8, 2);
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
  buttonNamed(panel, "Undo")!.click();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  expect(siteSaves(connection)[1]).toEqual({ outline: null });
  expectCornersNear(saves(connection)[1].areas.kitchen, KITCHEN);
});

test("an outline a room cannot make way for is refused by name, and the ring stays open", async () => {
  const { panel, connection } = await cutKitchen(
    [
      [-20, -20],
      [120, -20],
      [0, 60],
      [-20, 60],
    ],
    pixelBox(0, 0, 100, 40),
  );
  expect(toasts).toEqual([{ message: "Kitchen cannot take this shape" }]);
  expect(saves(connection)).toEqual([]);
  expect(guideText(panel)).toContain("Click the first corner to finish.");
});
