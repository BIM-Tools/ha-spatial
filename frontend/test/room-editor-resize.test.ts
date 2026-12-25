// @vitest-environment happy-dom
// Checks how the panel wires a drag of a wall or a side control: what it saves, records, hides and shows.
import type { Polygon, Position } from "geojson";
import { afterEach, expect, test, vi } from "vitest";
import { EMPTY, buttonNamed, handlers, liveMarkers, mapCanvas, nextFrame, onUpdateOf, queryRenderedFeatures, resetFakes, settle, sources, chooseFromMenu } from "./panel-harness";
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
} from "./room-editor-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import "../src/spatial-panel";

afterEach(() => {
  resetFakes();
  vi.restoreAllMocks();
});

// The lattice corners of a shape, in a fixed order, whatever corner its ring starts at.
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
// KITCHEN in lattice units: a pixel is 4 units, and lattice y runs up the screen.
const KITCHEN_BOX = latticeBox(0, -200, 200, 0);

// The draft's own chips that show: plain labels, not the editor's side buttons or the room labels.
const draftLabels = () =>
  liveMarkers()
    .filter((marker) => !marker.element.firstElementChild && !marker.element.matches(".room-label, .building-label"))
    .filter((marker) => marker.element.style.visibility !== "hidden")
    .map((marker) => marker.element.textContent);
// The chips are the buttons, for the kitchen on its bottom and left side.
const sideTexts = () => sideButtons().map((button) => button.textContent);
const held = () => sideButtons().map((button) => button.style.borderColor === "var(--primary-color)");
// Where a side's Marker sits, in lattice units.
const sideAt = (edgeIndex: number) => {
  const marker = liveMarkers().find((each) => each.element.firstElementChild === sideButtons()[edgeIndex])!;
  return FRAME.toLatticeUnits(marker.lngLat!).map((units) => Math.round(units));
};
// Where a side's Marker sits against its midpoint, in pixels, and whether its control shows.
const sideOffset = (edgeIndex: number) => liveMarkers().find((each) => each.element.firstElementChild === sideButtons()[edgeIndex])!.offset;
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
  // On the control itself, which a press then passes through.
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
  expect(saves(connection)).toEqual([]);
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
  // A typed side and an undone one leave both an undo and a redo step.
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

// A phone or a tablet: the main pointer is a finger.
const touchScreen = () =>
  vi.spyOn(window, "matchMedia").mockImplementation(
    (media: string) => ({ matches: media === "(pointer: coarse)", addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList,
  );
// The grips are marks on the walls, apart from the chips.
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

test("a side shared with another room on the floor moves its length to the opposite side", async () => {
  const { panel, connection, setFeed } = await selectKitchen();
  setFeed([feature("kitchen", pixelBox(0, 0, 200, 150)), feature("bath", pixelBox(0, 150, 200, 200))]);
  await onUpdateOf(connection)();
  await settle(panel);
  // The width on the top side, the depth on the left.
  expect([0, 1].map(sideAt).map((at) => at.map((n) => n + 0))).toEqual([
    [400, 0],
    [0, -300],
  ]);
});

// The placement rule at work on the side controls: an unmeasured pill is 0 x 0 px, so a chip sits 8 px off its edge.
test("a room of 200 x 150 px keeps its two chips 8 px outside the bottom and left sides", async () => {
  const { panel, connection, setFeed } = await selectKitchen();
  setFeed([feature("kitchen", pixelBox(0, 0, 200, 150))]);
  await onUpdateOf(connection)();
  await settle(panel);
  expect([0, 1].map(sideOffset).map((offset) => offset!.map((n) => Math.round(n) + 0))).toEqual([[0, 8], [-8, 0]]);
});

test("a room under 60 px shows its width chip below and its depth chip right of it, and hides the grips", async () => {
  touchScreen();
  await selectKitchen();
  // The depth chip is the left side's, moved to the right side, where the rule puts it.
  expect(sideOffset(0)).toEqual([0, 8]);
  expect(sideOffset(1)).toEqual([8, 0]);
  expect(sideAt(1)).toEqual([200, -100]);
  expect(grips().map((grip) => grip.parentElement!.style.visibility)).toEqual(Array(4).fill("hidden"));
});

test("after the room is deselected a map move leaves its removed side markers alone", async () => {
  const { panel } = await selectKitchen();
  const removed = liveMarkers().filter((marker) => marker.element.firstElementChild instanceof HTMLButtonElement);
  expect(removed).toHaveLength(2);
  queryRenderedFeatures.mockReturnValue([]);
  handlers.click(mouse(300, 300));
  await settle(panel);
  expect(sideButtons()).toEqual([]);
  for (const marker of removed) marker.offset = [99, 99];
  handlers.move();
  expect(removed.map((marker) => marker.offset)).toEqual([[99, 99], [99, 99]]);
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
