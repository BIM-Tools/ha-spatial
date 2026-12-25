// Says which areas a floor holds, which is drawn next and what a new one is called, apart from the strip that shows them.

export interface AreaEntry {
  area_id: string;
  name: string;
  floor_id: string | null;
}

// Never a registry id.
export const BUILDING = "#building";
// A drawn box that is no area yet; it never leaves the editor.
export const NEW_ROOM = "#new";

/** The floor's areas in Home Assistant's own order, which the user sets in the area settings. */
export const stripOrder = (areas: AreaEntry[], floorId: string | null): AreaEntry[] =>
  areas.filter((area) => area.floor_id === floorId);

// Same comparison as Home Assistant's normalize_name (homeassistant/helpers/normalized_name_base_registry.py).
const normalize = (name: string) => name.toLowerCase().replace(/\s/g, "");

/** The outline only while nothing has a shape: asked once, not again after every room. */
export const firstToDraw = (order: AreaEntry[], linkedAreaIds: Set<string>): string | undefined =>
  linkedAreaIds.size ? order.find((area) => !linkedAreaIds.has(area.area_id))?.area_id : BUILDING;

export const newAreaName = (existingNames: string[]): string => {
  const taken = new Set(existingNames.map(normalize));
  let n = 1;
  while (taken.has(normalize(`Room ${n}`))) n++;
  return `Room ${n}`;
};
