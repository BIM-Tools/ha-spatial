// @vitest-environment happy-dom
// Checks what map pointer, drag and keyboard events light, draft and report: drags, outline handles and keys.

import type { Feature, FeatureCollection, Point, Polygon, Position } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import { afterEach, expect, test, vi } from "vitest";
import { EMPTY, fakeMapLibre, handlers, layers, liveMarkers, nextFrame, resetFakes, SITE, sources, unprojectPixel } from "./panel-harness";
import { FRAME, pixelBox } from "./room-editor-fixture";
import { siteFrameData } from "./site-frame-fixture";
import { METRIC_UNITS } from "./units-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import { BUILDING } from "../src/areas";
import { BoxInteraction, type BoxInteractionCallbacks, type EditorSnapshot } from "../src/box-interaction";
import { layerColours, readMapPaint } from "../src/map-paint";
import { PlanFrame } from "../src/site-frame";

let mounted: BoxInteraction | undefined;

afterEach(() => {
  mounted?.destroy();
  mounted = undefined;
  resetFakes();
});

// Its top right corner sits at pixel (50, 0).
const NEIGHBOUR = pixelBox(0, 0, 50, 50);

const NAMES: Record<string, string> = { "0": "Kitchen", "1": "Living room", hall: "Hall" };

// The neighbours are rooms by their index, and snap candidates; "hall" is the next room to draw.
const mountInteraction = (
  { neighbours = [] as Polygon[], frame = () => FRAME as PlanFrame | undefined, ...state }: Partial<EditorSnapshot> & {
    neighbours?: Polygon[];
    frame?: () => PlanFrame | undefined;
  } = {},
) => {
  const map = new fakeMapLibre.Map({ bearing: 300 }) as unknown as MapLibreMap;
  const callbacks = {
    onDrop: vi.fn<BoxInteractionCallbacks["onDrop"]>(),
    onPreview: vi.fn<BoxInteractionCallbacks["onPreview"]>(),
    onRefused: vi.fn(),
    onPickRoom: vi.fn(),
    onResize: vi.fn<BoxInteractionCallbacks["onResize"]>(),
    onResizing: vi.fn<BoxInteractionCallbacks["onResizing"]>(() => []),
    onCursor: vi.fn(),
    onStateChanged: vi.fn(),
  };
  mounted = new BoxInteraction(map, {
    ...callbacks,
    snapshot: () => ({
      aligning: false,
      floorPicked: true,
      saving: false,
      selected: undefined,
      addBand: false,
      next: "hall",
      siteBearing: 30,
      siteFrame: frame(),
      units: METRIC_UNITS,
      floorAreaIds: neighbours.map((_, index) => String(index)),
      footprints: new Map(neighbours.map((neighbour, index) => [String(index), neighbour])),
      mapGuide: undefined,
      outlineByCorners: false,
      nameOf: (areaId: string) => NAMES[areaId] ?? areaId,
      ...state,
    }),
    onRing: vi.fn(() => true),
  });
  mounted.addLayers(layerColours(readMapPaint(document.body, false)));
  return callbacks;
};

// The room a drop drew.
const drawn = ({ onDrop }: { onDrop: ReturnType<typeof mountInteraction>["onDrop"] }, frame = FRAME) =>
  onDrop.mock.calls[0][0].shapes.get("hall")![0].map((corner) => frame.toLattice(frame.fromLattice(corner)));
const pointEvent = (x: number, y: number, button = 0, altKey = false) => {
  const [lng, lat] = unprojectPixel([x, y], 300);
  return {
    point: { x, y },
    lngLat: { lng, lat },
    originalEvent: { button, altKey },
    preventDefault: vi.fn(),
  };
};

const cornerAt = (x: number, y: number, frame = FRAME) => frame.toLattice(unprojectPixel([x, y], 300));
// Where the dot of a box's start sits before the press.
const startDot = () =>
  (sources["spatial-preview"].data as FeatureCollection<Point>).features
    .filter(({ properties }) => properties!.role === "start")
    .map(({ geometry }) => FRAME.toLattice(geometry.coordinates));
const hint = () => document.querySelector<HTMLElement>("[data-pointer-hint]")?.textContent;
const highlighted = () =>
  (sources["spatial-snap"].data as { features: { geometry: { type: string; coordinates: Position } }[] }).features.map(
    ({ geometry }) => geometry,
  );
const highlightedTypes = () => highlighted().map(({ type }) => type);
// A hover snaps on the next animation frame.
const hoverAt = async (x: number, y: number, altKey = false) => {
  handlers.mousemove(pointEvent(x, y, 0, altKey));
  await nextFrame();
};
// A point snapped onto a neighbour's corner lights the two walls that meet there, and the corner.
const CORNER_SNAP = ["LineString", "LineString", "Point"];
const boxCorners = (box: Polygon, frame = FRAME) => box.coordinates[0].map((corner) => frame.toLattice(corner));
const pointer = (coarse: boolean) =>
  vi.spyOn(window, "matchMedia").mockImplementation(
    (media: string) =>
      ({
        matches: coarse && media === "(pointer: coarse)",
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );

test("a box corner snaps to a neighbour corner and lights both its walls", async () => {
  const callbacks = mountInteraction({ neighbours: [NEIGHBOUR] });
  handlers.mousedown(pointEvent(150, 100));
  handlers.mousemove(pointEvent(140, 90));
  handlers.mousemove(pointEvent(54, 3));
  await nextFrame();
  expect(highlightedTypes()).toEqual(CORNER_SNAP);
  handlers.mouseup(pointEvent(54, 3));
  expect(drawn(callbacks)).toContainEqual(cornerAt(50, 0));
  expect(highlighted()).toEqual([]);
});

test("a wall lights only 24 px either side of the snapped point, up to its end", async () => {
  mountInteraction({ neighbours: [NEIGHBOUR] });
  await hoverAt(53, 30.2);
  const ends = (highlighted()[0].coordinates as unknown as Position[]).map((end) => FRAME.toLatticeUnits(end));
  const expected = [FRAME.toLatticeUnits(unprojectPixel([50, 6], 300)), FRAME.toLatticeUnits(unprojectPixel([50, 50], 300))];
  const sorted = (points: number[][]) => [...points].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  sorted(ends).forEach((end, index) => {
    expect(end[0]).toBeCloseTo(sorted(expected)[index][0], 0);
    expect(end[1]).toBeCloseTo(sorted(expected)[index][1], 0);
  });
});

test("the selected room's own walls never light up while drawing next to it", async () => {
  mountInteraction({ selected: "0", neighbours: [NEIGHBOUR] });
  await hoverAt(52, 1);
  expect(highlighted()).toEqual([]);
});

test("a hover shows where a box would start and lights what it snaps to", async () => {
  mountInteraction({ neighbours: [NEIGHBOUR] });
  await hoverAt(120, 120);
  expect(highlighted()).toEqual([]);
  expect(startDot()).toHaveLength(1);
  expect(mounted!.cursor).toBe("crosshair");
  handlers.mouseout();
  expect(startDot()).toEqual([]);
  await hoverAt(54, 3);
  expect(highlightedTypes()).toEqual(CORNER_SNAP);
  expect(startDot()).toEqual([cornerAt(50, 0)]);
});

test.each<[string, Parameters<typeof mountInteraction>[0], [number, number], string | undefined]>([
  ["off the rooms", {}, [120, 120], "Drag to draw Hall"],
  ["inside another room", { neighbours: [NEIGHBOUR] }, [25, 25], "Click to select Kitchen"],
  ["inside the selected room", { neighbours: [NEIGHBOUR], selected: "0" }, [25, 25], "Drag to move Kitchen"],
  ["on its wall", { neighbours: [NEIGHBOUR], selected: "0" }, [48, 25], "Drag to stretch"],
  ["on its corner", { neighbours: [NEIGHBOUR], selected: "0" }, [48, 2], "Drag to resize"],
  ["just outside it", { neighbours: [NEIGHBOUR], selected: "0", addBand: true }, [56, 25], "Drag to add to Kitchen"],
  ["with every room placed", { next: undefined }, [120, 120], undefined],
])("the hint beside the pointer %s", async (_name, state, [x, y], text) => {
  mountInteraction(state);
  await hoverAt(x, y);
  expect(hint()).toBe(text);
});

test("the hint goes on the press, with a button held, over a control, for a finger and off the map", async () => {
  mountInteraction({ neighbours: [NEIGHBOUR], selected: "0" });
  const shown = async () => {
    await hoverAt(25, 25);
    expect(hint()).toBeDefined();
  };
  await shown();
  handlers.mouseout();
  expect(hint()).toBeUndefined();
  await shown();
  handlers.mousedown(pointEvent(25, 25));
  expect(hint()).toBeUndefined();
  handlers.mouseup(pointEvent(25, 25));
  const move = async (originalEvent: object) => {
    handlers.mousemove({ ...pointEvent(25, 25), originalEvent });
    await nextFrame();
    expect(hint()).toBeUndefined();
  };
  await shown();
  await move({ buttons: 1 });
  await shown();
  await move({ target: document.createElement("button") });
  pointer(true);
  await move({});
  vi.restoreAllMocks();
});

test.each<[string, boolean, () => void]>([
  ["a press while a save runs", true, () => handlers.mousedown(pointEvent(25, 25))],
  ["a press on a length chip", false, () => mounted!.pressSide(1, { x: 50, y: 25 }, false)],
])("the hint goes with %s that falls in the frame of a hover", async (_name, saving, press) => {
  mountInteraction({ neighbours: [NEIGHBOUR], selected: "0", saving });
  await hoverAt(25, 25);
  expect(hint()).toBeDefined();
  handlers.mousemove(pointEvent(26, 25));
  press();
  await nextFrame();
  expect(hint()).toBeUndefined();
});

test("no start dot and no hint while a mouse button is held, as in a pan or after Escape in a drag", async () => {
  mountInteraction();
  const moveHeld = async (buttons: number) => {
    handlers.mousemove({ ...pointEvent(120, 120), originalEvent: { buttons } });
    await nextFrame();
    expect(startDot()).toEqual([]);
    expect(hint()).toBeUndefined();
  };
  await hoverAt(120, 120);
  expect(startDot()).toHaveLength(1);
  await moveHeld(4);
  handlers.mousedown(pointEvent(100, 0));
  handlers.mousemove(pointEvent(140, 40));
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await moveHeld(1);
});

test("a push shows a chip on the room that gives way, and the chips go with the drag", async () => {
  mountInteraction({ selected: "1", neighbours: [NEIGHBOUR, pixelBox(60, 0, 100, 50)] });
  handlers.mousedown(pointEvent(80, 25));
  handlers.mousemove(pointEvent(60, 25));
  await nextFrame();
  expect(liveMarkers().map(({ element }) => element.textContent)).toContain("Kitchen −5.00 m²");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(liveMarkers()).toEqual([]);
});

test("with every room placed, a press off the rooms is left to the map", () => {
  const { onDrop } = mountInteraction({ next: undefined });
  const press = pointEvent(100, 100);
  handlers.mousedown(press);
  handlers.mousemove(pointEvent(200, 200));
  handlers.mouseup(pointEvent(200, 200));
  expect(press.preventDefault).not.toHaveBeenCalled();
  expect(onDrop).not.toHaveBeenCalled();
});

test("while the outline is next, a press off the rooms is left to the map, as the outline is never a box", () => {
  const { onDrop } = mountInteraction({ next: BUILDING });
  const press = pointEvent(100, 100);
  handlers.mousedown(press);
  handlers.mousemove(pointEvent(140, 130));
  handlers.mouseup(pointEvent(140, 130));
  expect(press.preventDefault).not.toHaveBeenCalled();
  expect(onDrop).not.toHaveBeenCalled();
});

test("Alt places on the lattice without a highlight", async () => {
  const callbacks = mountInteraction({ neighbours: [NEIGHBOUR] });
  await hoverAt(54, 3, true);
  expect(highlighted()).toEqual([]);
  handlers.mousedown(pointEvent(54, 3, 0, true));
  handlers.mousemove(pointEvent(150.3, 100.3, 0, true));
  await nextFrame();
  expect(highlighted()).toEqual([]);
  handlers.mouseup(pointEvent(150.3, 100.3, 0, true));
  expect(drawn(callbacks)).toContainEqual(cornerAt(54, 3));
  expect(drawn(callbacks)).toContainEqual(cornerAt(150.3, 100.3));
});

test("Alt keydown and keyup are prevented while drawing", () => {
  mountInteraction();
  for (const type of ["keydown", "keyup"]) {
    const alt = new KeyboardEvent(type, { key: "Alt", cancelable: true });
    window.dispatchEvent(alt);
    expect(alt.defaultPrevented).toBe(true);
  }
});

test("Alt is prevented through the release of a drag made with it", () => {
  mountInteraction({ selected: "1", neighbours: [NEIGHBOUR, pixelBox(60, 0, 100, 50)] });
  const alt = (type: string) => {
    const event = new KeyboardEvent(type, { key: "Alt", cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  handlers.mousedown(pointEvent(80, 25, 0, true));
  handlers.mousemove(pointEvent(70, 25, 0, true));
  alt("keydown");
  handlers.mouseup(pointEvent(70, 25, 0, true));
  expect(alt("keyup")).toBe(true);
});

test("a moved room snaps its corner to a neighbour's corner, and lights both its walls", async () => {
  const room = pixelBox(60, 0, 100, 50);
  const { onDrop } = mountInteraction({ selected: "1", neighbours: [NEIGHBOUR, room] });
  handlers.mousedown(pointEvent(80, 25));
  handlers.mousemove(pointEvent(75, 25));
  await nextFrame();
  expect(highlightedTypes()).toEqual(CORNER_SNAP);
  handlers.mouseup(pointEvent(75, 25));
  expect(onDrop.mock.calls[0][0].shapes.get("1")![0]).toContainEqual(cornerAt(50, 0));
  expect(highlighted()).toEqual([]);
});

test("a press that moves a few pixels is a click: a wall off the grid stays", () => {
  const { onDrop, onPickRoom, onPreview } = mountInteraction({ selected: "0", neighbours: [pixelBox(0, 0, 50.3, 50)] });
  handlers.mousedown(pointEvent(48, 25));
  handlers.mousemove(pointEvent(51, 25));
  handlers.mouseup(pointEvent(51, 25));
  handlers.click(pointEvent(51, 25));
  expect(onDrop).not.toHaveBeenCalled();
  expect(onPreview).not.toHaveBeenCalled();
  expect(onPickRoom).toHaveBeenCalledTimes(1);
});

test("an animation frame previews only when the snapped gesture changed, and the release drops the last outcome", async () => {
  const { onDrop, onPreview } = mountInteraction();
  handlers.mousedown(pointEvent(100, 0));
  handlers.mousemove(pointEvent(140, 40));
  await nextFrame();
  handlers.mousemove(pointEvent(140.2, 40.2));
  await nextFrame();
  expect(onPreview).toHaveBeenCalledTimes(1);
  handlers.mouseup(pointEvent(140.2, 40.2));
  expect(onDrop).toHaveBeenCalledTimes(1);
  expect(onDrop.mock.calls[0][0]).toBe(onPreview.mock.calls[0][0]);
});

test("a release outside the map ends the drag once, at the last position", () => {
  const { onDrop } = mountInteraction();
  handlers.mousedown(pointEvent(100, 0));
  handlers.mousemove(pointEvent(140, 40));
  window.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));
  window.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));
  expect(onDrop).toHaveBeenCalledTimes(1);
  expect(onDrop.mock.calls[0][0].shapes.get("hall")![0]).toContainEqual(cornerAt(140, 40));
});

test.each<[string, () => void]>([
  ["Escape", () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))],
  ["a window blur", () => window.dispatchEvent(new Event("blur"))],
])("%s during a drag drops nothing, shows the stored shapes, and the release is no click", async (_name, cancel) => {
  const { onDrop, onPreview, onPickRoom } = mountInteraction();
  handlers.mousedown(pointEvent(100, 0));
  handlers.mousemove(pointEvent(140, 40));
  await nextFrame();
  cancel();
  expect(onPreview).toHaveBeenLastCalledWith(undefined, FRAME);
  handlers.mouseup(pointEvent(140, 40));
  handlers.click(pointEvent(140, 40));
  expect(onDrop).not.toHaveBeenCalled();
  expect(onPickRoom).not.toHaveBeenCalled();
  expect(sources["spatial-draft"].data).toEqual(EMPTY);
});

test("a middle button drag pans the map and draws nothing", () => {
  const panBy = vi.spyOn(fakeMapLibre.Map.prototype, "panBy");
  const { onDrop } = mountInteraction();
  const press = pointEvent(100, 0, 1);
  handlers.mousedown({ ...press, originalEvent: { ...press.originalEvent, clientX: 100, clientY: 50, preventDefault: vi.fn() } });
  window.dispatchEvent(new MouseEvent("mousemove", { clientX: 90, clientY: 70, buttons: 4 }));
  window.dispatchEvent(new MouseEvent("mouseup", { button: 1 }));
  window.dispatchEvent(new MouseEvent("mousemove", { clientX: 0, clientY: 0, buttons: 4 }));
  expect(panBy.mock.calls).toEqual([[[10, -20], { duration: 0 }]]);
  expect(onDrop).not.toHaveBeenCalled();
});

test("the radius is 12 px on a coarse pointer and 8 px on a fine one", async () => {
  const query = pointer(false);
  mountInteraction({ neighbours: [NEIGHBOUR] });
  // 10 px from the neighbour's corner and from the lines through its corners.
  await hoverAt(60, 10);
  expect(highlighted()).toEqual([]);
  query.mockRestore();
  pointer(true);
  await hoverAt(60, 10);
  expect(highlightedTypes()).toEqual(CORNER_SNAP);
  vi.restoreAllMocks();
});

test("a box drawn from far along the line through a neighbour's corner starts on that line", async () => {
  const callbacks = mountInteraction({ neighbours: [NEIGHBOUR] });
  handlers.mousedown(pointEvent(150, 2));
  handlers.mousemove(pointEvent(220, 100));
  handlers.mouseup(pointEvent(220, 100));
  expect(drawn(callbacks)).toContainEqual(cornerAt(150, 0));
});

test("a site update during a drag keeps the gesture's frame and candidates", async () => {
  let frame = FRAME;
  const turned = PlanFrame.fromSite(siteFrameData(SITE, 75));
  const callbacks = mountInteraction({ neighbours: [NEIGHBOUR], frame: () => frame });
  handlers.mousedown(pointEvent(150, 100));
  handlers.mousemove(pointEvent(140, 90));
  frame = turned;
  handlers.mousemove(pointEvent(54, 3));
  await nextFrame();
  expect(highlightedTypes()).toEqual(CORNER_SNAP);
  handlers.mouseup(pointEvent(54, 3));
  expect(callbacks.onDrop).toHaveBeenCalledWith(expect.objectContaining({ areaId: "hall" }), FRAME);
  expect(drawn(callbacks)).toContainEqual(cornerAt(50, 0));
});

test("Escape, Space and a mode change clear the highlight", async () => {
  mountInteraction({ neighbours: [NEIGHBOUR] });
  const hover = async () => {
    await hoverAt(52, 1);
    expect(highlightedTypes()).toEqual(CORNER_SNAP);
  };
  await hover();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(highlighted()).toEqual([]);
  await hover();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
  expect(highlighted()).toEqual([]);
  await hoverAt(52, 1);
  expect(highlighted()).toEqual([]);
  window.dispatchEvent(new KeyboardEvent("keyup", { key: " " }));
  await hover();
  mounted!.modeChanged();
  expect(highlighted()).toEqual([]);
});

test.each([
  ["a drag on the grid narrower than half a step", false, 0.3],
  ["an Alt drag 3 lattice units wide", true, 0.75],
])("%s shows only the start dot, and the release says why it saves nothing", async (_name, altKey, widthPx) => {
  const { onDrop, onRefused } = mountInteraction();
  handlers.mousedown(pointEvent(100, 0, 0, altKey));
  handlers.mousemove(pointEvent(100 + widthPx, 30, 0, altKey));
  await nextFrame();
  const draft = sources["spatial-draft"].data as Feature;
  expect(draft.geometry.type).toBe("Point");
  expect(FRAME.toLattice((draft.geometry as Point).coordinates)).toEqual([400, 0]);
  expect(layers.find((layer) => layer.id === "spatial-draft-point")).toMatchObject({ type: "circle", source: "spatial-draft" });
  expect(liveMarkers()).toEqual([]);
  handlers.mouseup(pointEvent(100 + widthPx, 30, 0, altKey));
  expect(onDrop).not.toHaveBeenCalled();
  expect(onRefused).toHaveBeenCalledWith("too_small");
  expect(sources["spatial-draft"].data).toEqual(EMPTY);
});

test.each<[string, Parameters<typeof mountInteraction>[0]]>([
  ["while Space is held", {}],
  ["before the site frame arrives", { frame: () => undefined }],
])("a press or a click %s edits nothing", (name, state) => {
  const { onDrop, onPickRoom } = mountInteraction(state);
  if (name === "while Space is held") window.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
  handlers.mousedown(pointEvent(100, 0));
  handlers.mousemove(pointEvent(140, 30));
  handlers.mouseup(pointEvent(140, 30));
  if (name === "while Space is held") handlers.click(pointEvent(140, 30));
  window.dispatchEvent(new KeyboardEvent("keyup", { key: " " }));
  expect(onDrop).not.toHaveBeenCalled();
  expect(onPickRoom).not.toHaveBeenCalled();
});

test("a press on a handle of the selected outline resizes it, and says when it starts and ends", () => {
  const { onDrop, onResize, onResizing } = mountInteraction({ selected: BUILDING, footprints: new Map([[BUILDING, NEIGHBOUR]]) });
  const press = pointEvent(48, 25);
  handlers.mousedown(press);
  expect(press.preventDefault).toHaveBeenCalled();
  handlers.mousemove(pointEvent(50, 25));
  expect(onResizing).not.toHaveBeenCalled();
  handlers.mousemove(pointEvent(60, 25));
  expect(onResizing).toHaveBeenLastCalledWith({ target: { kind: "edge", index: 1 }, draft: expect.objectContaining({ type: "Polygon" }) });
  expect(boxCorners(onResizing.mock.lastCall![0]!.draft)).toContainEqual(cornerAt(62, 0));
  handlers.mouseup(pointEvent(70, 25));
  expect(onDrop).not.toHaveBeenCalled();
  expect(onResizing).toHaveBeenLastCalledWith(undefined);
  const corners = boxCorners(onResize.mock.calls[0][1]);
  expect(corners).toContainEqual(cornerAt(72, 0));
  expect(corners).toContainEqual(cornerAt(0, 50));
});

test("a box being drawn shows one length chip per axis and its area", async () => {
  mountInteraction();
  handlers.mousedown(pointEvent(100, 0));
  handlers.mousemove(pointEvent(260, 100));
  await nextFrame();
  const shown = liveMarkers().map((marker) => marker.element.style.visibility !== "hidden");
  // Four side chips and the area: two side chips hide, whichever sides they sit on.
  expect(shown).toHaveLength(5);
  expect(shown.filter((visible) => !visible)).toHaveLength(2);
  expect(shown[4]).toBe(true);
});

test.each<[string, () => void]>([
  // The button was released in another window, so no release arrives.
  ["a move without the middle button", () => window.dispatchEvent(new MouseEvent("mousemove", { buttons: 0 }))],
  ["destroy", () => mounted!.destroy()],
])("%s ends a middle button pan", (_name, end) => {
  const panBy = vi.spyOn(fakeMapLibre.Map.prototype, "panBy");
  panBy.mockClear();
  mountInteraction();
  const press = pointEvent(100, 0, 1);
  handlers.mousedown({ ...press, originalEvent: { ...press.originalEvent, clientX: 100, clientY: 50, preventDefault: vi.fn() } });
  end();
  window.dispatchEvent(new MouseEvent("mousemove", { clientX: 90, clientY: 70, buttons: 4 }));
  expect(panBy).not.toHaveBeenCalled();
});

test("a window blur lets go of Space, so the next drag draws", () => {
  const { onDrop } = mountInteraction();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
  window.dispatchEvent(new Event("blur"));
  handlers.mousedown(pointEvent(100, 0));
  handlers.mousemove(pointEvent(140, 40));
  handlers.mouseup(pointEvent(140, 40));
  expect(onDrop).toHaveBeenCalledTimes(1);
});
