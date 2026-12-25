// Reshapes the outline by one of its edges or corners, snapped like a drawn box.

import type { Polygon, Position } from "geojson";
import { isAxisRectangle } from "./plan";
import type { LatticePoint } from "./lattice";
import { type Pixel, type ResizeTarget, toSegment } from "./screen";
import type { PlanFrame } from "./site-frame";
import { type SnapCandidates, type SnapOptions, type SnapSource, snapLine, snapPoint, withAxisLinesThrough } from "./snap";

/** A resized shape, what lights up, and whether it differs from the shape it started as. */
export interface Resized {
  shape: Polygon;
  sources: SnapSource[];
  changed: boolean;
}

type Project = (position: Position) => Pixel;

const span = (a: number, b: number): [number, number] => [Math.min(a, b) + 0, Math.max(a, b) + 0];

/**
 * Whether the edges and corners of a shape can be dragged: an axis rectangle, or the outline in any
 * shape of one ring; rooms of other shapes keep their shape.
 */
export function isResizable(frame: PlanFrame, shape: Polygon, isOutline: boolean): boolean {
  return isAxisRectangle(frame, shape) || (isOutline && shape.coordinates.length === 1);
}

/**
 * Custom. Drags corner `index` of a shape's outer ring to where `snapPoint` puts the pointer, so its two
 * edges follow (on an axis rectangle the edges stay on their axes), or edge `index` (from that corner to
 * the next) across itself: an edge along a site axis lands where `snapLine` puts it, any other moves along
 * its normal by the pointer's distance from its line, rounded to the lattice, both corners by the same
 * offset so it stays parallel. Besides the usual
 * candidates, both snap to the site axis lines through the ring's corners that stay
 * (`withAxisLinesThrough`), so a slanted wall's corner lands on the line of the others. Nothing stops it, so
 * the ring may come out crossing itself or with a short edge: the save refuses those (`reshapeChange`).
 * Known limits: the outer ring only; a diagonal edge snaps to nothing.
 */
export function resizePolygon(
  frame: PlanFrame,
  shape: Polygon,
  { kind, index }: ResizeTarget,
  pointer: readonly [number, number],
  candidates: SnapCandidates,
  options: SnapOptions,
): Resized {
  const corners = frame.ringsOf(shape)[0];
  const count = corners.length;
  const at = (offset: number) => (index + offset + count) % count;
  // The candidates with the lines through the corners that stay, from `first` on up to the moved ones.
  const keptFrom = (first: number) =>
    withAxisLinesThrough(
      candidates,
      Array.from({ length: (index - first + count) % count }, (_, step) => corners[(first + step) % count]),
    );
  const moved = [...corners];
  let sources: SnapSource[] = [];
  let offset: LatticePoint = [0, 0];
  if (kind === "corner") {
    const snapped = snapPoint(pointer, keptFrom(at(1)), options);
    offset = [snapped.point[0] - corners[index][0], snapped.point[1] - corners[index][1]];
    moved[index] = snapped.point;
    // A rectangle stays one: its two walls at the corner come along.
    if (isAxisRectangle(frame, shape)) {
      for (const near of [at(-1), at(1)]) {
        const [x, y] = corners[near];
        moved[near] = x === corners[index][0] ? [snapped.point[0], y] : [x, snapped.point[1]];
      }
    }
    sources = snapped.sources;
  } else {
    const [start, end] = [corners[index], corners[at(1)]];
    if (start[0] === end[0] || start[1] === end[1]) {
      const axis = start[0] === end[0] ? 0 : 1;
      const snapped = snapLine(pointer[axis], axis, keptFrom(at(2)), options, span(start[1 - axis], end[1 - axis]));
      offset = axis === 0 ? [snapped.value - start[0], 0] : [0, snapped.value - start[1]];
      sources = snapped.sources;
    } else {
      const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
      const normal = [(start[1] - end[1]) / length, (end[0] - start[0]) / length];
      const distance = (pointer[0] - start[0]) * normal[0] + (pointer[1] - start[1]) * normal[1];
      offset = [Math.round(distance * normal[0]) + 0, Math.round(distance * normal[1]) + 0];
    }
    moved[index] = [start[0] + offset[0], start[1] + offset[1]];
    moved[at(1)] = [end[0] + offset[0], end[1] + offset[1]];
  }
  return { shape: frame.polygonOf([moved]), sources, changed: offset[0] !== 0 || offset[1] !== 0 };
}

// The index of the nearest entry within `radiusPx`, else undefined.
const nearest = (distances: number[], radiusPx: number) => {
  let best: number | undefined;
  distances.forEach((distance, index) => {
    if (distance <= radiusPx && (best === undefined || distance < distances[best])) best = index;
  });
  return best;
};

/** The corner of the shape's outer ring nearest `pixel` on screen within `radiusPx`, else the nearest edge. */
export function resizeTargetAt(pixel: Pixel, shape: Polygon, project: Project, radiusPx: number): ResizeTarget | undefined {
  const corners = shape.coordinates[0].slice(0, -1).map(project);
  const corner = nearest(
    corners.map(({ x, y }) => Math.hypot(pixel.x - x, pixel.y - y)),
    radiusPx,
  );
  if (corner !== undefined) return { kind: "corner", index: corner };
  const edge = nearest(
    corners.map((from, index) => toSegment(pixel, from, corners[(index + 1) % corners.length])),
    radiusPx,
  );
  return edge === undefined ? undefined : { kind: "edge", index: edge };
}
