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

const luminance = (colour: string) => {
  const [r, g, b] = colour.match(/[\d.]+/g)!.map((part) => Number(part) / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test.each([
  [false, "rgb(241,236,225)"],
  [true, "rgb(31,33,36)"],
])("the edge of lost floor keeps 3:1 against the map (dark %s)", (dark, ground) => {
  document.body.style.setProperty("--card-background-color", dark ? "#1c1c1c" : "#ffffff");
  document.body.style.setProperty("--primary-text-color", dark ? "#e1e1e1" : "#212121");
  const [low, high] = [luminance(readMapPaint(document.body, dark).warningEdge), luminance(ground)].sort((a, b) => a - b);
  expect((high + 0.05) / (low + 0.05)).toBeGreaterThanOrEqual(3);
});
