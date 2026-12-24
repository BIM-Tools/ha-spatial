// Keeps the ring arithmetic on lattice points in one place, so drawing, snapping and dragging agree on it.

import type { LatticePoint } from "./site-frame";

/** The rings of a shape in lattice units, outer ring first. */
export type Rings = readonly (readonly LatticePoint[])[];

/** An edge in lattice units. */
export type LatticeEdge = readonly [LatticePoint, LatticePoint];

type Point = readonly [number, number];

export const edgesOf = (ring: readonly LatticePoint[]): LatticeEdge[] => ring.map((corner, at) => [corner, ring[(at + 1) % ring.length]]);

/** Custom (shoelace). Twice the signed area of a ring, positive when counter-clockwise. */
export const doubleArea = (ring: readonly LatticePoint[]) =>
  edgesOf(ring).reduce((sum, [[x, y], [nextX, nextY]]) => sum + x * nextY - nextX * y, 0);

export const boundsOf = (points: readonly Point[]) => {
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
  return { left: Math.min(...xs), bottom: Math.min(...ys), right: Math.max(...xs), top: Math.max(...ys) };
};

// Exact on lattice integers and their halves: every product stays far below 2^53.
const orientation = (from: Point, to: Point, point: Point) =>
  Math.sign((to[0] - from[0]) * (point[1] - from[1]) - (to[1] - from[1]) * (point[0] - from[0]));

/** Custom. Whether two edges cross at a point inside both. */
export const properlyCross = ([a, b]: LatticeEdge, [c, d]: LatticeEdge) =>
  orientation(a, b, c) * orientation(a, b, d) < 0 && orientation(c, d, a) * orientation(c, d, b) < 0;

/** Custom. Whether a point lies on an edge, its ends included. */
export const onSegment = (point: Point, [from, to]: LatticeEdge) =>
  orientation(from, to, point) === 0 &&
  point[0] >= Math.min(from[0], to[0]) &&
  point[0] <= Math.max(from[0], to[0]) &&
  point[1] >= Math.min(from[1], to[1]) &&
  point[1] <= Math.max(from[1], to[1]);

/** How far `point` lies along `edge`, in units of its squared length. */
export const along = (point: Point, [from, to]: LatticeEdge) => (point[0] - from[0]) * (to[0] - from[0]) + (point[1] - from[1]) * (to[1] - from[1]);

/** Custom. Two edges on one line that share more than a point: 1 when they run the same way, -1 when not, else 0. */
export const overlapAlong = (edge: LatticeEdge, other: LatticeEdge): number => {
  if (orientation(edge[0], edge[1], other[0]) || orientation(edge[0], edge[1], other[1])) return 0;
  const [a, b] = [along(other[0], edge), along(other[1], edge)];
  const shared = Math.min(Math.max(a, b), along(edge[1], edge)) - Math.max(Math.min(a, b), 0);
  return shared > 0 ? Math.sign(b - a) : 0;
};
