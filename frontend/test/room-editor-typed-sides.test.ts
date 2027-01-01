// @vitest-environment happy-dom
// Checks the length fields of a selected room: what a typed size writes, shows and refuses.
import { afterEach, expect, test, vi } from "vitest";
import { buttonNamed, guideText, handlers, toasts, onUpdateOf, settle, SITE, siteReply, resetFakes, liveMarkers, sources, toastMessages, areaEntry } from "./panel-harness";
import {
  FRAME,
  INCH_FRAME,
  KITCHEN,
  OUTLINE,
  mountEditor,
  editorMarkers,
  chip,
  sent,
  saves,
  pixelShape,
  feature,
  showFloor,
  tapRoom,
  sideButtons,
  sideField,
  typeSide,
  enterSide,
  sideError,
  drag,
  pixelBox,
  mouse,
  key,
  renameField,
} from "./room-editor-fixture";
import { siteFrameData } from "./site-frame-fixture";
import { US_UNITS } from "./units-fixture";

vi.mock("maplibre-gl", async () => (await import("./panel-harness")).fakeMapLibre);

import { edgeLengths, isAxisRectangle } from "../src/plan";
import "../src/spatial-panel";

afterEach(() => {
  resetFakes();
  vi.restoreAllMocks();
});

test("a side field typed while a new frame's refresh is pending resizes in the frame the field was built in", async () => {
  let turned = false;
  let releaseRegistry = () => {};
  const { panel, connection } = mountEditor(async (message) => {
    if (!turned) return undefined;
    if (message.type === "spatial/site") return siteReply({ bearing_deg: 75, outline: OUTLINE, frame: siteFrameData(SITE, 75) });
    if (message.type === "config/area_registry/list") await new Promise<void>((resolve) => (releaseRegistry = resolve));
    return undefined;
  });
  await showFloor(panel);
  await tapRoom(panel, "kitchen");
  sideButtons()[0].click();
  turned = true;
  const refreshed = onUpdateOf(connection)();
  await vi.waitFor(() => expect(sent(connection, "spatial/site").length).toBeGreaterThan(1));
  await settle(panel);
  const field = sideField()!;
  field.value = "6";
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  const resized = saves(connection)[0].areas.kitchen;
  expect(isAxisRectangle(FRAME, resized)).toBe(true);
  expect(edgeLengths(FRAME, resized)[0]).toBeCloseTo(6, 6);
  releaseRegistry();
  await refreshed;
});

test("typing 5 on a side saves the room with that side 5 m long, in one batch", async () => {
  const { panel, connection, setFeed } = mountEditor();
  await showFloor(panel);
  setFeed([feature("kitchen", pixelShape([0, 0], [40, 0], [40, 30], [0, 30]))]);
  await onUpdateOf(connection)();
  await tapRoom(panel, "kitchen");
  typeSide(0, "5");
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  const [{ areas }] = saves(connection);
  expect(Object.keys(areas)).toEqual(["kitchen"]);
  expect(edgeLengths(FRAME, areas.kitchen)[0]).toBeCloseTo(5, 3);
  expect(edgeLengths(FRAME, areas.kitchen)[1]).toBeCloseTo(3, 3);
  await vi.waitFor(() => expect(buttonNamed(panel, "Undo")!.disabled).toBe(false));
});

test("Enter on an unchanged side field leaves the edit without a save or an undo step", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  await tapRoom(panel, "kitchen");
  sideButtons()[0].click();
  const field = sideField()!;
  expect(field.value).toBe("5.00");
  expect(liveMarkers().find((marker) => marker.element.contains(field))!.element.style.visibility).not.toBe("hidden");
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  await settle(panel);
  expect(saves(connection)).toEqual([]);
  expect(sideField()).toBeUndefined();
  expect(buttonNamed(panel, "Undo")!.disabled).toBe(true);
});

test("in US customary units a side shows feet and inches and reads a typed length in feet and inches", async () => {
  const { panel, connection, setFeed } = mountEditor(undefined, OUTLINE, US_UNITS);
  await showFloor(panel);
  setFeed([feature("kitchen", pixelShape([0, 0], [40, 0], [40, 30], [0, 30]))]);
  await onUpdateOf(connection)();
  await tapRoom(panel, "kitchen");
  expect(sideButtons().map((button) => button.textContent)).toEqual(["13′ 1″", "9′ 10″"]);
  typeSide(0, `12' 6"`);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  expect(edgeLengths(INCH_FRAME, saves(connection)[0].areas.kitchen)[0]).toBeCloseTo(150 * 0.0254, 3);
});

const selectRoom = async (kitchen = pixelBox(0, 0, 40, 30), others: ReturnType<typeof feature>[] = []) => {
  const mounted = mountEditor();
  await showFloor(mounted.panel);
  mounted.setFeed([feature("kitchen", kitchen), ...others]);
  await onUpdateOf(mounted.connection)();
  await tapRoom(mounted.panel, "kitchen");
  return mounted;
};
const extent = (shape: (typeof KITCHEN)) => {
  const corners = shape.coordinates[0].map((corner) => FRAME.toLatticeUnits(corner));
  const along = (axis: 0 | 1) => corners.map((corner) => Math.round(corner[axis] / 4) + 0);
  return [Math.min(...along(0)), Math.max(...along(0)), Math.min(...along(1)), Math.max(...along(1))];
};
const thickWall = () => (sources["spatial-moving-wall"].data as { features?: { geometry: { coordinates: number[][] } }[] }).features ?? [sources["spatial-moving-wall"].data];

test("a length is a field with a pencil, named for its room, and the wall it moves thickens while it is open", async () => {
  await selectRoom();
  expect(sideButtons().map((button) => [button.getAttribute("aria-label"), button.textContent, Boolean(button.querySelector("ha-svg-icon"))])).toEqual([
    ["Width of Kitchen, 4.00 m. Edit", "4.00 m", true],
    ["Depth of Kitchen, 3.00 m. Edit", "3.00 m", true],
  ]);
  expect(thickWall()).toEqual([]);
  sideButtons()[0].click();
  const [{ geometry }] = thickWall() as { geometry: { coordinates: number[][] } }[];
  expect(geometry.coordinates.map((corner) => Math.round(FRAME.toLatticeUnits(corner)[0]))).toEqual([160, 160]);
  enterSide("4.00", "Escape");
  expect([sideField(), thickWall()]).toEqual([undefined, []]);
});

test("a wall with a spare corner in it carries one length, the whole wall's", async () => {
  await selectRoom(pixelShape([0, 0], [20, 0], [40, 0], [40, 30], [0, 30]));
  expect(sideButtons().map((button) => button.textContent)).toEqual(["4.00 m", "3.00 m"]);
});

test("a field that would cover a corner or another wall is not shown, unless it is open", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(70);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(44);
  await selectRoom(pixelShape([0, 0], [140, 0], [140, 90], [60, 90], [60, 60], [0, 60]));
  const shown = (button: HTMLElement) => button.parentElement!.style.visibility !== "hidden";
  expect(sideButtons().filter(shown).map((button) => button.textContent)).toEqual(["14.00 m", "9.00 m", "8.00 m", "6.00 m"]);
  const [covered] = sideButtons().filter((button) => !shown(button) && button.textContent === "6.00 m");
  covered.click();
  expect(sideField()!.value).toBe("6.00");
  expect(liveMarkers().find((marker) => marker.element.contains(sideField()!))!.element.style.visibility).toBe("");
});

const focused = () => document.activeElement?.getAttribute("aria-label");

test.each<[string, string]>([
  ["4.00", "Escape"],
  ["4.00", "Enter"],
])("after %s and %s the button of that side has the focus", async (value, name) => {
  await selectRoom();
  sideButtons()[0].click();
  enterSide(value, name);
  expect(focused()).toBe("Width of Kitchen, 4.00 m. Edit");
});

test("after a typed length is saved its button has the focus, through a refresh, and Ctrl+Z undoes from there", async () => {
  const { panel, connection, setFeed } = await selectRoom();
  typeSide(0, "3");
  await vi.waitFor(() => expect(focused()).toBe("Width of Kitchen, 3.00 m. Edit"));
  setFeed([feature("kitchen", pixelBox(0, 0, 30, 30))]);
  await onUpdateOf(connection)();
  await settle(panel);
  expect(focused()).toBe("Width of Kitchen, 3.00 m. Edit");
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
});

test("a focus taken while a typed length saves stays where it went", async () => {
  let release = () => {};
  const { panel } = mountEditor(async (message) => {
    if (message.type === "spatial/area/update_geometries") await new Promise<void>((resolve) => (release = resolve));
    return undefined;
  });
  await showFloor(panel);
  await tapRoom(panel, "kitchen");
  typeSide(0, "3");
  const other = document.body.appendChild(document.createElement("button"));
  other.focus();
  release();
  await vi.waitFor(() => expect(sideButtons()).toHaveLength(2));
  expect(document.activeElement).toBe(other);
  other.remove();
});

test.each<[string, string, number, string[], number]>([
  ["shorter leaves the neighbour that shared the wall where it was", "3", 30, ["kitchen"], 0],
  ["longer pushes it, with one toast", "5", 50, ["bath", "kitchen"], 1],
])("a width typed %s", async (_name, value, right, written, toasted) => {
  const { connection } = await selectRoom(undefined, [feature("bath", pixelBox(40, 0, 80, 30))]);
  typeSide(0, value);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  expect(Object.keys(saves(connection)[0].areas).sort()).toEqual(written);
  expect(extent(saves(connection)[0].areas.kitchen)).toEqual([0, right, -30, 0]);
  await vi.waitFor(() => expect(toasts).toHaveLength(toasted));
});

test("Tab applies a changed width and opens the depth, one undo step each, and an unchanged one only moves on", async () => {
  const { panel, connection } = await selectRoom();
  sideButtons()[0].click();
  enterSide("4", "Tab");
  expect(sideField()!.value).toBe("3.00");
  enterSide("3.00", "Tab");
  expect(sideField()!.value).toBe("4.00");
  expect(saves(connection)).toEqual([]);
  enterSide("5", "Tab");
  await vi.waitFor(() => expect(sideField()?.value).toBe("3.00"));
  enterSide("2");
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  await settle(panel);
  buttonNamed(panel, "Undo")!.click();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(3));
  expect(extent(saves(connection)[2].areas.kitchen)).toEqual([0, 50, -30, 0]);
});

test.each<[string, string]>([
  ["abc", "Enter a number, like 3.75"],
  ["0.3", "Too small: no floor is left inside the walls"],
])("a width of %s saves nothing, and the field keeps it and says why", async (value, message) => {
  const { panel, connection } = await selectRoom();
  typeSide(0, value);
  await settle(panel);
  expect([sideField()!.value, sideError()]).toEqual([value, message]);
  const error = document.getElementById(sideField()!.getAttribute("aria-describedby")!);
  expect(error?.textContent).toBe(message);
  expect(saves(connection)).toEqual([]);
  expect(toasts).toEqual([]);
});

test("a width the outline cannot hold keeps the field and says so", async () => {
  const { panel, connection } = await selectRoom(pixelBox(0, 120, 100, 150));
  typeSide(0, "12");
  await settle(panel);
  expect([sideField()!.value, sideError()]).toEqual(["12", "The outline stops that wall"]);
  expect(saves(connection)).toEqual([]);
});

test("a width the outline cuts short is saved as far as it goes, and the toast says so", async () => {
  const { connection } = await selectRoom(pixelBox(60, 120, 90, 150));
  typeSide(0, "6");
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  expect(extent(saves(connection)[0].areas.kitchen)).toEqual([60, 100, -150, -120]);
  await vi.waitFor(() => expect(toasts.map((toast) => toast.message)).toEqual(["The outline stops that wall"]));
});

test("a width whose wall runs into the room's own far wall is refused, and the field stays", async () => {
  const { panel, connection } = await selectRoom(pixelShape([40, 0], [100, 0], [100, 80], [0, 80], [0, 40], [40, 40]));
  typeSide(4, "15");
  await settle(panel);
  expect([sideField()?.value, sideError()]).toEqual(["15", "That wall cannot move that far"]);
  expect(saves(connection)).toEqual([]);
  expect(toasts).toEqual([]);
});

test("a width cut short by the outline that covers a neighbour says both in one toast", async () => {
  const { connection } = await selectRoom(pixelBox(40, 120, 60, 150), [feature("bath", pixelBox(60, 120, 100, 150))]);
  typeSide(0, "8");
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  await vi.waitFor(() => expect(toasts.map((toast) => toast.message)).toEqual(["Bath is back in the rooms to place. The outline stops that wall"]));
});

test("every side of an L-shaped room is a field, which gives that side the typed length", async () => {
  const lShape = pixelShape([0, 0], [100, 0], [100, 40], [60, 40], [60, 80], [0, 80]);
  const { connection } = await selectRoom(lShape);
  expect(sideButtons().map((button) => button.textContent)).toEqual(["10.00 m", "4.00 m", "4.00 m", "4.00 m", "6.00 m", "8.00 m"]);
  typeSide(2, "5");
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  expect(edgeLengths(FRAME, saves(connection)[0].areas.kitchen).map((length) => Math.round(length)).sort((a, b) => a - b)).toEqual([4, 4, 5, 6, 8, 11]);
});

test.each<[string, string | undefined]>([
  ["Enter", undefined],
  ["Tab", "5.00"],
])("a save that fails after %s keeps the typed length in its field, and Retry moves on", async (name, next) => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let fail = true;
  const { panel, connection } = mountEditor(async (message) => {
    if (message.type !== "spatial/area/update_geometries" || !fail) return undefined;
    fail = false;
    throw new Error("connection lost");
  });
  await showFloor(panel);
  await tapRoom(panel, "kitchen");
  sideButtons()[0].click();
  enterSide("7", name);
  await vi.waitFor(() => expect(sideField()?.value).toBe("7"));
  toasts[0].action!.action();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(2));
  await vi.waitFor(() => expect(sideButtons().map((button) => button.textContent)).toContain("7.00 m"));
  expect(sideField()?.value).toBe(next);
});

test("a failed save leaves alone the field opened while the plan reloads", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let failed = false;
  let release: (() => void) | undefined;
  const { panel } = mountEditor(async (message) => {
    if (message.type === "spatial/area/update_geometries") {
      failed = true;
      throw new Error("connection lost");
    }
    if (failed && message.type === "config/area_registry/list") await new Promise<void>((resolve) => (release = resolve));
    return undefined;
  });
  await showFloor(panel);
  await tapRoom(panel, "kitchen");
  typeSide(0, "7");
  await vi.waitFor(() => expect(release).toBeDefined());
  sideButtons().at(-1)!.click();
  type("2.2");
  release!();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect([sideField()!.getAttribute("aria-label"), sideField()!.value]).toEqual(["Depth of Kitchen", "2.2"]);
});

const type = (value: string) => {
  sideField()!.value = value;
  sideField()!.dispatchEvent(new Event("input"));
};

test("a field rebuilt by a refresh keeps its text and its cursor; only opening it selects all", async () => {
  const { panel, connection } = await selectRoom();
  sideButtons()[0].click();
  const selection = () => [sideField()!.selectionStart, sideField()!.selectionEnd];
  expect(selection()).toEqual([0, 4]);
  type("15");
  sideField()!.setSelectionRange(1, 1);
  const before = sideField();
  await onUpdateOf(connection)();
  await settle(panel);
  expect(sideField()).not.toBe(before);
  expect([sideField()!.value, ...selection()]).toEqual(["15", 1, 1]);
});

test("an open field closes when another client takes its side away", async () => {
  const { panel, connection, setFeed } = await selectRoom(pixelShape([0, 0], [100, 0], [100, 40], [60, 40], [60, 80], [0, 80]));
  sideButtons()[2].click();
  type("3");
  setFeed([feature("kitchen", pixelBox(0, 0, 100, 80))]);
  await onUpdateOf(connection)();
  await settle(panel);
  expect(sideField()).toBeUndefined();
  expect(thickWall()).toEqual([]);
});

test("Tab opens the next side also when the typed length moved it", async () => {
  await selectRoom(pixelBox(60, 120, 100, 150));
  sideButtons()[0].click();
  enterSide("3", "Tab");
  await vi.waitFor(() => expect(sideField()?.getAttribute("aria-label")).toBe("Depth of Kitchen"));
});

test("dragging the outline turns its open field into a plain length", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  chip(panel, "Building").click();
  await settle(panel);
  sideButtons()[0].click();
  expect(sideField()).toBeDefined();
  handlers.mousedown(mouse(99, 150));
  handlers.mousemove(mouse(110, 150));
  expect(sideField()).toBeUndefined();
  expect(editorMarkers().map((marker) => marker.element.textContent).filter((text) => text?.endsWith(" m"))).toHaveLength(4);
  handlers.mouseup(mouse(110, 150));
  await settle(panel);
  expect(saves(connection).map((save) => save.areas)).toEqual([{}]);
});

test("after the first room the guide says once that a length takes a typed size, until one is typed", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  const saved = async (count: number) => {
    await vi.waitFor(() => expect(saves(connection)).toHaveLength(count));
    await settle(panel);
  };
  drag([60, 0], [90, 30]);
  await saved(1);
  await vi.waitFor(() => expect(guideText(panel)).toBe("Type the exact width, then Tab for the depth"));
  typeSide(0, "4");
  await saved(2);
  expect(guideText(panel)).toMatch(/^Next room: Hall/);
});

const shownField = () => [sideField()?.getAttribute("aria-label"), sideField()?.value];
const press = (on: EventTarget, init: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  on.dispatchEvent(event);
  return event.defaultPrevented;
};

test("a digit typed after drawing a room opens its width with that digit, the cursor after it", async () => {
  const { panel, connection } = mountEditor();
  await showFloor(panel);
  drag([60, 0], [90, 30]);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  await settle(panel);
  expect(press(window, { key: "6" })).toBe(true);
  expect(shownField()).toEqual(["Width of Bath", "6"]);
  expect([sideField()!.selectionStart, sideField()!.selectionEnd]).toEqual([1, 1]);
});

test("feet and inches typed while the drawn room saves are all in the width field", async () => {
  let release = () => {};
  const { panel, connection } = mountEditor(async (message) => {
    if (message.type === "spatial/area/update_geometries") await new Promise<void>((resolve) => (release = resolve));
    return undefined;
  }, OUTLINE, US_UNITS);
  await showFloor(panel);
  drag([60, 0], [90, 30]);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  for (const name of `12' 6"`) key("keydown", name);
  release();
  await vi.waitFor(() => expect(shownField()).toEqual(["Width of Bath", `12' 6"`]));
});

test("keys typed while a length of the selected room saves are dropped when the save fails", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let fail = () => {};
  const { panel, connection } = mountEditor(async (message) => {
    if (message.type === "spatial/area/update_geometries") await new Promise((_, reject) => (fail = () => reject(new Error("connection lost"))));
    return undefined;
  });
  await showFloor(panel);
  await tapRoom(panel, "kitchen");
  typeSide(0, "4");
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  key("keydown", "2");
  fail();
  await vi.waitFor(() => expect(toastMessages()).toEqual(["Could not save"]));
  expect(sideField()?.value).not.toBe("2");
});

test("a rename opened by Add room keeps the focus when digits were typed while it saved", async () => {
  let release = () => {};
  const { panel, connection, setRegistry } = mountEditor(async (message) => {
    if (message.type === "spatial/area/update_geometries") await new Promise<void>((resolve) => (release = resolve));
    return undefined;
  });
  setRegistry([areaEntry("kitchen", "Kitchen", "ground")]);
  await showFloor(panel);
  drag([80, 0], [40, 50]);
  await settle(panel);
  buttonNamed(panel, "Add room")!.click();
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
  key("keydown", "6");
  release();
  await vi.waitFor(() => expect(renameField(panel)).not.toBeNull());
  await settle(panel);
  expect(sideField()).toBeUndefined();
  expect((renameField(panel)!.getRootNode() as ShadowRoot).activeElement).toBe(renameField(panel));
});

test("keys typed while a length applied with Tab saves go to the side Tab opened", async () => {
  await selectRoom();
  sideButtons()[0].click();
  enterSide("5", "Tab");
  key("keydown", "2");
  await vi.waitFor(() => expect(shownField()).toEqual(["Depth of Kitchen", "2"]));
});

test("a digit on a focused depth button opens the depth", async () => {
  await selectRoom();
  expect(press(sideButtons()[1], { key: "2" })).toBe(true);
  expect(shownField()).toEqual(["Depth of Kitchen", "2"]);
});

test("a digit without a selection is left alone", async () => {
  const { panel } = await selectRoom();
  chip(panel, "Bath").click();
  await settle(panel);
  expect(press(window, { key: "6" })).toBe(false);
  expect(sideField()).toBeUndefined();
});

test("Space held while a digit opens a field and let go inside it does not leave the map panning", async () => {
  const { connection } = await selectRoom();
  key("keydown", " ");
  key("keydown", "6");
  sideField()!.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
  drag([60, 0], [90, 30]);
  await vi.waitFor(() => expect(saves(connection)).toHaveLength(1));
});

const openKitchen = async () => {
  const mounted = mountEditor();
  await showFloor(mounted.panel);
  await tapRoom(mounted.panel, "kitchen");
  return mounted;
};

test("a closed length field passes a finger on to the map and keeps the mouse and the click; the open one keeps all", async () => {
  await openKitchen();
  const reached = (control: Element) => {
    const events: string[] = [];
    const marker = control.parentElement!;
    for (const type of ["touchstart", "touchmove", "touchend", "touchcancel", "mousedown", "click"]) {
      const listen = () => events.push(type);
      marker.addEventListener(type, listen);
      if (type !== "click") control.dispatchEvent(new Event(type, { bubbles: true }));
      marker.removeEventListener(type, listen);
    }
    return events;
  };
  const button = sideButtons()[0];
  expect(reached(button)).toEqual(["touchstart", "touchmove", "touchend", "touchcancel"]);
  const clicks = vi.fn();
  button.parentElement!.addEventListener("click", clicks);
  button.click();
  expect(clicks).not.toHaveBeenCalled();
  expect(reached(sideField()!.closest("div")!)).toEqual(["touchcancel"]);
});

test("a length field under a finger stays on the page through a rebuild, until the finger lifts", async () => {
  const { panel, connection, setFeed } = await openKitchen();
  const button = sideButtons()[0];
  button.dispatchEvent(new Event("touchstart", { bubbles: true }));
  setFeed([feature("kitchen", pixelShape([0, 0], [40, 0], [40, 30], [0, 30]))]);
  await onUpdateOf(connection)();
  await settle(panel);
  expect([button.isConnected, button.style.visibility]).toEqual([true, "hidden"]);
  button.dispatchEvent(new Event("touchend", { bubbles: true }));
  expect(button.isConnected).toBe(false);
});

const hit = (element: Element): Element => ((element as HTMLElement).style.pointerEvents === "none" ? hit(element.parentElement!) : element);

test.each<[string, (button: Element) => Element]>([
  ["unit", (button) => button.firstElementChild!],
  ["pencil", (button) => button.lastElementChild!],
])("a finger that comes down on the %s of a length field stays with the map when the map moves", async (_name, part) => {
  await openKitchen();
  const button = sideButtons()[0];
  const target = hit(part(button));
  const moves = vi.fn();
  button.parentElement!.addEventListener("touchmove", moves);
  target.dispatchEvent(new Event("touchstart", { bubbles: true }));
  handlers.move();
  target.dispatchEvent(new Event("touchmove", { bubbles: true }));
  expect(moves).toHaveBeenCalledTimes(1);
});

test("the pointer hint goes when a length field opens, and does not lie over its error", async () => {
  await openKitchen();
  const hint = () => document.querySelector("[data-pointer-hint]");
  const hover = async () => {
    handlers.mousemove(mouse(200, 200));
    await vi.waitFor(() => expect(hint()).not.toBeNull());
  };
  await hover();
  sideButtons()[0].click();
  expect(hint()).toBeNull();
  await hover();
  enterSide("x");
  expect(sideError()).toBeDefined();
  expect(hint()).toBeNull();
});
