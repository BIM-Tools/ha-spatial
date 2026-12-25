// Checks that the panel applies the published site frame and its inverse.

import { expect, test } from "vitest";
// @ts-expect-error: a Vite raw import, the file as text
import constants from "../../custom_components/spatial/const.py?raw";
import type { LatticePoint } from "../src/lattice";
import { MIN_WIDTH_UNITS, PlanFrame } from "../src/site-frame";
import { siteFrameData } from "./site-frame-fixture";

const HAND_MADE = PlanFrame.fromSite({
  origin: [5, 52],
  bearing_deg: 0,
  unit_m: 0.025,
  units_per_step: 4,
  to_lattice: [
    [2, 1],
    [-1, 3],
  ],
});

test("toLatticeUnits applies the matrix", () => {
  const [x, y] = HAND_MADE.toLatticeUnits([5.5, 52.25]);
  expect(x).toBeCloseTo(1.25, 12);
  expect(y).toBeCloseTo(0.25, 12);
});

test("fromLattice inverts it", () => {
  const turned = PlanFrame.fromSite(siteFrameData([4.9, 52], 30));
  // A double near 5 degrees resolves about 1e-8 lattice units, so the real frame gets a looser bound.
  for (const [frame, tolerance] of [[HAND_MADE, 1e-9], [turned, 1e-6]] as [PlanFrame, number][]) {
    for (const point of [[0, 0], [1, 2], [-160, 120], [4000, -3000.5]] as [number, number][]) {
      const [x, y] = frame.toLatticeUnits(frame.fromLattice(point));
      expect(Math.abs(x - point[0])).toBeLessThan(tolerance);
      expect(Math.abs(y - point[1])).toBeLessThan(tolerance);
    }
  }
});

test("toLattice rounds each coordinate", () => {
  expect(HAND_MADE.toLattice(HAND_MADE.fromLattice([3.4, -2.6]))).toEqual([3, -3]);
  expect(HAND_MADE.toLattice(HAND_MADE.fromLattice([3.6, 7.2]))).toEqual([4, 7]);
});

test("ringsOf reads a polygon onto the lattice without its closing corners, and polygonOf closes them again", () => {
  const frame = PlanFrame.fromSite(siteFrameData([4.9, 52], 30));
  const rings: LatticePoint[][] = [
    [[0, 0], [40, 0], [40, 40], [0, 40]],
    [[8, 8], [8, 16], [16, 16]],
  ];
  const polygon = frame.polygonOf(rings);
  expect(polygon.type).toBe("Polygon");
  expect(polygon.coordinates.map((ring) => ring.length)).toEqual([5, 4]);
  expect(polygon.coordinates[0][4]).toEqual(polygon.coordinates[0][0]);
  expect(frame.ringsOf(polygon)).toEqual(rings);
});

// A leftover no wider than a full exterior wall has no floor: twice the inset of half that wall.
test.each([
  ["METRIC_GRID", MIN_WIDTH_UNITS.metric],
  ["US_CUSTOMARY_GRID", MIN_WIDTH_UNITS.usCustomary],
])("the minimum width matches %s of the integration", (grid, width) => {
  const [, numerator, denominator] = new RegExp(`^${grid}: .*, Fraction\\((\\d+), (\\d+)\\)\\)$`, "m").exec(constants)!;
  const unitsPerStep = Number(/^LATTICE_UNITS_PER_STEP: Final = (\d+)$/m.exec(constants)![1]);
  expect(width).toBe((2 * unitsPerStep * Number(numerator)) / Number(denominator));
});
