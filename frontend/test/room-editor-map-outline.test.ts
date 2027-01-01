// @vitest-environment happy-dom
// Checks the offer to copy the outline from the map's building after Align: the question, Use outline and Draw it myself.
import type { MultiPolygon, Polygon } from "geojson";
import { afterEach, expect, test, vi } from "vitest";
import { buttonNamed, chooseFromMenu, handlers, nextFrame, queryRenderedFeatures, resetFakes, settle, sources } from "./panel-harness";
import {
  FRAME,
  chip,
  mountEditor,
  mouse,
  pixelBox,
  saves,
  siteSaves,
  snapHighlights,
  showFloor,
} from "./room-editor-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import "../src/spatial-panel";

afterEach(resetFakes);

const MAP_HOUSE = pixelBox(0, 0, 100, -80);

const guidePart = (panel: HTMLElement, part: string) => panel.shadowRoot!.querySelector(`.guide ${part}`)?.textContent?.trim();
const question = (panel: HTMLElement) => panel.shadowRoot!.querySelector(".guide.question");
const preview = () => sources["spatial-map-outline"].data as Polygon | { features: unknown[] };
const guideLine = () => sources["spatial-map-guide"].data as Polygon | { features: unknown[] };
const latticeCorners = (outline: Polygon) => outline.coordinates[0].map((corner) => FRAME.toLattice(corner));

const NEIGHBOUR = pixelBox(200, 0, 260, -80);
const TERRACE: MultiPolygon = { type: "MultiPolygon", coordinates: [MAP_HOUSE.coordinates, NEIGHBOUR.coordinates] };

const offer = async (buildings: Polygon | MultiPolygon | undefined) => {
  const mounted = mountEditor(undefined, null);
  queryRenderedFeatures.mockImplementation(((_where: unknown, options: { layers: string[] }) =>
    buildings && options.layers.includes("building-3d") ? [{ geometry: buildings }] : []) as never);
  await showFloor(mounted.panel);
  chip(mounted.panel, "Building").click();
  handlers.idle();
  await settle(mounted.panel);
  return mounted;
};

test("after Align the map's building under the site offers its outline, dashed, with its size and two answers", async () => {
  const { panel } = await offer(MAP_HOUSE);
  expect(guidePart(panel, ".text")).toBe("Use the map's outline?");
  expect(guidePart(panel, ".detail")).toBe("9.7 × 7.7 m. Or click another building.");
  expect(buttonNamed(panel, "Draw it myself")).toBeDefined();
  expect(buttonNamed(panel, "Use outline")!.classList.contains("lit")).toBe(true);
  expect(latticeCorners(preview() as Polygon)).toEqual([[6, 6], [394, 6], [394, 314], [6, 314], [6, 6]]);
});

test("without a building on the map there is no question and no preview", async () => {
  const { panel } = await offer(undefined);
  expect(question(panel)).toBeNull();
  expect(preview()).toEqual({ type: "FeatureCollection", features: [] });
});

test("Use outline saves it as the outline in one undoable write, then asks to check one length until Looks right", async () => {
  const { panel, connection } = await offer(MAP_HOUSE);
  buttonNamed(panel, "Use outline")!.click();
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(1));
  expect(latticeCorners(siteSaves(connection)[0].outline!)).toEqual([[6, 6], [394, 6], [394, 314], [6, 314], [6, 6]]);
  await vi.waitFor(() => expect(guidePart(panel, ".text")).toBe("Check one length you know"));
  expect(guidePart(panel, ".detail")).toBe("For example the front of the house. Click a length to type the exact size.");
  expect(preview()).toEqual({ type: "FeatureCollection", features: [] });
  buttonNamed(panel, "Looks right")!.click();
  await settle(panel);
  expect(question(panel)).toBeNull();
  expect(guideLine()).toEqual({ type: "FeatureCollection", features: [] });
  buttonNamed(panel, "Undo")!.click();
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(2));
  expect(siteSaves(connection)[1].outline).toBeNull();
});

test("Use outline through a room saves the outline and the trimmed room at once", async () => {
  const { panel, connection } = await offer(pixelBox(-20, -20, 40, 70));
  buttonNamed(panel, "Use outline")!.click();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  expect(Object.keys(saves(connection)[0].areas)).toEqual(["kitchen"]);
  expect(siteSaves(connection)[0].outline).toBeDefined();
});

const repick = async (panel: HTMLElement) => {
  handlers.click(mouse(230, -40));
  await settle(panel);
};

test("a click on another building picks it instead of placing a corner, and the offered outline follows", async () => {
  const { panel } = await offer(TERRACE);
  await repick(panel);
  expect(guidePart(panel, ".detail")).toBe("5.7 × 7.7 m. Or click another building.");
  expect(latticeCorners(preview() as Polygon)).toEqual([[806, 6], [1034, 6], [1034, 314], [806, 314], [806, 6]]);
  expect(sources["spatial-draft"].data).toEqual({ type: "FeatureCollection", features: [] });
});

test("Undo of Use outline brings the question back with the pick kept", async () => {
  const { panel, connection } = await offer(TERRACE);
  await repick(panel);
  buttonNamed(panel, "Use outline")!.click();
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(1));
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
  buttonNamed(panel, "Undo")!.click();
  await vi.waitFor(() => expect(siteSaves(connection)).toHaveLength(2));
  handlers.idle();
  await vi.waitFor(() => expect(guidePart(panel, ".detail")).toBe("5.7 × 7.7 m. Or click another building."));
});

test("Draw it myself keeps the outline as a dotted snap guide for corners and rooms, not in Align", async () => {
  const { panel } = await offer(MAP_HOUSE);
  buttonNamed(panel, "Draw it myself")!.click();
  await settle(panel);
  expect(question(panel)).toBeNull();
  expect(preview()).toEqual({ type: "FeatureCollection", features: [] });
  expect(latticeCorners(guideLine() as Polygon)).toEqual([[6, 6], [394, 6], [394, 314], [6, 314], [6, 6]]);
  handlers.mousemove(mouse(97, -40));
  await nextFrame();
  expect(snapHighlights()).toEqual(["LineString"]);
  chip(panel, "Bath").click();
  await settle(panel);
  handlers.mousemove(mouse(97, -40));
  await nextFrame();
  expect(snapHighlights()).toEqual(["LineString"]);
  expect(latticeCorners(guideLine() as Polygon)).toEqual([[6, 6], [394, 6], [394, 314], [6, 314], [6, 6]]);
  await chooseFromMenu(panel, "Change alignment");
  await settle(panel);
  expect(guideLine()).toEqual({ type: "FeatureCollection", features: [] });
});
