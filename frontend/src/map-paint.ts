// MapLibre paints in WebGL, out of reach of CSS variables, so the rooms' colours are read from Home Assistant's theme here.

import type { Map as MapLibreMap } from "maplibre-gl";
import type { ColourBy } from "./room-values";

type Rgba = [number, number, number, number];

/*!
 * parseColor and computeColor are ported from home-assistant/frontend
 * src/common/map/map-theme-colors.ts, release 20260930.3:
 * https://github.com/home-assistant/frontend/blob/20260930.3/src/common/map/map-theme-colors.ts
 * Copyright Home Assistant contributors, Apache License 2.0.
 * Changed: parseColor also rejects an alpha it cannot read, such as a percentage.
 */

const HEX = /^#([0-9a-f]{3,8})$/i;
const RGB = /^rgba?\(([^)]+)\)$/i;
// What a browser hands back for a color() or color-mix() in sRGB.
const SRGB = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/i;

const parseColor = (value: string): Rgba | undefined => {
  const hex = value.match(HEX);
  if (hex) {
    const d = hex[1];
    const short = d.length === 3 || d.length === 4;
    const part = (i: number) => (short ? parseInt(d[i] + d[i], 16) : parseInt(d.slice(i * 2, i * 2 + 2), 16));
    if (d.length === 3 || d.length === 4 || d.length === 6 || d.length === 8) {
      const alpha = d.length === 4 || d.length === 8 ? part(3) / 255 : 1;
      return [part(0), part(1), part(2), alpha];
    }
    return undefined;
  }
  const rgb = value.match(RGB);
  if (rgb) {
    const parts = rgb[1]
      .split(/[,\s/]+/)
      .filter(Boolean)
      .map(Number);
    if (parts.length < 3 || parts.slice(0, 4).some(Number.isNaN)) {
      return undefined;
    }
    return [parts[0], parts[1], parts[2], parts[3] ?? 1];
  }
  const srgb = value.match(SRGB);
  if (srgb) {
    const to255 = (n: string) => Math.round(Number(n) * 255);
    return [to255(srgb[1]), to255(srgb[2]), to255(srgb[3]), Number(srgb[4] ?? 1)];
  }
  return undefined;
};

// Everything the browser can compute but this module cannot read on its own:
// named colors, hsl(), color-mix(), and a token built out of other properties.
// The sentinel catches a value that is not a color at all, which would
// otherwise quietly inherit the surrounding text color.
const SENTINEL: Rgba = [1, 2, 3, 1];

const computeColor = (element: Element, token: string): Rgba | undefined => {
  const probe = document.createElement("span");
  probe.style.cssText = "display:none;color:rgb(1, 2, 3)";
  const inner = document.createElement("span");
  inner.style.color = `var(${token})`;
  probe.append(inner);
  element.append(probe);
  const parsed = parseColor(getComputedStyle(inner).color);
  probe.remove();
  return parsed && parsed.every((n, i) => n === SENTINEL[i]) ? undefined : parsed;
};

// End of the port.

/** Home Assistant's default theme, for a token the theme does not set. */
const DEFAULTS: Record<string, [light: string, dark: string]> = {
  "--primary-color": ["#03a9f4", "#03a9f4"],
  "--accent-color": ["#ff9800", "#ff9800"],
  "--warning-color": ["#ffa600", "#ffa600"],
  "--card-background-color": ["#ffffff", "#1c1c1c"],
  "--primary-text-color": ["#212121", "#e1e1e1"],
  "--secondary-text-color": ["#727272", "#9b9b9b"],
  "--state-light-active-color": ["#ffc107", "#ffc107"],
  "--state-climate-cool-color": ["#2196f3", "#2196f3"],
  "--state-climate-heat-color": ["#ff5722", "#ff5722"],
};

/** The map's colours, as rgba() strings MapLibre parses. */
export interface MapPaint {
  primary: string;
  // What a point snaps to, set apart from the primary editing lines.
  accent: string;
  roomFill: string;
  // The middle of the temperature scale: the theme's grey, so cool reads blue and heat reads orange.
  neutral: string;
  roomEdge: string;
  // The edge of a room coloured by its data, neutral so the fill carries the meaning.
  valueEdge: string;
  // A room's fill at the low and the high end of its value: the light colour for brightness, cool and heat for temperature.
  lightLow: string;
  lightHigh: string;
  cool: string;
  heat: string;
  // Drawn over the room's own fill, so together they make the active fill.
  activeRoomFill: string;
  building: string;
  // The map tiles' buildings while the guide asks for the home or a wall; the layer is the panel's.
  mapBuildingEdge: string;
  activeBuildingFill: string;
  // Under a building the pointer is on while the home is to be picked.
  pickHoverFill: string;
  draftFill: string;
  apartFill: string;
  handleFill: string;
  // The theme's own warning colour, as the help legend shows it.
  warning: string;
  // The warning colour, darkened where needed so an edge keeps its contrast against the map.
  warningEdge: string;
  // The rooms in the stack of all floors: opaque, since an extrusion's opacity is one value for its whole layer.
  stackRoom: string;
  stackRoomEdge: string;
}

const rgba = ([r, g, b, a]: Rgba, opacity = 1) => `rgba(${r},${g},${b},${Math.round(a * opacity * 1000) / 1000})`;

const mix = (first: Rgba, second: Rgba, firstShare: number): Rgba =>
  first.map((channel, index) => {
    const blended = channel * firstShare + second[index] * (1 - firstShare);
    return index < 3 ? Math.round(blended) : blended;
  }) as Rgba;

// Custom (WCAG relative luminance and contrast ratio).
const luminance = (colour: Rgba) => {
  const [r, g, b] = colour.slice(0, 3).map((channel) => channel / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (one: Rgba, other: Rgba) => {
  const [low, high] = [luminance(one), luminance(other)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
};

// The map is a little darker than a card in the light theme, so 3.7:1 on the card keeps 3:1 on the map.
const EDGE_CONTRAST = 3.7;

// Mixes towards the text colour, in tenths, until the edge stands out.
const readable = (colour: Rgba, text: Rgba, ground: Rgba): Rgba => {
  const shades = Array.from({ length: 11 }, (_, step) => mix(colour, text, 1 - step / 10));
  return shades.find((shade) => contrast(shade, ground) >= EDGE_CONTRAST) ?? text;
};

/** Reads the theme as it applies to `element`; `dark` picks the opacities and the defaults. */
export const readMapPaint = (element: Element, dark: boolean): MapPaint => {
  const style = getComputedStyle(element);
  const color = (token: string): Rgba =>
    parseColor(style.getPropertyValue(token).trim()) ??
    computeColor(element, token) ??
    parseColor(DEFAULTS[token][dark ? 1 : 0])!;
  const primary = color("--primary-color");
  const warning = color("--warning-color");
  const roomOpacity = dark ? 0.25 : 0.1;
  const activeOpacity = dark ? 0.4 : 0.24;
  const tintOpacity = dark ? 0.22 : 0.18;
  // What a see-through room fill would show through: the card, a little lighter in the dark theme.
  const ground = mix(color("--card-background-color"), color("--secondary-text-color"), dark ? 0.88 : 1);
  return {
    primary: rgba(primary),
    accent: rgba(color("--accent-color")),
    roomFill: rgba(primary, roomOpacity),
    neutral: rgba(color("--secondary-text-color"), 0.15),
    roomEdge: rgba(primary, dark ? 1 : 0.7),
    valueEdge: rgba(color("--primary-text-color"), dark ? 0.28 : 0.22),
    lightLow: rgba(color("--state-light-active-color"), 0.12),
    lightHigh: rgba(color("--state-light-active-color"), 0.72),
    cool: rgba(color("--state-climate-cool-color"), 0.6),
    heat: rgba(color("--state-climate-heat-color"), 0.6),
    activeRoomFill: rgba(primary, 1 - (1 - activeOpacity) / (1 - roomOpacity)),
    // A neutral grey between the two text colours: #5a5a5a on the light default, #bebebe on the dark one.
    building: rgba(mix(color("--primary-text-color"), color("--secondary-text-color"), dark ? 0.5 : 0.3)),
    mapBuildingEdge: rgba(color("--secondary-text-color")),
    activeBuildingFill: rgba(primary, tintOpacity),
    pickHoverFill: rgba(primary, 0.12),
    draftFill: rgba(primary, tintOpacity),
    apartFill: rgba(warning, 0.16),
    handleFill: rgba(color("--card-background-color")),
    warning: rgba(warning),
    warningEdge: rgba(readable(warning, color("--primary-text-color"), color("--card-background-color"))),
    stackRoom: rgba(mix(primary, ground, dark ? 0.14 : 0.12)),
    stackRoomEdge: rgba(mix(primary, ground, dark ? 0.75 : 0.7)),
  };
};

// A draft feature apart from the active room carries `apart: true`.
const apart = (warning: string, otherwise: string) => ["case", ["==", ["get", "apart"], true], warning, otherwise];

export type LayerColours = Record<string, Record<string, unknown>>;

// A room's value is MapLibre feature state; without one the plain colour shows. Brightness is in percent, temperature in °C.
const byValue = (kind: ColourBy, plain: string, stops: Record<ColourBy, (string | number)[]>) => [
  "case",
  ["==", ["feature-state", "value"], null],
  plain,
  ["interpolate", ["linear"], ["feature-state", "value"], ...stops[kind]],
];

/** The colour paint of every layer the panel adds, by layer id; widths and dashes stay with each layer. */
export const layerColours = (paint: MapPaint, kind?: ColourBy): LayerColours => ({
  "areas-2d": {
    "fill-color": kind
      ? byValue(kind, paint.roomFill, {
          brightness: [0, paint.lightLow, 100, paint.lightHigh],
          temperature: [15, paint.cool, 21, paint.neutral, 28, paint.heat],
        })
      : paint.roomFill,
  },
  "areas-outline": {
    "line-color": kind ? ["case", ["==", ["feature-state", "value"], null], paint.roomEdge, paint.valueEdge] : paint.roomEdge,
  },
  "stack-outline": { "fill-extrusion-color": paint.building },
  "stack-rooms": { "fill-extrusion-color": paint.stackRoom },
  "stack-room-edges": { "fill-extrusion-color": paint.stackRoomEdge },
  "spatial-outline": { "line-color": paint.building },
  "spatial-wall": { "line-color": paint.primary },
  "spatial-active-fill": { "fill-color": paint.activeRoomFill },
  "spatial-active": { "line-color": paint.primary },
  "spatial-active-building-fill": { "fill-color": paint.activeBuildingFill },
  "spatial-active-building": { "line-color": paint.primary },
  "spatial-hover": { "line-color": paint.primary },
  "spatial-hover-building": { "line-color": paint.primary },
  "spatial-map-outline": { "line-color": paint.primary },
  "spatial-map-guide": { "line-color": paint.primary },
  "spatial-pick": { "line-color": paint.primary },
  "spatial-pick-aligned": { "line-color": paint.primary },
  "spatial-pick-hover": { "line-color": paint.primary },
  "spatial-pick-hover-fill": { "fill-color": paint.pickHoverFill },
  "spatial-place": { "circle-color": paint.primary, "circle-stroke-color": paint.handleFill },
  "spatial-moving-wall": { "line-color": paint.primary },
  "spatial-handles": { "circle-color": paint.handleFill, "circle-stroke-color": paint.primary },
  "spatial-draft-fill": { "fill-color": apart(paint.apartFill, paint.draftFill) },
  "spatial-draft": { "line-color": apart(paint.warningEdge, paint.primary) },
  "spatial-draft-point": { "circle-color": paint.primary, "circle-stroke-color": paint.handleFill },
  "spatial-preview-fill": { "fill-color": paint.draftFill },
  "spatial-preview-gained": { "line-color": paint.primary },
  "spatial-preview-dragged": { "line-color": paint.primary },
  // The layer paints a pattern; its image takes this colour.
  "spatial-preview-lost": { "fill-color": paint.warning },
  "spatial-preview-old": { "line-color": paint.warningEdge },
  "spatial-preview-start": { "circle-color": paint.primary, "circle-stroke-color": paint.handleFill },
  "spatial-snap-line": { "line-color": paint.accent },
  "spatial-snap-point": { "circle-color": paint.accent, "circle-stroke-color": paint.handleFill },
  "spatial-snap-marker": { "circle-color": paint.handleFill, "circle-stroke-color": paint.accent },
});

/** The image of lost floor, which the style holds by this name. */
export const HATCH = "spatial-hatch";
// Image pixels per screen pixel, enough for a high density screen.
export const HATCH_RATIO = 3;
// 3 px stripes at 45 degrees every 7 px, in a tile of 10 px that repeats without a seam.
const HATCH_PX = 10;
const STRIPE_SHARE = 3 / (HATCH_PX / Math.SQRT2);

/** Custom. The hatch in a colour of `MapPaint`: full stripes on a faint ground, smoothed by 3 x 3 samples a pixel. */
export const hatchImage = (colour: string) => {
  const [r, g, b] = parseColor(colour)!;
  const size = HATCH_PX * HATCH_RATIO;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let striped = 0;
      for (const dx of [1, 3, 5]) for (const dy of [1, 3, 5]) if (((x + y + (dx + dy) / 6) / size) % 1 < STRIPE_SHARE) striped++;
      data.set([r, g, b, Math.round(255 * (0.12 + (0.88 * striped) / 9))], (y * size + x) * 4);
    }
  }
  return { width: size, height: size, data };
};

type PaintArguments = Parameters<MapLibreMap["setPaintProperty"]>;

/** Repaints the layers already on the map, after a theme change. */
export const repaint = (map: MapLibreMap, paint: MapPaint, kind?: ColourBy) => {
  if (map.hasImage(HATCH)) map.updateImage(HATCH, hatchImage(paint.warning));
  for (const [layerId, properties] of Object.entries(layerColours(paint, kind))) {
    if (!map.getLayer(layerId)) continue;
    for (const [property, value] of Object.entries(properties)) {
      map.setPaintProperty(layerId, property as PaintArguments[1], value as PaintArguments[2]);
    }
  }
};
