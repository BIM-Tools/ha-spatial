// Keeps the ring arithmetic on lattice points in one place, so drawing, snapping and dragging agree on it.

/** A point in whole lattice units. */
export type LatticePoint = readonly [number, number];

/** The rings of a shape in lattice units, outer ring first. */
export type Rings = readonly (readonly LatticePoint[])[];

/** An edge in lattice units. */
export type LatticeEdge = readonly [LatticePoint, LatticePoint];

/** One straight, unbroken stretch of wall of an outer or inner ring, with the room on its left. */
export interface Side {
  from: LatticePoint;
  to: LatticePoint;
}

type Point = readonly [number, number];

export const edgesOf = (ring: readonly LatticePoint[]): LatticeEdge[] => ring.map((corner, at) => [corner, ring[(at + 1) % ring.length]]);

/** Custom (shoelace). Twice the signed area of a ring, positive when counter-clockwise. */
export const doubleArea = (ring: readonly LatticePoint[]) =>
  edgesOf(ring).reduce((sum, [[x, y], [nextX, nextY]]) => sum + x * nextY - nextX * y, 0);

export const lengthOf = ([from, to]: LatticeEdge): number => Math.hypot(to[0] - from[0], to[1] - from[1]);

/** The area of shapes, holes taken out, however their rings run. */
export const areaOf = (parts: readonly Rings[]) =>
  parts.reduce((sum, rings) => sum + rings.reduce((area, ring, index) => area + ((index ? -1 : 1) * Math.abs(doubleArea(ring))) / 2, 0), 0);

/** The rings turned so the shape lies on their left. */
export const oriented = (rings: Rings): Rings => rings.map((ring, index) => (doubleArea(ring) > 0 === (index === 0) ? ring : [...ring].reverse()));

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

/** Custom. The point of a segment, in any one unit, nearest `point`. */
export const nearestOnSegment = ([x, y]: Point, [from, to]: LatticeEdge): [number, number] => {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const squared = dx * dx + dy * dy;
  const share = squared ? Math.min(Math.max(((x - from[0]) * dx + (y - from[1]) * dy) / squared, 0), 1) : 0;
  return [from[0] + share * dx, from[1] + share * dy];
};

/** How far `point` lies along `edge`, in units of its squared length. */
export const along = (point: Point, [from, to]: LatticeEdge) => (point[0] - from[0]) * (to[0] - from[0]) + (point[1] - from[1]) * (to[1] - from[1]);

/** Custom. Two edges on one line that share more than a point: 1 when they run the same way, -1 when not, else 0. */
export const overlapAlong = (edge: LatticeEdge, other: LatticeEdge): number => {
  if (orientation(edge[0], edge[1], other[0]) || orientation(edge[0], edge[1], other[1])) return 0;
  const [a, b] = [along(other[0], edge), along(other[1], edge)];
  const shared = Math.min(Math.max(a, b), along(edge[1], edge)) - Math.max(Math.min(a, b), 0);
  return shared > 0 ? Math.sign(b - a) : 0;
};

// Custom. The boolean engine leaves corners a hair apart where cuts meet; on the lattice they fall on one
// point or on one straight line. Drops a corner equal to the one before it, then a corner the ring
// runs straight through.
export function withoutSpareCorners(corners: readonly LatticePoint[]): LatticePoint[] {
  const at = <T>(ring: readonly T[], index: number): T => ring[(index + ring.length) % ring.length];
  const distinct = corners.filter(([x, y], index) => {
    const [px, py] = at(corners, index - 1);
    return x !== px || y !== py;
  });
  return distinct.filter(([x, y], index) => {
    const [[px, py], [nx, ny]] = [at(distinct, index - 1), at(distinct, index + 1)];
    const cross = (x - px) * (ny - y) - (y - py) * (nx - x);
    const along = (x - px) * (nx - x) + (y - py) * (ny - y);
    return cross !== 0 || along <= 0;
  });
}

// Custom. No two edges of the ring cross or touch, apart from neighbours at their shared corner.
export function isSimpleRing(corners: readonly LatticePoint[]): boolean {
  const edges: LatticeEdge[] = edgesOf(corners);
  return edges.every((edge, i) =>
    edges.every((other, j) => {
      if (j <= i) return true;
      const [[a, b], [c, d]] = [edge, other];
      if (j === i + 1) return !onSegment(d, edge) && !onSegment(a, other);
      if (i === 0 && j === edges.length - 1) return !onSegment(c, edge) && !onSegment(b, other);
      return !properlyCross(edge, other) && ![a, b].some((end) => onSegment(end, other)) && ![c, d].some((end) => onSegment(end, edge));
    }),
  );
}

export const tidy = (rings: Rings): Rings => rings.map(withoutSpareCorners);

export const sidesOf = (rings: Rings): Side[] => oriented(tidy(rings)).flatMap((ring) => edgesOf(ring).map(([from, to]) => ({ from, to })));

/** The side of a shape that the outer ring's edge from corner `edgeIndex` lies on. */
export function sideAt(rings: Rings, edgeIndex: number): Side {
  const ring = rings[0];
  const ends = [ring[edgeIndex], ring[(edgeIndex + 1) % ring.length]];
  return sidesOf(rings).find(({ from, to }) => ends.every((end) => onSegment(end, [from, to])))!;
}

/** The coordinate a side along a site axis keeps, 0 for x, and the sign of the way into the room along it. */
export const axisOf = ({ from, to }: Side) => {
  const across = from[0] === to[0] ? 0 : 1;
  const inward = across === 0 ? -Math.sign(to[1] - from[1]) : Math.sign(to[0] - from[0]);
  return { across: across as 0 | 1, along: (1 - across) as 0 | 1, inward };
};

export const spanOf = (side: Side): [number, number] => {
  const { along } = axisOf(side);
  return [Math.min(side.from[along], side.to[along]), Math.max(side.from[along], side.to[along])];
};
