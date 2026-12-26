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
  settle,
  SITE,
  siteReply,
  sources,
  resetFakes,
  guideText,
  queryRenderedFeatures,
} from "./panel-harness";
import {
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
  expectCornersNear,
  activateKitchen,
  snapHighlights,
  tapRoom,
  chip,
  ctrlZ,
  key,
  strip,
  type Panel,
} from "./room-editor-fixture";
import { siteFrameData } from "./site-frame-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import { isAxisRectangle } from "../src/plan";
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
  expect(guideText(panel)).toBe("Click a length to type the exact size");
  drag([145, 5], [180, 30]);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  expect(Object.keys(saves(connection)[1].areas)).toEqual(["hall"]);
});

test("after a click on a room a drag just outside it adds to it", async () => {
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

test("rooms on other floors are not candidates, rooms on this floor and the outline are", async () => {
  const { panel, setFeed } = mountEditor();
  setFeed([
    { type: "Feature", id: "kitchen", geometry: KITCHEN, properties: { floor_id: "ground", level: 0 } },
    { type: "Feature", id: "attic", geometry: pixelBox(200, 0, 250, 50), properties: { floor_id: "loft", level: 1 } },
  ]);
  await showFloor(panel);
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

const drawInsideKitchen = async (panel: HTMLElement) => {
  drag([15, 15], [35, 35]);
  await settle(panel);
};

const pick = async (panel: HTMLElement, name: string) => {
  chip(panel, name).click();
  await settle(panel);
};

const tapEmptyFloor = async (panel: HTMLElement) => {
  queryRenderedFeatures.mockReturnValue([]);
  tap(300, 300);
  await settle(panel);
};

const drawBath = async (panel: HTMLElement) => {
  drag([100, 0], [140, 30]);
  await settle(panel);
};

test.each<[string, string, (panel: Panel) => Promise<unknown>]>([
  ["a dashed name", "hall", (panel) => pick(panel, "Hall")],
  ["the highlighted next name", "bath", (panel) => pick(panel, "Bath")],
  [
    "the highlighted name of a removed room",
    "bath",
    async (panel) => {
      await drawBath(panel);
      key("keydown", "Delete");
      await settle(panel);
      await pick(panel, "Bath");
    },
  ],
  [
    "the add button",
    "room_1",
    async (panel) => {
      strip(panel)!.dispatchEvent(new CustomEvent("area-create"));
      await settle(panel);
    },
  ],
])("after %s a drag inside another room draws there and cuts the hole in one change", async (_name, areaId, arm) => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  await arm(panel);
  const before = saves(connection).length;
  await drawInsideKitchen(panel);
  expect(saves(connection)).toHaveLength(before + 1);
  const { areas } = saves(connection)[before];
  expect(Object.keys(areas).sort()).toEqual([areaId, "kitchen"].sort());
  expect(areas.kitchen.coordinates).toHaveLength(2);
});

test.each<[string, (panel: Panel) => Promise<unknown>]>([
  ["without a pick", async () => {}],
  [
    "after a click on empty floor",
    async (panel) => {
      await pick(panel, "Hall");
      await tapEmptyFloor(panel);
    },
  ],
  [
    "after a click on a room",
    async (panel) => {
      await pick(panel, "Hall");
      await tapRoom(panel, "kitchen");
      await tapEmptyFloor(panel);
    },
  ],
  [
    "after changing floor",
    async (panel) => {
      await pick(panel, "Hall");
      buttonNamed(panel, "Loft")!.click();
      await settle(panel);
      buttonNamed(panel, "Ground floor")!.click();
      await settle(panel);
    },
  ],
  [
    "once the picked room is drawn",
    async (panel) => {
      await pick(panel, "Bath");
      await drawBath(panel);
    },
  ],
  [
    "after removing a room",
    async (panel) => {
      await drawBath(panel);
      key("keydown", "Delete");
      await settle(panel);
    },
  ],
  [
    "after undoing a drawing",
    async (panel) => {
      await pick(panel, "Bath");
      await drawBath(panel);
      ctrlZ();
      await settle(panel);
    },
  ],
])("%s a drag inside another room saves nothing", async (_name, arrange) => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  await arrange(panel);
  const before = saves(connection).length;
  await drawInsideKitchen(panel);
  expect(saves(connection)).toHaveLength(before);
});
