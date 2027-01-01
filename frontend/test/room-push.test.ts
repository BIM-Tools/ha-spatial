// Guards what a drag does to the rooms of a floor: the push, take and outline rules, and that every outcome can be stored.

import difference from "@turf/difference";
import union from "@turf/union";
import { polygon } from "@turf/helpers";
import type { MultiPolygon, Polygon } from "geojson";
import { describe, expect, test } from "vitest";
import { type Rings, type Side, sidesOf, type LatticePoint } from "../src/lattice";
import { type FloorPlan, type Gesture, type MovedSide, type NoChange, type Outcome, applyGesture, followOutline } from "../src/room-push";
import { rectangle } from "../src/room-shape";
import { BUILDING } from "../src/areas";

const ring = (...points: [number, number][]): Rings => [points];
const box = (left: number, bottom: number, right: number, top: number) => rectangle([left, bottom], [right, top]);
const signedArea = (corners: readonly LatticePoint[]) =>
  corners.reduce((sum, [x, y], at) => sum + x * corners[(at + 1) % corners.length][1] - corners[(at + 1) % corners.length][0] * y, 0) / 2;
const areaOf = (rings: Rings) => rings.reduce((sum, corners, at) => sum + (at ? -1 : 1) * Math.abs(signedArea(corners)), 0);

const floor = (rooms: Record<string, Rings>, outline?: Rings): FloorPlan => ({
  rooms: new Map(Object.entries(rooms)),
  outline,
  unitsPerStep: 4,
  minWidthUnits: 12,
});
const living = box(0, 0, 200, 340);
const kitchen = box(200, 0, 400, 340);
const plan = floor({ living, kitchen });
const right = { from: [200, 0], to: [200, 340] } as const;

const done = (of: FloorPlan, gesture: Gesture): Outcome => {
  const result = applyGesture(of, gesture);
  if (typeof result === "string") throw new Error(result);
  return result;
};
const stretching = (to: number, exact = false, side: Side = right): Gesture => ({ kind: "stretch", areaId: "living", sides: [{ side, to }], exact });
const stretch = (of: FloorPlan, to: number, exact = false, side: Side = right) => done(of, stretching(to, exact, side));
const drawing = (areaId: string, start: LatticePoint, end: LatticePoint, exact = false): Gesture => ({ kind: "box", areaId, start, end, exact });
const draw = (of: FloorPlan, areaId: string, start: LatticePoint, end: LatticePoint, exact = false) => done(of, drawing(areaId, start, end, exact));

const after = (of: FloorPlan, outcome: Outcome): Map<string, Rings> => {
  const rooms = new Map(of.rooms);
  for (const [id, rings] of outcome.shapes) {
    if (rings) rooms.set(id, rings);
    else rooms.delete(id);
  }
  return rooms;
};

function expectStorable(rings: Rings) {
  for (const corners of rings) {
    expect(corners.length).toBeGreaterThanOrEqual(3);
    corners.forEach((corner, at) => {
      const previous = corners[(at + corners.length - 1) % corners.length];
      const next = corners[(at + 1) % corners.length];
      expect(Number.isInteger(corner[0]) && Number.isInteger(corner[1])).toBe(true);
      const [ux, uy, wx, wy] = [corner[0] - previous[0], corner[1] - previous[1], next[0] - corner[0], next[1] - corner[1]];
      expect(ux * ux + uy * uy).toBeGreaterThanOrEqual(16);
      const dot = ux * wx + uy * wy;
      expect(dot < 0 && 2 * dot * dot > (ux * ux + uy * uy) * (wx * wx + wy * wy)).toBe(false);
    });
    const points = new Set(corners.map(String));
    expect(points.size).toBe(corners.length);
  }
}

const areaOfGeometry = (geometry: Polygon | MultiPolygon | undefined) => {
  const parts = !geometry ? [] : geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return parts.reduce((sum, part) => sum + areaOf(part.map((closed) => closed.slice(0, -1).map(([x, y]) => [x, y] as const))), 0);
};

function expectNoCrossing(rooms: Map<string, Rings>, outline: Rings | undefined) {
  if (!outline) return;
  for (const rings of rooms.values()) {
    const area = areaOf(rings);
    const outside = difference({ type: "FeatureCollection", features: [rings, outline].map(toFeature) })?.geometry;
    const beyond = areaOfGeometry(outside);
    expect(Math.min(beyond, area - beyond)).toBeCloseTo(0, 3);
  }
}

const toFeature = (rings: Rings) => polygon(rings.map((corners) => [...corners, corners[0]].map(([x, y]) => [x, y])));

function expectNoOverlap(rooms: Map<string, Rings>) {
  const shapes = [...rooms.values()].map(toFeature);
  if (shapes.length < 2) return;
  const total = areaOfGeometry(union({ type: "FeatureCollection", features: shapes })!.geometry);
  expect(total).toBeCloseTo([...rooms.values()].reduce((sum, rings) => sum + areaOf(rings), 0), 0);
}

function expectValid(of: FloorPlan, outcome: Outcome) {
  for (const rings of outcome.shapes.values()) if (rings) expectStorable(rings);
  expectNoOverlap(after(of, outcome));
  expectNoCrossing(after(of, outcome), of.outline);
}

const areas = (outcome: Outcome) =>
  Object.fromEntries([...outcome.shapes].map(([id, rings]) => [id, rings ? areaOf(rings) : 0]));

describe("applyGesture", () => {
  test("joins a leftover, leaves it with exact, and changes nothing at the start", () => {
    expect(stretch(plan, 160, true).shapes.has("kitchen")).toBe(false);
    expect(stretch(plan, 390).covered).toEqual(["kitchen"]);
    expect(areaOf(stretch(plan, 390).shapes.get("living")!)).toBe(400 * 340);
    expect(areaOf(stretch(plan, 390, true).shapes.get("living")!)).toBe(390 * 340);
    expect(applyGesture(plan, stretching(200))).toBe("unchanged");
  });

  test.each<[string, LatticePoint, LatticePoint, Record<string, number>]>([
    ["a notch", [190, 100], [260, 200], { living: 68000 + 6000, kitchen: 68000 - 6000 }],
    ["a corner notch", [190, 280], [260, 340], { living: 68000 + 3600, kitchen: 68000 - 3600 }],
  ])("an added box leaves %s in the neighbour", (_, start, end, expected) => {
    const outcome = draw(plan, "living", start, end);
    expectValid(plan, outcome);
    expect(areas(outcome)).toEqual(expected);
    expect([outcome.covered, outcome.split]).toEqual([[], []]);
    expect(areaOf(outcome.lost.get("kitchen")![0])).toBe(68000 - expected.kitchen);
  });

  test.each<[string, LatticePoint, LatticePoint, Record<string, number>, string[], string[]]>([
    ["a hole", [260, 100], [340, 200], { toilet: 8000, kitchen: 60000 }, [], []],
    ["a split, the largest part stays", [200, 100], [400, 140], { toilet: 8000, kitchen: 200 * 200 }, [], ["kitchen"]],
    ["a covered room", [200, 0], [400, 340], { toilet: 68000, kitchen: 0 }, ["kitchen"], []],
    ["a 20 cm leftover, covered and joined", [208, 0], [400, 340], { toilet: 68000, kitchen: 0 }, ["kitchen"], []],
    ["two neighbours at once", [150, 100], [250, 200], { toilet: 10000, living: 63000, kitchen: 63000 }, [], []],
    ["a thin arm, which joins", [200, 0], [300, 338], { toilet: 100 * 340, kitchen: 100 * 340 }, [], []],
  ])("a new room leaves %s", (_, start, end, expected, covered, split) => {
    const outcome = draw(plan, "toilet", start, end);
    expectValid(plan, outcome);
    expect(areas(outcome)).toEqual(expected);
    expect([outcome.covered, outcome.split]).toEqual([covered, split]);
  });

  test("of two equal parts of a split the one with the lower bottom stays", () => {
    const hooked = ring([0, -25], [200, -25], [200, 100], [50, 100], [50, 150], [250, 150], [250, -50], [300, -50], [300, 200], [0, 200]);
    expect(draw(floor({ kitchen: hooked }), "toilet", [-20, 100], [60, 150]).shapes.get("kitchen")![0]).toContainEqual([300, -50]);
  });

  test("an exact box leaves a thin arm bare", () => {
    expect(areas(draw(plan, "toilet", [200, 0], [300, 338], true))).toEqual({ toilet: 100 * 338, kitchen: 100 * 340 });
  });

  test("a small jog flattens to the inner line", () => {
    const outcome = draw(plan, "living", [200, 100], [260, 338]);
    expectValid(plan, outcome);
    expect(areaOf(outcome.shapes.get("living")!)).toBe(200 * 338 + 60 * 238);
  });

  const threeBeside = floor({ living, a: box(200, 0, 300, 100), b: box(200, 100, 400, 220), c: box(200, 220, 350, 340) });
  test.each<[string, FloorPlan, Record<string, number>]>([
    ["three neighbours", threeBeside, { living: 160 * 340, a: 140 * 100, b: 240 * 120, c: 190 * 120 }],
    ["no neighbour", floor({ living }), { living: 160 * 340 }],
    ["a neighbour longer than the shared stretch", floor({ living, kitchen: box(200, 0, 400, 440) }), { living: 160 * 340, kitchen: 200 * 440 + 40 * 340 }],
    ["a neighbour across the outline", floor({ living, kitchen }, living), { living: 160 * 340 }],
  ])("a pull with %s", (_, of, expected) => {
    const outcome = stretch(of, 160);
    expectValid(of, outcome);
    expect(areas(outcome)).toEqual(expected);
    expect([...outcome.gained.keys()]).toEqual(Object.keys(expected).filter((id) => id !== "living"));
  });

  test("a pull under one step takes no neighbour along", () => {
    expect([...stretch(plan, 198).shapes.keys()]).toEqual(["living"]);
  });

  const top = { from: [200, 340], to: [0, 340] } as const;
  const ell = ring([0, 0], [400, 0], [400, 150], [200, 150], [200, 340], [0, 340]);
  const underNotch = { from: [400, 150], to: [200, 150] } as const;
  const besideNotch = { from: [200, 150], to: [200, 340] } as const;
  test.each<[string, Record<string, Rings>, MovedSide[], Record<string, number>]>([
    [
      "pushing one side while the other pulls",
      { living, kitchen, bath: box(0, 340, 200, 440) },
      [{ side: right, to: 240 }, { side: top, to: 300 }],
      { living: 240 * 300, kitchen: 68000 - 40 * 300, bath: 200 * 140 },
    ],
    [
      "pulling back from two rooms, which leaves the corner bare",
      { living, kitchen, bath: box(0, 340, 200, 440) },
      [{ side: right, to: 150 }, { side: top, to: 300 }],
      { living: 150 * 300, kitchen: 68000 + 50 * 300, bath: 200 * 100 + 150 * 40 },
    ],
    [
      "pulling a notch back, which the room in it fills",
      { living: ell, kitchen: box(200, 150, 400, 340) },
      [{ side: underNotch, to: 100 }, { side: besideNotch, to: 150 }],
      { living: 400 * 100 + 150 * 240, kitchen: 250 * 240 },
    ],
    [
      "pulling an outer corner back, which the room around it fills",
      { living, hall: ring([200, 0], [400, 0], [400, 440], [0, 440], [0, 340], [200, 340]) },
      [{ side: right, to: 150 }, { side: top, to: 300 }],
      { living: 150 * 300, hall: 400 * 440 - 150 * 300 },
    ],
  ])("a corner stretch %s", (_, rooms, sides, expected) => {
    const of = floor(rooms);
    const outcome = done(of, { kind: "stretch", areaId: "living", sides, exact: false });
    expectValid(of, outcome);
    expect(areas(outcome)).toEqual(expected);
  });

  test("the two pieces of a side split by a notch move alone and act as one once joined", () => {
    const notched = ring([0, 0], [200, 0], [200, 100], [160, 100], [160, 200], [200, 200], [200, 340], [0, 340]);
    const of = floor({ living: notched });
    const lower = { from: [200, 0], to: [200, 100] } as const;
    expect(areaOf(stretch(of, 240, false, lower).shapes.get("living")!)).toBe(areaOf(notched) + 40 * 100);
    expect(sidesOf(stretch(of, 160, false, lower).shapes.get("living")!)).toContainEqual({ from: [160, 0], to: [160, 200] });
  });

  test("an inward stretch past the opposite wall leaves nothing to store", () => {
    expect(applyGesture(floor({ living }), stretching(-100))).toBe("no_floor");
  });

  test("a leftover stays bare when joining it makes a side under one step", () => {
    const of = floor({ living, kitchen: box(200, 0, 400, 342) });
    const outcome = stretch(of, 390);
    expectValid(of, outcome);
    expect(areas(outcome)).toEqual({ living: 390 * 340, kitchen: 0 });
  });

  const straight = box(0, 0, 400, 340);
  const lShaped = ring([0, 0], [400, 0], [400, 150], [200, 150], [200, 340], [0, 340]);
  const slanted = ring([0, 0], [400, 0], [200, 340], [0, 340]);
  test.each<[string, Rings, LatticePoint, LatticePoint, number]>([
    ["straight, from inside", straight, [300, 100], [500, 200], 100 * 100],
    ["straight, from outside", straight, [500, 100], [300, 200], 100 * 100],
    ["straight, from its wall inward", straight, [400, 100], [300, 200], 100 * 100],
    ["straight, from its wall outward", straight, [400, 100], [500, 200], 100 * 100],
    ["L-shaped, from inside", lShaped, [100, 100], [300, 300], 100 * 200 + 100 * 50],
    ["L-shaped, from outside", lShaped, [300, 300], [100, 100], 100 * 150],
  ])("a box over an outline that is %s keeps the side it started on", (_, outline, start, end, area) => {
    const of = floor({}, outline);
    const outcome = draw(of, "living", start, end);
    expectValid(of, outcome);
    expect(areaOf(outcome.shapes.get("living")!)).toBe(area);
  });

  test.each<[string, LatticePoint, LatticePoint, [number, number][]]>([
    ["inside", [100, 100], [400, 200], [[100, 100], [341, 100], [282, 200], [100, 200]]],
    ["outside", [400, 200], [100, 100], [[342, 100], [400, 100], [400, 200], [283, 200]]],
  ])("a box over a slanted outline, started %s, rounds to its own side", (_, start, end, corners) => {
    const of = floor({}, slanted);
    const outcome = draw(of, "living", start, end);
    expectValid(of, outcome);
    expect(outcome.shapes.get("living")![0]).toHaveLength(4);
    expect(outcome.shapes.get("living")![0]).toEqual(expect.arrayContaining(corners));
  });

  test("a box over a hole in the outline leaves the hole free", () => {
    const of = floor({}, [...box(0, 0, 400, 340), ...box(100, 100, 200, 200)]);
    const outcome = draw(of, "living", [50, 50], [250, 250]);
    expectValid(of, outcome);
    expect(areaOf(outcome.shapes.get("living")!)).toBe(200 * 200 - 100 * 100);
  });

  const west = ring([0, 0], [300, 0], [200, 340], [0, 340]);
  const east = ring([300, 0], [400, 0], [400, 340], [200, 340]);

  test("both rooms of a slanted wall hold the rounded corner", () => {
    const of = floor({ living: west, kitchen: east });
    const outcome = done(of, { kind: "move", areaId: "kitchen", delta: [-60, -60], exact: false });
    expectValid(of, outcome);
    for (const id of ["living", "kitchen"]) expect(outcome.shapes.get(id)![0]).toContainEqual([222, 0]);
  });

  test("a room beyond a slanted outline takes no corner that would reach across it", () => {
    const of = floor({ living: west, kitchen: east }, west);
    const outcome = draw(of, "toilet", [100, 100], [320, 200]);
    expectValid(of, outcome);
    expect(outcome.shapes.get("toilet")![0]).toEqual(expect.arrayContaining([[270, 100], [241, 200]]));
    expect(outcome.shapes.has("kitchen")).toBe(false);
  });

  test.each<[string, Gesture, NoChange]>([
    ["a box under one step", drawing("toilet", [0, 0], [3, 100]), "too_small"],
    ["an added box apart from the room", drawing("living", [500, 0], [600, 100]), "apart"],
    ["a box inside the room", drawing("living", [50, 50], [100, 100]), "unchanged"],
    ["a move by nothing", { kind: "move", areaId: "living", delta: [0, 0], exact: false }, "unchanged"],
  ])("%s changes nothing", (_, gesture, why) => {
    expect(applyGesture(plan, gesture)).toBe(why);
  });

  test("a short edge along a slanted outline cannot be stored", () => {
    expect(applyGesture(floor({}, slanted), drawing("living", [300, 20], [342, 100]))).toBe("unstorable");
  });

  const narrow = floor({ living, shaft: box(0, -100, 10, 0) });
  const bottom = { from: [0, 0], to: [200, 0] } as const;
  test.each<[string, Gesture, Record<string, number>]>([
    ["follows a pull", stretching(40, false, bottom), { living: 200 * 300, shaft: 10 * 140 }],
    ["keeps the rest after a nick", drawing("toilet", [-50, -150], [50, -96]), { toilet: 100 * 54, shaft: 10 * 96 }],
    ["moves", { kind: "move", areaId: "shaft", delta: [-50, 0], exact: false }, { shaft: 1000 }],
  ])("a room that had no floor inside its walls %s", (_, gesture, expected) => {
    expect(areas(done(narrow, gesture))).toEqual(expected);
  });

  test("a room that had no floor inside its walls goes back to the rooms to place once a push leaves it no net area", () => {
    const side = { from: [0, 0], to: [200, 0] } as const;
    expect(done(narrow, stretching(-96, false, side)).shapes.get("shaft")).toBeNull();
  });

  test("a neighbour left with no floor inside its walls is covered", () => {
    const of = floor({ k: box(0, 0, 100, 340) }, box(0, 0, 400, 340));
    expect(draw(of, "t", [6, 0], [200, 326]).covered).toEqual(["k"]);
  });

  test("a neighbour with a thin arm beside a wide part stays", () => {
    const of = floor({ k: box(0, 0, 100, 340) });
    const outcome = draw(of, "t", [4, 0], [200, 310]);
    expectValid(of, outcome);
    expect(outcome.covered).toEqual([]);
    expect(areaOf(outcome.shapes.get("k")!)).toBe(100 * 30 + 4 * 310);
  });

  test("a dragged room with a thin arm beside a wide part is kept", () => {
    const of = floor({ t: box(0, 0, 40, 40) });
    expect(areas(draw(of, "t", [36, 40], [40, 140]))).toEqual({ t: 40 * 40 + 4 * 100 });
  });

  const notchedLeft = ring([0, 0], [200, 0], [200, 340], [0, 340], [0, 200], [150, 200], [150, 100], [0, 100]);
  test.each<[string, FloorPlan, number, Outcome["gaps"]]>([
    ["the stretch it shares with a neighbour", floor({ living, kitchen: box(200, 0, 400, 100) }), 160, [{ side: { from: [200, 0], to: [200, 100] }, to: 160 }]],
    ["where it stopped before the opposite wall", floor({ living: notchedLeft, kitchen }), 100, [{ side: right, to: 154 }]],
    ["nothing without a neighbour", floor({ living }), 160, []],
  ])("an exact inward stretch reports as a gap %s", (_, of, to, gaps) => {
    expect(stretch(of, to, true).gaps).toEqual(gaps);
  });

  test("a stretch that neighbours follow reports no gap", () => {
    expect(stretch(plan, 160).gaps).toEqual([]);
  });

  test("a move takes the room along and pushes what it meets", () => {
    const outcome = done(plan, { kind: "move", areaId: "living", delta: [100, 0], exact: false });
    expectValid(plan, outcome);
    expect(areas(outcome)).toEqual({ living: 68000, kitchen: 100 * 340 });
  });

  const storage = box(100, 100, 200, 200);
  const around: Rings = [...box(0, 0, 400, 340), ...storage];
  const inHole = floor({ living: around, storage });
  const whole = 400 * 340;
  const holeAsDrawn: Rings = [...box(0, 0, 400, 340), ring([200, 150], [200, 200], [100, 200], [100, 100], [200, 100])[0]];
  const nook = box(130, 130, 170, 170);
  const notched = ring([0, 0], [400, 0], [400, 100], [300, 100], [300, 200], [400, 200], [400, 340], [0, 340]);
  test.each<[string, FloorPlan, LatticePoint, Record<string, number>, string[], string[], boolean?]>([
    ["out with Alt leaves the hole", inHole, [400, 0], { storage: 10000 }, [], [], true],
    ["out to empty floor gives it back", inHole, [400, 0], { living: whole, storage: 10000 }, [], ["living"]],
    ["within takes the hole along", inHole, [105, 0], { living: whole - 10000, storage: 10000 }, ["living"], ["living"]],
    [
      "into another room gives it back",
      floor({ living: around, storage, kitchen: box(400, 0, 600, 340) }),
      [350, 0],
      { kitchen: 68000 - 10000, living: whole, storage: 10000 },
      ["kitchen"],
      ["living"],
    ],
    ["out of a hole drawn from another corner gives it back", floor({ living: holeAsDrawn, storage }), [400, 0], { living: whole, storage: 10000 }, [], ["living"]],
    [
      "with a room inside it leaves that room's floor out",
      floor({ living: around, storage: [...storage, ...nook], nook }),
      [400, 0],
      { living: whole - 1600, storage: 10000 - 1600 },
      [],
      ["living"],
    ],
    [
      "out of a hole it shares leaves the hole",
      floor({ living: [...box(0, 0, 400, 340), ...box(100, 100, 300, 200)], storage, toilet: box(200, 100, 300, 200) }),
      [400, 0],
      { storage: 10000 },
      [],
      [],
    ],
    ["out of a notch at an outer wall leaves it", floor({ living: notched, storage: box(300, 100, 400, 200) }), [200, 0], { storage: 10000 }, [], []],
    [
      "in a courtyard is not filled by the room around it",
      floor({ living: around, storage }, around),
      [400, 0],
      { storage: 10000 },
      [],
      [],
    ],
  ])("a room moved %s", (_, of, delta, expected, lost, gained, exact = false) => {
    const outcome = done(of, { kind: "move", areaId: "storage", delta, exact });
    expectValid(of, outcome);
    expect(areas(outcome)).toEqual(expected);
    expect([[...outcome.lost.keys()], [...outcome.gained.keys()], outcome.split]).toEqual([lost, gained, []]);
  });

  test("a room in a hole moved by nothing changes nothing", () => {
    expect(applyGesture(inHole, { kind: "move", areaId: "storage", delta: [0, 0], exact: false })).toBe("unchanged");
  });

  test("500 seeded drags inside a slanted outline leave a floor that can be stored", () => {
    let seed = 1;
    const random = (low: number, high: number) => low + ((seed = (seed * 48271) % 2147483647) % (high - low + 1));
    const outline = ring([0, 0], [460, 0], [400, 340], [0, 340]);
    const start = floor(
      { a: box(0, 0, 201, 163), b: box(201, 0, 398, 163), c: box(0, 163, 130, 340), d: box(130, 163, 271, 339), e: box(271, 163, 398, 340) },
      outline,
    );
    let of = start;
    let changed = 0;
    for (let turn = 0; turn < 500; turn++) {
      if (turn % 20 === 0) of = start;
      const ids = [...of.rooms.keys()];
      const areaId = turn % 7 === 0 || !ids.length ? `new${turn}` : ids[random(0, ids.length - 1)];
      const rings = of.rooms.get(areaId);
      const exact = random(0, 4) === 0;
      const kind = rings ? random(0, 2) : 0;
      let gesture: Gesture;
      if (kind === 0) {
        const from: LatticePoint = [random(-20, 420), random(-20, 360)];
        gesture = { kind: "box", areaId, start: from, end: [from[0] + random(-160, 160), from[1] + random(-160, 160)], exact };
      } else if (kind === 1) {
        gesture = { kind: "move", areaId, delta: [random(-80, 80), random(-80, 80)], exact };
      } else {
        const sides = sidesOf(rings!).filter((side) => side.from[0] === side.to[0] || side.from[1] === side.to[1]);
        if (!sides.length) continue;
        const side = sides[random(0, sides.length - 1)];
        const across = side.from[0] === side.to[0] ? 0 : 1;
        gesture = { kind: "stretch", areaId, sides: [{ side, to: side.from[across] + random(-90, 90) }], exact };
      }
      const outcome = applyGesture(of, gesture);
      if (typeof outcome === "string") continue;
      changed++;
      expectValid(of, outcome);
      of = { ...of, rooms: after(of, outcome) };
    }
    expect(changed).toBeGreaterThan(300);
  }, 60_000);
});

const house = box(0, 0, 400, 340);
const upstairs = { bed: box(0, 0, 400, 340) };
const terrace = { terrace: box(400, 0, 500, 100) };
const eastAt = (x: number) => box(0, 0, x, 340);
const cornerAt = (x: number, y: number) => ring([0, 0], [400, 0], [x, y], [0, 340]);

const follow = (floors: Record<string, Rings>[], before: Rings | undefined, outline: Rings, exact = false) => {
  const result = followOutline(floors.map((rooms) => floor(rooms)), before, outline, exact);
  if ("unfit" in result) return result;
  expect(result.shapes.get(BUILDING)).toEqual(outline);
  const shapes = new Map([...result.shapes].filter(([id]) => id !== BUILDING));
  for (const rooms of floors) expectValid(floor(rooms, outline), { ...result, shapes: new Map([...shapes].filter(([id]) => id in rooms)) });
  return { ...result, shapes };
};

describe("followOutline", () => {
  const two = [{ living, kitchen }, upstairs];
  const crooked = ring([0, 0], [400, 0], [412, 340], [0, 340]);
  const askew = { living, kitchen: ring([200, 0], [400, 0], [412, 340], [200, 340]) };

  test.each<[string, Record<string, Rings>[], Rings | undefined, Rings, Record<string, number | string>, boolean?]>([
    ["a side pulled out: rooms on it grow, on every floor", two, house, eastAt(480), { kitchen: 280 * 340, bed: 480 * 340 }],
    ["a side pulled out exactly: no room changes", two, house, eastAt(480), {}, true],
    ["a side pushed past a whole room: that one is covered, the next cut", two, house, eastAt(150), { kitchen: 0, living: 150 * 340, bed: 150 * 340 }],
    ["a terrace is cut on the way out", [terrace], house, eastAt(440), { terrace: 60 * 100 }],
    ["a terrace follows on the way in", [terrace], house, eastAt(300), { terrace: 200 * 100 }],
    ["a terrace the house grows over is covered", [terrace], house, eastAt(520), { terrace: 0 }],
    ["a corner dragged out: no room changes", [{ living, kitchen }, upstairs], house, cornerAt(440, 380), {}],
    ["a crooked corner squared inward: an exact fit", [askew], crooked, house, { kitchen: 200 * 340 }],
    [
      "a yard round a crooked corner only makes way where following cannot",
      [{ yard: ring([256, 416], [403, 416], [401, 136], [600, 136], [600, 516], [256, 516]) }],
      ring([0, 0], [400, 0], [403, 416], [0, 416]),
      ring([0, 0], [400, 0], [403, 396], [0, 396]),
      { yard: 89690 },
    ],
    [
      "a yard that following would leave unfit stays as it is",
      [{ yard: ring([244, 372], [352, 372], [432, 260], [432, 242], [460, 242], [460, 540], [244, 540]) }],
      ring([0, 0], [432, 0], [432, 260], [352, 372], [0, 372]),
      ring([0, 0], [432, 0], [432, 260], [352, 352], [0, 352]),
      {},
    ],
    ["a new outline: a room mostly inside it makes way, on every floor", two, undefined, eastAt(350), { kitchen: 150 * 340, bed: 350 * 340 }, true],
    ["a new outline: a room mostly outside it keeps that side", [{ living, kitchen }], undefined, eastAt(250), { kitchen: 150 * 340 }, true],
    [
      "a new outline: a room it does not cut keeps even its short edge",
      [{ living: ring([0, 0], [200, 0], [200, 340], [2, 340], [2, 170], [0, 170]), kitchen }],
      undefined,
      ring([0, -10], [400, -10], [350, 350], [0, 350]),
      { kitchen: 59330 },
      true,
    ],
    [
      "a new outline: 2.5 cm off a room's corners, the short edge loses one end",
      [{ room: box(200, 0, 400, 340) }],
      undefined,
      ring([-1, 0], [399, -1], [401, 341], [0, 339]),
      { room: 67815 },
      true,
    ],
    [
      "a new outline: a tip over a room's corner leaves its shared wall where it was",
      [{ room: box(84, 0, 240, 320) }],
      undefined,
      ring([0, 4], [476, -4], [484, 320], [4, 320]),
      { room: 49686 },
      true,
    ],
    [
      "a new outline: a short edge loses the end that takes floor, not the one that adds it",
      [{ room: box(8, 21, 54, 110) }],
      undefined,
      ring([-8, -8], [480, -8], [50, 107], [-8, 320]),
      { room: 4015 },
      true,
    ],
    ["a new outline: a room that cannot be stored is named", [{ lower: box(0, 0, 400, 100), upper: box(0, 100, 400, 340) }], undefined, cornerAt(400, 40), { unfit: "upper" }, true],
    ["a new outline: its own sharp corner is no refusal", [], undefined, cornerAt(100, 40), {}, true],
  ])("%s", (_, floors, before, outline, expected, exact = false) => {
    const result = follow(floors, before, outline, exact);
    expect("unfit" in result ? result : areas(result)).toEqual(expected);
  });

  test("a room that cannot follow in a crooked house refuses the drag by name", () => {
    const rooms = {
      hall: box(0, 0, 136, 192),
      bed: ring([0, 192], [136, 192], [136, 319], [38, 319], [0, 320]),
      study: box(136, 0, 276, 192),
      bath: ring([136, 192], [276, 192], [276, 318], [206, 318], [136, 319]),
      kitchen: ring([276, 0], [412, 0], [411, 66], [410, 192], [276, 192]),
      office: ring([276, 192], [410, 192], [409, 260], [409, 318], [276, 318]),
    };
    const before = ring([0, 0], [412, 0], [409, 318], [0, 320]);
    const pulled = ring([0, -56], [412, -56], [409, 318], [0, 320]);
    expect(follow([rooms], before, pulled)).toEqual({ unfit: "kitchen" });
  });

  const westAndEast = { living, kitchen };
  test.each<[string, Record<string, Rings>[], Rings, Record<string, [number, number][]>]>([
    [
      "a corner pushed in: both rooms take the rounded corner",
      [westAndEast],
      cornerAt(300, 240),
      { living: [[0, 0], [200, 0], [200, 273], [0, 340]], kitchen: [[200, 0], [400, 0], [300, 240], [200, 273]] },
    ],
    [
      "a partition upstairs adds no corner downstairs",
      [upstairs, westAndEast],
      cornerAt(300, 240),
      { bed: [[0, 0], [400, 0], [300, 240], [0, 340]] },
    ],
    [
      "a room cut by more than half at a slanted wall stays inside",
      [{ kitchen: box(150, 100, 400, 200) }],
      ring([0, 0], [100, 0], [400, 340], [0, 340]),
      { kitchen: [[150, 100], [188, 100], [276, 200], [150, 200]] },
    ],
  ])("%s", (_, floors, outline, corners) => {
    const result = follow(floors, house, outline) as Outcome;
    for (const [id, expected] of Object.entries(corners)) {
      expect(result.shapes.get(id)![0]).toHaveLength(expected.length);
      expect(result.shapes.get(id)![0]).toEqual(expect.arrayContaining(expected));
    }
  });

  test.each<[string, Record<string, Rings>[], Rings, string]>([
    ["a room that would get a corner under 45 degrees", [{ lower: box(0, 0, 400, 100), upper: box(0, 100, 400, 340) }], cornerAt(400, 40), "upper"],
    ["an outline with a corner under 45 degrees", [], cornerAt(100, 40), BUILDING],
    ["an outline turned over", [{ living, kitchen }], ring([0, 0], [-100, 0], [-100, 340], [0, 340]), BUILDING],
  ])("names %s", (_, floors, outline, unfit) => {
    expect(follow(floors, house, outline)).toEqual({ unfit });
  });
});
