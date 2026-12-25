// @vitest-environment happy-dom
// Checks the question before a drawn box becomes a new room: what answers it, what drops it and what keeps it.
import type { FeatureCollection, Polygon } from "geojson";
import { afterEach, expect, test, vi } from "vitest";
import {
  areaEntry,
  buttonNamed,
  chooseFromMenu,
  guideText,
  handlers,
  liveMarkers,
  nextFrame,
  onUpdateOf,
  queryRenderedFeatures,
  resetFakes,
  settle,
  siteReply,
  sources,
  toasts,
  unprojectPixel,
} from "./panel-harness";
import {
  FRAME_DATA,
  KITCHEN,
  OUTLINE,
  SITE_BEARING,
  activeChip,
  activeFilter,
  chip,
  ctrlZ,
  drag,
  draftGeometry,
  key,
  mountEditor,
  mouse,
  pixelBox,
  renameField,
  sent,
  showFloor,
  strip,
  tap,
} from "./room-editor-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import "../src/spatial-panel";

afterEach(resetFakes);

type Mounted = ReturnType<typeof mountEditor>;

const QUESTION = "Add a new room? Discard Add room";

// Kitchen is the floor's only area, and it has its shape.
const allPlaced = async (overrides?: Parameters<typeof mountEditor>[0], outline?: null) => {
  const mounted = mountEditor(overrides, outline);
  mounted.setRegistry([areaEntry("kitchen", "Kitchen", "ground"), areaEntry("attic", "Attic", "loft")]);
  await showFloor(mounted.panel);
  return mounted;
};

const kitchenFeature = (geometry: Polygon) => ({ type: "Feature", id: "kitchen", geometry, properties: { floor_id: "ground", level: 0 } });

// Beside Kitchen, or with `into` over its right side.
const draw = async ({ panel }: Mounted, into = false) => {
  if (into) drag([80, 0], [40, 50]);
  else drag([100, 0], [140, 30]);
  await settle(panel);
};

const writes = ({ connection }: Mounted) => sent(connection).filter(({ type }) => /\/(create|update_geometries|update|delete)$/.test(type));
const geometrySaves = ({ connection }: Mounted) =>
  sent(connection, "spatial/area/update_geometries") as unknown as { areas: Record<string, Polygon | null> }[];
const creates = ({ connection }: Mounted) => sent(connection, "config/area_registry/create");

const asks = ({ panel }: Mounted) => guideText(panel) === QUESTION;
const marks = () => (sources["spatial-preview"].data as FeatureCollection).features.map((feature) => feature.properties!.role);
const shownKitchen = () => (sources.areas.data as FeatureCollection<Polygon>).features.find(({ id }) => id === "kitchen")?.geometry;
const chipTexts = () => liveMarkers().map(({ element }) => element.textContent ?? "");

// The dashed draft with its push: hatch, chip and the neighbour where the save would leave it.
const expectDraft = () => {
  expect(draftGeometry()?.type).toBe("Polygon");
  expect(marks()).toContain("lost");
  expect(marks()).not.toContain("dragged");
  expect(shownKitchen()).not.toEqual(KITCHEN);
  expect(chipTexts().some((text) => text.startsWith("Kitchen −"))).toBe(true);
};

const expectDropped = (mounted: Mounted) => {
  expect(asks(mounted)).toBe(false);
  expect((sources["spatial-draft"].data as FeatureCollection).features).toEqual([]);
  expect(marks()).not.toContain("lost");
};

const addRoom = async (mounted: Mounted) => {
  buttonNamed(mounted.panel, "Add room")!.click();
  await vi.waitFor(() => expect(renameField(mounted.panel)).not.toBeNull());
  await settle(mounted.panel);
};

test("with every area placed a drop writes nothing and asks, with the push on the neighbour in view", async () => {
  const mounted = await allPlaced();
  await draw(mounted, true);
  expect(asks(mounted)).toBe(true);
  expect(mounted.panel.shadowRoot!.querySelector(".guide")!.getAttribute("role")).toBe("status");
  expect(buttonNamed(mounted.panel, "Add room")!.classList.contains("lit")).toBe(true);
  expectDraft();
  expect(writes(mounted)).toEqual([]);
});

test("Add room by Enter creates one area, saves it with the push in one write, and Undo keeps the area", async () => {
  const mounted = await allPlaced();
  await draw(mounted, true);
  key("keydown", "Enter");
  await vi.waitFor(() => expect(renameField(mounted.panel)?.value).toBe("Room 1"));
  await settle(mounted.panel);
  expect(creates(mounted)).toEqual([{ type: "config/area_registry/create", name: "Room 1", floor_id: "ground" }]);
  expect(geometrySaves(mounted)).toHaveLength(1);
  expect(Object.keys(geometrySaves(mounted)[0].areas).sort()).toEqual(["kitchen", "room_1"]);
  expect(activeFilter()).toEqual(["==", ["get", "area_id"], "room_1"]);
  expect(asks(mounted)).toBe(false);
  expect(toasts.at(-1)?.message).toBe("Kitchen made room for Room 1");
  expect((sources["spatial-draft"].data as FeatureCollection).features).toEqual([]);
  buttonNamed(mounted.panel, "Undo")!.click();
  await vi.waitFor(() => expect(geometrySaves(mounted)).toHaveLength(2));
  expect(geometrySaves(mounted)[1].areas).toEqual({ kitchen: KITCHEN, room_1: null });
  expect(writes(mounted).map(({ type }) => type)).not.toContain("config/area_registry/delete");
});

test("a push that covers a neighbour says so while it asks, and Add room takes its shape away", async () => {
  const mounted = await allPlaced();
  drag([80, -10], [-10, 60]);
  await settle(mounted.panel);
  expect(chipTexts()).toContain("Kitchen goes back to the rooms to place");
  await addRoom(mounted);
  expect(geometrySaves(mounted)[0].areas.kitchen).toBeNull();
});

test("Enter on a focused button does what that button does, not Add room", async () => {
  const mounted = await allPlaced();
  await draw(mounted);
  buttonNamed(mounted.panel, "Discard")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true }));
  await settle(mounted.panel);
  expect(asks(mounted)).toBe(true);
  expect(writes(mounted)).toEqual([]);
});

test.each<[string, (mounted: Mounted) => unknown]>([
  ["Discard", ({ panel }) => buttonNamed(panel, "Discard")!.click()],
  ["Escape", () => key("keydown", "Escape")],
  ["Ctrl+Z", () => ctrlZ()],
  ["Undo", ({ panel }) => buttonNamed(panel, "Undo")!.click()],
  ["Delete", () => key("keydown", "Delete")],
  ["Remove shape", ({ panel }) => buttonNamed(panel, "Remove shape")!.click()],
  ["a pill", ({ panel }) => chip(panel, "Kitchen").click()],
  ["renaming a pill", ({ panel }) => strip(panel)!.dispatchEvent(new CustomEvent("area-rename-start", { detail: { areaId: "kitchen" } }))],
  ["a floor change", ({ panel }) => buttonNamed(panel, "Loft")!.click()],
  ["Align", ({ panel }) => chooseFromMenu(panel, "Change alignment")],
])("%s drops the draft and sends nothing", async (_name, act) => {
  const mounted = await allPlaced();
  await draw(mounted, true);
  expect(asks(mounted)).toBe(true);
  await act(mounted);
  await settle(mounted.panel);
  expectDropped(mounted);
  expect(writes(mounted)).toEqual([]);
});

test("a press on a room only drops the draft: it moves and picks nothing", async () => {
  const mounted = await allPlaced();
  await draw(mounted, true);
  queryRenderedFeatures.mockReturnValue([{ properties: { area_id: "kitchen" } }]);
  handlers.mousedown(mouse(25, 25));
  handlers.mouseup(mouse(25, 25));
  handlers.click(mouse(25, 25));
  await settle(mounted.panel);
  expectDropped(mounted);
  expect(activeFilter()).toEqual(["==", ["get", "area_id"], ""]);
  // Nor does a drag from the room, or a tap that makes no press.
  await draw(mounted, true);
  drag([25, 25], [45, 25]);
  tap(10, 10);
  await settle(mounted.panel);
  expectDropped(mounted);
  expect(writes(mounted)).toEqual([]);
});

test("+ New area drops the draft and only creates its own area", async () => {
  const mounted = await allPlaced();
  await draw(mounted, true);
  buttonNamed(mounted.panel, "New area")!.click();
  await vi.waitFor(() => expect(creates(mounted)).toHaveLength(1));
  await settle(mounted.panel);
  expectDropped(mounted);
  expect(geometrySaves(mounted)).toEqual([]);
});

test("a drag from the press that drops the draft draws the next one", async () => {
  const mounted = await allPlaced();
  await draw(mounted, true);
  const first = draftGeometry();
  await draw(mounted);
  expect(asks(mounted)).toBe(true);
  expect(draftGeometry()).not.toEqual(first);
  expect(shownKitchen()).toEqual(KITCHEN);
  expect(writes(mounted)).toEqual([]);
});

const middle = (x: number, y: number) => ({ ...mouse(x, y), originalEvent: { button: 1, clientX: x, clientY: y, preventDefault: vi.fn() } });
const fingerAt = (x: number, y: number) => ({ clientX: x, clientY: y, target: document.body });
const touch = (...pixels: [number, number][]) => {
  const touches = pixels.map(([x, y]) => fingerAt(x, y));
  const [lng, lat] = unprojectPixel(pixels[0], 300);
  return { point: { x: pixels[0][0], y: pixels[0][1] }, lngLat: { lng, lat }, originalEvent: { touches, changedTouches: [touches.at(-1)!], preventDefault: vi.fn() } };
};

test.each<[string, (mounted: Mounted) => unknown]>([
  ["a middle button pan", () => handlers.mousedown(middle(25, 25))],
  [
    "a pinch",
    () => {
      handlers.touchstart(touch([25, 25]));
      handlers.touchstart(touch([25, 25], [200, 25]));
      handlers.touchend(touch([200, 25]));
    },
  ],
  [
    "a one finger pan",
    () => {
      handlers.touchstart(touch([25, 25]));
      handlers.touchmove(touch([80, 25]));
      handlers.touchend(touch([80, 25]));
    },
  ],
  ["a theme change", () => handlers["style.load"]()],
  [
    "a reload with the same shape in other floats",
    ({ connection, setFeed }) => {
      const coordinates = KITCHEN.coordinates.map((ring) => ring.map((corner) => corner.map((value) => value + 1e-11)));
      setFeed([kitchenFeature({ type: "Polygon", coordinates })]);
      return onUpdateOf(connection)();
    },
  ],
  ["a reload by another client", ({ connection }) => onUpdateOf(connection)()],
  [
    "a hover",
    async () => {
      handlers.mousemove(mouse(200, 200));
      await nextFrame();
    },
  ],
])("%s keeps the draft and the question", async (_name, act) => {
  const mounted = await allPlaced();
  await draw(mounted, true);
  await act(mounted);
  await settle(mounted.panel);
  expect(asks(mounted)).toBe(true);
  expectDraft();
  expect(writes(mounted)).toEqual([]);
});

test("an area another client adds to the floor leaves the draft and the question", async () => {
  const mounted = await allPlaced();
  await draw(mounted, true);
  mounted.setRegistry([areaEntry("kitchen", "Kitchen", "ground"), areaEntry("office", "Office", "ground")]);
  await onUpdateOf(mounted.connection)();
  await settle(mounted.panel);
  expect(asks(mounted)).toBe(true);
  await addRoom(mounted);
  expect(Object.keys(geometrySaves(mounted)[0].areas).sort()).toEqual(["kitchen", "room_1"]);
});

test("Retry after the area was made and its shape failed makes no second area", async () => {
  let fail = true;
  const mounted = await allPlaced(async (message) => {
    if (message.type === "spatial/area/update_geometries" && fail) {
      fail = false;
      throw new Error("connection lost");
    }
    return undefined;
  });
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  await draw(mounted, true);
  buttonNamed(mounted.panel, "Add room")!.click();
  await vi.waitFor(() => expect(toasts.at(-1)?.message).toBe("Could not save"));
  await settle(mounted.panel);
  expect(asks(mounted)).toBe(false);
  expectDraft();
  toasts.at(-1)!.action!.action();
  await vi.waitFor(() => expect(geometrySaves(mounted)).toHaveLength(2));
  await settle(mounted.panel);
  expect(creates(mounted)).toHaveLength(1);
  expect(Object.keys(geometrySaves(mounted)[1].areas).sort()).toEqual(["kitchen", "room_1"]);
  expect((sources["spatial-draft"].data as FeatureCollection).features).toEqual([]);
});

// Holds back the reply to one write until the test lets it through or fails it.
const held = (type: string, outline?: null) => {
  let resolve!: () => void;
  let reject!: () => void;
  const gate = new Promise<void>((done, fail) => {
    resolve = done;
    reject = () => fail(new Error("connection lost"));
  });
  let waiting = true;
  const mounted = allPlaced(async (message) => {
    if (message.type === type && waiting) {
      waiting = false;
      await gate;
    }
    return undefined;
  }, outline);
  return { mounted, resolve, reject };
};

const click = (name: string) => (mounted: Mounted) => buttonNamed(mounted.panel, name)!.click();

test.each<[string, null | undefined, (mounted: Mounted) => unknown, string, string]>([
  ["a floor change", undefined, click("Loft"), "", ""],
  ["another room's pill", undefined, ({ panel }) => chip(panel, "Kitchen").click(), "kitchen", "Kitchen"],
  ["the pill of the outline still to draw", null, ({ panel }) => chip(panel, "Building").click(), "", "Building"],
])("%s while Add room saves keeps the new room from taking the selection", async (_name, outline, act, filter, pressed) => {
  const { mounted: mounting, resolve } = held("config/area_registry/create", outline);
  const mounted = await mounting;
  await draw(mounted, true);
  click("Add room")(mounted);
  await act(mounted);
  await settle(mounted.panel);
  resolve();
  await vi.waitFor(() => expect(geometrySaves(mounted)).toHaveLength(1));
  await settle(mounted.panel);
  expect(activeFilter()).toEqual(["==", ["get", "area_id"], filter]);
  if (pressed) expect(activeChip(mounted.panel)).toBe(pressed);
  expect(renameField(mounted.panel)).toBeNull();
});

test("Retry takes the selection only as it was at the click on Add room", async () => {
  const { mounted: mounting, reject } = held("spatial/area/update_geometries");
  const mounted = await mounting;
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  await draw(mounted, true);
  click("Add room")(mounted);
  await vi.waitFor(() => expect(geometrySaves(mounted)).toHaveLength(1));
  reject();
  await vi.waitFor(() => expect(toasts.at(-1)?.message).toBe("Could not save"));
  await settle(mounted.panel);
  chip(mounted.panel, "Kitchen").click();
  toasts.at(-1)!.action!.action();
  await vi.waitFor(() => expect(geometrySaves(mounted)).toHaveLength(2));
  await settle(mounted.panel);
  expect(activeFilter()).toEqual(["==", ["get", "area_id"], "kitchen"]);
});

test.each<[string, (mounted: Mounted) => unknown]>([
  ["Escape", () => key("keydown", "Escape")],
  [
    "a floor change and back",
    async (mounted) => {
      click("Loft")(mounted);
      await settle(mounted.panel);
      click("Ground floor")(mounted);
    },
  ],
])("after %s while Add room saves, a failed save does not bring the draft back", async (_name, act) => {
  const { mounted: mounting, reject } = held("spatial/area/update_geometries");
  const mounted = await mounting;
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  await draw(mounted, true);
  click("Add room")(mounted);
  await vi.waitFor(() => expect(geometrySaves(mounted)).toHaveLength(1));
  await act(mounted);
  reject();
  await vi.waitFor(() => expect(toasts.at(-1)?.action?.text).toBe("Retry"));
  await settle(mounted.panel);
  expectDropped(mounted);
});

test.each<[string, object, string]>([
  ["refused", { code: "invalid_info", message: "The name Room 1 is already in use" }, "The name Room 1 is already in use"],
  ["lost", new Error("connection lost"), "Could not save"],
])("a %s Add room that made no area keeps the question, and Add room works again", async (_name, error, message) => {
  let fail = true;
  const mounted = await allPlaced(async ({ type }) => {
    if (type === "config/area_registry/create" && fail) {
      fail = false;
      throw error;
    }
    return undefined;
  });
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  await draw(mounted, true);
  click("Add room")(mounted);
  await vi.waitFor(() => expect(toasts.at(-1)?.message).toBe(message));
  await settle(mounted.panel);
  expect(asks(mounted)).toBe(true);
  expectDraft();
  await addRoom(mounted);
  expect(geometrySaves(mounted)).toHaveLength(1);
});

// A change whose toast is still up, then the next box waiting for its answer.
const askedAfterAToast = async () => {
  const mounted = await allPlaced();
  await draw(mounted, true);
  await addRoom(mounted);
  const toast = toasts.at(-1)!;
  expect(toast.message).toBe("Kitchen made room for Room 1");
  return { mounted, toast };
};

test("an earlier toast's Undo takes back the change it names, and the draft with it", async () => {
  const { mounted, toast } = await askedAfterAToast();
  drag([100, 0], [140, 30]);
  await settle(mounted.panel);
  expect(asks(mounted)).toBe(true);
  toast.action!.action();
  await vi.waitFor(() => expect(geometrySaves(mounted)).toHaveLength(2));
  await settle(mounted.panel);
  expect(geometrySaves(mounted)[1].areas).toEqual({ kitchen: KITCHEN, room_1: null });
  expectDropped(mounted);
});

test("with a newer change after it, an earlier toast's Undo leaves the draft too", async () => {
  const { mounted, toast } = await askedAfterAToast();
  chip(mounted.panel, "Kitchen").click();
  drag([20, 25], [-60, 25]);
  await vi.waitFor(() => expect(geometrySaves(mounted)).toHaveLength(2));
  await settle(mounted.panel);
  drag([100, 0], [140, 30]);
  await settle(mounted.panel);
  expect(asks(mounted)).toBe(true);
  toast.action!.action();
  await settle(mounted.panel);
  expect(asks(mounted)).toBe(true);
  expect(geometrySaves(mounted)).toHaveLength(2);
});

test.each<[string, Polygon[], Polygon | null]>([
  ["a pushed neighbour changed", [pixelBox(0, 0, 60, 50)], OUTLINE],
  ["a pushed neighbour went", [], OUTLINE],
  ["the outline changed", [KITCHEN], pixelBox(0, 100, 100, 210)],
  ["the outline went", [KITCHEN], null],
])("a reload where %s drops the draft and sends nothing", async (_name, kitchen, outline) => {
  let site: object | undefined;
  const mounted = await allPlaced(async ({ type }) => (type === "spatial/site" ? site : undefined));
  await draw(mounted, true);
  mounted.setFeed(kitchen.map(kitchenFeature));
  site = siteReply({ bearing_deg: SITE_BEARING, outline, frame: FRAME_DATA });
  await onUpdateOf(mounted.connection)();
  await settle(mounted.panel);
  expectDropped(mounted);
  expect(writes(mounted)).toEqual([]);
});
