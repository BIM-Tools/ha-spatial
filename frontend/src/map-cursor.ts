// The mouse pointer says what a click or a drag on the map would do, so it is derived from one place.

/** What lies under the pointer on the map, as the panel and the editor know it. */
export interface PointerState {
  aligning: boolean;
  // A click here would pick a map building as the home's.
  pickable: boolean;
  // The editor's cursor for what a press would do, or what is held.
  cursor: string;
}

/**
 * The CSS cursor for the map: what the editor says over a shape, pointer on a building to pick,
 * crosshair to draw or align; elsewhere "", which leaves MapLibre's own grab cursors for a pan.
 */
export function mapCursor({ aligning, pickable, cursor }: PointerState): string {
  if (pickable && (cursor === "" || cursor === "crosshair")) return "pointer";
  return aligning ? "crosshair" : cursor;
}
