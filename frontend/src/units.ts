// Shows and reads lengths and areas in Home Assistant's unit system and number format, and words why a save did not happen; storage stays metric.

import { BUILDING } from "./areas";
import type { NoChange } from "./room-push";

export interface HassUnits {
  config: { unit_system: { length: string } };
  locale: { language: string; number_format: string };
}

const METRES_PER_INCH = 0.0254;
const SQUARE_METRES_PER_SQUARE_FOOT = METRES_PER_INCH * METRES_PER_INCH * 144;
const INCHES_PER_FOOT = 12;
const METRES_PER_MILE = 1609.344;

export const isUsCustomary =(hass: HassUnits): boolean => hass.config.unit_system.length === "mi";

export type Refusal = "apart" | "too_small" | "no_floor" | "too_few_corners" | "crossing";

const NO_FLOOR = "Too small: no floor is left inside the walls";

export const refusalMessage = (refusal: Refusal, hass: HassUnits): string => {
  switch (refusal) {
    case "apart":
      return "A room is one shape: draw against it";
    case "too_few_corners":
      return "An outline needs at least three corners";
    case "crossing":
      return "The outline cannot cross itself";
    case "too_small":
      return `Too small: every side needs at least ${isUsCustomary(hass) ? "4 in" : "10 cm"}`;
    case "no_floor":
      return NO_FLOOR;
  }
};

export type NameOf = (areaId: string) => string;

export type FloorElsewhere = (areaId: string) => string | undefined;

export const roomCalled = (areaId: string, name: NameOf, floorElsewhere?: FloorElsewhere): string => {
  const floor = floorElsewhere?.(areaId);
  return floor ? `${name(areaId)} (${floor})` : name(areaId);
};

export const unfitMessage = (areaId: string, name: NameOf, floorElsewhere?: FloorElsewhere): string =>
  `${areaId === BUILDING ? "The outline" : roomCalled(areaId, name, floorElsewhere)} cannot take this shape`;

export interface SaveFailure {
  message: string;
  retry: boolean;
}

const refusalCode = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;

const serverMessage = (error: unknown): string =>
  typeof error === "object" && error !== null && "message" in error && typeof error.message === "string" ? error.message : "";

export function saveFailure(error: unknown): SaveFailure {
  const code = refusalCode(error);
  if (code === undefined) return { message: "Could not save", retry: true };
  const message = serverMessage(error);
  switch (code) {
    case "unknown_command":
      return { message: "Spatial is still starting, try again in a moment", retry: true };
    case "outside_outline":
      return { message: "Rooms must stay inside the outline", retry: false };
    case "conflict":
      return { message: "Changed elsewhere meanwhile", retry: false };
    case "not_found":
      return { message: "This room was removed meanwhile", retry: false };
    case "invalid_format":
      return message.startsWith("No net area")
        ? { message: NO_FLOOR, retry: false }
        : { message: message.replace(/\s*\([^()]*\)$/, "") || "Spatial cannot store this shape", retry: false };
    default:
      return { message: message || "Could not save", retry: false };
  }
}

/*!
 * numberFormatToLocale and formatNumber are ported from home-assistant/frontend
 * src/common/number/format_number.ts, release 20260930.3:
 * https://github.com/home-assistant/frontend/blob/20260930.3/src/common/number/format_number.ts
 * Copyright Home Assistant contributors, Apache License 2.0.
 * Changed: the formatter cache is left out, and the `none` format (en-US without grouping) is
 * folded into formatNumber.
 */
const numberFormatToLocale = (localeOptions: HassUnits["locale"]): string | string[] | undefined => {
  switch (localeOptions.number_format) {
    case "comma_decimal":
      return ["en-US", "en"];
    case "decimal_comma":
      return ["de", "es", "it"];
    case "space_comma":
      return ["fr", "sv", "cs"];
    case "quote_decimal":
      return ["de-CH"];
    case "system":
      return undefined;
    default:
      return localeOptions.language;
  }
};

const formatNumber = (value: number, hass: HassUnits, fractionDigits: number): string => {
  const none = hass.locale.number_format === "none";
  return new Intl.NumberFormat(none ? "en-US" : numberFormatToLocale(hass.locale), {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
    ...(none && { useGrouping: false }),
  }).format(value);
};

const feetAndInches = (metres: number): string => {
  const inches = Math.round(metres / METRES_PER_INCH);
  return `${Math.floor(inches / INCHES_PER_FOOT)}′ ${inches % INCHES_PER_FOOT}″`;
};

export function formatLength(metres: number, hass: HassUnits): string {
  return isUsCustomary(hass) ? feetAndInches(metres) : `${formatNumber(Number(metres.toFixed(2)), hass, 2)} m`;
}

export function formatSize(widthM: number, depthM: number, hass: HassUnits): string {
  if (isUsCustomary(hass)) return `${feetAndInches(widthM)} × ${feetAndInches(depthM)}`;
  return `${formatNumber(widthM, hass, 1)} × ${formatNumber(depthM, hass, 1)} m`;
}

export function typedLength(metres: number, hass: HassUnits): string {
  if (isUsCustomary(hass)) return feetAndInches(metres);
  return `${metres.toFixed(2)} m`;
}

export function formatDistance(metres: number, hass: HassUnits): string {
  const [small, smallUnit, large, largeUnit] = isUsCustomary(hass)
    ? [metres / (METRES_PER_INCH * INCHES_PER_FOOT), "ft", metres / METRES_PER_MILE, "mi"]
    : [metres, "m", metres / 1000, "km"];
  return large < 1 ? `${formatNumber(small, hass, 0)} ${smallUnit}` : `${formatNumber(large, hass, 1)} ${largeUnit}`;
}

export const formatArea = (squareMetres: number, hass: HassUnits, metricDecimals = 1): string =>
  isUsCustomary(hass)
    ? `${formatNumber(squareMetres / SQUARE_METRES_PER_SQUARE_FOOT, hass, 0)} ft²`
    : `${formatNumber(squareMetres, hass, metricDecimals)} m²`;

export const isLengthKey = ({ key, ctrlKey, metaKey, altKey }: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">, started = false): boolean =>
  !(ctrlKey || metaKey || altKey) && (started ? /^[0-9.,'" ]$/ : /^[0-9.,]$/).test(key);

const NUMBER = String.raw`(\d*[.,]?\d+)`;
const METRIC_LENGTH = new RegExp(String.raw`^${NUMBER}\s*m?$`);
const FEET_AND_INCHES = new RegExp(String.raw`^${NUMBER}\s*(?:'\s*|\s+)${NUMBER}\s*"?$`);
const FEET_OR_INCHES = new RegExp(String.raw`^${NUMBER}\s*(['"]?)$`);
const numberOf = (text: string): number => Number(text.replace(",", "."));
const straightQuotes = (text: string): string => text.replace(/[’‘′]/g, "'").replace(/[”“″]/g, '"');

export function parseLength(text: string, hass: HassUnits): number | undefined {
  const typed = straightQuotes(text).trim();
  if (!isUsCustomary(hass)) {
    const metric = METRIC_LENGTH.exec(typed);
    return metric ? numberOf(metric[1]) : undefined;
  }
  const both = FEET_AND_INCHES.exec(typed);
  if (both) return (numberOf(both[1]) * INCHES_PER_FOOT + numberOf(both[2])) * METRES_PER_INCH;
  const one = FEET_OR_INCHES.exec(typed);
  if (!one) return undefined;
  return numberOf(one[1]) * (one[2] === '"' ? 1 : INCHES_PER_FOOT) * METRES_PER_INCH;
}

const SHORTEST_LENGTH = { metric: 0.1, us: 4 * METRES_PER_INCH };
const LONGEST_LENGTH = { metric: 100, us: 328 * INCHES_PER_FOOT * METRES_PER_INCH };

export function lengthError(metres: number | undefined, hass: HassUnits): string | undefined {
  const system = isUsCustomary(hass) ? "us" : "metric";
  if (metres !== undefined && metres >= SHORTEST_LENGTH[system] && metres <= LONGEST_LENGTH[system]) return undefined;
  if (system === "us") return "Use feet and inches, from 4″ to 328′, like 12′ 6″";
  return metres === undefined ? "Enter a number, like 3.75" : "Enter a length from 0.10 to 100 m";
}

export function noLengthMessage(reason: NoChange, outlineStops: boolean, hass: HassUnits): string {
  if (reason === "unstorable") return "That length leaves a shape that cannot be saved";
  if (reason !== "unchanged") return refusalMessage(reason, hass);
  return outlineStops ? "The outline stops that wall" : "That wall cannot move that far";
}
