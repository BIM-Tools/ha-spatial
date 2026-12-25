// @vitest-environment happy-dom
// Checks what a refused or failed save shows, and that Retry sends it again.
import type { Polygon } from "geojson";
import { afterEach, expect, test, vi } from "vitest";
import {
  EMPTY,
  buttonNamed,
  handlers,
  toastMessages,
  toasts,
  onUpdateOf,
  areaEntry,
  siteReply,
  settle,
  sources,
  resetFakes,
} from "./panel-harness";
import {
  FRAME_DATA,
  KITCHEN,
  OUTLINE,
  SITE_BEARING,
  feature,
  pixelBox,
  mountEditor,
  chipNames,
  activeChip,
  activeFilter,
  showFloor,
  drag,
  sent,
  saves,
  activateKitchen,
  tapRoom,
  typeSide,
  ctrlZ,
  failingFirstSave,
  draftGeometry,
  handleCorners,
} from "./room-editor-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import "../src/spatial-panel";

afterEach(resetFakes);

type Panel = HTMLElement;
type Connection = { sendMessagePromise: unknown };

const drawBox = () => drag([100, 0], [140, 30]);

// A room with a stored shape shows only that one, still selected; a failed first box stays on the map.
const expectStoredKitchen = async (panel: Panel) => {
  await settle(panel);
  expect(sources["spatial-draft"].data).toEqual(EMPTY);
  expect(activeFilter()).toEqual(["==", ["get", "area_id"], "kitchen"]);
  expect(handleCorners()).toEqual(KITCHEN.coordinates[0].slice(0, -1));
  expect((sources.areas.data as { features: { geometry: unknown }[] }).features.map((room) => room.geometry)).toEqual([KITCHEN]);
};

// Each row: how to get there, the action whose save fails, what the map shows after, and whether Undo stays available.
type Step = (panel: Panel, connection: Connection, setFeed?: ReturnType<typeof mountEditor>["setFeed"]) => Promise<void>;

test.each<[string, Step, (panel: Panel) => void, Step, boolean]>([
  ["box", (panel) => showFloor(panel), drawBox, async (_panel, connection) => expect(draftGeometry()).toEqual(saves(connection)[0].areas.bath), false],
  [
    "move",
    async (panel) => {
      await showFloor(panel);
      await tapRoom(panel, "kitchen");
    },
    () => drag([25, 25], [45, 25]),
    expectStoredKitchen,
    false,
  ],
  [
    "resize",
    async (panel) => {
      await showFloor(panel);
      await tapRoom(panel, "kitchen");
    },
    () => typeSide(0, "7"),
    expectStoredKitchen,
    false,
  ],
  [
    "extension",
    async (panel) => {
      await showFloor(panel);
      await activateKitchen(panel);
    },
    () => {
      drag([55, 2], [100, 50]);
    },
    expectStoredKitchen,
    false,
  ],
  [
    "undo",
    async (panel, connection, setFeed) => {
      await showFloor(panel);
      drawBox();
      await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
      // As Home Assistant would from here on.
      setFeed!([feature("kitchen", KITCHEN), feature("bath", saves(connection)[0].areas.bath)]);
      await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
    },
    (panel) => buttonNamed(panel, "Undo")!.click(),
    async () => {},
    true,
  ],
])(
  "a failed %s reloads the rooms, says so, records nothing, and Retry sends the same batch",
  async (_name, arrange, act, expectShown, undoAvailable) => {
    let fail = false;
    const { panel, connection, setFeed } = mountEditor(async (message) => {
      if (message.type === "spatial/area/update_geometries" && fail) throw new Error("connection lost");
      return undefined;
    });
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    await arrange(panel, connection, setFeed);
    fail = true;
    const feedLoads = sent(connection, "spatial/geojson").length;
    const savesBefore = saves(connection).length;
    act(panel);
    await vi.waitFor(() => expect(toastMessages()).toEqual(["Could not save"]));
    const [failure] = toasts;
    expect(failure).toMatchObject({ action: { text: "Retry" }, duration: -1, dismissable: true });
    await vi.waitFor(() => expect(sent(connection, "spatial/geojson").length).toBe(feedLoads + 1));
    await settle(panel);
    expect(buttonNamed(panel, "Undo")!.disabled).toBe(!undoAvailable);
    expect(buttonNamed(panel, "Redo")!.disabled).toBe(true);
    await expectShown(panel, connection);
    fail = false;
    failure.action!.action();
    await vi.waitFor(() => expect(saves(connection)).toHaveLength(savesBefore + 2));
    expect(saves(connection)[savesBefore + 1]).toEqual(saves(connection)[savesBefore]);
    await vi.waitFor(() => expect(toasts.at(-1)).toEqual({ id: failure.id, message: "", duration: 0 }));
    expect(sources["spatial-draft"].data).toEqual(EMPTY);
  },
);

test("a save while Spatial is still starting says so and offers Retry", async () => {
  const { panel } = mountEditor(async (message) => {
    if (message.type === "spatial/area/update_geometries") throw { code: "unknown_command", message: "Unknown command." };
    return undefined;
  });
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  await showFloor(panel);
  drawBox();
  await vi.waitFor(() => expect(toastMessages()).toEqual(["Spatial is still starting, try again in a moment"]));
  expect(toasts[0]).toMatchObject({ action: { text: "Retry" }, duration: -1, dismissable: true });
});

test("a box Spatial refuses says why and offers no Retry", async () => {
  const { panel } = mountEditor(async (message) => {
    if (message.type === "spatial/area/update_geometries") throw { code: "outside_outline", message: "Beyond the building outline: bath" };
    return undefined;
  });
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  await showFloor(panel);
  drawBox();
  await vi.waitFor(() => expect(toastMessages()).toEqual(["Rooms must stay inside the outline"]));
  expect(toasts[0].action).toBeUndefined();
});

test("a reload that hangs after a failed save does not block the next box", async () => {
  let failed = false;
  const { panel, connection } = mountEditor(async (message) => {
    if (message.type === "spatial/area/update_geometries" && !failed) {
      failed = true;
      throw new Error("connection lost");
    }
    if (message.type === "spatial/geojson" && failed) return new Promise(() => {});
    return undefined;
  });
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  await showFloor(panel);
  drawBox();
  await vi.waitFor(() => expect(toastMessages()).toContain("Could not save"));
  drawBox();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
});

test("a refresh held back until after a save is acknowledged keeps the saved footprint", async () => {
  let release = () => {};
  let hold = false;
  const { panel, connection } = mountEditor(async (message) => {
    if (message.type !== "config/area_registry/list" || !hold) return undefined;
    hold = false;
    await new Promise<void>((resolve) => (release = resolve));
    return undefined;
  });
  await showFloor(panel);
  hold = true;
  const refreshed = onUpdateOf(connection)();
  drawBox();
  await vi.waitFor(() => expect(activeChip(panel)).toBe("Bath"));
  release();
  await refreshed;
  await settle(panel);
  expect(chipNames(panel)).toContain("Bath");
});

test("a new map style keeps the shape of a failed save on the map", async () => {
  const { panel } = failingFirstSave();
  await showFloor(panel);
  drawBox();
  await vi.waitFor(() => expect(toastMessages()).toEqual(["Could not save"]));
  const kept = draftGeometry();
  handlers["style.load"]();
  expect(draftGeometry()).toEqual(kept);
});

test("Ctrl+Z with nothing to undo keeps the failure toast and the failed shape", async () => {
  const { panel } = failingFirstSave();
  await showFloor(panel);
  drawBox();
  await vi.waitFor(() => expect(toastMessages()).toEqual(["Could not save"]));
  ctrlZ();
  ctrlZ(true);
  await settle(panel);
  expect(toasts).toHaveLength(1);
  expect(draftGeometry()).toBeDefined();
});

test("an undo that saves after a failed first box clears the failed shape and its toast", async () => {
  let saveCount = 0;
  const { panel, connection } = mountEditor(async (message) => {
    if (message.type === "spatial/area/update_geometries" && ++saveCount === 2) throw new Error("connection lost");
    return undefined;
  });
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  await showFloor(panel);
  drawBox();
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
  drag([100, 60], [140, 90]);
  await vi.waitFor(() => expect(toastMessages()).toEqual(["Could not save"]));
  await vi.waitFor(() => expect(draftGeometry()).toBeDefined());
  ctrlZ();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(3));
  await vi.waitFor(() => expect(sources["spatial-draft"].data).toEqual(EMPTY));
  expect(toasts.at(-1)).toMatchObject({ message: "", duration: 0 });
});

test("a failed move whose reload fails too still drops the preview", async () => {
  let failed = false;
  const { panel } = mountEditor(async (message) => {
    if (message.type === "spatial/area/update_geometries") failed = true;
    if (failed && ["spatial/area/update_geometries", "spatial/geojson"].includes(message.type as string)) throw new Error("connection lost");
    return undefined;
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  await showFloor(panel);
  await tapRoom(panel, "kitchen");
  drag([25, 25], [45, 25]);
  await vi.waitFor(() => expect(toastMessages()).toEqual(["Could not save"]));
  await expectStoredKitchen(panel);
  vi.restoreAllMocks();
});

const MOVED_OUTLINE = pixelBox(0, 100, 100, 210);
const WIDER_KITCHEN = pixelBox(0, 0, 60, 50);
const moveKitchen = async (panel: Panel) => {
  await tapRoom(panel, "kitchen");
  drag([25, 25], [45, 25]);
};
// Over Kitchen's right side, so the new room pushes it.
const addOverKitchen = async (panel: Panel) => {
  drag([80, 0], [40, 50]);
  await settle(panel);
  buttonNamed(panel, "Add room")!.click();
};

// What fails, the rooms and outline another client leaves before the next reload, and whether Retry stays.
test.each<[string, (panel: Panel) => unknown, Polygon, Polygon, Polygon | undefined, boolean]>([
  ["a room it writes changed", moveKitchen, WIDER_KITCHEN, OUTLINE, undefined, false],
  ["the outline changed", moveKitchen, KITCHEN, MOVED_OUTLINE, undefined, false],
  ["another room changed", moveKitchen, KITCHEN, OUTLINE, pixelBox(200, 0, 240, 30), true],
  ["the outline changed under an unsaved box", drawBox, KITCHEN, MOVED_OUTLINE, undefined, false],
  ["a room a new one would push changed, its area not made yet", addOverKitchen, WIDER_KITCHEN, OUTLINE, undefined, false],
])("after a failed save, a reload where %s keeps Retry only if it would overwrite nothing", async (_name, act, kitchen, outline, bath, kept) => {
  let site: object | undefined;
  const { panel, connection, setFeed, setRegistry } = mountEditor(async ({ type }) => {
    if (type === "spatial/area/update_geometries" || type === "config/area_registry/create") throw new Error("connection lost");
    return type === "spatial/site" ? site : undefined;
  });
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  // With no area left to draw, a box asks before it becomes one.
  if (act === addOverKitchen) setRegistry([areaEntry("kitchen", "Kitchen", "ground")]);
  await showFloor(panel);
  await act(panel);
  await vi.waitFor(() => expect(toastMessages()).toEqual(["Could not save"]));
  await settle(panel);
  setFeed([feature("kitchen", kitchen), ...(bath ? [feature("bath", bath)] : [])]);
  site = siteReply({ bearing_deg: SITE_BEARING, outline, frame: FRAME_DATA });
  await onUpdateOf(connection)();
  await settle(panel);
  expect(toastMessages()).toEqual(kept ? ["Could not save"] : ["Could not save", ""]);
  if (!kept) expect([toasts.at(-1)!.duration, sources["spatial-draft"].data]).toEqual([0, EMPTY]);
});
