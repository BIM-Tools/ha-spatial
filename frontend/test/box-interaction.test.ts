// @vitest-environment happy-dom
// Checks what map pointer, drag and keyboard events light, draft and report: drags, outline handles and keys.

import type { Feature, FeatureCollection, Point, Polygon, Position } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import { afterEach, expect, test, vi } from "vitest";
import { dragPan, EMPTY, fakeMapLibre, handlers, jumpTo, layers, liveMarkers, nextFrame, resetFakes, SITE, sources, unprojectPixel } from "./panel-harness";
import { FRAME, finger, middlePress, pixelBox, touch } from "./room-editor-fixture";
import { siteFrameData } from "./site-frame-fixture";
import { METRIC_UNITS } from "./units-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import { BUILDING, NEW_ROOM } from "../src/areas";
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
  { neighbours = [] as Polygon[], frame = () => FRAME as PlanFrame | undefined, isSaving = () => false, nextUp, ...state }: Partial<EditorSnapshot> & {
    neighbours?: Polygon[];
    isSaving?: () => boolean;
    nextUp?: () => string;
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
      saving: isSaving(),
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
      ...(nextUp && { next: nextUp() }),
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
// What the browser says made the latest pointer event, as before the mouse events a tap leaves behind.
const pointerOf = (pointerType: string) => window.dispatchEvent(new PointerEvent("pointermove", { pointerType }));
// A finger on the header, outside the map.
const resting = finger(220, -200, document.createElement("header"));
const slide = (x: number, y: number, others?: ReturnType<typeof finger>[]) => handlers.touchmove(touch(x, y, others));
const lift = (x: number, y: number, others?: ReturnType<typeof finger>[]) => {
  const end = touch(x, y, others, true);
  handlers.touchend(end);
  return end.originalEvent.preventDefault;
};
// A finger down and, held still long enough, what it holds.
const holdAt = (x: number, y: number) => {
  handlers.touchstart(touch(x, y));
  vi.advanceTimersByTime(300);
};
const holdLabel = () => document.querySelector<HTMLElement>("[data-hold-label]")?.textContent;
const holdRing = () => document.querySelector("[data-hold-ring]");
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
  ["with every room placed", { next: NEW_ROOM }, [120, 120], "Drag to draw a new room"],
])("the hint beside the pointer %s", async (_name, state, [x, y], text) => {
  mountInteraction(state);
  await hoverAt(x, y);
  expect(hint()).toBe(text);
});

test("while a drawn box waits to become a room, a hover inside a room says nothing", async () => {
  const { onDrop } = mountInteraction({ neighbours: [NEIGHBOUR], next: NEW_ROOM });
  handlers.mousedown(pointEvent(100, 100));
  handlers.mousemove(pointEvent(200, 200));
  handlers.mouseup(pointEvent(200, 200));
  mounted!.keepShape({ outcome: onDrop.mock.calls[0][0], frame: FRAME });
  await hoverAt(25, 25);
  expect(hint()).toBeUndefined();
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
  await shown();
  // A finger's touch takes the hint off the map, and the mouse events a tap leaves behind bring none back.
  handlers.mouseout();
  pointerOf("touch");
  await move({});
  pointerOf("mouse");
  await shown();
});

test("the hint goes with a press while a save runs that falls in the frame of a hover", async () => {
  mountInteraction({ neighbours: [NEIGHBOUR], selected: "0", saving: true });
  await hoverAt(25, 25);
  expect(hint()).toBeDefined();
  handlers.mousemove(pointEvent(26, 25));
  handlers.mousedown(pointEvent(25, 25));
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
  handlers.mousedown(middlePress(press, 100, 50));
  window.dispatchEvent(new MouseEvent("mousemove", { clientX: 90, clientY: 70, buttons: 4 }));
  window.dispatchEvent(new MouseEvent("mouseup", { button: 1 }));
  window.dispatchEvent(new MouseEvent("mousemove", { clientX: 0, clientY: 0, buttons: 4 }));
  expect(panBy.mock.calls).toEqual([[[10, -20], { duration: 0 }]]);
  expect(onDrop).not.toHaveBeenCalled();
});

test("a mouse on a coarse device keeps mouse zones and the mouse snap radius", async () => {
  pointer(true);
  mountInteraction({ selected: "0", neighbours: [NEIGHBOUR], addBand: true });
  // 15 px right of the wall: past the mouse's add band, inside a finger's grip.
  await hoverAt(65, 25);
  expect(mounted!.cursor).toBe("crosshair");
  // 10 px from the neighbour's corner and from the lines through its corners.
  await hoverAt(60, 10);
  expect(highlighted()).toEqual([]);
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
  handlers.mousedown(middlePress(press, 100, 50));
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

test("with every room placed, a finger held over empty floor draws a new room", () => {
  vi.useFakeTimers();
  const { onDrop } = mountInteraction({ next: NEW_ROOM });
  holdAt(100, 0);
  expect(holdLabel()).toBe("New room");
  slide(140, 40);
  lift(140, 40);
  expect(onDrop.mock.calls[0][0].areaId).toBe(NEW_ROOM);
});

test("a finger held 300 ms draws: a ring fills, the next room's name stands over it, and the map stays", () => {
  vi.useFakeTimers();
  const { onDrop, onPickRoom } = mountInteraction();
  handlers.touchstart(touch(100, 0));
  expect(holdRing()).not.toBeNull();
  expect(startDot()).toHaveLength(1);
  vi.advanceTimersByTime(299);
  expect([holdLabel(), dragPan.isEnabled()]).toEqual([undefined, true]);
  vi.advanceTimersByTime(1);
  expect([holdLabel(), dragPan.isEnabled()]).toEqual(["Hall", false]);
  slide(140, 40);
  expect([holdLabel(), holdRing()]).toEqual([undefined, null]);
  // The finger's last event leaves no mouse events or click behind.
  expect(lift(140, 40)).toHaveBeenCalled();
  handlers.click(pointEvent(140, 40));
  expect(drawn({ onDrop })).toContainEqual(cornerAt(140, 40));
  expect(onPickRoom).not.toHaveBeenCalled();
  expect(dragPan.isEnabled()).toBe(true);
});

test("a finger held still and lifted draws nothing and picks nothing", () => {
  vi.useFakeTimers();
  const { onDrop, onPickRoom } = mountInteraction();
  holdAt(100, 0);
  expect(lift(100, 0)).toHaveBeenCalled();
  handlers.click(pointEvent(100, 0));
  expect(onDrop).not.toHaveBeenCalled();
  expect(onPickRoom).not.toHaveBeenCalled();
  expect([holdLabel(), dragPan.isEnabled()]).toEqual([undefined, true]);
});

test.each<[string, number, number]>([
  ["more than 8 px pans the map", 109, 0],
  ["8 px still holds", 108, 1],
])("a finger that moves %s before 300 ms", (_name, x, drops) => {
  vi.useFakeTimers();
  const { onDrop } = mountInteraction();
  handlers.touchstart(touch(100, 0));
  slide(x, 0);
  vi.advanceTimersByTime(300);
  expect([dragPan.isEnabled(), holdRing() === null]).toEqual(drops ? [false, false] : [true, true]);
  slide(160, 50);
  lift(160, 50);
  expect(onDrop).toHaveBeenCalledTimes(drops);
});

// A busy page runs the hold's timer before a move that waits its turn, so the move's own time decides.
test.each<[string, number, number]>([
  ["within 300 ms draws nothing, however late it arrives", 100, 0],
  ["after 300 ms draws", 400, 1],
])("a move made %s", (_name, movedAt, drops) => {
  vi.useFakeTimers();
  const { onDrop } = mountInteraction();
  const at = (timeStamp: number, event: ReturnType<typeof touch>) => (Object.assign(event.originalEvent, { timeStamp }), event);
  handlers.touchstart(at(0, touch(100, 0)));
  vi.advanceTimersByTime(300);
  handlers.touchmove(at(movedAt, touch(140, 40)));
  lift(140, 40);
  expect(onDrop).toHaveBeenCalledTimes(drops);
  expect([dragPan.isEnabled(), holdRing()]).toEqual([true, null]);
});

test("a tap draws nothing, leaves the map its finger and keeps its click", () => {
  vi.useFakeTimers();
  const { onDrop, onPickRoom } = mountInteraction();
  handlers.touchstart(touch(100, 0));
  vi.advanceTimersByTime(50);
  expect(lift(100, 0)).not.toHaveBeenCalled();
  vi.advanceTimersByTime(300);
  expect([dragPan.isEnabled(), holdRing(), startDot()]).toEqual([true, null, []]);
  expect(onDrop).not.toHaveBeenCalled();
  handlers.click(pointEvent(100, 0));
  expect(onPickRoom).toHaveBeenCalledTimes(1);
});

test("a second finger during the hold draws nothing and leaves the map its fingers", () => {
  vi.useFakeTimers();
  const { onDrop } = mountInteraction();
  handlers.touchstart(touch(100, 0));
  handlers.touchstart(touch(120, 0, [finger(100, 0)]));
  vi.advanceTimersByTime(300);
  lift(120, 0, [finger(100, 0)]);
  expect(lift(100, 0)).not.toHaveBeenCalled();
  expect([dragPan.isEnabled(), holdRing(), startDot()]).toEqual([true, null, []]);
  expect(onDrop).not.toHaveBeenCalled();
});

test.each<[string, () => void]>([
  ["a second finger", () => handlers.touchstart(touch(120, 0, [finger(100, 0)]))],
  ["a cancelled touch", () => handlers.touchcancel(touch(140, 40))],
  ["a window blur", () => window.dispatchEvent(new Event("blur"))],
  ["Escape", () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))],
  ["a floor change", () => mounted!.modeChanged()],
])("%s during a finger's drag shows the stored shapes and saves nothing", (name, cancel) => {
  vi.useFakeTimers();
  const { onDrop, onPreview } = mountInteraction({ selected: "0", neighbours: [NEIGHBOUR] });
  holdAt(100, 0);
  slide(140, 40);
  vi.advanceTimersByTime(20);
  cancel();
  expect(onPreview).toHaveBeenLastCalledWith(undefined, FRAME);
  // The finger is still down: the map takes it only once it has lifted.
  expect(dragPan.isEnabled()).toBe(name === "a cancelled touch");
  slide(150, 50);
  lift(150, 50);
  expect(onDrop).not.toHaveBeenCalled();
  expect(dragPan.isEnabled()).toBe(true);
});

test("a finger on a handle of the selected room drags at once", () => {
  const { onDrop } = mountInteraction({ selected: "0", addBand: true, neighbours: [NEIGHBOUR] });
  // 15 px outside its right wall: a finger's grip, a mouse's empty floor.
  const press = touch(65, 25);
  handlers.touchstart(press);
  expect(press.preventDefault).toHaveBeenCalled();
  expect(dragPan.isEnabled()).toBe(false);
  slide(85, 25);
  lift(85, 25);
  expect(onDrop).toHaveBeenCalledTimes(1);
  expect(dragPan.isEnabled()).toBe(true);
});

// A finger that comes down on a closed length field.
const onField = (x: number, y: number, lifted = false) => {
  const event = touch(x, y, [], lifted);
  const field = Object.assign(document.createElement("button"), { className: "side-field" });
  event.originalEvent.changedTouches[0].target = field;
  return event;
};

test("a finger on a length field over a handle drags nothing", () => {
  vi.useFakeTimers();
  const { onDrop } = mountInteraction({ selected: "0", addBand: true, neighbours: [NEIGHBOUR] });
  const press = onField(65, 25);
  handlers.touchstart(press);
  vi.advanceTimersByTime(300);
  expect([press.originalEvent.preventDefault.mock.calls.length, press.preventDefault.mock.calls.length, dragPan.isEnabled()]).toEqual([0, 0, true]);
  slide(85, 25);
  expect(lift(85, 25)).not.toHaveBeenCalled();
  expect(onDrop).not.toHaveBeenCalled();
});

// A click that goes through opens the field.
test.each<[string, number, number, number]>([
  ["draws from there once it moves, and its release opens nothing", 140, 1, 1],
  ["lifted where it was still opens the field", 100, 0, 0],
])("a finger held on a length field %s", (_name, x, prevented, drops) => {
  vi.useFakeTimers();
  const { onDrop } = mountInteraction({ neighbours: [NEIGHBOUR] });
  handlers.touchstart(onField(100, 0));
  vi.advanceTimersByTime(300);
  if (x !== 100) slide(x, 40);
  const end = onField(x, x === 100 ? 0 : 40, true);
  handlers.touchend(end);
  expect(end.originalEvent.preventDefault).toHaveBeenCalledTimes(prevented);
  expect(onDrop).toHaveBeenCalledTimes(drops);
});

test("a finger grabs a corner of the outline 20 px away, at once", () => {
  const { onResize } = mountInteraction({ selected: BUILDING, footprints: new Map([[BUILDING, NEIGHBOUR]]) });
  const press = touch(70, 0);
  handlers.touchstart(press);
  expect(press.preventDefault).toHaveBeenCalled();
  slide(90, -20);
  lift(90, -20);
  expect(onResize).toHaveBeenCalledTimes(1);
});

test("a finger inside a room that is not selected holds nothing, so it pans and a tap selects", () => {
  vi.useFakeTimers();
  mountInteraction({ neighbours: [NEIGHBOUR] });
  holdAt(25, 25);
  expect([dragPan.isEnabled(), holdRing()]).toEqual([true, null]);
});

test("a hold during a save waits, then drags from where it was held", () => {
  vi.useFakeTimers();
  let saving = true;
  const { onDrop } = mountInteraction({ isSaving: () => saving });
  holdAt(100, 0);
  expect([holdLabel(), dragPan.isEnabled()]).toEqual([undefined, false]);
  slide(140, 40);
  saving = false;
  mounted!.resume();
  lift(140, 40);
  expect(drawn({ onDrop })).toContainEqual(cornerAt(100, 0));
});

test.each<[string, number]>([
  ["while the hold runs", 100],
  ["after the hold", 300],
])("a save that ends %s leaves the finger its ring and dot, and the drag its label", (_name, after) => {
  vi.useFakeTimers();
  let saving = true;
  let next = "1";
  const { onDrop } = mountInteraction({ isSaving: () => saving, nextUp: () => next });
  handlers.touchstart(touch(100, 0));
  vi.advanceTimersByTime(after);
  // What the save does as it ends: the next room has moved on, and the hint of the old plan goes.
  [saving, next] = [false, "hall"];
  mounted!.planChanged();
  mounted!.resume();
  expect([holdRing() === null, startDot()]).toEqual([false, [cornerAt(100, 0)]]);
  vi.advanceTimersByTime(300);
  expect([holdLabel(), holdRing() === null, startDot()]).toEqual(["Hall", false, [cornerAt(100, 0)]]);
  slide(140, 40);
  lift(140, 40);
  expect(drawn({ onDrop })).toContainEqual(cornerAt(100, 0));
});

test("a box starts at the dot, also when the finger crept during the hold", () => {
  vi.useFakeTimers();
  const { onDrop } = mountInteraction();
  handlers.touchstart(touch(100, 0));
  slide(107, 0);
  vi.advanceTimersByTime(300);
  expect(startDot()).toEqual([cornerAt(100, 0)]);
  slide(140, 40);
  lift(140, 40);
  expect(drawn({ onDrop })).toContainEqual(cornerAt(100, 0));
});

test("a room removed while a finger is held on it starts nothing and gives the map its pan", () => {
  vi.useFakeTimers();
  const footprints = new Map([["0", NEIGHBOUR]]);
  const { onDrop, onPreview } = mountInteraction({ selected: "0", floorAreaIds: ["0"], footprints });
  handlers.touchstart(touch(25, 25));
  footprints.delete("0");
  vi.advanceTimersByTime(300);
  slide(60, 60);
  lift(60, 60);
  expect([mounted!.holding, holdRing(), dragPan.isEnabled()]).toEqual([false, null, true]);
  expect(onPreview).not.toHaveBeenCalled();
  expect(onDrop).not.toHaveBeenCalled();
});

test("lifting a finger that edited leaves the camera alone", () => {
  vi.useFakeTimers();
  mountInteraction();
  holdAt(100, 0);
  jumpTo.mockClear();
  lift(100, 0);
  expect(jumpTo).not.toHaveBeenCalled();
});

test("lifting the drawing finger drops it, also with another finger resting off the map", () => {
  vi.useFakeTimers();
  const { onDrop } = mountInteraction();
  holdAt(100, 0);
  slide(140, 40);
  lift(140, 40, [resting]);
  expect(onDrop).toHaveBeenCalledTimes(1);
  expect(dragPan.isEnabled()).toBe(true);
});

test("a finger on the header stops no hold, moves no drag and keeps no pan off", () => {
  vi.useFakeTimers();
  const { onDrop } = mountInteraction();
  handlers.touchstart(touch(100, 0, [resting]));
  vi.advanceTimersByTime(300);
  expect([holdLabel(), dragPan.isEnabled()]).toEqual(["Hall", false]);
  slide(140, 40, [resting]);
  lift(140, 40, [resting]);
  expect(drawn({ onDrop })).toContainEqual(cornerAt(100, 0));
  expect(drawn({ onDrop })).toContainEqual(cornerAt(140, 40));
  holdAt(100, 0);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  lift(100, 0, [resting]);
  expect(dragPan.isEnabled()).toBe(true);
});

test("a second finger anywhere on the map makes it a pinch", () => {
  vi.useFakeTimers();
  mountInteraction();
  handlers.touchstart(touch(100, 0));
  const label = document.body.appendChild(document.createElement("div"));
  handlers.touchstart(touch(120, 0, [finger(100, 0, label)]));
  vi.advanceTimersByTime(300);
  expect([dragPan.isEnabled(), holdRing()]).toEqual([true, null]);
  label.remove();
});

test("a pen is a mouse on the map", () => {
  const { onDrop } = mountInteraction();
  pointerOf("pen");
  handlers.mousedown(pointEvent(100, 0));
  handlers.mousemove(pointEvent(140, 40));
  handlers.mouseup(pointEvent(140, 40));
  expect(onDrop).toHaveBeenCalledTimes(1);
});

test("a mouse moved while a finger drags does not take the drag over", () => {
  vi.useFakeTimers();
  const { onDrop } = mountInteraction({ selected: "0", neighbours: [NEIGHBOUR] });
  holdAt(50, 25);
  slide(70, 25);
  pointerOf("mouse");
  handlers.mousedown(pointEvent(200, 200));
  handlers.mousemove(pointEvent(300, 25));
  handlers.mouseup(pointEvent(300, 25));
  window.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));
  expect(onDrop).not.toHaveBeenCalled();
  expect(mounted!.holding).toBe(true);
  mounted!.release({ x: 72, y: 25 }, false);
  expect(boxCorners(FRAME.polygonOf(onDrop.mock.calls[0][0].shapes.get("0")!))).toContainEqual(cornerAt(72, 0));
});

test("an add box starts on its room's wall, and the dot shows that before the press; Alt leaves a gap", async () => {
  const { onDrop, onRefused } = mountInteraction({ selected: "0", neighbours: [NEIGHBOUR], addBand: true });
  // 11 px right of the wall: in the add band, past the snap radius.
  await hoverAt(61, 25);
  expect(startDot()).toEqual([cornerAt(50, 25)]);
  await hoverAt(61, 25, true);
  expect(startDot()).toEqual([cornerAt(61, 25)]);
  handlers.mousedown(pointEvent(61, 25));
  handlers.mousemove(pointEvent(90, 40));
  handlers.mouseup(pointEvent(90, 40));
  expect(onDrop).toHaveBeenCalledTimes(1);
  handlers.mousedown(pointEvent(61, 25, 0, true));
  handlers.mousemove(pointEvent(90, 40, 0, true));
  handlers.mouseup(pointEvent(90, 40, 0, true));
  expect(onRefused).toHaveBeenCalledWith("apart");
});

test("a finger snaps from 12 px, further than a mouse", () => {
  vi.useFakeTimers();
  mountInteraction({ neighbours: [NEIGHBOUR] });
  // 11 px from the neighbour's top right corner, and from the line through its top side.
  holdAt(61, 0);
  expect(startDot()).toEqual([cornerAt(50, 0)]);
});
