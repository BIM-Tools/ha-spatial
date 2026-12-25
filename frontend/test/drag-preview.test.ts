// Guards which shapes a drag marks on the map as dragged, lost and gained.

import type { Feature, Polygon } from "geojson";
import { expect, test } from "vitest";
import { previewFeatures } from "../src/drag-preview";
import type { LatticePoint } from "../src/lattice";
import { type FloorPlan, type Gesture, type Outcome, applyGesture } from "../src/room-push";
import { rectangle } from "../src/room-shape";
import { PlanFrame } from "../src/site-frame";
import { siteFrameData } from "./site-frame-fixture";

const FRAME = PlanFrame.fromSite(siteFrameData([5, 52], 20));

// Two rooms that share the wall at x = 200.
const PLAN: FloorPlan = {
  rooms: new Map([
    ["left", rectangle([0, 0], [200, 100])],
    ["right", rectangle([200, 0], [400, 100])],
  ]),
  outline: undefined,
  unitsPerStep: 4,
  minWidthUnits: 12,
};
const wall = { from: [200, 0] as LatticePoint, to: [200, 100] as LatticePoint };
const stretch = (to: number): Gesture => ({ kind: "stretch", areaId: "left", sides: [{ side: wall, to }], exact: false });

// Each feature as its role, its room and the x range it covers.
const marked = (features: readonly Feature[]) =>
  features.map(({ properties, geometry }) => {
    const xs = (geometry as Polygon).coordinates.flat().map((at) => FRAME.toLattice(at)[0]);
    return `${properties!.role} ${properties!.areaId} ${Math.min(...xs)}-${Math.max(...xs)}`;
  });

test.each<[string, Gesture, string[]]>([
  ["a push: what the neighbour loses", stretch(260), ["dragged left 0-260", "lost right 200-260"]],
  ["a pull: what the neighbour gains", stretch(140), ["dragged left 0-140", "gained right 140-200"]],
])("%s", (_name, gesture, expected) => {
  const outcome = applyGesture(PLAN, gesture) as Outcome;
  expect(marked(previewFeatures(outcome, FRAME).features)).toEqual(expected);
});
