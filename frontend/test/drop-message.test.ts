// Guards the exact words of the toast and the chips for what a drag did to other rooms.

import { describe, expect, test } from "vitest";
import { dragChips, dropMessage } from "../src/drop-message";
import type { Rings } from "../src/lattice";
import type { Outcome } from "../src/room-push";
import { METRIC_UNITS as METRIC, US_UNITS as US, unitsOf } from "./units-fixture";

const NAMES: Record<string, string> = { living: "Living room", kitchen: "Kitchen", toilet: "Toilet", hall: "Hall", bed: "Bedroom", bath: "Bath", attic: "Attic" };
const name = (id: string) => NAMES[id];
const FLOORS_ELSEWHERE: Record<string, string> = { bed: "First floor", bath: "First floor", attic: "No floor" };
const floorElsewhere = (id: string) => FLOORS_ELSEWHERE[id];
const METRES_PER_UNIT = 0.01;

const box = (width: number, height: number): Rings => [
  [
    [0, 0],
    [width, 0],
    [width, height],
    [0, height],
  ],
];

const outcome = (changes: Partial<Outcome> = {}): Outcome => ({
  areaId: "living",
  shapes: new Map(),
  lost: new Map(),
  gained: new Map(),
  covered: [],
  split: [],
  gaps: [],
  ...changes,
});

const rooms = (...ids: string[]) => new Map(ids.map((id) => [id, [box(100, 100)]] as const));

test.each<[string, Partial<Outcome>, string | undefined]>([
  ["no other room", { shapes: new Map([["living", box(100, 100)]]) }, undefined],
  ["a room that only took a corner", { shapes: new Map([["kitchen", box(100, 100)]]) }, undefined],
  ["one covered", { covered: ["toilet"] }, "Toilet is back in the rooms to place"],
  ["two covered", { covered: ["toilet", "hall"] }, "Toilet and Hall are back in the rooms to place"],
  ["three covered", { covered: ["toilet", "hall", "kitchen"] }, "3 rooms are back in the rooms to place"],
  ["one split", { split: ["hall"] }, "Hall kept its largest piece"],
  ["two split", { split: ["kitchen", "hall"] }, "Kitchen and Hall kept their largest piece"],
  ["one made room", { lost: rooms("kitchen") }, "Kitchen made room for Living room"],
  ["one grew", { gained: rooms("kitchen") }, "Kitchen grew"],
  ["covered before all else", { covered: ["toilet"], split: ["hall"], lost: rooms("kitchen"), gained: rooms("kitchen") }, "Toilet is back in the rooms to place"],
  ["split before made room", { split: ["hall"], lost: rooms("kitchen"), gained: rooms("kitchen") }, "Hall kept its largest piece"],
  ["made room before grew", { lost: rooms("kitchen"), gained: rooms("hall") }, "Kitchen made room for Living room"],
])("the toast for %s", (_, changes, message) => {
  expect(dropMessage(outcome(changes), name)).toBe(message);
});

test.each<[string, Partial<Outcome>, string | undefined]>([
  ["only the outline", { shapes: new Map([["#building", box(100, 100)]]), lost: rooms("#building"), gained: rooms("#building") }, undefined],
  ["every sentence", { covered: ["toilet"], split: ["hall"], lost: rooms("kitchen"), gained: rooms("living") },
    "Toilet is back in the rooms to place. Hall kept its largest piece. Kitchen made room for the outline. Living room grew"],
  ["each room once", { covered: ["toilet"], split: ["toilet", "hall"], lost: rooms("hall", "kitchen"), gained: rooms("kitchen", "#building") },
    "Toilet is back in the rooms to place. Hall kept its largest piece. Kitchen made room for the outline"],
  ["a count here and names elsewhere", { covered: ["bath"], lost: rooms("bed", "toilet", "hall", "kitchen") },
    "Bath (First floor) is back in the rooms to place. 3 rooms and Bedroom (First floor) made room for the outline"],
  ["rooms elsewhere, always listed", { gained: rooms("bed", "bath", "attic") }, "Bedroom (First floor), Bath (First floor) and Attic (No floor) grew"],
])("the toast for an outline drag with %s", (_, changes, message) => {
  expect(dropMessage(outcome({ areaId: "#building", ...changes }), name, floorElsewhere)).toBe(message);
});

describe("dragChips", () => {
  const chips = (changes: Partial<Outcome>, units = METRIC) =>
    dragChips(outcome(changes), name, METRES_PER_UNIT, units);
  const texts = (changes: Partial<Outcome>, units = METRIC) => chips(changes, units).map(({ text }) => text);

  test("one chip per room that gave way, covered before split before the lost area", () => {
    expect(chips({ covered: ["toilet"], split: ["hall"], lost: rooms("hall", "kitchen", "toilet") })).toEqual([
      { areaId: "toilet", kind: "lost", text: "Toilet goes back to the rooms to place" },
      { areaId: "hall", kind: "lost", text: "Hall keeps its largest piece" },
      { areaId: "kitchen", kind: "lost", text: "Kitchen −1.00 m²" },
    ]);
  });

  test("the lost area leaves out holes, over all parts, in the user number format and unit system", () => {
    const holed: Rings = [...box(250, 200), [...box(50, 150)[0]].reverse()];
    const lost = new Map([["kitchen", [holed, box(100, 100)]]]);
    expect(texts({ lost })).toEqual(["Kitchen −5.25 m²"]);
    expect(texts({ lost }, unitsOf("km", "decimal_comma"))).toEqual(["Kitchen −5,25 m²"]);
    expect(texts({ lost }, US)).toEqual(["Kitchen −57 ft²"]);
  });

  test.each<[string[], string]>([
    [["kitchen"], "Kitchen grows"],
    [["kitchen", "hall"], "Kitchen and Hall grow"],
    [["kitchen", "toilet", "hall"], "Kitchen, Toilet and Hall grow"],
  ])("rooms %j that grow share one chip on the dragged room", (ids, text) => {
    expect(chips({ gained: rooms(...ids) })).toEqual([{ areaId: "living", kind: "follow", text }]);
  });

  test("a room that also lost floor is named only in its own chip", () => {
    expect(texts({ lost: rooms("kitchen"), gained: rooms("kitchen", "hall") })).toEqual(["Kitchen −1.00 m²", "Hall grows"]);
    expect(texts({ lost: rooms("kitchen"), gained: rooms("kitchen") })).toEqual(["Kitchen −1.00 m²"]);
  });

  test("gaps say Alt once and each different size once, on the dragged room", () => {
    const gaps: Outcome["gaps"] = [
      { side: { from: [200, 0], to: [200, 100] }, to: 140 },
      { side: { from: [200, 100], to: [200, 200] }, to: 140 },
      { side: { from: [200, 300], to: [0, 300] }, to: 270 },
    ];
    expect(chips({ gaps })).toEqual([
      { areaId: "living", kind: "alt", text: "Alt: leave a gap" },
      { areaId: "living", kind: "gap", text: "Gap 0.60 m", gap: gaps[0] },
      { areaId: "living", kind: "gap", text: "Gap 0.30 m", gap: gaps[2] },
    ]);
    expect(texts({ gaps }, US)).toEqual(["Alt: leave a gap", "Gap 2′ 0″", "Gap 1′ 0″"]);
  });

  test("a drag that changes no other room has no chips", () => {
    expect(chips({})).toEqual([]);
  });
});
