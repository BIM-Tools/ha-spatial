// The mouse pointer says what a click or a drag on the map would do, so it is derived from one place.

export interface PointerState {
  aligning: boolean;
  pickable: boolean;
  cursor: string;
}

export function mapCursor({ aligning, pickable, cursor }: PointerState): string {
  if (pickable && (cursor === "" || cursor === "crosshair")) return "pointer";
  return aligning ? "crosshair" : cursor;
}
