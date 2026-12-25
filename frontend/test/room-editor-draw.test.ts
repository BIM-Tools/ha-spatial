// @vitest-environment happy-dom
// Checks drawing boxes: the grid, joins, snapping, and which room is next and selected.
import area from "@turf/area";
import type { Feature } from "geojson";
import { afterEach, expect, test, vi } from "vitest";
import {
  buttonNamed,
  handlers,
  jumpTo,
  liveMarkers,
  nextFrame,
  toasts,
  onUpdateOf,
  settle,
  SITE,
  siteReply,
  sources,
  resetFakes,
  guideText,
  queryRenderedFeatures,
} from "./panel-harness";
import {
  SITE_BEARING,
  INCH_FRAME_DATA,
  FRAME,
  pixelBox,
  KITCHEN,
  OUTLINE,
  mountEditor,
  activeFilter,
  activeChip,
  showFloor,
  mouse,
  tap,
  drag,
  saves,
  expectOnGrid,
  expectCornersNear,
  activateKitchen,
  snapHighlights,
  tapRoom,
} from "./room-editor-fixture";
import { siteFrameData } from "./site-frame-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import { edgeLengths, isAxisRectangle } from "../src/plan";
import { PlanFrame } from "../src/site-frame";
import "../src/spatial-panel";

afterEach(resetFakes);

test("a mouse drag draws a box with live side labels, its area only once the box has room for it, and saves it in one batch", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  const shownLabels = () => liveMarkers().filter((marker) => marker.element.style.visibility !== "hidden").map((marker) => marker.element.textContent);
  handlers.mousedown(mouse(100, 0));
  handlers.mousemove(mouse(200, 50));
  await nextFrame();
  expect(shownLabels()).toContain("50.0 m²");
  handlers.mousemove(mouse(140, 30));
  await nextFrame();
  expect(shownLabels()).toEqual(expect.arrayContaining(["4.00 m", "3.00 m"]));
  expect(shownLabels()).not.toContain("12.0 m²");
  handlers.mouseup(mouse(140, 30));
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  const [{ areas }] = saves(connection);
  expect(Object.keys(areas)).toEqual(["bath"]);
  expect(area(areas.bath)).toBeCloseTo(12, 1);
});

test("before any Align the map turns north up and boxes run north to south", async () => {
  const { panel, connection } = mountEditor(async (message) =>
    message.type === "spatial/site" ? siteReply({ bearing_deg: null, outline: OUTLINE }) : undefined,
  );
  await showFloor(panel);
  expect(jumpTo).toHaveBeenLastCalledWith(expect.objectContaining({ bearing: 0, pitch: 0 }));
  drag([200, -100], [240, -70]);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  const [{ areas }] = saves(connection);
  expect(isAxisRectangle(PlanFrame.fromSite(siteFrameData(SITE, 0)), areas.bath)).toBe(true);
});

test("a drawn room is selected with its add band off, and a drag just outside it draws the next room until it is clicked", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  drag([100, 0], [140, 30]);
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
  expect(activeChip(panel)).toBe("Bath");
  expect(activeFilter()).toEqual(["==", ["get", "area_id"], "bath"]);
  expect(guideText(panel)).toBe("Next room: Hall Click Bath to add to it");
  drag([145, 5], [180, 30]);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  expect(Object.keys(saves(connection)[1].areas)).toEqual(["hall"]);
});

test("after a click on a room a drag just outside it adds to it, and stretching or moving it does not turn the band on", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  await tapRoom(panel, "kitchen");
  expect(guideText(panel)).toBe("Next room: Bath Start a drag just outside Kitchen to add to it");
  drag([55, 5], [80, 40]);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  expect(Object.keys(saves(connection)[0].areas)).toEqual(["kitchen"]);
});

test("a box apart from the room it adds to shows in the warning colour and saves nothing, with the reason", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  await activateKitchen(panel);
  const draftApart = () => (sources["spatial-draft"].data as Feature).properties?.apart;
  // With Alt it starts where it was pressed, not on the wall.
  const withAlt = (x: number, y: number) => ({ ...mouse(x, y), originalEvent: { button: 0, altKey: true } });
  handlers.mousedown(withAlt(62, 20));
  handlers.mousemove(withAlt(90, 40));
  await nextFrame();
  expect(draftApart()).toBe(true);
  handlers.mouseup(withAlt(90, 40));
  await vi.waitFor(() => expect(toasts).toEqual([{ message: "A room is one shape: draw against it" }]));
  expect(saves(connection)).toEqual([]);
  expect(buttonNamed(panel, "Undo")!.disabled).toBe(true);
});

test("a drag deep in another room pans, a click there selects it, a click on empty floor deselects, and none writes", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  const press = mouse(25, 25);
  handlers.mousedown(press);
  expect(press.preventDefault).not.toHaveBeenCalled();
  handlers.mousemove(mouse(65, 61));
  handlers.mouseup(mouse(65, 61));
  await tapRoom(panel, "kitchen");
  expect(activeFilter()).toEqual(["==", ["get", "area_id"], "kitchen"]);
  queryRenderedFeatures.mockReturnValue([]);
  tap(300, 300);
  await settle(panel);
  expect(activeFilter()).toEqual(["==", ["get", "area_id"], ""]);
  expect(activeChip(panel)).toBe("Bath");
  expect(saves(connection)).toEqual([]);
});

test("a drawn box's corners land on the grid", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  drag([100.4, 0.3], [140.2, 29.6]);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  const [{ areas }] = saves(connection);
  expectOnGrid(FRAME, areas.bath);
  expect(edgeLengths(FRAME, areas.bath).map((m) => Math.round(m * 1e6) / 1e6)).toEqual([4, 3, 4, 3]);
});

test("a box joins in the frame its gesture started in, also when the frame changes before release", async () => {
  let inches = false;
  const { panel, connection } = mountEditor(async (message) =>
    inches && message.type === "spatial/site"
      ? siteReply({ bearing_deg: SITE_BEARING, outline: OUTLINE, frame: INCH_FRAME_DATA })
      : undefined,
  );
  await showFloor(panel);
  await activateKitchen(panel);
  handlers.mousedown(mouse(55, 45));
  handlers.mousemove(mouse(70, 30));
  await nextFrame();
  inches = true;
  await onUpdateOf(connection)();
  handlers.mousemove(mouse(100, 0));
  handlers.mouseup(mouse(100, 0));
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  expectOnGrid(FRAME, saves(connection)[0].areas.kitchen, 1);
  expect(toasts).toEqual([]);
});

test("rooms on other floors are not candidates, rooms on this floor and the outline are", async () => {
  const { panel, setFeed } = mountEditor();
  setFeed([
    { type: "Feature", id: "kitchen", geometry: KITCHEN, properties: { floor_id: "ground", level: 0 } },
    { type: "Feature", id: "attic", geometry: pixelBox(200, 0, 250, 50), properties: { floor_id: "loft", level: 1 } },
  ]);
  await showFloor(panel);
  // Near a corner the two walls that meet there light up, and the corner; the attic's wall, away
  // from the lines through the kitchen's corners, lights up nothing.
  handlers.mousemove(mouse(203, 22));
  await nextFrame();
  expect(snapHighlights()).toEqual([]);
  handlers.mousemove(mouse(53, 2));
  await nextFrame();
  expect(snapHighlights()).toEqual(["LineString", "LineString", "Point"]);
  handlers.mousemove(mouse(103, 102));
  await nextFrame();
  expect(snapHighlights()).toEqual(["LineString", "LineString", "Point"]);
});

test("boxes while a save is in flight are ignored", async () => {
  let release = () => {};
  const { panel, connection } = mountEditor(async (message) => {
    if (message.type !== "spatial/area/update_geometries") return undefined;
    await new Promise<void>((resolve) => (release = resolve));
    return { area_m2: {} };
  });
  await showFloor(panel);
  drag([100, 0], [140, 30]);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  drag([140, 0], [180, 30]);
  await settle(panel);
  expect(saves(connection)).toHaveLength(1);
  release();
  await vi.waitFor(() => expect(activeChip(panel)).toBe("Bath"));
  await settle(panel);
  drag([100, 60], [140, 90]);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
});

test("a floor change during a drag saves nothing", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  handlers.mousedown(mouse(100, 0));
  handlers.mousemove(mouse(140, 30));
  buttonNamed(panel, "Loft")!.click();
  await settle(panel);
  handlers.mouseup(mouse(140, 30));
  await settle(panel);
  expect(saves(connection)).toEqual([]);
});

// The first write waits for `answer`, which fails it on request; later writes are answered at once.
const slowFirstSave = () => {
  let answer: (fails?: boolean) => void = () => {};
  let first = true;
  const mounted = mountEditor(async (message) => {
    if (message.type !== "spatial/area/update_geometries" || !first) return undefined;
    first = false;
    if (await new Promise<boolean | undefined>((resolve) => (answer = resolve))) throw new Error("connection lost");
    return undefined;
  });
  return { ...mounted, answer: (fails?: boolean) => answer(fails) };
};

test.each<[string, boolean, string]>([
  ["a save", false, "hall"],
  ["a failed save", true, "bath"],
])("a press while %s runs never pans, and becomes the drag once the save ends", async (_name, fails, areaId) => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { panel, connection, answer } = slowFirstSave();
  await showFloor(panel);
  drag([100, 0], [140, 30]);
  const press = mouse(200, 0);
  handlers.mousedown(press);
  expect(press.preventDefault).toHaveBeenCalled();
  handlers.mousemove(mouse(240, 30));
  answer(fails);
  await settle(panel);
  handlers.mouseup(mouse(240, 30));
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  expect(Object.keys(saves(connection)[1].areas)).toEqual([areaId]);
  expectCornersNear(saves(connection)[1].areas[areaId], pixelBox(200, 0, 240, 30));
  vi.restoreAllMocks();
});

test("a press released before the save ends does nothing", async () => {
  const { panel, connection, answer } = slowFirstSave();
  await showFloor(panel);
  drag([100, 0], [140, 30]);
  drag([200, 0], [240, 30]);
  handlers.click(mouse(240, 30));
  answer();
  await settle(panel);
  expect(saves(connection)).toHaveLength(1);
});

test("a click on a room while a save runs still selects it", async () => {
  const { panel, answer } = slowFirstSave();
  await showFloor(panel);
  drag([100, 0], [140, 30]);
  await tapRoom(panel, "kitchen");
  expect(activeChip(panel)).toBe("Kitchen");
  answer();
  await settle(panel);
  expect(activeChip(panel)).toBe("Kitchen");
});
