// @vitest-environment happy-dom
// Guards which shapes a drag marks on the map as dragged, lost and gained, and the lengths it labels them with.

import type { Feature, Polygon } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import { expect, test, vi } from "vitest";
import { DraftPreview, previewFeatures } from "../src/drag-preview";
import type { LatticePoint } from "../src/lattice";
import { type FloorPlan, type Gesture, type Outcome, applyGesture } from "../src/room-push";
import { rectangle } from "../src/room-shape";
import { PlanFrame } from "../src/site-frame";
import { liveMarkers, projectLngLat } from "./panel-harness";
import { siteFrameData } from "./site-frame-fixture";
import { METRIC_UNITS } from "./units-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

const FRAME = PlanFrame.fromSite(siteFrameData([5, 52], 20));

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

test("the lengths follow a dragged room that gains and then loses corners", () => {
  const map = { getContainer: () => document.body, project: ([lng, lat]: [number, number]) => projectLngLat({ lng, lat }), getSource: () => undefined };
  const preview = new DraftPreview(map as unknown as MapLibreMap, () => ({ units: METRIC_UNITS, nameOf: (areaId) => areaId }));
  const box = rectangle([0, 0], [200, 100]);
  const notched: typeof box = [[[0, 0], [200, 0], [200, 60], [120, 60], [120, 100], [0, 100]]];
  const drag = (rings: typeof box) => {
    const outcome = { areaId: "left", shapes: new Map([["left", rings]]), lost: new Map(), gained: new Map(), covered: [], split: [], gaps: [] };
    preview.showDrag(outcome, { plan: PLAN, frame: FRAME, drawing: false });
    return liveMarkers().map((marker) => marker.element.textContent);
  };
  const before = drag(box);
  expect(before).toHaveLength(5);
  expect(drag(notched)).toHaveLength(7);
  expect(drag(box)).toEqual(before);
});
