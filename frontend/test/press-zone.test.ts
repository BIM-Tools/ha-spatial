// Checks what a press will do for each place of the pointer, and the hint, label and cursor that say so.

import { describe, expect, test } from "vitest";
import type { Rings, LatticePoint } from "../src/lattice";
import { type PressZone, touchLabel, zoneAt, zoneCursor, zoneHint } from "../src/press-zone";
import { rectangle } from "../src/room-shape";

const project = ([x, y]: LatticePoint) => ({ x, y: -y });

const box = (left: number, bottom: number, right: number, top: number) => rectangle([left, bottom], [right, top]);

const ROOMS = new Map([
  ["living", box(0, 0, 200, 200)],
  ["kitchen", box(300, 0, 500, 200)],
]);

function at([x, y]: LatticePoint, options: { coarse?: boolean; rooms?: ReadonlyMap<string, Rings>; selected?: string; addBand?: boolean; drawInsideRooms?: boolean } = {}) {
  const input = { coarse: false, rooms: ROOMS, selected: "living", addBand: true, drawInsideRooms: false, ...options };
  const zone = zoneAt({ pixel: project([x, y]), project, ...input });
  if (zone.kind === "draw") return "draw";
  if (zone.kind === "side") return `side ${zone.side.from} ${zone.side.to}`;
  if (zone.kind === "corner") return `corner ${zone.sides[0].from} ${zone.sides[0].to} ${zone.sides[1].to}`;
  return `${zone.kind} ${zone.areaId}`;
}

const RIGHT = "side 200,0 200,200";
const LEFT = "side 0,200 0,0";

describe("mouse", () => {
  test.each([
    ["10 px inside it", [190, 100], RIGHT],
    ["11 px inside it", [189, 100], "draw"],
    ["at its corner", [195, 195], "corner 200,0 200,200 0,200"],
    ["8 px outside", [-8, 100], LEFT],
    ["9 px outside", [-9, 100], "add living"],
    ["28 px outside", [-28, 100], "add living"],
    ["29 px outside", [-29, 100], "draw"],
    ["13 px inside the selected room", [13, 100], "move living"],
    ["12 px inside another room", [488, 100], "draw"],
    ["13 px inside another room", [487, 100], "pan kitchen"],
    ["on no room", [250, 300], "draw"],
  ] as const)("%s", (_, point, zone) => expect(at(point)).toBe(zone));

  test("1 px outside without the add band", () => expect(at([-1, 100], { addBand: false })).toBe("draw"));

  test.each([
    ["in the gap before it", 10, -9, "add living"],
    ["on it, 12 px from the selected room", 10, -22, "draw"],
    ["on it, 13 px into it", 10, -23, "pan neighbour"],
    ["touching, 8 px into it", 0, -8, LEFT],
    ["touching, 12 px into it", 0, -12, "add living"],
    ["touching, 13 px into it", 0, -13, "pan neighbour"],
  ] as const)("a shorter add band over a neighbour: %s", (_, gap, x, zone) => {
    const rooms = new Map([...ROOMS, ["neighbour", box(-200 - gap, 0, -gap, 200)]]);
    expect(at([x, 100], { rooms })).toBe(zone);
  });

  test("nothing selected", () => {
    expect(at([195, 100], { selected: undefined })).toBe("draw");
    expect(at([100, 100], { selected: undefined })).toBe("pan living");
  });
});

describe("touch", () => {
  test.each([
    ["21 px inside", [179, 100], RIGHT],
    ["21 px outside", [-21, 100], LEFT],
    ["23 px outside", [-23, 100], "add living"],
    ["46 px outside", [-46, 100], "add living"],
    ["47 px outside", [-47, 100], "draw"],
    ["23 px inside", [23, 100], "move living"],
    ["at a corner from outside", [210, 210], "corner 200,0 200,200 0,200"],
    ["11 px inside another room", [489, 100], "draw"],
  ] as const)("%s", (_, point, zone) => expect(at(point, { coarse: true })).toBe(zone));

  test.each([
    ["10 px outside", [-10, 100], "draw"],
    ["on the wall", [0, 100], LEFT],
    ["10 px inside", [10, 100], LEFT],
  ] as const)("without the add band, %s", (_, point, zone) => expect(at(point, { coarse: true, addBand: false })).toBe(zone));
});

test.each([
  ["mouse", false],
  ["touch", true],
])("armed, a %s press inside another room draws and the selected room still moves", (_, coarse) => {
  const options = { coarse, drawInsideRooms: true };
  expect([at([400, 100], options), at([100, 100], options)]).toEqual(["draw", "move living"]);
});

describe("shapes", () => {
  test("a hole is outside the selected room", () => {
    const hole: LatticePoint[] = [
      [60, 60],
      [60, 140],
      [140, 140],
      [140, 60],
    ];
    const rooms = new Map([["living", [...box(0, 0, 200, 200), hole]]]);
    expect(at([71, 100], { rooms })).toBe("add living");
    expect(at([100, 100], { rooms })).toBe("draw");
    expect(at([55, 100], { rooms })).toBe("side 60,60 60,140");
  });

  test("a side split by a notch is two sides", () => {
    const rooms = new Map<string, Rings>([
      [
        "living",
        [
          [
            [0, 0],
            [300, 0],
            [300, 200],
            [200, 200],
            [200, 100],
            [100, 100],
            [100, 200],
            [0, 200],
          ],
        ],
      ],
    ]);
    expect(at([50, 195], { rooms })).toBe("side 100,200 0,200");
    expect(at([250, 195], { rooms })).toBe("side 300,200 200,200");
  });

  test("where rooms overlap the selected one is moved", () => {
    const rooms = new Map([["bath", box(0, 0, 200, 200)], ["living", box(100, 0, 300, 200)]]);
    expect(at([150, 100], { rooms })).toBe("move living");
  });

  test("a slanted side is no handle", () => {
    const rooms = new Map<string, Rings>([
      [
        "living",
        [
          [
            [0, 0],
            [200, 0],
            [0, 200],
          ],
        ],
      ],
    ]);
    expect(at([98, 98], { rooms })).toBe("draw");
    expect(at([105, 105], { rooms })).toBe("add living");
  });

  test("a room of 40 px is still moved by its middle", () => {
    const rooms = new Map([["living", box(0, 0, 40, 40)]]);
    expect([at([10, 20], { rooms }), at([13, 20], { rooms }), at([27, 27], { rooms })]).toEqual(["side 0,40 0,0", "move living", "move living"]);
  });

  test("a room narrower than 20 px gives only handles inside", () => {
    const rooms = new Map([["living", box(0, 0, 19, 200)]]);
    for (let x = 0; x <= 19; x++) expect(at([x, 100], { rooms })).toMatch(/^side /);
    expect(at([9, 100], { rooms })).toBe("side 0,200 0,0");
    expect(at([10, 100], { rooms })).toBe("side 19,0 19,200");
  });
});

const NAMES: Record<string, string> = { living: "Hall", kitchen: "Kitchen" };
const room = (id: string) => NAMES[id];
const corner = (x: number, y: number) => {
  const zone = zoneAt({ pixel: project([x, y]), coarse: false, rooms: ROOMS, selected: "living", addBand: true, drawInsideRooms: false, project });
  expect(zone.kind).toBe("corner");
  return zone;
};
const side = (from: LatticePoint, to: LatticePoint): PressZone => ({ kind: "side", areaId: "living", side: { from, to } });

test.each([
  ["top right corner", corner(198, 198), "Drag to resize", undefined, "nesw-resize"],
  ["top left corner", corner(2, 198), "Drag to resize", undefined, "nwse-resize"],
  ["upright side", side([200, 0], [200, 200]), "Drag to stretch", undefined, "ew-resize"],
  ["level side", side([200, 200], [0, 200]), "Drag to stretch", undefined, "ns-resize"],
  ["add", { kind: "add", areaId: "living" }, "Drag to add to Hall", "Add to Hall", "crosshair"],
  ["draw", { kind: "draw" }, "Drag to draw Utility", "Utility", "crosshair"],
  ["move", { kind: "move", areaId: "kitchen" }, "Drag to move Kitchen", "Move Kitchen", "move"],
  ["pan", { kind: "pan", areaId: "kitchen" }, "Click to select Kitchen", undefined, ""],
] as const)("%s says what it does", (_, zone, hint, label, cursor) => {
  const names = { room, next: "Utility" };
  expect([zoneHint(zone, names), touchLabel(zone, names), zoneCursor(zone, project)]).toEqual([hint, label, cursor]);
});

test("with no room left to place, a draw is a new room", () => {
  const names = { room, next: undefined };
  expect([zoneHint({ kind: "draw" }, names), touchLabel({ kind: "draw" }, names)]).toEqual(["Drag to draw a new room", "New room"]);
});
