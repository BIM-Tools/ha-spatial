// @vitest-environment happy-dom
// Checks that the map colours keep what the theme says, including translucent theme colours.
import { afterEach, expect, test } from "vitest";
import { createPropertyExpression, latest } from "@maplibre/maplibre-gl-style-spec";
import { layerColours, readMapPaint } from "../src/map-paint";

afterEach(() => document.body.removeAttribute("style"));

test("a translucent text colour keeps its alpha in the Building outline", () => {
  document.body.style.setProperty("--primary-text-color", "rgba(0, 0, 0, 0.4)");
  document.body.style.setProperty("--secondary-text-color", "rgba(100, 100, 100, 0.4)");
  expect(readMapPaint(document.body, false).building).toBe("rgba(70,70,70,0.4)");
});

test("an unset theme falls back to Home Assistant's default colours", () => {
  const paint = readMapPaint(document.body, true);
  expect(paint.roomFill).toBe("rgba(3,169,244,0.25)");
  expect(paint.building).toBe("rgba(190,190,190,1)");
});

test("the snap highlight is painted in the accent colour, its dots on the card background, light and dark", () => {
  document.body.style.setProperty("--primary-color", "rgb(0, 128, 0)");
  document.body.style.setProperty("--accent-color", "rgb(255, 128, 0)");
  document.body.style.setProperty("--card-background-color", "rgb(1, 2, 3)");
  for (const dark of [false, true]) {
    const colours = layerColours(readMapPaint(document.body, dark));
    expect(colours["spatial-snap-line"]).toEqual({ "line-color": "rgba(255,128,0,1)" });
    expect(colours["spatial-snap-point"]).toEqual({ "circle-color": "rgba(255,128,0,1)", "circle-stroke-color": "rgba(1,2,3,1)" });
    expect(colours["spatial-snap-marker"]).toEqual({ "circle-color": "rgba(1,2,3,1)", "circle-stroke-color": "rgba(255,128,0,1)" });
  }
});

test.each([false, true])("an unset accent falls back to Home Assistant's default orange (dark %s)", (dark) => {
  expect(readMapPaint(document.body, dark).accent).toBe("rgba(255,152,0,1)");
});

test("dark rooms get a 25 % fill, a 40 % active fill and an opaque stroke; light stays", () => {
  const dark = readMapPaint(document.body, true);
  expect(dark.roomEdge).toBe("rgba(3,169,244,1)");
  // Active fill drawn over the room fill: 1 - (1 - 0.25)(1 - x) = 0.4.
  expect(dark.activeRoomFill).toBe("rgba(3,169,244,0.2)");
  const light = readMapPaint(document.body, false);
  expect(light.roomFill).toBe("rgba(3,169,244,0.1)");
  expect(light.roomEdge).toBe("rgba(3,169,244,0.7)");
});

// Evaluates a room's fill the way MapLibre does, for a room whose feature state is `state`.
const fillOf = (kind: "brightness" | "temperature" | undefined, state: object) => {
  const expression = createPropertyExpression(layerColours(readMapPaint(document.body, false), kind)["areas-2d"]["fill-color"], "fill-color", latest.paint_fill["fill-color"] as never);
  if (expression.result !== "success") throw new Error("not a valid fill expression");
  const { r, g, b, a } = expression.value.evaluate({ zoom: 0 }, { properties: {} } as never, state) as { r: number; g: number; b: number; a: number };
  return { r: Math.round(r * a * 255), g: Math.round(g * a * 255), b: Math.round(b * a * 255), a };
};

test("a room without a value keeps the plain fill, a room with one follows the scale", () => {
  const plain = fillOf(undefined, {});
  expect(fillOf("brightness", {})).toEqual(plain);
  expect(fillOf("temperature", {})).toEqual(plain);
  expect(fillOf("brightness", { value: 100 })).not.toEqual(plain);
  expect(fillOf("brightness", { value: 0 }).a).toBeLessThan(fillOf("brightness", { value: 100 }).a);
  expect(fillOf("temperature", { value: 15 })).not.toEqual(fillOf("temperature", { value: 28 }));
});

test("the value edge follows the primary text colour, lighter in the dark theme", () => {
  document.body.style.setProperty("--primary-text-color", "rgb(10, 20, 30)");
  expect(readMapPaint(document.body, false).valueEdge).toBe("rgba(10,20,30,0.22)");
  expect(readMapPaint(document.body, true).valueEdge).toBe("rgba(10,20,30,0.28)");
});

test("the room colours come from Home Assistant's state colours, with its defaults", () => {
  const paint = readMapPaint(document.body, false);
  expect(paint.lightHigh).toBe("rgba(255,193,7,0.72)");
  expect(paint.cool).toBe("rgba(33,150,243,0.6)");
  expect(paint.heat).toBe("rgba(255,87,34,0.6)");
});

const luminance = (colour: string) => {
  const [r, g, b] = colour.match(/[\d.]+/g)!.map((part) => Number(part) / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

// The light map's ground and the dark one.
test.each([
  [false, "rgb(241,236,225)"],
  [true, "rgb(31,33,36)"],
])("the edge of lost floor keeps 3:1 against the map (dark %s)", (dark, ground) => {
  document.body.style.setProperty("--card-background-color", dark ? "#1c1c1c" : "#ffffff");
  document.body.style.setProperty("--primary-text-color", dark ? "#e1e1e1" : "#212121");
  const [low, high] = [luminance(readMapPaint(document.body, dark).warningEdge), luminance(ground)].sort((a, b) => a - b);
  expect((high + 0.05) / (low + 0.05)).toBeGreaterThanOrEqual(3);
});

test("a box that cannot be saved is edged in the darkened warning colour, as lost floor is", () => {
  const paint = readMapPaint(document.body, false);
  const expression = createPropertyExpression(layerColours(paint)["spatial-draft"]["line-color"], "line-color", latest.paint_line["line-color"] as never);
  if (expression.result !== "success") throw new Error("not a valid line expression");
  const { r, g, b } = expression.value.evaluate({ zoom: 0 }, { properties: { apart: true } } as never) as { r: number; g: number; b: number };
  expect(`rgba(${[r, g, b].map((part) => Math.round(part * 255))},1)`).toBe(paint.warningEdge);
});
