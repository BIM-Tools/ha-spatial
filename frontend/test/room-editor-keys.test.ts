// @vitest-environment happy-dom
// Checks the view and the keys on a floor, and the keys and clicks that do nothing.
import { afterEach, expect, test, vi } from "vitest";
import {
  buttonNamed,
  dragPan,
  dragRotate,
  mapCreated,
  settle,
  touchZoomRotate,
  resetFakes,
} from "./panel-harness";
import {
  type Panel,
  mountEditor,
  activeFilter,
  chip,
  showFloor,
  tap,
  key,
  saves,
  tapRoom,
  sideButtons,
  sideField,
  ctrlZ,
  buildingHighlight,
  renameField,
  drag,
} from "./room-editor-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import "../src/spatial-panel";

afterEach(resetFakes);

test("on a floor the view stays flat and unturned by hand, while the map pans and two fingers zoom", async () => {
  const { panel } = mountEditor();
  await showFloor(panel);
  expect(dragPan.isEnabled()).toBe(true);
  expect(dragRotate.isEnabled()).toBe(false);
  expect(touchZoomRotate.isEnabled()).toBe(true);
  expect(touchZoomRotate.isRotationEnabled()).toBe(false);
});

test("a floor chosen before the map attaches takes effect when it does", async () => {
  let release = () => {};
  // Holds the map style, the last step before the map is created.
  vi.mocked(fetch).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ json: async () => ({ sprite: [], glyphs: "/g", layers: [] }) } as Response);
      }),
  );
  const { panel } = mountEditor();
  await vi.waitFor(() => expect(buttonNamed(panel, "Ground floor")).toBeDefined());
  buttonNamed(panel, "Ground floor")!.click();
  await settle(panel);
  release();
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  expect(dragRotate.isEnabled()).toBe(false);
});

test("on All, Space keeps its usual meaning, so it still presses a focused button", async () => {
  const { panel } = mountEditor();
  await showFloor(panel);
  key("keydown", " ");
  buttonNamed(panel, "All")!.click();
  await settle(panel);
  const space = new KeyboardEvent("keydown", { key: " ", cancelable: true });
  window.dispatchEvent(space);
  expect(space.defaultPrevented).toBe(false);
});

const keyIn = (field: HTMLElement, name: string, ctrlKey = false) =>
  field.dispatchEvent(new KeyboardEvent("keydown", { key: name, ctrlKey, bubbles: true, composed: true }));

// Each row starts after one saved box, so there is a step to undo and a shape to delete.
test.each<[string, (panel: Panel) => Promise<void>]>([
  [
    "Ctrl+Z in the rename field or a side field",
    async (panel) => {
      chip(panel, "Hall").click();
      await settle(panel);
      chip(panel, "Hall").click();
      await settle(panel);
      keyIn(renameField(panel)!, "z", true);
      await tapRoom(panel, "kitchen");
      sideButtons()[0].click();
      keyIn(sideField()!, "z", true);
    },
  ],
  [
    "Delete without a shape, or in a field",
    async (panel) => {
      chip(panel, "Hall").click();
      await settle(panel);
      key("keydown", "Delete");
      chip(panel, "Kitchen").click();
      await settle(panel);
      chip(panel, "Kitchen").click();
      await settle(panel);
      keyIn(renameField(panel)!, "Delete");
    },
  ],
  [
    "on All, where the toolbar is off and nothing is highlighted, Ctrl+Z, Ctrl+Shift+Z and clicks",
    async (panel) => {
      buttonNamed(panel, "All")!.click();
      await settle(panel);
      expect(dragPan.isEnabled()).toBe(true);
      expect(buildingHighlight()).toBe("none");
      expect(activeFilter()).toEqual(["==", ["get", "area_id"], ""]);
      ctrlZ();
      ctrlZ(true);
      tap(100, 100);
      tap(140, 130);
    },
  ],
])("%s change nothing", async (_name, act) => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  drag([100, 0], [140, 30]);
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
  await act(panel as Panel);
  await settle(panel);
  expect(saves(connection)).toHaveLength(1);
});
