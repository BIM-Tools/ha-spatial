// Turns what the address search sends into what the search card shows, where the map goes and what it asks about the home, without a map or a page.
// Limit: the result lines assume OpenStreetMap's comma separated label, the house number after the street.

import distance from "@turf/distance";

export interface Place {
  label: string;
  lat: number;
  lon: number;
  bbox: [west: number, south: number, east: number, north: number] | null;
}

export const QUERY_MIN = 3;
export const QUERY_MAX = 200;

export const BUILDING_ZOOM = 18;

export const canSearch = (query: string): boolean => {
  const length = query.trim().length;
  return length >= QUERY_MIN && length <= QUERY_MAX;
};

export const homeUnknown = (config: { latitude?: number | null; longitude?: number | null }): boolean =>
  config.latitude == null || config.longitude == null || (config.latitude === 0 && config.longitude === 0);

export const HOME_MOVE_MIN_M = 25;

export type HomeQuestion = { kind: "use" } | { kind: "move"; metres: number };

export const homeQuestion = (
  home: { latitude?: number | null; longitude?: number | null },
  place: Pick<Place, "lat" | "lon">,
): HomeQuestion | undefined => {
  if (homeUnknown(home)) return { kind: "use" };
  const metres = distance([home.longitude!, home.latitude!], [place.lon, place.lat], { units: "meters" });
  return metres > HOME_MOVE_MIN_M ? { kind: "move", metres } : undefined;
};

const HOUSE_NUMBER = /^\d[\p{L}\d\s/-]{0,9}$/u;

export const placeLines = (label: string): { street: string; town: string } => {
  const parts = label
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const numbered = parts.length > 1 && HOUSE_NUMBER.test(parts[0]);
  const street = numbered ? `${parts[1]} ${parts[0]}` : (parts[0] ?? "");
  return { street, town: parts.slice(numbered ? 2 : 1).join(", ") };
};

export type Camera =
  | { bounds: [[number, number], [number, number]]; maxZoom: number }
  | { center: [number, number]; zoom: number };

export const cameraFor = (place: Place): Camera => {
  const box = place.bbox;
  if (box && box[2] > box[0] && box[3] > box[1]) {
    return { bounds: [[box[0], box[1]], [box[2], box[3]]], maxZoom: BUILDING_ZOOM };
  }
  return { center: [place.lon, place.lat], zoom: BUILDING_ZOOM };
};
