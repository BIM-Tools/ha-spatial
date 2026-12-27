// Guards which shapes can be stored and which have floor, by tables the integration's tests read too.

import { expect, test } from "vitest";
import type { Rings } from "../src/lattice";
import { hasFloor, isStorable } from "../src/room-shape";
import floorTable from "./floor.json";
import ringTable from "./rings.json";

test.each(ringTable)("the ring rules decide on $name", ({ rings, accepted }) => {
  expect(isStorable(rings as unknown as Rings, 4)).toBe(accepted);
});

test.each(floorTable)("the floor check decides on $name", ({ rings, outline, floor: expected }) => {
  const plan = { outline: outline as unknown as Rings | undefined, unitsPerStep: 4, minWidthUnits: 12 };
  expect(hasFloor(rings as unknown as Rings, plan)).toBe(expected);
});
