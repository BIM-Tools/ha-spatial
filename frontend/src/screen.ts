// Screen geometry that handles, press zones and labels share, so none of them depends on another's rules.

import { nearestOnSegment } from "./lattice";

export interface Pixel {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface ScreenBox {
  centre: Pixel;
  size: Size;
}

export interface ScreenSide {
  midpoint: Pixel;
  edge: Pixel;
}

export interface ResizeTarget {
  kind: "edge" | "corner";
  index: number;
}

export const distanceToSegment = (pixel: Pixel, from: Pixel, to: Pixel) => {
  const [x, y] = nearestOnSegment([pixel.x, pixel.y], [[from.x, from.y], [to.x, to.y]]);
  return Math.hypot(pixel.x - x, pixel.y - y);
};

const ACROSS_EDGE_CURSORS = ["ns-resize", "nesw-resize", "ew-resize", "nwse-resize"];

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

export const viewportOf = ({ clientWidth: width, clientHeight: height }: HTMLElement): Size | undefined => (width && height ? { width, height } : undefined);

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

export const pixelOn = (map: { getContainer(): Element }, { clientX, clientY }: { clientX: number; clientY: number }): Pixel => {
  const box = map.getContainer().getBoundingClientRect();
  return { x: clientX - box.left, y: clientY - box.top };
};

export const coarsePointer = () => window.matchMedia("(pointer: coarse)").matches;

const DRAG_MIN_PX = 5;

export const movedToDrag = (press: Pixel, pixel: Pixel) => Math.hypot(pixel.x - press.x, pixel.y - press.y) >= DRAG_MIN_PX;
