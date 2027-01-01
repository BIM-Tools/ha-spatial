// @vitest-environment happy-dom
// Checks what a drag of a room saves: one write with every changed room, one undo step and what is said.
import area from "@turf/area";
import type { FeatureCollection, Polygon } from "geojson";
import { afterEach, expect, test, vi } from "vitest";
import {
  EMPTY,
  buttonNamed,
  handlers,
  onUpdateOf,
  settle,
  sources,
  resetFakes,
  nextFrame,
  toasts,
} from "./panel-harness";
import {
  pixelBox,
  KITCHEN,
  mountEditor,
  showFloor,
  mouse,
  drag,
  key,
  saves,
  expectCornersNear,
  activateKitchen,
  tapRoom,
} from "./room-editor-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import "../src/spatial-panel";

afterEach(resetFakes);

const shownRooms = () => new Map((sources.areas.data as { features: { id: string; geometry: Polygon }[] }).features.map((room) => [room.id, room.geometry]));

const draggedShape = () =>
  (sources["spatial-preview"].data as FeatureCollection<Polygon>).features.find(({ properties }) => properties!.role === "dragged")!.geometry;

test("a drag that ends less than half a grid step from where it started saves nothing and records no undo step", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  await activateKitchen(panel);
  handlers.mousedown(mouse(25, 25));
  handlers.mousemove(mouse(40, 25));
  handlers.mousemove(mouse(25.2, 25.1));
  handlers.mouseup(mouse(25.2, 25.1));
  await settle(panel);
  expect(saves(connection)).toEqual([]);
  expect(sources["spatial-draft"].data).toEqual(EMPTY);
  expect(buttonNamed(panel, "Undo")!.disabled).toBe(true);
});

test("a drag inside the selected room moves it without panning, and undo puts it back", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  await activateKitchen(panel);
  const press = mouse(25, 25);
  handlers.mousedown(press);
  expect(press.preventDefault).toHaveBeenCalled();
  handlers.mousemove(mouse(45, 25));
  await nextFrame();
  expectCornersNear(draggedShape(), pixelBox(20, 0, 70, 50));
  expectCornersNear(shownRooms().get("kitchen")!, pixelBox(20, 0, 70, 50));
  handlers.mouseup(mouse(45, 25));
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  const [{ areas }] = saves(connection);
  expect(Object.keys(areas)).toEqual(["kitchen"]);
  expectCornersNear(areas.kitchen, pixelBox(20, 0, 70, 50));
  expect(area(areas.kitchen)).toBeCloseTo(25, 1);
  expect(toasts).toEqual([]);
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
  buttonNamed(panel, "Undo")!.click();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  expect(saves(connection)[1].areas).toEqual({ kitchen: KITCHEN });
});

const feedOf = (...shapes: [string, Polygon][]) =>
  shapes.map(([id, geometry]) => ({ type: "Feature", id, geometry, properties: { floor_id: "ground", level: 0, floors_up: 1, on_facade_override: true } }));

test("one drop saves every changed room at once and names a room that lost its drawing; Undo restores a covered room with its properties", async () => {
  const { panel, connection, setFeed } = mountEditor();
  await showFloor(panel);
  const bath = pixelBox(60, 0, 80, 50);
  setFeed(feedOf(["kitchen", KITCHEN], ["bath", bath]));
  await onUpdateOf(connection)();
  await tapRoom(panel, "kitchen");
  drag([25, 25], [55, 25]);
  await vi.waitFor(() => expect(toasts).toEqual([{ message: "Bath is back in the rooms to place", duration: 10_000 }]));
  expect(saves(connection)).toHaveLength(1);
  expect(saves(connection)[0].areas.bath).toBeNull();
  expectCornersNear(saves(connection)[0].areas.kitchen, pixelBox(30, 0, 80, 50));
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
  buttonNamed(panel, "Undo")!.click();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  expect(saves(connection)[1]).toMatchObject({ areas: { kitchen: KITCHEN, bath }, properties: { bath: { floors_up: 1, on_facade_override: true } } });
});

test("Space during a move cancels it", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  await activateKitchen(panel);
  handlers.mousedown(mouse(25, 25));
  handlers.mousemove(mouse(45, 25));
  key("keydown", " ");
  expect(sources["spatial-draft"].data).toEqual(EMPTY);
  handlers.mouseup(mouse(45, 25));
  key("keyup", " ");
  await settle(panel);
  expect(saves(connection)).toEqual([]);
});

test("an update during a move saves the room as it was grabbed", async () => {
  const { panel, connection, setFeed } = mountEditor();
  await showFloor(panel);
  await tapRoom(panel, "kitchen");
  handlers.mousedown(mouse(25, 25));
  setFeed([{ type: "Feature", id: "kitchen", geometry: pixelBox(0, 0, 60, 60), properties: { floor_id: "ground", level: 0 } }]);
  await onUpdateOf(connection)();
  handlers.mousemove(mouse(45, 25));
  handlers.mouseup(mouse(45, 25));
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  expectCornersNear(saves(connection)[0].areas.kitchen, pixelBox(20, 0, 70, 50));
});

test.each<[string, (connection: ReturnType<typeof mountEditor>["connection"]) => unknown]>([
  ["a feed refresh", (connection) => onUpdateOf(connection)()],
  ["a style reload", () => handlers["style.load"]()],
])("after %s during a drag the map still shows the running preview", async (_name, redraw) => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  await activateKitchen(panel);
  handlers.mousedown(mouse(25, 25));
  handlers.mousemove(mouse(45, 25));
  await nextFrame();
  await redraw(connection);
  await settle(panel);
  expectCornersNear(shownRooms().get("kitchen")!, pixelBox(20, 0, 70, 50));
  expectCornersNear(draggedShape(), pixelBox(20, 0, 70, 50));
  handlers.mouseup(mouse(45, 25));
});
