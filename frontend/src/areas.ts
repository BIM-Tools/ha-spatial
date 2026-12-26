// Which areas a floor holds, which is drawn next and what a new one is called.

export interface AreaEntry {
  area_id: string;
  name: string;
  floor_id: string | null;
}

export const BUILDING = "#building";
export const NEW_ROOM = "#new";

export const stripOrder = (areas: AreaEntry[], floorId: string | null): AreaEntry[] =>
  areas.filter((area) => area.floor_id === floorId);

// Same comparison as normalize_name in homeassistant/helpers/normalized_name_base_registry.py.
const normalize = (name: string) => name.toLowerCase().replace(/\s/g, "");

export const firstToDraw = (order: AreaEntry[], linkedAreaIds: Set<string>): string | undefined =>
  linkedAreaIds.size ? order.find((area) => !linkedAreaIds.has(area.area_id))?.area_id : BUILDING;

export const newAreaName = (existingNames: string[]): string => {
  const taken = new Set(existingNames.map(normalize));
  let n = 1;
  while (taken.has(normalize(`Room ${n}`))) n++;
  return `Room ${n}`;
};
