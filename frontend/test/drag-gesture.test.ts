// Checks which gesture a press and the pointer, or a typed length, make, snapped and with Alt.

import { expect, test } from "vitest";
import { BUILDING } from "../src/areas";
import { applyLength, dragGesture, floorPlanOf, movedSide } from "../src/drag-gesture";
import type { Rings, Side, LatticePoint } from "../src/lattice";
import type { PressZone } from "../src/press-zone";
import { type FloorPlan, type Gesture } from "../src/room-push";
import { MIN_WIDTH_UNITS, PlanFrame } from "../src/site-frame";
import { drawnCandidates, snapCandidatesFor } from "../src/snap";
import { rectangle } from "../src/room-shape";
import { siteFrameData } from "./site-frame-fixture";

const FRAME = PlanFrame.fromSite(siteFrameData([5, 52], 20));

const box = (left: number, bottom: number, right: number, top: number) => rectangle([left, bottom], [right, top]);

// Bath's left wall lies off the grid, so a point on it can only come from snapping.
const ROOMS = new Map([
  ["kitchen", box(0, 0, 40, 40)],
  ["bath", box(61, 0, 101, 40)],
]);
const PLAN: FloorPlan = { rooms: ROOMS, outline: undefined, unitsPerStep: 4, minWidthUnits: MIN_WIDTH_UNITS.metric };
const FOOTPRINTS = new Map([...ROOMS].map(([id, rings]) => [id, FRAME.polygonOf(rings)]));

const RIGHT: Side = { from: [40, 0], to: [40, 40] };
const TOP: Side = { from: [40, 40], to: [0, 40] };

const drag = (zone: PressZone, press: LatticePoint, pointer: LatticePoint, alt = false, areaId = "hall") =>
  dragGesture({
    zone,
    areaId,
    press,
    pointer,
    plan: PLAN,
    candidates:
      zone.kind === "draw" || zone.kind === "add"
        ? drawnCandidates(snapCandidatesFor(FRAME, [...ROOMS.keys()], FOOTPRINTS))
        : snapCandidatesFor(FRAME, [...ROOMS.keys()], FOOTPRINTS, "areaId" in zone ? zone.areaId : undefined),
    options: { radius: 3, gridUnits: 4 },
    alt,
  });

const boxGesture = (areaId: string, start: LatticePoint, end: LatticePoint, exact: boolean): Gesture => ({ kind: "box", areaId, start, end, exact });
const stretch = (exact: boolean, ...sides: [Side, number][]): Gesture => ({
  kind: "stretch",
  areaId: "kitchen",
  sides: sides.map(([side, to]) => ({ side, to })),
  exact,
});
const move = (delta: LatticePoint, exact: boolean): Gesture => ({ kind: "move", areaId: "kitchen", delta, exact });

test.each<[string, PressZone, string, LatticePoint, LatticePoint, Gesture, Gesture]>([
  // Drawn corners also line up with the corners of other rooms, however far along.
  ["draw", { kind: "draw" }, "hall", [1.4, 60.4], [59.2, 81.3], boxGesture("hall", [0, 60], [61, 80], false), boxGesture("hall", [1, 60], [59, 81], true)],
  ["add", { kind: "add", areaId: "kitchen" }, "kitchen", [41.2, 10.3], [58.9, 30.2], boxGesture("kitchen", [40, 12], [61, 32], false), boxGesture("kitchen", [41, 10], [59, 30], true)],
  // A side and a corner move by as far as the pointer did, not to the pointer.
  ["side", { kind: "side", areaId: "kitchen", side: RIGHT }, "hall", [38, 20], [57.4, 21], stretch(false, [RIGHT, 61]), stretch(true, [RIGHT, 59])],
  ["corner", { kind: "corner", areaId: "kitchen", sides: [RIGHT, TOP] }, "hall", [39, 39], [57.4, 19], stretch(false, [RIGHT, 61], [TOP, 20]), stretch(true, [RIGHT, 58], [TOP, 20])],
  ["move", { kind: "move", areaId: "kitchen" }, "hall", [20, 20], [38.6, 22], move([21, 0], false), move([19, 2], true)],
])("a drag from a %s zone", (_name, zone, areaId, press, pointer, snapped, exact) => {
  const result = drag(zone, press, pointer, false, areaId)!;
  expect(result.gesture).toEqual(snapped);
  expect(result.sources).not.toEqual([]);
  expect(drag(zone, press, pointer, true, areaId)).toEqual({ gesture: exact, sources: [] });
});

test.each([false, true])("a drag from a pan zone is no gesture, Alt %s", (alt) => {
  expect(drag({ kind: "pan", areaId: "bath" }, [80, 20], [90, 20], alt)).toBeUndefined();
});

// Pressed further out than anything snaps: the piece must still join the room.
test.each<[string, LatticePoint, LatticePoint]>([
  ["left of it", [-18, 10.3], [0, 12]],
  ["beyond its corner", [52, 55], [40, 40]],
])("an add box pressed %s starts on the selected room's wall", (_name, press, start) => {
  const zone: PressZone = { kind: "add", areaId: "kitchen" };
  expect(drag(zone, press, [-30, 70], false, "kitchen")!.gesture).toMatchObject({ start });
  // With Alt it starts where it was pressed, as Alt leaves a gap.
  expect(drag(zone, press, [-30, 70], true, "kitchen")!.gesture).toMatchObject({ start: press.map(Math.round) });
});

test("the dragged room is not among its own candidates, so a short drag leaves its wall", () => {
  expect(drag({ kind: "side", areaId: "kitchen", side: RIGHT }, [40, 20], [42.2, 20])).toEqual({ gesture: stretch(false, [RIGHT, 44]), sources: [] });
});

test("the floor plan holds the floor's shaped rooms turned counter-clockwise, and the Building only as outline", () => {
  const clockwise = [[...box(0, 0, 40, 40)[0]].reverse()];
  const footprints = new Map([
    ["kitchen", FRAME.polygonOf(clockwise)],
    [BUILDING, FRAME.polygonOf(box(0, 0, 200, 200))],
    ["attic", FRAME.polygonOf(box(0, 0, 40, 40))],
  ]);
  expect(floorPlanOf(FRAME, ["kitchen", "bath"], footprints, false)).toEqual({
    rooms: new Map([["kitchen", box(0, 0, 40, 40)]]),
    outline: box(0, 0, 200, 200),
    unitsPerStep: 4,
    minWidthUnits: MIN_WIDTH_UNITS.metric,
  });
  expect(floorPlanOf(FRAME, [], new Map(), true)).toMatchObject({ outline: undefined, minWidthUnits: MIN_WIDTH_UNITS.usCustomary });
});

const L_SHAPE: Rings = [[[0, 0], [100, 0], [100, 40], [60, 40], [60, 80], [0, 80]]];
const wall = (from: LatticePoint, to: LatticePoint): Side => ({ from, to });
const SQUARE = box(0, 0, 40, 40);
const [BOTTOM, LEFT] = [wall([0, 0], [40, 0]), wall([0, 40], [0, 0])];

test.each<[string, Rings, Side, Rings | undefined, Side | undefined]>([
  ["a width moves the right wall", SQUARE, BOTTOM, undefined, RIGHT],
  ["a width on the top side moves the right wall too", SQUARE, TOP, undefined, RIGHT],
  ["the right wall on the outline: the left one", SQUARE, BOTTOM, box(-20, -20, 40, 60), LEFT],
  ["a depth moves the bottom wall", SQUARE, LEFT, undefined, BOTTOM],
  ["the bottom wall on the outline: the top one", SQUARE, LEFT, box(-20, 0, 60, 60), TOP],
  ["both on the outline: the right one", SQUARE, BOTTOM, box(0, -20, 40, 60), RIGHT],
  ["both on the outline: the bottom one", SQUARE, LEFT, box(-20, 0, 60, 40), BOTTOM],
  ["an L-shape: a side takes the wall at its own right end", L_SHAPE, wall([60, 80], [0, 80]), undefined, wall([60, 40], [60, 80])],
  ["an L-shape: a side takes the wall at its own bottom end", L_SHAPE, wall([60, 40], [60, 80]), undefined, wall([100, 40], [60, 40])],
  ["a slanted wall at the right end: the left one", [[[0, 0], [40, 0], [60, 40], [0, 40]]], BOTTOM, undefined, wall([0, 40], [0, 0])],
  ["slanted walls at both ends: none", [[[0, 0], [40, 0], [60, 40], [-20, 40]]], BOTTOM, undefined, undefined],
])("movedSide: %s", (_name, rings, side, outline, moved) => {
  expect(movedSide(rings, side, outline)).toEqual(moved);
});

test.each<[string, Side, Side, number, number[], string | undefined]>([
  ["width", BOTTOM, RIGHT, 60, [0, 0, 60, 40], undefined],
  ["depth", LEFT, BOTTOM, 60, [0, -20, 40, 40], undefined],
  ["width past the outline", BOTTOM, RIGHT, 90, [0, 0, 80, 40], "outline"],
])("a typed %s moves that wall to the length from the other end, exactly", (_name, side, wall, units, [left, bottom, right, top], stopped) => {
  const plan = { rooms: new Map([["kitchen", SQUARE]]), outline: box(-80, -80, 80, 80), unitsPerStep: 4, minWidthUnits: MIN_WIDTH_UNITS.metric };
  const applied = applyLength(plan, "kitchen", { side, wall }, units);
  expect(applied).toMatchObject({ result: { shapes: new Map([["kitchen", box(left, bottom, right, top)]]) }, stopped });
});
