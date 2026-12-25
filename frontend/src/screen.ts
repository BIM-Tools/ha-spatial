// Screen geometry that handles, press zones and labels share, so none of them depends on another's rules.

import { nearestOnSegment } from "./lattice";

/** A point on the map view, in pixels from its top left. */
export interface Pixel {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** A label or control on screen: its centre and size in pixels. */
export interface ScreenBox {
  centre: Pixel;
  size: Size;
}

/** A side of the draft on screen: the middle of its edge, and the edge from its start corner to its end corner. */
export interface ScreenSide {
  midpoint: Pixel;
  edge: Pixel;
}

/** An edge of a shape's outer ring by its start corner, or one of its corners. */
export interface ResizeTarget {
  kind: "edge" | "corner";
  index: number;
}

// The distance from `pixel` to the segment between `from` and `to`.
export const toSegment = (pixel: Pixel, from: Pixel, to: Pixel) => {
  const [x, y] = nearestOnSegment([pixel.x, pixel.y], [[from.x, from.y], [to.x, to.y]]);
  return Math.hypot(pixel.x - x, pixel.y - y);
};

// Across an edge that runs along the screen, at 45 degrees down to the right, down the screen, and at 135 degrees.
const ACROSS_EDGE_CURSORS = ["ns-resize", "nesw-resize", "ew-resize", "nwse-resize"];

/**
 * The cursor for a target, from the shape's corners on screen: across an edge the resize arrow nearest
 * its normal, a diagonal one for a slanted edge; corner to corner for a rectangle's corner, and the move
 * cross for a corner that `cornerMovesFreely`, as on an outline of any shape.
 */
export function resizeCursor({ kind, index }: ResizeTarget, corners: Pixel[], cornerMovesFreely = false): string {
  const from = corners[index];
  if (kind === "edge") {
    const to = corners[(index + 1) % corners.length];
    const degrees = (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
    return ACROSS_EDGE_CURSORS[Math.round((degrees + 180) / 45) % 4];
  }
  if (cornerMovesFreely) return "move";
  const opposite = corners[(index + 2) % 4];
  return (from.x - opposite.x) * (from.y - opposite.y) > 0 ? "nwse-resize" : "nesw-resize";
}

/** The size of a map container, or undefined while it is unmeasured (width or height 0), so nothing is clamped to it. */
export const viewportOf = ({ clientWidth: width, clientHeight: height }: HTMLElement): Size | undefined => (width && height ? { width, height } : undefined);

/** The sides, box size and box centre of a ring of screen corners, as `placeLabels` takes them. */
export const screenShape = (corners: readonly Pixel[]): { sides: ScreenSide[]; box: Size; centre: Pixel } => {
  const xs = corners.map(({ x }) => x);
  const ys = corners.map(({ y }) => y);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return {
    sides: corners.map(({ x, y }, index) => {
      const next = corners[(index + 1) % corners.length];
      return { midpoint: { x: (x + next.x) / 2, y: (y + next.y) / 2 }, edge: { x: next.x - x, y: next.y - y } };
    }),
    box: { width: right - left, height: bottom - top },
    centre: { x: (left + right) / 2, y: (top + bottom) / 2 },
  };
};

/** Where a mouse or finger event of the page falls on the map. */
export const pixelOn = (map: { getContainer(): Element }, { clientX, clientY }: { clientX: number; clientY: number }): Pixel => {
  const box = map.getContainer().getBoundingClientRect();
  return { x: clientX - box.left, y: clientY - box.top };
};

/** Whether the main pointer is a finger, as on a phone or a tablet: for what shows before any press. */
export const coarsePointer = () => window.matchMedia("(pointer: coarse)").matches;

const DRAG_MIN_PX = 5;

/** Whether the pointer has moved far enough from its press to drag, not click. */
export const leftPress = (press: Pixel, pixel: Pixel) => Math.hypot(pixel.x - press.x, pixel.y - press.y) >= DRAG_MIN_PX;
