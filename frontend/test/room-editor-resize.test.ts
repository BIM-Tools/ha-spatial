// @vitest-environment happy-dom
// Checks how the panel wires a drag of a wall or a side control: what it saves, records, hides and shows.
import type { Feature, Polygon, Position } from "geojson";
import { afterEach, expect, test, vi } from "vitest";
import { EMPTY, buttonNamed, handlers, liveMarkers, mapCanvas, nextFrame, onUpdateOf, resetFakes, settle, sources, chooseFromMenu, toasts } from "./panel-harness";
import {
  FRAME,
  chip,
  ctrlZ,
  feature,
  key,
  mountEditor,
  mouse,
  pixelBox,
  saves,
  sent,
  sideButtons,
  siteSaves,
  showFloor,
  tapRoom,
  typeSide,
  KITCHEN,
  OUTLINE,
  editorMarkers,
  handleCorners,
  pixelShape,
} from "./room-editor-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import "../src/spatial-panel";

afterEach(() => {
  resetFakes();
  vi.restoreAllMocks();
});

const cornerSet = (shape: Polygon) =>
  shape.coordinates[0]
    .slice(0, -1)
    .map((corner) => FRAME.toLattice(corner))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const latticeBox = (left: number, bottom: number, right: number, top: number) =>
  [
    [left, bottom],
    [left, top],
    [right, bottom],
    [right, top],
  ].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const KITCHEN_BOX = latticeBox(0, -200, 200, 0);

const draftLabels = () =>
  liveMarkers()
    .filter((marker) => !marker.element.firstElementChild && !marker.element.matches(".room-label, .building-label"))
    .filter((marker) => marker.element.style.visibility !== "hidden")
    .map((marker) => marker.element.textContent);
const sideTexts = () => sideButtons().map((button) => button.textContent);
const held = () => sideButtons().map((button) => button.style.borderColor === "var(--primary-color)");
const kitchenLabelShown = () => liveMarkers().some((marker) => marker.element.matches('.room-label[data-area="kitchen"]'));

const dragThrough = (points: [number, number][]) => {
  handlers.mousedown(mouse(...points[0]));
  for (const point of points.slice(1)) handlers.mousemove(mouse(...point));
  handlers.mouseup(mouse(...points[points.length - 1]));
};

const selectKitchen = async (outline?: null) => {
  const mounted = mountEditor(undefined, outline);
  await showFloor(mounted.panel);
  await tapRoom(mounted.panel, "kitchen");
  return mounted;
};

test("an edge drag of a room shows the new shape without its side controls, and saves once with one undo step", async () => {
  const { panel, connection } = await selectKitchen();
  expect(kitchenLabelShown()).toBe(true);
  const press = mouse(1, 25);
  handlers.mousedown(press);
  expect(press.preventDefault).toHaveBeenCalled();
  handlers.mousemove(mouse(-19.2, 25));
  await nextFrame();
  expect(draftLabels()).toContain("7.00 m");
  expect(kitchenLabelShown()).toBe(false);
  expect(sideButtons().map((button) => button.style.visibility)).toEqual(["hidden", "hidden"]);
  handlers.mouseup(mouse(-19.2, 25));
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  expect(cornerSet(saves(connection)[0].areas.kitchen)).toEqual(latticeBox(-80, -200, 200, 0));
  await vi.waitFor(() => expect(sideTexts()).toEqual(["7.00 m", "5.00 m"]));
  expect(kitchenLabelShown()).toBe(true);
  buttonNamed(panel, "Undo")!.click();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  expect(cornerSet(saves(connection)[1].areas.kitchen)).toEqual(KITCHEN_BOX);
});

test("the pointer turns into a resize arrow over an edge of the selected room, and a move arrow inside it", async () => {
  await selectKitchen();
  handlers.mousemove(mouse(1, 25));
  await nextFrame();
  expect(mapCanvas.style.cursor).toBe("ew-resize");
  handlers.mousemove(mouse(25, 25));
  await nextFrame();
  expect(mapCanvas.style.cursor).toBe("move");
});

test("the Building shows every wall's length while a corner drag slants two of them", async () => {
  const { panel } = mountEditor();
  await showFloor(panel);
  chip(panel, "Building").click();
  await settle(panel);
  handlers.mousedown(mouse(100, 100));
  handlers.mousemove(mouse(140, 70));
  await nextFrame();
  expect(mapCanvas.style.cursor).toBe("move");
  expect(sideTexts()).toEqual(["14.32 m", "13.60 m", "10.00 m", "10.00 m"]);
});

test("with the map turned 40 degrees off the site axis the edge drag follows the room's edges", async () => {
  const { panel, connection } = await selectKitchen();
  const map = (panel as unknown as { _map: { setBearing(bearing: number): void; project(at: Position): { x: number; y: number } } })
    ._map;
  map.setBearing(340);
  const screenOf = (point: [number, number]): [number, number] => {
    const { x, y } = map.project(FRAME.fromLattice(point));
    return [x, y];
  };
  dragThrough([screenOf([4, -100]), screenOf([-30, -100]), screenOf([-76.8, -100])]);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  expect(cornerSet(saves(connection)[0].areas.kitchen)).toEqual(latticeBox(-80, -200, 200, 0));
});

test("an edge drag of the Building rectangle hides the room labels under its draft and saves the outline", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  chip(panel, "Building").click();
  await settle(panel);
  handlers.mousedown(mouse(99, 150));
  handlers.mousemove(mouse(110, 150));
  expect(kitchenLabelShown()).toBe(false);
  handlers.mouseup(mouse(120, 150));
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(1));
  expect(cornerSet(siteSaves(connection)[0].outline!)).toEqual(latticeBox(0, -800, 484, -400));
  expect(saves(connection).map((save) => save.areas)).toEqual([{}]);
});

test("Escape cancels an edge drag without a save", async () => {
  const { panel, connection } = await selectKitchen();
  handlers.mousedown(mouse(1, 25));
  handlers.mousemove(mouse(-19.2, 25));
  key("keydown", "Escape");
  expect(sources["spatial-draft"].data).toEqual(EMPTY);
  handlers.mouseup(mouse(-19.2, 25));
  await settle(panel);
  expect(saves(connection)).toEqual([]);
  expect(sideTexts()).toEqual(["5.00 m", "5.00 m"]);
  expect(held()).toEqual([false, false]);
  expect(kitchenLabelShown()).toBe(true);
});

test.each<[string, () => void]>([
  ["Ctrl+Z", () => ctrlZ()],
  ["Ctrl+Shift+Z", () => ctrlZ(true)],
  ["Delete", () => key("keydown", "Delete")],
])("%s during an edge drag changes nothing, so the release saves against the room as grabbed", async (_, press) => {
  const { panel, connection } = await selectKitchen();
  typeSide(1, "6");
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  await settle(panel);
  typeSide(1, "7");
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  await settle(panel);
  ctrlZ();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(3));
  await settle(panel);
  const grabbed = saves(connection)[2].areas.kitchen;
  handlers.mousedown(mouse(1, 25));
  handlers.mousemove(mouse(-12, 25));
  const before = sent(connection).length;
  press();
  await settle(panel);
  expect(sent(connection)).toHaveLength(before);
  handlers.mouseup(mouse(-19.2, 25));
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(4));
  await settle(panel);
  ctrlZ();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(5));
  expect(saves(connection)[4].areas.kitchen).toEqual(grabbed);
});

const touchScreen = () =>
  vi.spyOn(window, "matchMedia").mockImplementation(
    (media: string) => ({ matches: media === "(pointer: coarse)", addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList,
  );
const grips = () =>
  liveMarkers()
    .map((marker) => marker.element.firstElementChild as HTMLElement | null)
    .filter((element) => element?.className === "side-grip") as HTMLElement[];

test("with a finger every wall of the room carries a grip that takes no press; a mouse has none", async () => {
  const matchMedia = touchScreen();
  await selectKitchen();
  expect(grips().map((grip) => [grip.style.pointerEvents, grip.parentElement!.style.pointerEvents])).toEqual(Array(4).fill(["none", "none"]));
  matchMedia.mockRestore();
  resetFakes();
  await selectKitchen();
  expect(grips()).toEqual([]);
});

test("a wall on screen too short for its grip to clear its neighbour's carries none", async () => {
  touchScreen();
  const { panel, connection, setFeed } = await selectKitchen();
  setFeed([feature("kitchen", pixelShape([0, 0], [100, 0], [100, 60], [80, 60], [80, 100], [0, 100]))]);
  await onUpdateOf(connection)();
  await settle(panel);
  expect(grips().map((grip) => grip.parentElement!.style.visibility).sort()).toEqual(["", "", "", "", "hidden", "hidden"]);
});

test("after a drag that changes nothing the side controls show what a refresh brought meanwhile", async () => {
  const { panel, connection, setFeed } = await selectKitchen();
  handlers.mousedown(mouse(1, 25));
  handlers.mousemove(mouse(-12, 25));
  setFeed([feature("kitchen", pixelBox(0, 0, 60, 50))]);
  await onUpdateOf(connection)();
  await settle(panel);
  handlers.mousemove(mouse(1, 25));
  handlers.mouseup(mouse(1, 25));
  await settle(panel);
  expect(saves(connection)).toEqual([]);
  expect(sideTexts()).toEqual(["6.00 m", "5.00 m"]);
});

test("corner handles sit on the active room's corners only, and not on All", async () => {
  const { panel } = mountEditor();
  await showFloor(panel);
  expect(handleCorners()).toEqual([]);
  await tapRoom(panel, "kitchen");
  expect(handleCorners()).toEqual(KITCHEN.coordinates[0].slice(0, -1));
  chip(panel, "Building").click();
  await settle(panel);
  expect(handleCorners()).toEqual(OUTLINE.coordinates[0].slice(0, -1));
  buttonNamed(panel, "All")!.click();
  await settle(panel);
  expect(handleCorners()).toEqual([]);
});

test("leaving the floor or aligning leaves no side markers", async () => {
  const { panel } = mountEditor();
  await showFloor(panel);
  for (const name of ["Loft", "Change alignment"]) {
    await tapRoom(panel, "kitchen");
    expect(sideButtons()).toHaveLength(2);
    if (name === "Change alignment") await chooseFromMenu(panel, name);
    else buttonNamed(panel, name)!.click();
    await settle(panel);
    expect(editorMarkers()).toEqual([]);
    await showFloor(panel);
  }
});

const box = (x1: number, y1: number, x2: number, y2: number) => pixelShape([x1, y1], [x2, y1], [x2, y2], [x1, y2]);
const selectOutlineOverTwoFloors = async () => {
  const mounted = mountEditor();
  const attic = { ...feature("attic", box(80, 100, 100, 200)), properties: { floor_id: "loft", level: 1, floors_up: 0, on_facade_override: true } };
  mounted.setFeed([feature("bath", box(40, 100, 100, 200)), attic]);
  await showFloor(mounted.panel);
  chip(mounted.panel, "Building").click();
  await settle(mounted.panel);
  return mounted;
};
const shownRooms = () =>
  Object.fromEntries((sources.areas.data as { features: { id: string; geometry: Polygon }[] }).features.map((room) => [room.id, cornerSet(room.geometry)]));
const BATH = latticeBox(160, -800, 400, -400);
const ATTIC = latticeBox(320, -800, 400, -400);

test("an outline drag writes the rooms of every floor with it, once, and one undo brings them back", async () => {
  const { panel, connection } = await selectOutlineOverTwoFloors();
  dragThrough([[100, 150], [90, 150], [70, 150]]);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  const [saved] = saves(connection) as unknown as { areas: Record<string, Polygon | null>; site: object }[];
  expect(cornerSet(saved.areas.bath!)).toEqual(latticeBox(160, -800, 280, -400));
  expect(saved.areas.attic).toBeNull();
  expect(Object.keys(saved.areas).sort()).toEqual(["attic", "bath"]);
  expect(Object.keys(saved.site)).toEqual(["outline"]);
  expect(shownRooms()).toEqual({ bath: latticeBox(160, -800, 280, -400) });
  await vi.waitFor(() => expect(toasts.map((toast) => toast.message)).toEqual(["Attic (Loft) is back in the rooms to place"]));
  buttonNamed(panel, "Undo")!.click();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  const undone = saves(connection)[1] as unknown as { areas: Record<string, Polygon>; properties: object; site: { outline: Polygon } };
  expect([cornerSet(undone.areas.bath), cornerSet(undone.areas.attic)]).toEqual([BATH, ATTIC]);
  expect(undone.properties).toEqual({ attic: { floors_up: 0, on_facade_override: true } });
  expect(cornerSet(undone.site.outline)).toEqual(latticeBox(0, -800, 400, -400));
});

test("an outline drag that a room upstairs cannot take writes nothing, names it and brings the rooms back", async () => {
  const { connection } = await selectOutlineOverTwoFloors();
  handlers.mousedown(mouse(100, 200));
  handlers.mousemove(mouse(90, 200));
  handlers.mousemove(mouse(60, 200));
  expect((sources["spatial-draft"].data as Feature).properties?.apart).toBe(true);
  handlers.mouseup(mouse(60, 200));
  expect(toasts).toEqual([{ message: "Attic (Loft) cannot take this shape" }]);
  expect(saves(connection)).toEqual([]);
  expect(shownRooms()).toEqual({ bath: BATH, attic: ATTIC });
});

test("Escape after a preview of an outline drag brings the stored rooms back", async () => {
  const { connection } = await selectOutlineOverTwoFloors();
  handlers.mousedown(mouse(100, 150));
  handlers.mousemove(mouse(90, 150));
  handlers.mousemove(mouse(70, 150));
  expect(shownRooms()).toEqual({ bath: latticeBox(160, -800, 280, -400) });
  key("keydown", "Escape");
  expect(shownRooms()).toEqual({ bath: BATH, attic: ATTIC });
  expect(saves(connection)).toEqual([]);
});
