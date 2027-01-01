// @vitest-environment happy-dom
// Checks that the room editor tells the room labels which room is active, and that a touch tap shows a name.
import { afterEach, expect, test, vi } from "vitest";
import { handlers, liveMarkers, onUpdateOf, panMap, queryRenderedFeatures, resetFakes, settle } from "./panel-harness";
import {
  feature,
  mountEditor,
  mouse,
  pixelBox,
  sideButtons,
  showFloor,
  tapRoom,
} from "./room-editor-fixture";
import { RoomLabels } from "../src/room-labels";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import "../src/spatial-panel";

afterEach(() => {
  resetFakes();
  vi.restoreAllMocks();
});

test("selecting a room activates it for the labels, and clearing the selection clears it", async () => {
  const activate = vi.spyOn(RoomLabels.prototype, "activate");
  const { panel } = mountEditor();
  await showFloor(panel);
  await tapRoom(panel, "kitchen");
  expect(activate).toHaveBeenLastCalledWith("kitchen");
  queryRenderedFeatures.mockReturnValue([]);
  handlers.click(mouse(300, 300));
  await settle(panel);
  expect(activate).toHaveBeenLastCalledWith(undefined);
});

test("the width chip of a small room goes above it when another label covers the spot below", async () => {
  panMap(-100, -100);
  vi.spyOn(RoomLabels.prototype, "boxes").mockReturnValue([{ centre: { x: 0, y: 1000 }, size: { width: 4000, height: 1700 } }]);
  const { panel } = mountEditor();
  await showFloor(panel);
  await tapRoom(panel, "kitchen");
  const bottom = liveMarkers().find((marker) => marker.element.firstElementChild === sideButtons()[0])!;
  expect(bottom.offset!.map((value) => value + 0)).toEqual([0, -8]);
});

const NAMES_EVERYWHERE = [{ centre: { x: 0, y: 0 }, size: { width: 4000, height: 4000 } }];
const lengthMarkers = () =>
  liveMarkers().filter((marker) => marker.element.firstElementChild?.matches("button.side-field") || marker.element.querySelector("input"));

test("lengths give way to names the labels only show after a refresh", async () => {
  let shown: typeof NAMES_EVERYWHERE = [];
  let next: typeof NAMES_EVERYWHERE = [];
  vi.spyOn(RoomLabels.prototype, "show").mockImplementation(() => void (shown = next));
  vi.spyOn(RoomLabels.prototype, "boxes").mockImplementation(() => shown);
  const { panel, connection, setFeed } = mountEditor();
  await showFloor(panel);
  setFeed([feature("kitchen", pixelBox(0, 0, 200, 150))]);
  await onUpdateOf(connection)();
  await tapRoom(panel, "kitchen");
  expect(lengthMarkers().map((marker) => marker.element.style.visibility)).toEqual(["", ""]);
  next = NAMES_EVERYWHERE;
  await onUpdateOf(connection)();
  await settle(panel);
  expect(lengthMarkers().map((marker) => marker.element.style.visibility)).toEqual(["hidden", "hidden"]);
});

test("the open length field keeps its place outside the wall over a name", async () => {
  const boxes = vi.spyOn(RoomLabels.prototype, "boxes").mockReturnValue([]);
  const { panel, connection, setFeed } = mountEditor();
  await showFloor(panel);
  setFeed([feature("kitchen", pixelBox(0, 0, 200, 150))]);
  await onUpdateOf(connection)();
  await tapRoom(panel, "kitchen");
  const outside = lengthMarkers()[0].offset;
  boxes.mockReturnValue(NAMES_EVERYWHERE);
  (sideButtons()[0] as HTMLButtonElement).click();
  await settle(panel);
  const [open, other] = lengthMarkers();
  expect([open.element.style.visibility, open.offset]).toEqual(["", outside]);
  expect(other.element.style.visibility).toBe("hidden");
});

test.each([
  ["touch", "kitchen", true],
  ["mouse", "kitchen", false],
  ["touch", undefined, false],
])("a %s click on %s taps its label: %s", async (pointerType, areaId, tapped) => {
  const tap = vi.spyOn(RoomLabels.prototype, "tap");
  const { panel } = mountEditor();
  await showFloor(panel);
  queryRenderedFeatures.mockReturnValue(areaId ? [{ properties: { area_id: areaId } }] : []);
  handlers.click({ ...mouse(10, 10), originalEvent: { button: 0, pointerType } });
  await settle(panel);
  expect(tap.mock.calls).toEqual(tapped ? [[areaId]] : []);
});
