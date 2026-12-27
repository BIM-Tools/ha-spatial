// Checks which mouse pointer the map shows for what lies under the pointer.
import { expect, test } from "vitest";
import { type PointerState, mapCursor } from "../src/map-cursor";

const NOTHING: PointerState = { aligning: false, pickable: false, cursor: "" };

test.each<[string, Partial<PointerState>, string]>([
  ["over nothing: MapLibre's own", {}, ""],
  ["what the editor would do there", { cursor: "move" }, "move"],
  ["over a building to pick: pointer", { pickable: true }, "pointer"],
  ["a press there would draw on a building to pick: pointer", { pickable: true, cursor: "crosshair" }, "pointer"],
  ["a handle over a building to pick keeps its own", { pickable: true, cursor: "ew-resize" }, "ew-resize"],
  ["Align: crosshair", { aligning: true }, "crosshair"],
])("%s", (_name, state, cursor) => {
  expect(mapCursor({ ...NOTHING, ...state })).toBe(cursor);
});
