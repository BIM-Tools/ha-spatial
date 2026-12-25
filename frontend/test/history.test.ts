// Checks the session undo history: what each step hands back to the caller.
import { expect, test } from "vitest";
import { History, clearChange, dropChange } from "../src/history";
import { PlanFrame } from "../src/site-frame";
import { siteFrameData } from "./site-frame-fixture";

const change = (name: string) => ({
  before: { [name]: null },
  after: { [name]: { type: "Polygon" as const, coordinates: [] } },
});

test("undo returns the recorded change and redo returns it again", () => {
  const history = new History();
  const recorded = change("kitchen");
  history.record(recorded);
  expect(history.canUndo).toBe(true);
  expect(history.undo()).toBe(recorded);
  expect(history.canUndo).toBe(false);
  expect(history.canRedo).toBe(true);
  expect(history.redo()).toBe(recorded);
  expect(history.canRedo).toBe(false);
});

test("recording after an undo clears redo", () => {
  const history = new History();
  history.record(change("a"));
  history.undo();
  history.record(change("b"));
  expect(history.canRedo).toBe(false);
  expect(history.redo()).toBeUndefined();
});

test("only the change the next undo takes back is the latest", () => {
  const history = new History();
  const [first, second] = [change("a"), change("b")];
  expect(history.isLatest(first)).toBe(false);
  history.record(first);
  expect(history.isLatest(first)).toBe(true);
  history.record(second);
  expect(history.isLatest(first)).toBe(false);
  history.undo();
  expect(history.isLatest(first)).toBe(true);
});

test("undo and redo on an empty history return nothing", () => {
  const history = new History();
  expect(history.undo()).toBeUndefined();
  expect(history.redo()).toBeUndefined();
});

const square = (size: number) => ({
  type: "Polygon" as const,
  coordinates: [[[0, 0], [size, 0], [size, size], [0, size], [0, 0]]],
});
const FOOTPRINTS = new Map([
  ["kitchen", square(1)],
  ["hall", square(2)],
  ["attic", square(3)],
]);

const PROPERTIES = new Map([
  ["kitchen", { floors_up: 1, on_facade_override: true }],
  ["attic", { floors_up: 0, on_facade_override: null }],
]);

test.each([
  [
    "the floor's shaped areas, not those of other floors",
    ["kitchen", "hall", "study"],
    { before: { kitchen: square(1), hall: square(2) }, after: { kitchen: null, hall: null }, properties: { kitchen: PROPERTIES.get("kitchen") } },
  ],
  ["one shaped area", ["hall"], { before: { hall: square(2) }, after: { hall: null }, properties: {} }],
  ["nothing when no area has a shape", ["study"], undefined],
  ["nothing for a floor without areas", [], undefined],
])("clearing a floor removes %s", (_name, areaIds, change) => {
  expect(clearChange(areaIds, FOOTPRINTS, PROPERTIES)).toEqual(change);
});

test("a drop puts every changed room in one change, a covered one with its properties for the undo", () => {
  const frame = PlanFrame.fromSite(siteFrameData([5, 52], 0));
  const shape = [[[0, 0], [4, 0], [4, 4]]] as const;
  const shapes = new Map([["hall", shape], ["kitchen", null]]);
  expect(dropChange({ shapes, covered: ["kitchen"] }, frame, FOOTPRINTS, PROPERTIES)).toEqual({
    before: { hall: square(2), kitchen: square(1) },
    after: { hall: frame.polygonOf(shape), kitchen: null },
    properties: { kitchen: PROPERTIES.get("kitchen") },
  });
  const drawn = dropChange({ shapes: new Map([["study", shape]]), covered: [] }, frame, FOOTPRINTS, PROPERTIES);
  expect(drawn).toEqual({ before: { study: null }, after: { study: frame.polygonOf(shape) } });
});
