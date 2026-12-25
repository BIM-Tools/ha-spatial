// Says which areas a floor holds, which is drawn next and what a new one is called, apart from the strip that shows them.

export interface AreaEntry {
  area_id: string;
  name: string;
  floor_id: string | null;
}

// Never a registry id.
export const BUILDING = "#building";

/** The floor's areas in Home Assistant's own order, which the user sets in the area settings. */
export const stripOrder = (areas: AreaEntry[], floorId: string | null): AreaEntry[] =>
  areas.filter((area) => area.floor_id === floorId);

export const nextActive = (order: AreaEntry[], linkedAreaIds: Set<string>): string | undefined =>
  order.find((area) => !linkedAreaIds.has(area.area_id))?.area_id;

// Same comparison as Home Assistant's normalize_name (homeassistant/helpers/normalized_name_base_registry.py).
const normalize = (name: string) => name.toLowerCase().replace(/\s/g, "");

/**
 * The area to draw next. The outline on a first visit, when nothing has a shape. With an outline stored the
 * first area without a footprint, else the outline. With shapes but no outline the first area without a
 * footprint, else nothing: the guide says once that the outline is missing, it does not keep asking.
 */
export const firstToDraw = (order: AreaEntry[], linkedAreaIds: Set<string>): string => {
  if (!linkedAreaIds.size) return BUILDING;
  return nextActive(order, linkedAreaIds) ?? (linkedAreaIds.has(BUILDING) ? BUILDING : "");
};

export const newAreaName = (existingNames: string[]): string => {
  const taken = new Set(existingNames.map(normalize));
  let n = 1;
  while (taken.has(normalize(`Room ${n}`))) n++;
  return `Room ${n}`;
};
