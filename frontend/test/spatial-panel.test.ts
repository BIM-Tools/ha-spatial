// @vitest-environment happy-dom
// Checks the panel against a fake MapLibre and a scripted Home Assistant connection.
import { afterEach, expect, test, vi } from "vitest";
import {
  EMPTY,
  buttonNamed,
  buttonsIn,
  chooseFromMenu,
  headerButton,
  floorButtonNames,
  handlers,
  images,
  featureStates,
  layers,
  mapCreated,
  guideText,
  toastMessages,
  toasts,
  onUpdateOf,
  mountPanel,
  queryRenderedFeatures,
  resetFakes,
  rooms,
  setBearing,
  setStyle,
  styleState,
  settle,
  zoomIn,
  zoomOut,
  easeTo,
  fakeMapLibre,
  areaEntry,
  floorEntry,
  jumpTo,
  liveMarkers,
  mapFieldOfViewNow,
  touchZoomRotate,
  SITE,
  sources,
  projectLngLat,
  unprojectPixel,
} from "./panel-harness";
import { US_UNIT_M, siteFrameData } from "./site-frame-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import { CARD_FIELD_OF_VIEW_DEG } from "../src/floor-stack";
import { PlanFrame } from "../src/site-frame";
import "../src/spatial-panel";

afterEach(resetFakes);

const HOUSE = {
  type: "Polygon",
  coordinates: [[[5, 52], [5.0002, 52], [5.0002, 52.0001], [5, 52.0001], [5, 52]]],
};
const ALIGNED_SITE_WITH_NOTHING_TO_DRAW = { outline: HOUSE };

test("the panel refreshes the map tiles token every 20 minutes", async () => {
  vi.useFakeTimers();
  const { tokenCalls } = mountPanel();
  await vi.advanceTimersByTimeAsync(0);
  expect(tokenCalls()).toBe(1);
  await vi.advanceTimersByTimeAsync(20 * 60 * 1000);
  expect(tokenCalls()).toBe(2);
});

test("the panel refreshes the map tiles token when the connection is ready again", async () => {
  const { listeners, tokenCalls } = mountPanel();
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  expect(tokenCalls()).toBe(1);
  listeners.ready();
  expect(tokenCalls()).toBe(2);
});

test("the panel says so when the map cannot load", async () => {
  const { panel } = mountPanel({
    reply: async () => {
      throw new Error("connection lost");
    },
  });
  await vi.waitFor(() => expect(panel.shadowRoot?.textContent).toContain("Map could not load"));
});

test("the panel loads the MapLibre worker from next to its own bundle", async () => {
  mountPanel();
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  expect(fakeMapLibre.setWorkerUrl).toHaveBeenCalledWith(expect.stringMatching(/^file:\/\/.*\/src\/maplibre-gl-worker\.js$/));
});

test("leaving the panel during startup leaves nothing behind", async () => {
  vi.useFakeTimers();
  const pending: (() => void)[] = [];
  const { panel, connection, listeners, unsubscribe, unsubscribeEvents } = mountPanel({
    reply: () => new Promise((resolve) => pending.push(() => resolve(undefined))),
  });
  await vi.advanceTimersByTimeAsync(0);
  panel.remove();
  while (pending.length) {
    pending.shift()!();
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(mapCreated).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  expect(listeners).toEqual({});
  expect(connection.subscribeMessage.mock.calls.length).toBe(unsubscribe.mock.calls.length);
  expect(connection.subscribeEvents.mock.calls.length).toBe(unsubscribeEvents.mock.calls.length);
});

test("the panel has a header, the editing tools and the area strip; the card has none of them", async () => {
  const { panel } = mountPanel();
  await vi.waitFor(() => expect(panel.shadowRoot?.querySelector("spatial-panel-header")).not.toBeNull());
  await settle(panel);
  expect(panel.shadowRoot!.querySelector("spatial-panel-header")!.shadowRoot!.querySelector("[role=heading]")?.textContent).toBe("Floor plan");
  for (const name of ["Undo", "Redo", "Remove shape"]) expect(buttonNamed(panel, name)).toBeDefined();
  expect(panel.shadowRoot!.querySelector("spatial-area-strip")).not.toBeNull();
  const card = mountPanel({ card: true }).panel;
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalledTimes(2));
  await settle(card);
  expect(card.shadowRoot?.querySelector("spatial-panel-header")).toBeNull();
  expect(card.shadowRoot?.querySelector("spatial-area-strip")).toBeNull();
  for (const name of ["Align", "Undo", "Redo", "Remove shape"]) expect(buttonNamed(card, name)).toBeUndefined();
});

const room = (floor_id: string | null, level: number | null) => ({
  type: "Feature",
  geometry: { type: "Polygon", coordinates: [[[5, 52], [5.0001, 52], [5.0001, 52.0001], [5, 52]]] },
  properties: { floor_id, level },
});

test("the card has one button per floor in the rooms, named by Home Assistant", async () => {
  const { panel } = mountPanel({
    geojson: rooms(room("loft", 1), room("ground", 0), room("annex", 0), room(null, null)),
    hassFloors: { ground: { name: "Ground floor" }, loft: { name: "Loft" } },
    card: true,
  });
  await vi.waitFor(() =>
    expect(floorButtonNames(panel)).toEqual(["All", "Ground floor", "annex", "Loft", "No floor"]),
  );
});

test("an update with a new site bearing turns the map", async () => {
  let bearing = 0;
  const { connection } = mountPanel({ site: () => ({ bearing_deg: bearing, outline: HOUSE }) });
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  bearing = 90;
  const [[onUpdate]] = connection.subscribeMessage.mock.calls as unknown as [[() => Promise<void>]];
  await onUpdate();
  expect(setBearing).toHaveBeenCalledWith(315);
});

test("the panel follows changes through spatial/subscribe, open to non-admin users", async () => {
  const { connection } = mountPanel();
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  expect(connection.subscribeMessage).toHaveBeenCalledWith(expect.any(Function), {
    type: "spatial/subscribe",
  });
});

const square = (floor_id: string, west: number, south: number) => ({
  type: "Feature",
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [west, south],
        [west + 1, south],
        [west + 1, south + 1],
        [west, south + 1],
        [west, south],
      ],
    ],
  },
  properties: { floor_id, level: 0 },
});

const cameraMoves = () => [...jumpTo.mock.calls, ...easeTo.mock.calls].map(([options]) => options);
const framings = () => cameraMoves().filter((options) => options.center && options.pitch === 0);

const TWO_FLOORS = rooms(square("ground", 5, 52), square("first", 6, 53));

const mountStatic = (floor: string, geojson: () => object = () => TWO_FLOORS) => mountPanel({ geojson, card: true, floor });

test("a coloured card gives each room its value as feature state and clears it when the light goes out", async () => {
  const { panel } = mountStatic("ground");
  const coloured = panel as typeof panel & { colourBy?: string; hass: object };
  coloured.colourBy = "brightness";
  await vi.waitFor(() => expect(handlers["style.load"]).toBeDefined());
  handlers["style.load"]();
  const home = (state: string) => ({
    ...coloured.hass,
    states: { "light.a": { state, attributes: { brightness: 255 } } },
    entities: { "light.a": { area_id: "living" } },
    devices: {},
  });
  coloured.hass = home("on");
  await vi.waitFor(() => expect(featureStates).toEqual({ living: { value: 100 } }));
  coloured.hass = home("off");
  await vi.waitFor(() => expect(featureStates).toEqual({}));
});

const buttons = (panel: HTMLElement) => buttonsIn(panel.shadowRoot!).length;

const floorLabels = () =>
  liveMarkers()
    .filter((marker) => marker.element.className === "floor-label")
    .map((marker) => [...marker.element.children].map((line) => line.textContent).join(", "));

test("a fixed floor all shows a static stack from the front corner, each floor named by Home Assistant", async () => {
  const { panel } = mountPanel({
    geojson: () => TWO_FLOORS,
    card: true,
    floor: "all",
    hassFloors: { ground: { name: "Ground floor" }, first: { name: "First floor" } },
  });
  await vi.waitFor(() => expect(jumpTo).toHaveBeenCalled());
  expect(mapCreated.mock.calls[0][0]).toMatchObject({ interactive: false });
  expect(buttons(panel)).toBe(0);
  expect(jumpTo.mock.calls[0][0]).toMatchObject({ bearing: 225, pitch: 55 });
  expect(floorLabels()).toEqual(["Ground floor, 1 room", "First floor, 1 room"]);
});

test("the card neither turns nor tilts and looks from afar; the panel's All view may orbit in MapLibre's perspective", async () => {
  mountPanel({ card: true });
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  expect(mapCreated.mock.calls[0][0]).toMatchObject({ dragRotate: false, touchPitch: false });
  expect(touchZoomRotate.isRotationEnabled()).toBe(false);
  expect(mapFieldOfViewNow).toBe(CARD_FIELD_OF_VIEW_DEG);
  resetFakes();
  mountPanel();
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  expect(mapCreated.mock.calls[0][0]).toMatchObject({ dragRotate: true, touchPitch: true });
  expect(touchZoomRotate.isRotationEnabled()).toBe(false);
  expect(mapFieldOfViewNow).toBe(36.87);
});

test("leaving All lays the plan flat with the wall horizontal and drops the floor labels; the compass in All returns to the front corner", async () => {
  const { panel } = mountPanel({ geojson: TWO_FLOORS, floors: [floorEntry("ground", "Ground floor")], site: ALIGNED_SITE_WITH_NOTHING_TO_DRAW });
  await vi.waitFor(() => expect(jumpTo).toHaveBeenCalledWith(expect.objectContaining({ bearing: 225, pitch: 55 })));
  expect(floorLabels()).toEqual(["Ground floor, 1 room", "first, 1 room"]);
  await settle(panel);
  buttonNamed(panel, "Ground floor")!.click();
  await settle(panel);
  expect(easeTo).toHaveBeenLastCalledWith({ pitch: 0, bearing: 270 });
  expect(floorLabels()).toEqual([]);
  buttonNamed(panel, "All")!.click();
  await settle(panel);
  buttonNamed(panel, "Face the house")!.click();
  expect(easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ bearing: 225, pitch: 55 }));
});

test("a fixed floor id shows a static flat plan framed on that floor", async () => {
  const { panel } = mountStatic("first");
  await vi.waitFor(() => expect(framings()).not.toEqual([]));
  expect(mapCreated.mock.calls[0][0]).toMatchObject({ interactive: false, pitch: 0 });
  expect(buttons(panel)).toBe(0);
  expect(framings()[0].center).toMatchObject({ lng: expect.closeTo(6.5, 1), lat: expect.closeTo(53.5, 1) });
});

test("a static map frames the rooms again on every update", async () => {
  let geojson: object = TWO_FLOORS;
  const { connection } = mountStatic("ground", () => geojson);
  await vi.waitFor(() => expect(framings()).not.toEqual([]));
  geojson = rooms(square("ground", 4, 51));
  const [[onUpdate]] = connection.subscribeMessage.mock.calls as unknown as [[() => Promise<void>]];
  await onUpdate();
  expect(framings().at(-1)?.center).toMatchObject({ lng: expect.closeTo(4.5, 1), lat: expect.closeTo(51.5, 1) });
});

test("an unknown fixed floor says there are no rooms", async () => {
  const { panel } = mountStatic("attic");
  await vi.waitFor(() => expect(panel.shadowRoot?.textContent).toContain("No rooms yet"));
  expect(framings()).toEqual([]);
});

test("a new floor option rebuilds the map, as interactivity is fixed at creation", async () => {
  const { panel } = mountStatic("all");
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalledTimes(1));
  panel.floor = undefined;
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalledTimes(2));
  expect(mapCreated.mock.calls[1][0]).not.toHaveProperty("interactive", false);
});

const UNALIGNED = { site: { bearing_deg: null } };
const ALIGN_LINE = "Click the front wall of your home The view turns so that wall lies flat.";
const SHED = {
  type: "Polygon",
  coordinates: [[[5, 52], [5.000001, 52], [5.000001, 52.000001], [5, 52.000001], [5, 52]]],
};
const EAST_WALL = { lng: 5.00019, lat: 52.00005 };

const click = (lngLat = EAST_WALL) =>
  handlers.click({ point: { x: 1, y: 2 }, lngLat, originalEvent: {} });

const startAligning = async (panel: HTMLElement) => {
  await vi.waitFor(() => expect(handlers.click).toBeDefined());
  await settle(panel);
  buttonNamed(panel, "No floor")!.click();
  await settle(panel);
  const tool = buttonNamed(panel, "Align");
  if (tool?.getAttribute("aria-pressed") === "false") tool.click();
  else if (!tool) await chooseFromMenu(panel, "Change alignment");
  await settle(panel);
};

const menuEntries = async (panel: HTMLElement) => {
  headerButton(panel, "More options")!.click();
  await settle(panel);
  const header = panel.shadowRoot!.querySelector("spatial-panel-header")!.shadowRoot!;
  const entries = [...header.querySelectorAll("[role=menuitem]")].map((entry) => entry.textContent?.trim());
  headerButton(panel, "More options")!.click();
  await settle(panel);
  return entries;
};

const toolbarButtonNames = (panel: HTMLElement) =>
  buttonsIn(panel.shadowRoot!.querySelector("spatial-editor-toolbar")!.shadowRoot!).map(
    (button) => button.getAttribute("aria-label") ?? button.textContent?.trim(),
  );

const updates = (connection: { sendMessagePromise: { mock: { calls: [{ type: string }][] } } }) =>
  connection.sendMessagePromise.mock.calls
    .map(([message]) => message)
    .filter((message) => message.type === "spatial/site/update");

test("Align on an empty plan sends the bearing and the wall's left end as origin, and ends the mode", async () => {
  const { panel, connection } = mountPanel(UNALIGNED);
  const tile = { type: "MultiPolygon", coordinates: [SHED.coordinates, HOUSE.coordinates] };
  queryRenderedFeatures.mockReturnValue([{ geometry: tile, properties: {} }]);
  await vi.waitFor(() => expect(handlers.click).toBeDefined());
  click();
  expect(updates(connection)).toEqual([]);
  await startAligning(panel);
  await vi.waitFor(() => expect(guideText(panel)).toMatch(ALIGN_LINE));
  click();
  expect(queryRenderedFeatures).toHaveBeenLastCalledWith([[-7, -6], [9, 10]], { layers: ["building-3d"] });
  const [saved] = updates(connection);
  expect(Object.keys(saved)).toEqual(["type", "bearing_deg", "origin"]);
  click();
  expect(updates(connection)).toHaveLength(1);
  await vi.waitFor(() => expect(guideText(panel)).not.toBe(ALIGN_LINE));
});

test("a pick then Align offers the outline of the building Align was clicked on, without reading the map again", async () => {
  let bearing: number | null = null;
  const { panel, connection } = mountPanel({ site: () => ({ bearing_deg: bearing }) });
  queryRenderedFeatures.mockImplementation(((_where: unknown, options: { layers: string[] }) =>
    options.layers.includes("building-3d") ? [{ geometry: HOUSE }] : []) as never);
  await vi.waitFor(() => expect(handlers["style.load"]).toBeDefined());
  handlers["style.load"]();
  await settle(panel);
  buttonNamed(panel, "No floor")!.click();
  await settle(panel);
  click();
  await settle(panel);
  expect(guideText(panel)).toBe(`${ALIGN_LINE} Pick another building`);
  click();
  queryRenderedFeatures.mockReturnValue([]);
  bearing = (updates(connection)[0] as unknown as { bearing_deg: number }).bearing_deg;
  await onUpdateOf(connection)();
  await vi.waitFor(() => expect(guideText(panel)).toMatch(/^Use the map's outline\?/));
});

test("Align is a tool until the first Align; then it leaves the toolbar and the header menu's Change alignment starts it", async () => {
  const { panel } = mountPanel(UNALIGNED);
  queryRenderedFeatures.mockReturnValue([{ geometry: HOUSE }]);
  await startAligning(panel);
  expect(alignPressed(panel)).toBe("true");
  expect(await menuEntries(panel)).toEqual(["Clear floor", "Start over"]);
  click();
  await settle(panel);
  expect(toolbarButtonNames(panel)).toEqual(["Undo", "Redo", "Remove shape"]);
  await chooseFromMenu(panel, "Change alignment");
  expect(guideText(panel)).toBe(ALIGN_LINE);
  expect(buttonNamed(panel, "Show map")!.disabled).toBe(true);
  expect(alignPressed(panel)).toBe("true");
  buttonNamed(panel, "Align")!.click();
  await settle(panel);
  expect(toolbarButtonNames(panel)).toEqual(["Undo", "Redo", "Remove shape"]);
});

test("the header menu is disabled in All, closes on Escape giving focus back, and on a press outside", async () => {
  const { panel } = mountPanel({ site: ALIGNED_SITE_WITH_NOTHING_TO_DRAW });
  await vi.waitFor(() => expect(headerButton(panel, "More options")).toBeDefined());
  await settle(panel);
  const more = headerButton(panel, "More options")!;
  const menu = () => panel.shadowRoot!.querySelector("spatial-panel-header")!.shadowRoot!.querySelector("[role=menu]");
  more.click();
  await settle(panel);
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(buttonNamed(panel, "Change alignment")!.disabled).toBe(true);
  const focus = vi.spyOn(more, "focus");
  const editorKeys = vi.fn();
  window.addEventListener("keydown", editorKeys);
  menu()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
  window.removeEventListener("keydown", editorKeys);
  await settle(panel);
  expect(menu()).toBeNull();
  expect(editorKeys).not.toHaveBeenCalled();
  expect(focus).toHaveBeenCalled();
  more.click();
  await settle(panel);
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
  await settle(panel);
  expect(menu()).toBeNull();
});

const ROOM_FEED = rooms({ type: "Feature", id: "kitchen", geometry: SHED, properties: { floor_id: null, level: null } });

test.each([
  ["a footprint", ROOM_FEED, null],
  ["an outline", EMPTY, SHED],
])("Align with %s sends only the bearing", async (_name, feed, outline) => {
  const { panel, connection } = mountPanel({ geojson: feed, site: { outline } });
  queryRenderedFeatures.mockReturnValue([{ geometry: HOUSE }]);
  await startAligning(panel);
  click();
  const [saved] = updates(connection);
  expect(Object.keys(saved)).toEqual(["type", "bearing_deg"]);
});

test("in Align a click turns the camera so the wall lies low in the view, and the update does not turn it again", async () => {
  Object.defineProperty(document.body, "clientHeight", { value: 600, configurable: true });
  const { panel, connection } = mountPanel();
  queryRenderedFeatures.mockReturnValue([{ geometry: HOUSE }]);
  await startAligning(panel);
  click();
  await vi.waitFor(() => expect(easeTo).toHaveBeenCalled());
  expect(easeTo).toHaveBeenCalledWith({ bearing: 270, center: EAST_WALL, offset: [0, 180] });
  const [[onUpdate]] = connection.subscribeMessage.mock.calls as unknown as [[() => Promise<void>]];
  setBearing.mockClear();
  await onUpdate();
  expect(setBearing).not.toHaveBeenCalled();
});

const wallSource = () => sources["spatial-wall"].data as { geometry?: { coordinates: number[][] } };
const hover = (lngLat = EAST_WALL) => handlers.mousemove({ point: { x: 1, y: 2 }, lngLat, originalEvent: {} });

test("in Align hovering a building draws the wall a click would pick, and leaving it clears the wall", async () => {
  const { panel } = mountPanel();
  queryRenderedFeatures.mockReturnValue([{ geometry: HOUSE }]);
  await startAligning(panel);
  handlers["style.load"]();
  expect(layers.find((layer) => layer.id === "spatial-wall")).toMatchObject({ type: "line", source: "spatial-wall" });
  hover();
  expect(wallSource().geometry?.coordinates).toEqual([[5.0002, 52], [5.0002, 52.0001]]);
  queryRenderedFeatures.mockReturnValue([]);
  hover();
  expect(sources["spatial-wall"].data).toEqual(EMPTY);
});

test("the wall is cleared when Align ends, and hovering outside Align does nothing", async () => {
  const { panel } = mountPanel();
  queryRenderedFeatures.mockReturnValue([{ geometry: HOUSE }]);
  await vi.waitFor(() => expect(handlers["style.load"]).toBeDefined());
  handlers["style.load"]();
  hover();
  expect(sources["spatial-wall"].data).toEqual(EMPTY);
  await startAligning(panel);
  hover();
  expect(wallSource().geometry).toBeDefined();
  buttonNamed(panel, "Align")!.click();
  await vi.waitFor(() => expect(sources["spatial-wall"].data).toEqual(EMPTY));
});

const WEST_END = { lng: 5, lat: 52 };
const EAST_END = { lng: 5.00015, lat: 52 };

test("two clicks where the map has no building align along them, with a pin and a line to the pointer", async () => {
  const { panel, connection } = mountPanel(UNALIGNED);
  await showNoFloor(panel);
  await vi.waitFor(() => expect(handlers["style.load"]).toBeDefined());
  handlers["style.load"]();
  await vi.waitFor(() => expect(buttonNamed(panel, "Not on the map")).toBeDefined());
  buttonNamed(panel, "Not on the map")!.click();
  await settle(panel);
  click(WEST_END);
  expect(sources["spatial-place"].data).toMatchObject({ geometry: { coordinates: [5, 52] } });
  hover(EAST_END);
  expect(wallSource().geometry?.coordinates).toEqual([[5, 52], [5.00015, 52]]);
  click({ lng: 5.000001, lat: 52 });
  expect(updates(connection)).toEqual([]);
  queryRenderedFeatures.mockReturnValue([{ geometry: HOUSE }]);
  click(EAST_END);
  await settle(panel);
  expect(updates(connection)).toEqual([{ type: "spatial/site/update", bearing_deg: expect.closeTo(90, 1), origin: [5, 52] }]);
  expect(sources["spatial-place"].data).toEqual(EMPTY);
  expect(sources["spatial-wall"].data).toEqual(EMPTY);
  click(WEST_END);
  expect(sources["spatial-place"].data).toEqual(EMPTY);
  expect(toasts).toEqual([]);
});

test("in Align a click just outside a building takes its wall and places no point", async () => {
  const { panel, connection } = mountPanel(UNALIGNED);
  queryRenderedFeatures.mockReturnValue([{ geometry: HOUSE }]);
  await startAligning(panel);
  handlers["style.load"]();
  const outside = { lng: 5.000205, lat: 52.00005 };
  hover(outside);
  expect(wallSource().geometry?.coordinates.map(([lng]) => lng)).toEqual([5.0002, 5.0002]);
  click(outside);
  expect(updates(connection)).toHaveLength(1);
  expect(sources["spatial-place"].data).toEqual(EMPTY);
});

const pickHouse = async () => {
  const mounted = mountPanel(UNALIGNED);
  queryRenderedFeatures.mockReturnValue([{ geometry: HOUSE }]);
  await showNoFloor(mounted.panel);
  await vi.waitFor(() => expect(handlers["style.load"]).toBeDefined());
  handlers["style.load"]();
  click();
  await settle(mounted.panel);
  expect(sources["spatial-pick"].data).toEqual(HOUSE);
  queryRenderedFeatures.mockReturnValue([]);
  return mounted;
};

test("Not on the map forgets the building picked before", async () => {
  const { panel } = await pickHouse();
  buttonNamed(panel, "Pick another building")!.click();
  await settle(panel);
  buttonNamed(panel, "Not on the map")!.click();
  await settle(panel);
  expect(guideText(panel)).toMatch(/^Click two points along your front wall/);
  expect(sources["spatial-pick"].data).toEqual(EMPTY);
});

test("two points on a plan not yet aligned drop the picked building", async () => {
  const { panel, connection } = await pickHouse();
  click(WEST_END);
  click(EAST_END);
  await settle(panel);
  expect(updates(connection)).toHaveLength(1);
  expect(sources["spatial-pick"].data).toEqual(EMPTY);
});

test("a found address drops the first point of Change alignment", async () => {
  const { panel } = mountPanel({ site: ALIGNED_SITE_WITH_NOTHING_TO_DRAW });
  await startAligning(panel);
  handlers["style.load"]();
  click(WEST_END);
  expect(sources["spatial-place"].data).not.toEqual(EMPTY);
  buttonNamed(panel, "Find an address")!.click();
  await settle(panel);
  const place = { label: "Domtoren", lat: 52.0907, lon: 5.1214, bbox: null };
  panel.shadowRoot!.querySelector("spatial-address-search")!.dispatchEvent(new CustomEvent("place-pick", { detail: { place } }));
  expect(sources["spatial-place"].data).toEqual(EMPTY);
});

test("a panel connected again has no first point left", async () => {
  const { panel } = mountPanel(UNALIGNED);
  await startAligning(panel);
  click(WEST_END);
  panel.remove();
  delete handlers["style.load"];
  document.body.append(panel);
  await vi.waitFor(() => expect(handlers["style.load"]).toBeDefined());
  handlers["style.load"]();
  await settle(panel);
  expect(sources["spatial-place"].data).toEqual(EMPTY);
});

test.each([
  ["Start again", "Start again"],
  ["switching Align off and on", "Align"],
])("%s drops the first point", async (_way, button) => {
  const { panel, connection } = mountPanel(UNALIGNED);
  await startAligning(panel);
  handlers["style.load"]();
  click(WEST_END);
  await settle(panel);
  hover(EAST_END);
  expect(sources["spatial-place"].data).not.toEqual(EMPTY);
  buttonNamed(panel, button)!.click();
  await settle(panel);
  expect(sources["spatial-place"].data).toEqual(EMPTY);
  expect(sources["spatial-wall"].data).toEqual(EMPTY);
  if (button === "Align") buttonNamed(panel, button)!.click();
  await settle(panel);
  click(EAST_END);
  expect(updates(connection)).toEqual([]);
});

test.each([false, true])("the stored outline is drawn on start and after updates (card %s)", async (card) => {
  let outline: object | null = HOUSE;
  const { connection } = mountPanel({ site: () => ({ outline }), card });
  await vi.waitFor(() => expect(handlers["style.load"]).toBeDefined());
  handlers["style.load"]();
  expect(layers.find((layer) => layer.id === "spatial-outline")).toMatchObject({
    type: "line",
    source: "outline",
  });
  expect(sources.outline.data).toEqual(HOUSE);
  outline = null;
  const [[onUpdate]] = connection.subscribeMessage.mock.calls as unknown as [[() => Promise<void>]];
  await onUpdate();
  expect(sources.outline.data).toEqual(EMPTY);
});

test("in Align a save Spatial refuses turns the map back and shows its reason, without Retry", async () => {
  const refusal = { code: "outside_outline", message: "Beyond the building outline: kitchen" };
  const { panel } = mountPanel({
    reply: async (message) => {
      if (message.type === "spatial/site/update") throw refusal;
    },
  });
  queryRenderedFeatures.mockReturnValue([{ geometry: HOUSE }]);
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  await startAligning(panel);
  click();
  await vi.waitFor(() => expect(toastMessages()).toEqual(["Rooms must stay inside the outline"]));
  expect(toasts[0].action).toBeUndefined();
  expect(easeTo).toHaveBeenLastCalledWith({ bearing: 270 });
});

test("in Align a failed save turns the map back and offers Retry, which saves the same bearing again", async () => {
  let fail = true;
  const { panel, connection } = mountPanel({
    reply: async (message) => {
      if (message.type === "spatial/site/update" && fail) throw new Error("connection lost");
    },
  });
  queryRenderedFeatures.mockReturnValue([{ geometry: HOUSE }]);
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  await startAligning(panel);
  click();
  await vi.waitFor(() => expect(toastMessages()).toEqual(["Could not save"]));
  const [failure] = toasts;
  expect(failure).toMatchObject({ action: { text: "Retry" }, duration: -1, dismissable: true });
  expect(easeTo).toHaveBeenLastCalledWith({ bearing: 270 });
  fail = false;
  failure.action!.action();
  await vi.waitFor(() => expect(updates(connection)).toHaveLength(2));
  expect(updates(connection)[1]).toEqual(updates(connection)[0]);
});

test("a toast replaced by another restarts the timer and keeps the chrome lifted until the second one ends", async () => {
  const { panel } = mountPanel(UNALIGNED);
  queryRenderedFeatures.mockReturnValue([]);
  await showNoFloor(panel);
  await vi.waitFor(() => expect(handlers.click).toBeDefined());
  vi.useFakeTimers();
  try {
    click();
    vi.advanceTimersByTime(2000);
    click();
    vi.advanceTimersByTime(2000);
    expect(panel.hasAttribute("toasting")).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(panel.hasAttribute("toasting")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

const retryToast = async () => {
  queryRenderedFeatures.mockReturnValue([{ geometry: HOUSE }]);
  const { panel } = mountPanel({
    reply: async (message) => {
      if (message.type === "spatial/site/update") throw { code: "unknown_command", message: "Unknown command." };
    },
  });
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  await startAligning(panel);
  await vi.waitFor(() => expect(guideText(panel)).toMatch(/^Click the front wall/));
  click();
  await vi.waitFor(() => expect(toasts[0]).toMatchObject({ duration: -1 }));
  return panel;
};

test("choosing a finished floor from All ends flat and without padding, so a later All is framed as the first", async () => {
  const { panel } = mountPanel({ geojson: TWO_FLOORS, floors: [floorEntry("ground", "Ground floor")], areas: [areaEntry("hall", "Hall", "ground")], site: ALIGNED_SITE_WITH_NOTHING_TO_DRAW });
  await vi.waitFor(() => expect(buttonNamed(panel, "All")).toBeDefined());
  await settle(panel);
  buttonNamed(panel, "All")!.click();
  await settle(panel);
  const first = cameraMoves().at(-1)!;
  expect(first).toMatchObject({ pitch: 55 });
  jumpTo.mockClear();
  easeTo.mockClear();
  buttonNamed(panel, "Ground floor")!.click();
  await settle(panel);
  expect(framings().length).toBeGreaterThan(0);
  expect(cameraMoves().at(-1)).toMatchObject({ pitch: 0 });
  expect(jumpTo.mock.calls.find(([options]) => options.bearing !== undefined)![0]).toMatchObject({ pitch: 0 });
  buttonNamed(panel, "All")!.click();
  await settle(panel);
  expect(cameraMoves().every((options) => !options.padding)).toBe(true);
  expect(cameraMoves().at(-1)).toMatchObject({ zoom: first.zoom, center: first.center, pitch: 55 });
});

test("a card frames its rooms with 16 px all round", async () => {
  mountStatic("ground");
  await vi.waitFor(() => expect(framings()).not.toEqual([]));
  const { zoom, center } = framings()[0];
  const pixels = [[5, 52], [6, 53]].map(([lng, lat]) => projectLngLat({ lng, lat }));
  const scale = 2 ** (zoom - 19);
  const [boxW, boxH] = [Math.abs(pixels[1].x - pixels[0].x) * scale, Math.abs(pixels[1].y - pixels[0].y) * scale];
  expect(Math.max(boxW / (390 - 32), boxH / (800 - 32))).toBeCloseTo(1, 1);
  expect(center).toMatchObject({ lng: expect.closeTo(5.5, 1), lat: expect.closeTo(52.5, 1) });
});

test("a toast that waits keeps the chrome lifted until its action runs", async () => {
  const panel = await retryToast();
  expect(panel.hasAttribute("toasting")).toBe(true);
  toasts[0].action!.action();
  expect(panel.hasAttribute("toasting")).toBe(false);
});

test("a toast that waits keeps the chrome lifted until the guide changes step", async () => {
  const panel = await retryToast();
  expect(panel.hasAttribute("toasting")).toBe(true);
  await chooseFromMenu(panel, "Change alignment");
  await settle(panel);
  expect(panel.hasAttribute("toasting")).toBe(false);
});

test("entering the align step frames the picked building above the strip's own place, not where a toast lifted it", async () => {
  queryRenderedFeatures.mockReturnValue([{ geometry: HOUSE }]);
  const { panel } = mountPanel(UNALIGNED);
  await showNoFloor(panel);
  await vi.waitFor(() => expect(handlers.click).toBeDefined());
  await vi.waitFor(() => expect(guideText(panel)).toMatch(/^Click your home/));
  const root = panel.shadowRoot!;
  const rect = (top: number, height: number) => ({ top, bottom: top + height, height }) as DOMRect;
  root.querySelector(".stage")!.getBoundingClientRect = () => rect(0, 800);
  const bottom = root.querySelector<HTMLElement>(".bottom")!;
  bottom.getBoundingClientRect = () => rect(648, 72);
  Object.defineProperty(bottom, "offsetTop", { value: 712 });
  jumpTo.mockClear();
  easeTo.mockClear();
  click();
  await settle(panel);
  expect(framings()).toHaveLength(1);
  const { center, zoom } = framings()[0];
  const mid = projectLngLat({ lng: 5.0001, lat: 52.00005 });
  const looksAt = projectLngLat(center);
  const scale = 2 ** (zoom - 19);
  expect(looksAt.x).toBeCloseTo(mid.x, 3);
  expect(looksAt.y).toBeCloseTo(mid.y + 48 / scale, 3);
  expect(cameraMoves().every((options) => !options.padding)).toBe(true);
});

test("a panel opened on a floor with an outline frames the house in the free area at once, as a reload mid-way does", async () => {
  const { panel } = mountPanel({ site: ALIGNED_SITE_WITH_NOTHING_TO_DRAW, floors: [floorEntry("ground", "Ground floor")], areas: [areaEntry("hall", "Hall", "ground")] });
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  await settle(panel);
  const { zoom, center } = framings()[0];
  const padding = { top: 16, bottom: 16, left: 48, right: 48 };
  const pixels = HOUSE.coordinates[0].map(([lng, lat]) => projectLngLat({ lng, lat }));
  const xs = pixels.map((p) => p.x);
  const ys = pixels.map((p) => p.y);
  const scale = 2 ** (zoom - 19);
  const [boxW, boxH] = [(Math.max(...xs) - Math.min(...xs)) * scale, (Math.max(...ys) - Math.min(...ys)) * scale];
  const [freeW, freeH] = [390 - padding.left - padding.right, 800 - padding.top - padding.bottom];
  expect(Math.max(boxW / freeW, boxH / freeH)).toBeCloseTo(1, 6);
  const middle = projectLngLat(center);
  expect(middle.x).toBeCloseTo((Math.min(...xs) + Math.max(...xs)) / 2, 6);
  expect(middle.y).toBeCloseTo((Math.min(...ys) + Math.max(...ys)) / 2, 6);
});

test("the header's Help opens a sheet of symbols and keys that Escape closes, giving focus back to Help", async () => {
  const { panel } = mountPanel();
  await vi.waitFor(() => expect(panel.shadowRoot?.querySelector("spatial-panel-header")).not.toBeNull());
  await settle(panel);
  const header = panel.shadowRoot!.querySelector("spatial-panel-header")!.shadowRoot!;
  const dialog = header.querySelector("dialog")!;
  const help = headerButton(panel, "Help")!;
  const focus = vi.spyOn(help, "focus");
  expect(dialog.open).toBe(false);
  help.click();
  expect(dialog.open).toBe(true);
  expect(dialog.textContent).toContain("No shape yet");
  expect(dialog.textContent).toContain("Remove the selected shape");
  expect(dialog.querySelector("a")).toMatchObject({ href: "https://github.com/BIM-Tools/ha-spatial", target: "_blank" });
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true, cancelable: true });
  const editorKeys = vi.fn();
  window.addEventListener("keydown", editorKeys);
  dialog.dispatchEvent(escape);
  window.removeEventListener("keydown", editorKeys);
  expect(dialog.open).toBe(false);
  expect(editorKeys).not.toHaveBeenCalled();
  expect(focus).toHaveBeenCalled();
  help.click();
  headerButton(panel, "Close")!.click();
  expect(dialog.open).toBe(false);
  expect(focus).toHaveBeenCalledTimes(2);
});

test("Align turns the map before the save is answered", async () => {
  let answerSave = () => {};
  const { panel } = mountPanel({
    reply: async (message) =>
      message.type === "spatial/site/update" ? new Promise<null>((resolve) => (answerSave = () => resolve(null))) : undefined,
  });
  queryRenderedFeatures.mockReturnValue([{ geometry: HOUSE }]);
  await startAligning(panel);
  click();
  expect(easeTo).toHaveBeenCalledWith(expect.objectContaining({ bearing: 270, center: EAST_WALL }));
  answerSave();
});

test("a removed panel does not start again", async () => {
  const { panel } = mountPanel();
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  panel.remove();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(mapCreated).toHaveBeenCalledTimes(1);
});

test("the panel reads the areas and floors again on registry changes, until it is left", async () => {
  const { panel, connection, unsubscribeEvents } = mountPanel();
  await vi.waitFor(() => expect(connection.subscribeEvents).toHaveBeenCalledTimes(2));
  const subscriptions = connection.subscribeEvents.mock.calls as unknown as [() => void, string][];
  expect(subscriptions.map(([, eventType]) => eventType)).toEqual(["area_registry_updated", "floor_registry_updated"]);
  const reads = () =>
    connection.sendMessagePromise.mock.calls.filter(([message]) => message.type === "config/area_registry/list").length;
  const before = reads();
  for (const [onEvent] of subscriptions) onEvent();
  await vi.waitFor(() => expect(reads()).toBe(before + 2));
  panel.remove();
  expect(unsubscribeEvents).toHaveBeenCalledTimes(2);
});

test("the card does not follow the registries", async () => {
  const { connection } = mountPanel({ card: true });
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  expect(connection.subscribeEvents).not.toHaveBeenCalled();
});

test("a unit system change uses the refetched frame", async () => {
  let frame = siteFrameData(SITE, 0);
  const { panel, connection } = mountPanel({ site: () => ({ frame }) });
  await vi.waitFor(() => expect(handlers["style.load"]).toBeDefined());
  handlers["style.load"]();
  await showNoFloor(panel);
  buildingPill(panel).click();
  await settle(panel);
  frame = siteFrameData(SITE, 0, US_UNIT_M);
  await onUpdateOf(connection)();
  const mouse = (x: number, y: number) => {
    const [lng, lat] = unprojectPixel([x, y]);
    return { point: { x, y }, lngLat: { lng, lat }, originalEvent: { button: 0 }, preventDefault: vi.fn() };
  };
  for (const [x, y] of [
    [10.3, 0.2],
    [47.1, 0.4],
    [47.1, 31.7],
    [10.3, 0.2],
  ]) {
    handlers.click(mouse(x, y));
  }
  await vi.waitFor(() => expect(updates(connection)).toHaveLength(1));
  const [{ outline }] = updates(connection) as unknown as [{ outline: { coordinates: number[][][] } }];
  const inches = PlanFrame.fromSite(frame);
  for (const corner of outline.coordinates[0]) {
    for (const units of inches.toLatticeUnits(corner)) expect(Math.abs(units / 4 - Math.round(units / 4))).toBeLessThan(1e-6);
  }
});

test("once aligned, a building is picked only after Draw outline of a floor done asks for the outline", async () => {
  const { panel } = mountPanel({
    geojson: rooms({ ...room(null, null), id: "hall" }),
    areas: [areaEntry("hall", "Hall", null)],
    site: { outline: null },
    homeLocation: { latitude: 50, longitude: 4 },
  });
  await vi.waitFor(() => expect(handlers["style.load"]).toBeDefined());
  handlers["style.load"]();
  await showNoFloor(panel);
  queryRenderedFeatures.mockImplementation(((_where: unknown, options: { layers: string[] }) =>
    options.layers.includes("building-3d") ? [{ geometry: HOUSE }] : []) as never);
  const clickBuilding = () => handlers.click({ point: { x: 1, y: 2 }, lngLat: EAST_WALL, originalEvent: { button: 0 }, preventDefault: vi.fn() });
  clickBuilding();
  expect(toasts).toEqual([]);
  expect(sources["spatial-pick"].data).toEqual(EMPTY);
  buttonNamed(panel, "Draw outline")!.click();
  await settle(panel);
  expect(guideText(panel)).toMatch(/^Draw the outline of your home/);
  clickBuilding();
  expect(sources["spatial-pick"].data).toMatchObject({ type: "Polygon" });
});

const buildingPill = (panel: HTMLElement) =>
  panel.shadowRoot!.querySelector("spatial-area-strip")!.shadowRoot!.querySelector<HTMLButtonElement>("button.pill")!;

const alignPressed = (panel: HTMLElement) => buttonNamed(panel, "Align")!.getAttribute("aria-pressed");

const showNoFloor = async (panel: HTMLElement) => {
  await vi.waitFor(() => expect(buttonNamed(panel, "No floor")).toBeDefined());
  buttonNamed(panel, "No floor")!.click();
  await settle(panel);
};

test("in All floors the toolbar is disabled; Align ends there", async () => {
  const { panel } = mountPanel(UNALIGNED);
  await vi.waitFor(() => expect(buttonNamed(panel, "Align")).toBeDefined());
  buttonNamed(panel, "All")!.click();
  await settle(panel);
  for (const name of ["Align", "Undo", "Redo", "Remove shape"]) expect(buttonNamed(panel, name)!.disabled).toBe(true);
  expect(alignPressed(panel)).toBe("false");
  await startAligning(panel);
  buttonNamed(panel, "All")!.click();
  buttonNamed(panel, "No floor")!.click();
  await settle(panel);
  expect(alignPressed(panel)).toBe("false");
});

const groundOnly = (style: { layers: { type: string }[] }) => style.layers.map((layer) => layer.type).join() === "background";

test.each([
  { name: "a card of all floors shows no map", floor: "all", showMap: undefined, map: false },
  { name: "a card of one floor keeps the map", floor: "ground", showMap: undefined, map: true },
  { name: "show_map true shows it on all floors", floor: "all", showMap: true, map: true },
  { name: "show_map false hides it on one floor", floor: "ground", showMap: false, map: false },
])("the card's map: $name", async ({ floor, showMap, map }) => {
  mountPanel({ geojson: TWO_FLOORS, card: true, floor, showMap });
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  expect(groundOnly(mapCreated.mock.calls[0][0].style)).toBe(!map);
});

test("the map toggle is on by default; off shows the plan on plain ground, and it is remembered", async () => {
  const { panel } = mountPanel();
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  await settle(panel);
  expect(groundOnly(mapCreated.mock.calls[0][0].style)).toBe(false);
  expect(buttonNamed(panel, "Show map")!.getAttribute("aria-pressed")).toBe("true");
  buttonNamed(panel, "Show map")!.click();
  await settle(panel);
  expect(buttonNamed(panel, "Show map")!.getAttribute("aria-pressed")).toBe("false");
  await vi.waitFor(() => expect(setStyle).toHaveBeenCalledTimes(1));
  expect(groundOnly(setStyle.mock.calls[0][0])).toBe(true);
  panel.remove();
  const again = mountPanel().panel;
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalledTimes(2));
  await settle(again);
  expect(groundOnly(mapCreated.mock.calls[1][0].style)).toBe(true);
  expect(buttonNamed(again, "Show map")!.getAttribute("aria-pressed")).toBe("false");
});

test("Align turns the map on with the toggle disabled, and its end turns it off again", async () => {
  localStorage.setItem("spatial-show-map", "false");
  const { panel } = mountPanel();
  await startAligning(panel);
  expect(buttonNamed(panel, "Show map")!.disabled).toBe(true);
  expect(buttonNamed(panel, "Show map")!.getAttribute("aria-pressed")).toBe("true");
  await vi.waitFor(() => expect(setStyle).toHaveBeenCalledTimes(1));
  expect(groundOnly(setStyle.mock.calls[0][0])).toBe(false);
  buttonNamed(panel, "Align")!.click();
  await settle(panel);
  await vi.waitFor(() => expect(setStyle).toHaveBeenCalledTimes(2));
  expect(groundOnly(setStyle.mock.calls[1][0])).toBe(true);
  expect(buttonNamed(panel, "Show map")!.disabled).toBe(false);
});

test("before any Align the map opens north up and the compass faces north, also on a floor", async () => {
  const { panel } = mountPanel(UNALIGNED);
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  expect(mapCreated.mock.calls[0][0]).toMatchObject({ bearing: 0, pitch: 0 });
  await showNoFloor(panel);
  expect(buttonNamed(panel, "Face the house")).toBeUndefined();
  expect(buttonNamed(panel, "Face north")!.disabled).toBe(false);
  buttonNamed(panel, "Face north")!.click();
  expect(easeTo).toHaveBeenLastCalledWith({ bearing: 0 });
});

test("before any Align a static card shows its stack from the front corner of the north-up plan", async () => {
  mountPanel({ ...UNALIGNED, geojson: TWO_FLOORS, card: true, floor: "all" });
  await vi.waitFor(() => expect(jumpTo).toHaveBeenCalled());
  expect(jumpTo.mock.calls[0][0]).toMatchObject({ bearing: 315 });
});

test("a stored bearing of 0 is a wall direction too: the compass returns the view to 270, also on a floor", async () => {
  const { panel } = mountPanel({ site: ALIGNED_SITE_WITH_NOTHING_TO_DRAW });
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  expect(mapCreated.mock.calls[0][0]).toMatchObject({ bearing: 225 });
  await showNoFloor(panel);
  expect(buttonNamed(panel, "Face the house")!.disabled).toBe(false);
  buttonNamed(panel, "Face the house")!.click();
  expect(easeTo).toHaveBeenLastCalledWith({ bearing: 270 });
});

test("zoom in and zoom out zoom the map", async () => {
  const { panel } = mountPanel();
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  await settle(panel);
  buttonNamed(panel, "Zoom in")!.click();
  buttonNamed(panel, "Zoom out")!.click();
  expect(zoomIn).toHaveBeenCalledTimes(1);
  expect(zoomOut).toHaveBeenCalledTimes(1);
});

test("a style that fails to load is asked for again on the next update", async () => {
  const { panel } = mountPanel({ site: ALIGNED_SITE_WITH_NOTHING_TO_DRAW });
  await vi.waitFor(() => expect(mapCreated).toHaveBeenCalled());
  await settle(panel);
  buttonNamed(panel, "Show map")!.click();
  await vi.waitFor(() => expect(setStyle).toHaveBeenCalledTimes(1));
  vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  buttonNamed(panel, "Show map")!.click();
  await vi.waitFor(() => expect(errors).toHaveBeenCalled());
  expect(setStyle).toHaveBeenCalledTimes(1);
  await showNoFloor(panel);
  await vi.waitFor(() => expect(setStyle).toHaveBeenCalledTimes(2));
  expect(groundOnly(setStyle.mock.calls[1][0])).toBe(false);
  errors.mockRestore();
});

test("Back opens Spatial's integration page in Home Assistant, and is a link for a new tab", async () => {
  history.replaceState(null, "", "/spatial");
  const changed = vi.fn();
  window.addEventListener("location-changed", changed);
  const { panel } = mountPanel();
  await settle(panel);
  const back = headerButton(panel, "Back to Spatial") as HTMLElement & { href?: string };
  expect(back.href).toBe("/config/integrations/integration/spatial");
  back.click();
  expect(location.pathname).toBe("/config/integrations/integration/spatial");
  expect(changed).toHaveBeenCalledTimes(1);
  window.removeEventListener("location-changed", changed);
});

const paintOf = (layerId: string) => layers.find((layer) => layer.id === layerId)?.paint;

test("on a phone the floors are chips under the header, the tools a bottom bar, and the map toggle round", async () => {
  const phone = { matches: true, addEventListener: () => {}, removeEventListener: () => {} };
  const query = vi.spyOn(window, "matchMedia").mockReturnValue(phone as unknown as MediaQueryList);
  const { panel } = mountPanel();
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")).toBeDefined());
  await settle(panel);
  const root = panel.shadowRoot!;
  expect(toolbarButtonNames(panel)).toEqual(["Undo", "Redo", "Remove shape"]);
  expect(root.querySelector("spatial-floor-selector")?.hasAttribute("chips")).toBe(true);
  expect(root.querySelector(".stage spatial-floor-selector")).toBeNull();
  expect(root.querySelector("spatial-editor-toolbar")?.hasAttribute("bar")).toBe(true);
  expect(root.querySelector("spatial-map-stack")?.hasAttribute("round")).toBe(true);
  expect(buttonNamed(panel, "Zoom in")).toBeUndefined();
  expect(buttonNamed(panel, "Undo")?.textContent?.trim()).toBe("Undo");
  query.mockRestore();
});

test("on the dark map, buildings get a 1 px outline while the guide asks for the home, again after a style reload, and lose it once aligned", async () => {
  let bearing: number | null = null;
  const { panel, connection } = mountPanel({ dark: true, site: () => ({ bearing_deg: bearing }) });
  panel.style.setProperty("--secondary-text-color", "rgb(10, 20, 30)");
  queryRenderedFeatures.mockImplementation(((_where: unknown, options: { layers: string[] }) =>
    options.layers.includes("building-3d") ? [{ geometry: HOUSE }] : []) as never);
  await vi.waitFor(() => expect(handlers["style.load"]).toBeDefined());
  const reload = () => {
    layers.splice(0);
    layers.push({ id: "building-3d", type: "fill", source: "tiles", paint: { "fill-outline-color": "original" } });
    handlers["style.load"]();
  };
  reload();
  await settle(panel);
  const edge = () => paintOf("building-3d")?.["fill-outline-color"];
  expect(edge()).toBe("rgba(10,20,30,1)");
  reload();
  expect(edge()).toBe("rgba(10,20,30,1)");
  buttonNamed(panel, "No floor")!.click();
  await settle(panel);
  click();
  await settle(panel);
  expect(edge()).toBe("rgba(10,20,30,1)");
  click();
  queryRenderedFeatures.mockReturnValue([]);
  bearing = (updates(connection)[0] as unknown as { bearing_deg: number }).bearing_deg;
  await onUpdateOf(connection)();
  await vi.waitFor(() => expect(guideText(panel)).toMatch(/^Use the map's outline\?/));
  expect(edge()).toBe("original");
});

test("a pick step before the style has loaded does not throw, and the outline appears after style.load", async () => {
  styleState.loaded = false;
  const { panel } = mountPanel({ dark: true, site: () => ({ bearing_deg: null }) });
  panel.style.setProperty("--secondary-text-color", "rgb(10, 20, 30)");
  await vi.waitFor(() => expect(handlers["style.load"]).toBeDefined());
  await settle(panel);
  panel.hass = { ...panel.hass };
  await expect(panel.updateComplete).resolves.toBe(true);
  expect(paintOf("building-3d")).toBeUndefined();
  styleState.loaded = true;
  layers.push({ id: "building-3d", type: "fill", source: "tiles", paint: { "fill-outline-color": "original" } });
  handlers["style.load"]();
  await settle(panel);
  expect(paintOf("building-3d")?.["fill-outline-color"]).toBe("rgba(10,20,30,1)");
});

test("on the light map the buildings keep their own outline during the pick step, and a switch to dark turns the outline on", async () => {
  const { panel } = mountPanel({ site: () => ({ bearing_deg: null }) });
  panel.style.setProperty("--secondary-text-color", "rgb(10, 20, 30)");
  await vi.waitFor(() => expect(handlers["style.load"]).toBeDefined());
  const reload = () => {
    layers.splice(0);
    layers.push({ id: "building-3d", type: "fill", source: "tiles", paint: { "fill-outline-color": "original" } });
    handlers["style.load"]();
  };
  reload();
  await settle(panel);
  expect(guideText(panel)).toMatch(/^Click your home/);
  expect(paintOf("building-3d")?.["fill-outline-color"]).toBe("original");
  panel.hass = { ...panel.hass, themes: { darkMode: true } };
  await panel.updateComplete;
  reload();
  await settle(panel);
  expect(paintOf("building-3d")?.["fill-outline-color"]).toBe("rgba(10,20,30,1)");
});

test("a dark Home Assistant without darkMode in its themes gets the dark map, and the light one once it says light", async () => {
  const fetchMock = vi.mocked(fetch);
  fetchMock.mockClear();
  const query = vi.spyOn(window, "matchMedia").mockImplementation(
    (media: string) =>
      ({
        matches: media === "(prefers-color-scheme: dark)",
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
  const unresolved = { default_theme: "default", default_dark_theme: null, themes: {} };
  const { panel } = mountPanel();
  panel.style.setProperty("--primary-color", "rgb(0, 128, 0)");
  panel.hass = { ...panel.hass, themes: unresolved };
  await vi.waitFor(() => expect(handlers["style.load"]).toBeDefined());
  expect(fetchMock).toHaveBeenLastCalledWith("/static/map/dark.json");
  handlers["style.load"]();
  expect(paintOf("areas-2d")).toEqual({ "fill-color": "rgba(0,128,0,0.25)" });
  expect(paintOf("areas-outline")).toMatchObject({ "line-color": "rgba(0,128,0,1)", "line-width": 2 });
  panel.hass = { ...panel.hass, themes: { ...unresolved, darkMode: false } };
  await vi.waitFor(() => expect(setStyle).toHaveBeenCalled());
  expect(fetchMock).toHaveBeenLastCalledWith("/static/map/light.json");
  query.mockRestore();
});

test("lost floor is hatched in the theme's warning colour, also after a style change and a theme change", async () => {
  const { panel } = mountPanel();
  panel.style.setProperty("--warning-color", "rgb(255, 200, 0)");
  await vi.waitFor(() => expect(handlers["style.load"]).toBeDefined());
  const reload = () => {
    images.clear();
    layers.splice(0);
    handlers["style.load"]();
  };
  const hatch = () => [...images.get("spatial-hatch")!.data.slice(0, 3)];
  reload();
  expect(hatch()).toEqual([255, 200, 0]);
  reload();
  expect(hatch()).toEqual([255, 200, 0]);
  panel.style.setProperty("--warning-color", "rgb(250, 220, 10)");
  panel.hass = { ...panel.hass, themes: { darkMode: false } };
  await vi.waitFor(() => expect(hatch()).toEqual([250, 220, 10]));
});
