// @vitest-environment happy-dom
// Checks undo, redo and removing a shape.
import { afterEach, expect, test, vi } from "vitest";
import {
  areaEntry,
  buttonNamed,
  chooseFromMenu,
  guideText,
  handlers,
  headerButton,
  onUpdateOf,
  queryRenderedFeatures,
  nextFrame,
  settle,
  resetFakes,
  siteReply,
  toastMessages,
  toasts,
} from "./panel-harness";
import {
  FRAME_DATA,
  KITCHEN,
  OUTLINE,
  SITE_BEARING,
  pixelBox,
  showFloor,
  sent,
  siteSaves,
  mountEditor,
  chipNames,
  chip,
  key,
  saves,
  tapRoom,
  ctrlZ,
  drag,
  mouse,
  failFirstSave,
} from "./room-editor-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import "../src/spatial-panel";

afterEach(resetFakes);

test.each<[string, (panel: HTMLElement) => void, (panel: HTMLElement) => void]>([
  ["the buttons", (panel) => buttonNamed(panel, "Undo")!.click(), (panel) => buttonNamed(panel, "Redo")!.click()],
  ["Ctrl+Z and Ctrl+Shift+Z", () => ctrlZ(), () => ctrlZ(true)],
])("undo by %s removes a new footprint and redo saves it again", async (_name, undo, redo) => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  drag([100, 0], [140, 30]);
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
  undo(panel);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  expect(saves(connection)[1].areas).toEqual({ bath: null });
  await vi.waitFor(() => expect(buttonNamed(panel, "Redo")!.disabled).toBe(false));
  redo(panel);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(3));
  expect(saves(connection)[2].areas).toEqual(saves(connection)[0].areas);
});

test("Remove shape is enabled only while the selected room has a shape", async () => {
  const { panel } = mountEditor();
  await showFloor(panel);
  await tapRoom(panel, "kitchen");
  await vi.waitFor(() => expect(buttonNamed(panel, "Remove shape")!.disabled).toBe(false));
  chip(panel, "Bath").click();
  await vi.waitFor(() => expect(buttonNamed(panel, "Remove shape")!.disabled).toBe(true));
});

const KITCHEN_PROPERTIES = { floors_up: 1, on_facade_override: true };

test.each<[string, (panel: HTMLElement) => void]>([
  ["Delete", () => key("keydown", "Delete")],
  ["the Remove shape button", (panel) => buttonNamed(panel, "Remove shape")!.click()],
])("%s removes the selected shape in one save, undo brings it back with its properties, and redo removes it", async (_name, remove) => {
  const { panel, connection, setFeed } = mountEditor();
  setFeed([{ type: "Feature", id: "kitchen", geometry: KITCHEN, properties: { floor_id: "ground", level: 0, ...KITCHEN_PROPERTIES } }]);
  await showFloor(panel);
  await tapRoom(panel, "kitchen");
  remove(panel);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  expect(saves(connection)[0].areas).toEqual({ kitchen: null });
  await vi.waitFor(() => expect(toastMessages()).toEqual(["Kitchen shape removed"]));
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
  toasts[0].action!.action();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  expect(saves(connection)[1]).toMatchObject({ areas: { kitchen: KITCHEN }, properties: { kitchen: KITCHEN_PROPERTIES } });
  await vi.waitFor(() => expect(buttonNamed(panel, "Redo")!.disabled).toBe(false));
  buttonNamed(panel, "Redo")!.click();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(3));
  expect(saves(connection)[2]).toMatchObject({ areas: { kitchen: null }, properties: {} });
});

test("removing the outline names it, and the toast offers Undo", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  const building = chipNames(panel)[0]!;
  chip(panel, building).click();
  await vi.waitFor(() => expect(buttonNamed(panel, "Remove shape")!.disabled).toBe(false));
  key("keydown", "Delete");
  await vi.waitFor(() => expect(toastMessages()).toEqual([`${building} shape removed`]));
  toasts[0].action!.action();
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(2));
});

const HALL = pixelBox(50, 0, 100, 50);
const ATTIC = pixelBox(0, 0, 80, 80);

const HALL_PROPERTIES = { floors_up: 0, on_facade_override: false };
const mountTwoFloors = () => {
  const mounted = mountEditor();
  mounted.setFeed([
    { type: "Feature", id: "kitchen", geometry: KITCHEN, properties: { floor_id: "ground", level: 0, ...KITCHEN_PROPERTIES } },
    { type: "Feature", id: "hall", geometry: HALL, properties: { floor_id: "ground", level: 0, ...HALL_PROPERTIES } },
    { type: "Feature", id: "attic", geometry: ATTIC, properties: { floor_id: "loft", level: 1 } },
  ]);
  return mounted;
};

const toggleMenu = async (panel: HTMLElement) => {
  headerButton(panel, "More options")!.click();
  await settle(panel);
};

test("Clear <floor> removes the floor's room shapes in one save, leaves the outline, and its toast's Undo restores them", async () => {
  const { panel, connection } = mountTwoFloors();
  await showFloor(panel);
  await chooseFromMenu(panel, "Clear Ground floor");
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  expect(saves(connection)[0].areas).toEqual({ kitchen: null, hall: null });
  expect(siteSaves(connection)).toEqual([]);
  await vi.waitFor(() => expect(toastMessages()).toEqual(["Ground floor cleared"]));
  expect(toasts[0].action?.text).toBe("Undo");
  toasts[0].action!.action();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  expect(saves(connection)[1]).toMatchObject({
    areas: { kitchen: KITCHEN, hall: HALL },
    properties: { kitchen: KITCHEN_PROPERTIES, hall: HALL_PROPERTIES },
  });
  await vi.waitFor(() => expect(buttonNamed(panel, "Redo")!.disabled).toBe(false));
  buttonNamed(panel, "Redo")!.click();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(3));
  expect(saves(connection)[2]).toMatchObject({ areas: { kitchen: null, hall: null }, properties: {} });
});

test("the clear toast's Undo does nothing once another change came after the clear", async () => {
  const { panel, connection } = mountTwoFloors();
  await showFloor(panel);
  await chooseFromMenu(panel, "Clear Ground floor");
  await vi.waitFor(() => expect(toastMessages()).toEqual(["Ground floor cleared"]));
  const [cleared] = toasts;
  drag([100, 0], [140, 30]);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
  cleared.action!.action();
  await settle(panel);
  expect(saves(connection)).toHaveLength(2);
});

const turnedByAnotherClient = async (connection: ReturnType<typeof mountEditor>["connection"], outline: typeof OUTLINE | null = OUTLINE) => {
  const read = connection.sendMessagePromise.getMockImplementation()!;
  connection.sendMessagePromise.mockImplementation(async (message) =>
    message.type === "spatial/site" ? siteReply({ bearing_deg: SITE_BEARING + 5, outline }) : read(message),
  );
  await onUpdateOf(connection)();
};

test.each([
  [
    "this panel's Align",
    async ({ panel }: ReturnType<typeof mountTwoFloors>) => {
      queryRenderedFeatures.mockReturnValue([{ geometry: pixelBox(0, 100, 100, 200) }]);
      await chooseFromMenu(panel, "Change alignment");
      const [lng, lat] = pixelBox(0, 100, 100, 200).coordinates[0][0];
      handlers.click({ point: { x: 1, y: 2 }, lngLat: { lng, lat } });
    },
  ],
  [
    "another client",
    ({ connection }: ReturnType<typeof mountTwoFloors>) => turnedByAnotherClient(connection),
  ],
])("a new site bearing from %s leaves nothing to undo", async (_name, turn) => {
  const mounted = mountTwoFloors();
  const { panel } = mounted;
  await showFloor(panel);
  await chooseFromMenu(panel, "Clear Ground floor");
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
  await turn(mounted);
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(true));
});

test("a new site bearing closes the Retry of a failed save", async () => {
  const { panel, connection } = mountEditor(failFirstSave(), null);
  await showFloor(panel);
  drag([100, 0], [140, 30]);
  await vi.waitFor(() => expect(toasts.at(-1)?.action?.text).toBe("Retry"));
  await turnedByAnotherClient(connection, null);
  await vi.waitFor(() => expect(toasts.at(-1)).toMatchObject({ id: toasts[0].id, duration: 0 }));
});

test("No floor offers no clear, even with shaped outdoor areas", async () => {
  const { panel, setRegistry, setFeed } = mountTwoFloors();
  setRegistry([areaEntry("kitchen", "Kitchen", "ground"), areaEntry("garden", "Garden", null)]);
  setFeed([{ type: "Feature", id: "garden", geometry: HALL, properties: { floor_id: "", level: 0 } }]);
  await showFloor(panel, "No floor");
  await toggleMenu(panel);
  expect(buttonNamed(panel, "Clear floor")!.disabled).toBe(true);
  expect(buttonNamed(panel, "Clear No floor")).toBeUndefined();
});

test("Start over removes every footprint and the site's fields in one save, back to the pick, and its toast's Undo restores them", async () => {
  const origin = [5.0001, 52.0001];
  const site = { ...siteReply({ bearing_deg: SITE_BEARING, outline: OUTLINE, frame: FRAME_DATA }), origin };
  const { panel, connection, setFeed } = mountEditor(async (message) => {
    if (message.type === "spatial/site") return site;
    if (message.type === "spatial/area/update_geometries") {
      Object.assign(site, message.site);
      void onUpdateOf(connection)();
    }
    return undefined;
  });
  const atticProperties = { floors_up: 0, on_facade_override: null };
  setFeed([
    { type: "Feature", id: "kitchen", geometry: KITCHEN, properties: { floor_id: "ground", level: 0, ...KITCHEN_PROPERTIES } },
    { type: "Feature", id: "attic", geometry: ATTIC, properties: { floor_id: "loft", level: 1, ...atticProperties } },
  ]);
  await showFloor(panel);
  await chooseFromMenu(panel, "Start over");
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  expect(saves(connection)[0]).toEqual({
    type: "spatial/area/update_geometries",
    areas: { kitchen: null, attic: null },
    properties: {},
    site: { bearing_deg: null, origin: null, outline: null },
  });
  expect(sent(connection, "spatial/site/update")).toEqual([]);
  await vi.waitFor(() => expect(toastMessages()).toEqual(["Started over"]));
  expect(guideText(panel)).toMatch(/^Click your home/);
  queryRenderedFeatures.mockReturnValue([{ geometry: pixelBox(0, 100, 100, 200) }]);
  const [lng, lat] = pixelBox(0, 100, 100, 200).coordinates[0][0];
  handlers.click({ point: { x: 1, y: 2 }, lngLat: { lng, lat } });
  await settle(panel);
  handlers.click({ point: { x: 1, y: 2 }, lngLat: { lng, lat } });
  await vi.waitFor(() => expect(sent(connection, "spatial/site/update")).toHaveLength(1));
  await settle(panel);
  toasts[0].action!.action();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  expect(saves(connection)[1]).toEqual({
    type: "spatial/area/update_geometries",
    areas: { kitchen: KITCHEN, attic: ATTIC },
    properties: { kitchen: KITCHEN_PROPERTIES, attic: atticProperties },
    site: { bearing_deg: SITE_BEARING, origin, outline: OUTLINE },
  });
  await vi.waitFor(() => expect(buttonNamed(panel, "Redo")!.disabled).toBe(false));
});

test("Clear is one undo step, and off on All and on a floor without room shapes", async () => {
  const { panel, connection } = mountTwoFloors();
  await vi.waitFor(() => expect(buttonNamed(panel, "All")).toBeDefined());
  buttonNamed(panel, "All")!.click();
  await settle(panel);
  await toggleMenu(panel);
  expect(buttonNamed(panel, "Clear floor")!.disabled).toBe(true);
  await toggleMenu(panel);
  await showFloor(panel);
  await chooseFromMenu(panel, "Clear Ground floor");
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
  await toggleMenu(panel);
  expect(buttonNamed(panel, "Clear Ground floor")!.disabled).toBe(true);
  await toggleMenu(panel);
  ctrlZ();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  expect(saves(connection)[1].areas).toEqual({ kitchen: KITCHEN, hall: HALL });
});

test("Delete, undo and redo take the hint from under a resting pointer", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  await tapRoom(panel, "kitchen");
  const hint = () => document.querySelector("[data-pointer-hint]")?.textContent;
  for (const [index, change] of [() => key("keydown", "Delete"), () => ctrlZ(), () => ctrlZ(true)].entries()) {
    handlers.mousemove(mouse(25, 25));
    await nextFrame();
    expect(hint()).toBeDefined();
    change();
    await vi.waitFor(() => expect(saves(connection)).toHaveLength(index + 1));
    await vi.waitFor(() => expect(buttonNamed(panel, index === 1 ? "Redo" : "Undo")!.disabled).toBe(false));
    expect(hint()).toBeUndefined();
  }
});
