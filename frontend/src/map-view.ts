// Map logic that needs no map, so it can be tested without MapLibre or a browser.

import type { FeatureCollection } from "geojson";

export const workerUrl = (panelUrl: string): string => {
  const url = new URL("maplibre-gl-worker.js", panelUrl);
  url.search = new URL(panelUrl).search;
  return url.href;
};

export const mapBearing = (bearingDeg: number): number => (((bearingDeg - 90) % 360) + 360) % 360;
export const bearingFromMap = (mapBearingDeg: number): number => (((mapBearingDeg + 90) % 360) + 360) % 360;

export const styleUrl = (darkMode: boolean): string =>
  `/static/map/${darkMode ? "dark" : "light"}.json`;

export interface ThemeState {
  themes: {
    darkMode?: boolean;
    default_theme?: string;
    default_dark_theme?: string | null;
    themes?: Record<string, { modes?: Record<string, unknown> }>;
  };
  selectedTheme?: { theme?: string; dark?: boolean } | null;
}

/**
 * Port of how _applyTheme resolves darkMode in home-assistant/frontend src/state/themes-mixin.ts, release 20260930.3:
 * https://github.com/home-assistant/frontend/blob/20260930.3/src/state/themes-mixin.ts
 * Copyright Home Assistant contributors, Apache License 2.0.
 */
export const darkModeOf = ({ themes, selectedTheme }: ThemeState, darkPreferred: boolean): boolean => {
  if (themes.darkMode !== undefined) return themes.darkMode;
  let darkMode = selectedTheme?.dark === undefined ? darkPreferred : selectedTheme.dark;
  const themeName =
    selectedTheme?.theme || (darkMode && themes.default_dark_theme ? themes.default_dark_theme : themes.default_theme);
  const theme = themeName ? themes.themes?.[themeName] : undefined;
  if (theme) {
    if (!theme.modes || !("dark" in theme.modes)) {
      darkMode = false;
    } else if (!("light" in theme.modes)) {
      darkMode = true;
    }
  }
  return darkMode;
};

const MAP_TILES_PATH = "/api/map_tiles";
const TOKEN_HEADER = "X-Map-Tiles-Token";

/**
 * Port of the same-origin branch of withMapTilesToken in home-assistant/frontend
 * src/data/map_tiles.ts, release 20260930.3:
 * https://github.com/home-assistant/frontend/blob/20260930.3/src/data/map_tiles.ts
 * Copyright Home Assistant contributors, Apache License 2.0.
 */
export const withMapTilesToken = (
  url: string,
  origin: string,
  token: string,
): { url: string; headers?: Record<string, string> } => {
  let parsed: URL;
  try {
    parsed = new URL(url, origin);
  } catch {
    return { url };
  }

  if (!parsed.pathname.startsWith(`${MAP_TILES_PATH}/`)) {
    return { url: parsed.href };
  }

  const onInstance = new URL(`${origin}${parsed.pathname}${parsed.search}`);
  return { url: onInstance.href, headers: { [TOKEN_HEADER]: token } };
};

export interface FloorLevel {
  floor_id: string | null;
  level: number | null;
}

export const byLevel = (a: FloorLevel, b: FloorLevel) => {
  const group = (floor: FloorLevel) => (floor.floor_id === null ? 2 : floor.level === null ? 1 : 0);
  return group(a) - group(b) || (a.level ?? 0) - (b.level ?? 0);
};

export const floorsByLevel = (collection: FeatureCollection): (string | null)[] => {
  const levelOf = new Map<string | null, number | null>();
  for (const feature of collection.features) {
    levelOf.set(feature.properties?.floor_id ?? null, feature.properties?.level ?? null);
  }
  return [...levelOf]
    .map(([floor_id, level]) => ({ floor_id, level }))
    .sort(byLevel)
    .map((floor) => floor.floor_id);
};

export const freeAreaPadding = ({ top, bottom }: { top: number; bottom: number }) => ({
  top: top + 16,
  bottom: bottom ? bottom + 24 : 16,
  left: 48,
  right: 48,
});
