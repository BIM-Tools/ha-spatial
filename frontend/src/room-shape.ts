// Cuts and joins room shapes and decides which can be stored.

import difference from "@turf/difference";
import { polygon } from "@turf/helpers";
import union from "@turf/union";
import type { Polygon } from "geojson";
import {
  type LatticeEdge,
  type Rings,
  along,
  areaOf,
  boundsOf,
  edgesOf,
  isSimpleRing,
  lengthOf,
  onSegment,
  oriented,
  overlapAlong,
  properlyCross,
  withoutSpareCorners,
  type LatticePoint,
} from "./lattice";

// Booleans leave coordinates a hair off the lattice points they mean.
export const NOISE = 1e-6;
// A cut that keeps making a new short edge must not hang a drag.
const TRIM_LIMIT = 20;

export const rectangle = (a: LatticePoint, b: LatticePoint): Rings => {
  const [left, right, bottom, top] = [Math.min(a[0], b[0]), Math.max(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  return [
    [
      [left, bottom],
      [right, bottom],
      [right, top],
      [left, top],
    ],
  ];
};

const snapped = (value: number) => (Math.abs(value - Math.round(value)) < NOISE ? Math.round(value) + 0 : value);

export const toFeature = (rings: Rings) => polygon(rings.map((ring) => [...ring, ring[0]].map(([x, y]) => [x, y])));

// Custom. A cut can leave an extra point on a slanted wall, a hair off it: part way along it, or at the tip of a sliver of no width.
const withoutNoise = (ring: LatticePoint[]) =>
  ring.filter(([x, y], at) => {
    if (Number.isInteger(x) && Number.isInteger(y)) return true;
    const [[px, py], [nx, ny]] = [ring[(at + ring.length - 1) % ring.length], ring[(at + 1) % ring.length]];
    const cross = (x - px) * (ny - y) - (y - py) * (nx - x);
    return Math.abs(cross) > NOISE * Math.hypot(nx - px, ny - py);
  });

const fromGeometry = (geometry: Polygon | { type: "MultiPolygon"; coordinates: Polygon["coordinates"][] } | undefined): Rings[] => {
  if (!geometry) return [];
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return polygons
    .map((coordinates) =>
      oriented(coordinates.map((ring) => withoutSpareCorners(withoutNoise(ring.slice(0, -1).map(([x, y]) => [snapped(x), snapped(y)] as const))))),
    )
    .filter((rings) => areaOf([rings]) > NOISE);
};

const boxesOverlap = (one: Rings, other: Rings) => {
  const [a, b] = [boundsOf(one[0]), boundsOf(other[0])];
  return a.left < b.right && b.left < a.right && a.bottom < b.top && b.bottom < a.top;
};

// Custom. What is left of each shape once the cuts are taken out. Turf walks every cut it is handed, so those
// whose box stays clear of the shape are left out first.
export const subtract = (from: readonly Rings[], cuts: readonly Rings[]): Rings[] =>
  from.flatMap((rings) => {
    const near = cuts.filter((cut) => boxesOverlap(rings, cut));
    return near.length ? fromGeometry(difference({ type: "FeatureCollection", features: [rings, ...near].map(toFeature) })?.geometry) : [rings];
  });

export const merge = (shapes: readonly Rings[]): Rings[] =>
  shapes.length > 1 ? fromGeometry(union({ type: "FeatureCollection", features: shapes.map(toFeature) })?.geometry) : [...shapes];

// Custom. The largest part; of equal ones the lowest left, then lowest bottom, so a drag never flickers.
const bySize = (a: Rings, b: Rings) => {
  const [one, two] = [boundsOf(a.flat()), boundsOf(b.flat())];
  const larger = areaOf([b]) - areaOf([a]);
  return Math.abs(larger) > NOISE ? larger : one.left - two.left || one.bottom - two.bottom;
};
export const largest = (parts: readonly Rings[]): Rings | undefined => [...parts].sort(bySize)[0];

// Custom. `net_area` of `geometry.py`, not clamped: one inset on a wall along the outline, another elsewhere.
function netArea(rings: Rings, outline: Rings, outlineInset: number, inset: number): number {
  const walls = outline.flatMap(edgesOf);
  let area = areaOf([rings]);
  for (const [index, ring] of rings.entries()) {
    const pieces = edgesOf(ring).flatMap((edge) => {
      // Set and sort: an outline corner two of its rings share must not leave a piece of no length.
      const cuts = new Map(outline.flat().filter((at) => onSegment(at, edge)).map((at) => [along(at, edge), at]));
      cuts.delete(0);
      cuts.delete(along(edge[1], edge));
      const points = [edge[0], ...[...cuts].sort(([a], [b]) => a - b).map(([, at]) => at), edge[1]];
      return points.slice(1).map((to, at) => {
        const from = points[at];
        const depth = walls.some((wall) => onSegment(from, wall) && onSegment(to, wall)) ? outlineInset : inset;
        const [x, y] = [to[0] - from[0], to[1] - from[1]];
        return { x, y, depth, length: lengthOf([from, to]) };
      });
    });
    const shortened = pieces.map(() => 0);
    pieces.forEach((piece, at) => {
      const after = (at + 1) % pieces.length;
      const next = pieces[after];
      area -= piece.depth * piece.length;
      const denominator = piece.length * next.length + piece.x * next.x + piece.y * next.y;
      if (denominator <= 0) return;
      const tanHalfTurn = (piece.x * next.y - piece.y * next.x) / denominator;
      area += piece.depth * next.depth * tanHalfTurn;
      shortened[at] += next.depth * tanHalfTurn;
      shortened[after] += piece.depth * tanHalfTurn;
    });
    // Every outer wall used up by its corners: the formula would multiply two negative widths.
    if (index === 0 && pieces.every(({ length }, at) => length <= shortened[at])) return 0;
  }
  return area;
}

// The floor within `half` of a wall: a rectangle around it that reaches `half` past each end.
const bandOf = (edge: LatticeEdge, half: number): Rings => {
  const [[x, y], [toX, toY]] = edge;
  const length = lengthOf(edge);
  const [dx, dy] = [((toX - x) / length) * half, ((toY - y) / length) * half];
  return [
    [
      [x - dx + dy, y - dy - dx],
      [toX + dx + dy, toY + dy - dx],
      [toX + dx - dy, toY + dy + dx],
      [x - dx - dy, y - dy + dx],
    ],
  ];
};

/**
 * Custom. Whether a shape has floor: a part wider than `minWidth`, and a net area as `net_area` of
 * `geometry.py` takes it, half an exterior wall along the outline and half an interior wall elsewhere.
 * With no `minWidth` any net area left counts.
 */
export function hasFloor(
  rings: Rings,
  { outline = [], unitsPerStep, minWidthUnits }: { outline?: Rings; unitsPerStep: number; minWidthUnits: number },
  minWidth = minWidthUnits,
): boolean {
  if (!minWidth) return netArea(rings, outline, minWidthUnits / 2, unitsPerStep / 2) > 0;
  const half = minWidth / 2;
  const { left, bottom, right, top } = boundsOf(rings.flat());
  if (Math.min(right - left, top - bottom) <= minWidth || netArea(rings, outline, half, unitsPerStep / 2) <= 0) return false;
  // The same inset on every wall says yes for most shapes; only a thin part makes it ask the difference.
  return netArea(rings, [], half, half) > 0 || subtract([rings], rings.flatMap(edgesOf).map((edge) => bandOf(edge, half))).length > 0;
}

// Custom. One cut that moves a wall in to the far end of a short edge, so no floor is added; undefined when
// there is none. Only a wall square to the short edge moves: an oblique cut leaves a new short edge, without end.
function trimCut(ring: readonly LatticePoint[], at: number): Rings | undefined {
  const corner = (offset: number) => ring[(at + offset + ring.length) % ring.length];
  const [before, start, end, after] = [corner(-1), corner(0), corner(1), corner(2)];
  const isSquareWall = (from: LatticePoint, to: LatticePoint) =>
    (from[0] === to[0] || from[1] === to[1]) &&
    Math.abs((to[0] - from[0]) * (end[0] - start[0]) + (to[1] - from[1]) * (end[1] - start[1])) < NOISE;
  const walls = [
    { from: before, to: start, farEnd: end },
    { from: end, to: after, farEnd: start },
  ];
  const cuts = walls.flatMap(({ from, to, farEnd }): Rings[] => {
    const length = lengthOf([from, to]);
    const [inwardX, inwardY] = [(from[1] - to[1]) / length, (to[0] - from[0]) / length];
    const depth = (farEnd[0] - from[0]) * inwardX + (farEnd[1] - from[1]) * inwardY;
    if (!isSquareWall(from, to) || depth <= NOISE) return [];
    const [dx, dy] = [inwardX * depth, inwardY * depth];
    return [oriented([[from, to, [to[0] + dx, to[1] + dy], [from[0] + dx, from[1] + dy]]])];
  });
  return cuts.sort((one, two) => areaOf([one]) - areaOf([two]))[0];
}

function firstTrimCut(parts: readonly Rings[], step: number): Rings | undefined {
  for (const ring of parts.flat()) {
    for (const [at, [from, to]] of edgesOf(ring).entries()) {
      const cut = lengthOf([from, to]) < step - NOISE ? trimCut(ring, at) : undefined;
      if (cut) return cut;
    }
  }
  return undefined;
}

// Custom. The shape loses, never gains, until no edge is under one step or nothing more can be cut.
export function trimmed(rings: Rings, step: number): Rings[] {
  let parts = [rings];
  for (let turn = 0; turn < TRIM_LIMIT; turn++) {
    const cut = firstTrimCut(parts, step);
    if (!cut) return parts;
    parts = subtract(parts, [cut]);
  }
  return parts;
}

// Custom. Whether the points where rings touch split the inside: a cycle of rings and touch points.
function touchesSplit(rings: Rings): boolean {
  const parent = new Map<string, string>();
  const root = (node: string): string => (parent.has(node) ? root(parent.get(node)!) : node);
  const seen = new Set<string>();
  return rings.some((ring, index) =>
    rings.slice(index + 1).some((other, offset) => {
      const touches = [
        ...ring.filter((corner) => edgesOf(other).some((edge) => onSegment(corner, edge))),
        ...other.filter((corner) => edgesOf(ring).some((edge) => onSegment(corner, edge))),
      ];
      return touches.some((touch) =>
        [index, index + 1 + offset].some((which) => {
          const incidence = `${which} ${touch}`;
          if (seen.has(incidence)) return false;
          seen.add(incidence);
          const [a, b] = [root(`ring ${which}`), root(`point ${touch}`)];
          if (a === b) return true;
          parent.set(a, b);
          return false;
        }),
      );
    }),
  );
}

/**
 * Custom. Whether rings pass `validate_lattice_polygon` of the integration. Known limits: neither its corner
 * maximum nor a hole outside the outer ring is checked; a difference cannot make such a hole.
 */
export function isStorable(rings: Rings, step: number): boolean {
  const ringIsStorable = (ring: readonly LatticePoint[]) =>
    ring.length >= 3 &&
    isSimpleRing(ring) &&
    ring.every((corner, at) => {
      const [previous, next] = [ring[(at + ring.length - 1) % ring.length], ring[(at + 1) % ring.length]];
      const [ux, uy, wx, wy] = [corner[0] - previous[0], corner[1] - previous[1], next[0] - corner[0], next[1] - corner[1]];
      const dot = ux * wx + uy * wy;
      return ux * ux + uy * uy >= step * step && !(dot < 0 && 2 * dot * dot > (ux * ux + uy * uy) * (wx * wx + wy * wy));
    });
  const apart = rings.every((ring, index) =>
    rings.slice(index + 1).every((other) =>
      edgesOf(ring).every((a) => edgesOf(other).every((b) => !properlyCross(a, b) && !overlapAlong(a, b))),
    ),
  );
  return rings.every(ringIsStorable) && apart && !touchesSplit(rings);
}

// Custom. The same rings whatever corner each starts at.
const signature = (rings: Rings) =>
  rings
    .map((ring) => {
      const corners = ring.map(String);
      const first = corners.indexOf([...corners].sort()[0]);
      return [...corners.slice(first), ...corners.slice(0, first)].join(" ");
    })
    .sort()
    .join("|");

/** Whether two shapes are the same rings, whatever corner each starts at. */
export const sameShape = (one: Rings, other: Rings) => signature(one) === signature(other);
