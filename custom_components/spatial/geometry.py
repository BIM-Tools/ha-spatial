"""All measurement geometry, in pure Python, on the site's lattice, where equality is exact.

Custom where no source is cited (no compiled packages); lengths and areas are in lattice units.
Known limits: the frame is within 1 mm only for a few hundred metres; a point on an edge may fall
either way; net_area is approximate at diagonal corners and in parts narrower than their insets.
realigned may take either right angle at exactly 45 degrees, and does not bring back coordinates
written off the lattice, corners on a straight line or a third coordinate.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from fractions import Fraction
from itertools import combinations, pairwise
from numbers import Real
from typing import Any, Literal

from .const import LATTICE_UNITS_PER_STEP

type Point = tuple[float, float]
type Ring = list[Point]
type Segment = tuple[Point, Point]
type OutlineRelation = Literal["inside", "outside", "crossing"]

MAX_CORNERS_ON_EVENT_LOOP = 500

WGS84_SEMI_MAJOR_AXIS_M = 6378137.0
WGS84_ECCENTRICITY_SQUARED = (1 / 298.257223563) * (2 - 1 / 298.257223563)


def metres_per_degree(lat: float) -> tuple[float, float]:
    """Radii of curvature on the WGS84 ellipsoid, IOGP Guidance Note 7-2 (EPSG)."""
    sin_lat = math.sin(math.radians(lat))
    w = 1 - WGS84_ECCENTRICITY_SQUARED * sin_lat * sin_lat
    prime_vertical_radius = WGS84_SEMI_MAJOR_AXIS_M / math.sqrt(w)
    meridian_radius = (
        WGS84_SEMI_MAJOR_AXIS_M * (1 - WGS84_ECCENTRICITY_SQUARED) / (w * math.sqrt(w))
    )
    return (
        math.radians(prime_vertical_radius * math.cos(math.radians(lat))),
        math.radians(meridian_radius),
    )


class SiteFrame:
    def __init__(self, origin: Sequence[float], bearing_deg: float, unit_m: Fraction) -> None:
        self._lon0, self._lat0 = origin[0], origin[1]
        self._m_per_deg_lon, self._m_per_deg_lat = metres_per_degree(self._lat0)
        bearing = math.radians(bearing_deg)
        self._sin, self._cos = math.sin(bearing), math.cos(bearing)
        self.unit_m = unit_m
        self.bearing_deg = bearing_deg

    def to_lattice_units(self, lon: float, lat: float) -> Point:
        east = (lon - self._lon0) * self._m_per_deg_lon
        north = (lat - self._lat0) * self._m_per_deg_lat
        along = east * self._sin + north * self._cos
        across = -east * self._cos + north * self._sin
        return along / self.unit_m, across / self.unit_m

    def lattice_transform(self) -> tuple[list[float], list[list[float]]]:
        unit = float(self.unit_m)
        mlon, mlat = self._m_per_deg_lon, self._m_per_deg_lat
        return (
            [self._lon0, self._lat0],
            [
                [mlon * self._sin / unit, mlat * self._cos / unit],
                [-mlon * self._cos / unit, mlat * self._sin / unit],
            ],
        )

    def _snap(self, position: Sequence[float]) -> Point:
        along, across = self.to_lattice_units(position[0], position[1])
        return round(along), round(across)

    def to_wgs84(self, point: Point) -> list[float]:
        along = float(point[0] * self.unit_m)
        across = float(point[1] * self.unit_m)
        east = along * self._sin - across * self._cos
        north = along * self._cos + across * self._sin
        return [self._lon0 + east / self._m_per_deg_lon, self._lat0 + north / self._m_per_deg_lat]

    def snap(self, polygon: dict[str, Any]) -> list[Ring]:
        return [
            _corners([self._snap(position) for position in ring]) for ring in polygon["coordinates"]
        ]

    def to_polygon(self, rings: list[Ring]) -> dict[str, Any]:
        return {
            "type": "Polygon",
            "coordinates": [
                [self.to_wgs84(point) for point in [*corners, corners[0]]] for corners in rings
            ],
        }

    def realigned(self, polygon: dict[str, Any], new: SiteFrame) -> dict[str, Any]:
        rings = self.snap(polygon)
        for _ in range(round((new.bearing_deg - self.bearing_deg) / 90) % 4):
            rings = [[(-across, along) for along, across in ring] for ring in rings]
        return new.to_polygon(rings)


def _pnpoly(vertx: list[float], verty: list[float], testx: float, testy: float) -> bool:
    """Line-for-line port of PNPOLY, https://wrfranklin.org/Research/Short_Notes/pnpoly.html

    Copyright (c) 1970-2003, Wm. Randolph Franklin

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to
    deal in the Software without restriction, including without limitation the
    rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
    sell copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:
    1. Redistributions of source code must retain the above copyright notice,
       this list of conditions and the following disclaimers.
    2. Redistributions in binary form must reproduce the above copyright notice
       in the documentation and/or other materials provided with the
       distribution.
    3. The name of W. Randolph Franklin may not be used to endorse or promote
       products derived from this Software without specific prior written
       permission.
    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
    FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
    IN THE SOFTWARE.
    """
    nvert = len(vertx)
    c = False
    j = nvert - 1
    for i in range(nvert):
        if (verty[i] > testy) != (verty[j] > testy) and (
            testx < (vertx[j] - vertx[i]) * (testy - verty[i]) / (verty[j] - verty[i]) + vertx[i]
        ):
            c = not c
        j = i
    return c


def _direction(pi: Point, pj: Point, pk: Point) -> float:
    """Line-for-line port of DIRECTION, Cormen, Leiserson, Rivest and Stein,
    Introduction to Algorithms, 3rd edition (MIT Press, 2009), section 33.1; no licence.
    """
    return (pk[0] - pi[0]) * (pj[1] - pi[1]) - (pj[0] - pi[0]) * (pk[1] - pi[1])


def _on_segment(pi: Point, pj: Point, pk: Point) -> bool:
    """Line-for-line port of ON-SEGMENT, source in _direction."""
    return min(pi[0], pj[0]) <= pk[0] <= max(pi[0], pj[0]) and min(pi[1], pj[1]) <= pk[1] <= max(
        pi[1], pj[1]
    )


def _segments_intersect(p1: Point, p2: Point, p3: Point, p4: Point) -> bool:
    """Line-for-line port of SEGMENTS-INTERSECT, source in _direction."""
    d1 = _direction(p3, p4, p1)
    d2 = _direction(p3, p4, p2)
    d3 = _direction(p1, p2, p3)
    d4 = _direction(p1, p2, p4)
    if ((d1 > 0 and d2 < 0) or (d1 < 0 and d2 > 0)) and (  # noqa: SIM114
        (d3 > 0 and d4 < 0) or (d3 < 0 and d4 > 0)
    ):
        return True
    elif d1 == 0 and _on_segment(p3, p4, p1):  # noqa: SIM114
        return True
    elif d2 == 0 and _on_segment(p3, p4, p2):  # noqa: SIM114
        return True
    elif d3 == 0 and _on_segment(p1, p2, p3):  # noqa: SIM114
        return True
    elif d4 == 0 and _on_segment(p1, p2, p4):  # noqa: SIM103
        return True
    else:
        return False


def _segments_cross_properly(p1: Point, p2: Point, p3: Point, p4: Point) -> bool:
    """The first case of SEGMENTS-INTERSECT, source in _direction."""
    return (
        _direction(p3, p4, p1) * _direction(p3, p4, p2) < 0
        and _direction(p1, p2, p3) * _direction(p1, p2, p4) < 0
    )


def _longer_axis(first: Segment, second: Segment) -> int:
    widths = abs(first[1][0] - first[0][0]) + abs(second[1][0] - second[0][0])
    heights = abs(first[1][1] - first[0][1]) + abs(second[1][1] - second[0][1])
    return 0 if widths >= heights else 1


def _segments_cross_or_overlap(p1: Point, p2: Point, p3: Point, p4: Point) -> bool:
    if _segments_cross_properly(p1, p2, p3, p4):
        return True
    if _direction(p3, p4, p1) != 0 or _direction(p3, p4, p2) != 0:
        return False
    axis = _longer_axis((p1, p2), (p3, p4))
    return max(min(p1[axis], p2[axis]), min(p3[axis], p4[axis])) < min(
        max(p1[axis], p2[axis]), max(p3[axis], p4[axis])
    )


def _straight_through(previous: Point, corner: Point, following: Point) -> bool:
    ux, uy = corner[0] - previous[0], corner[1] - previous[1]
    wx, wy = following[0] - corner[0], following[1] - corner[1]
    return ux * wy - uy * wx == 0 and ux * wx + uy * wy > 0


def _corners(ring: Sequence[Sequence[float]]) -> Ring:
    distinct: Ring = []
    for x, y, *_ in ring[:-1]:
        if not distinct or distinct[-1] != (x, y):
            distinct.append((x, y))
    if len(distinct) > 1 and distinct[0] == distinct[-1]:
        distinct.pop()
    corners: Ring = []
    for point in distinct:
        while len(corners) > 1 and _straight_through(corners[-2], corners[-1], point):
            corners.pop()
        corners.append(point)
    while len(corners) > 2 and _straight_through(corners[-2], corners[-1], corners[0]):
        corners.pop()
    while len(corners) > 2 and _straight_through(corners[-1], corners[0], corners[1]):
        corners.pop(0)
    return corners


def _edges(rings: list[Ring]) -> list[Segment]:
    return [edge for corners in rings for edge in pairwise([*corners, corners[0]])]


def _on_edge(edge: Segment, point: Point) -> bool:
    return _direction(*edge, point) == 0 and _on_segment(*edge, point)


def _on_boundary(point: Point, edges: list[Segment]) -> bool:
    return any(_on_edge(edge, point) for edge in edges)


def _inside(point: Point, corners: Ring) -> bool:
    return _pnpoly([c[0] for c in corners], [c[1] for c in corners], *point)


def _midpoint(piece: Segment) -> Point:
    (x1, y1), (x2, y2) = piece
    return (x1 + x2) / 2, (y1 + y2) / 2


def _edge_pieces(edge: Segment, cut_points: Ring) -> list[Segment]:
    start, end = edge
    dx, dy = end[0] - start[0], end[1] - start[1]
    cuts = sorted(
        {point for point in cut_points if _on_edge(edge, point)} - {start, end},
        key=lambda point: (point[0] - start[0]) * dx + (point[1] - start[1]) * dy,
    )
    return list(pairwise([start, *cuts, end]))


def _touches_split_interior(ring_corners: list[Ring], ring_edges: list[list[Segment]]) -> bool:
    """OGC simple features: connected exactly when rings and their touch points form no cycle."""
    incidences: set[tuple[int, Point]] = set()
    for (a, corners_a), (b, corners_b) in combinations(enumerate(ring_corners), 2):
        touch_points = {p for p in corners_a if _on_boundary(p, ring_edges[b])} | {
            p for p in corners_b if _on_boundary(p, ring_edges[a])
        }
        incidences |= {(ring, p) for p in touch_points for ring in (a, b)}

    parent: dict[object, object] = {}

    def root(node: object) -> object:
        while parent.setdefault(node, node) != node:
            node = parent[node]
        return node

    for ring, point in incidences:
        ring_root, point_root = root(ring), root(point)
        if ring_root == point_root:
            return True
        parent[ring_root] = point_root
    return False


def _validate_hole_placement(ring_corners: list[Ring], ring_edges: list[list[Segment]]) -> None:
    shell_corners, *hole_corners = ring_corners
    shell_edges, *hole_edges = ring_edges
    for index, edges in enumerate(hole_edges):
        other_corners = [
            p for ring, corners in enumerate(ring_corners) if ring != index + 1 for p in corners
        ]
        probes = hole_corners[index] + [
            _midpoint(piece) for edge in edges for piece in _edge_pieces(edge, other_corners)
        ]
        for probe in probes:
            if not _on_boundary(probe, shell_edges) and not _inside(probe, shell_corners):
                raise ValueError("A hole must lie inside the outline")
            for other in range(len(hole_edges)):
                if (
                    other != index
                    and not _on_boundary(probe, hole_edges[other])
                    and _inside(probe, hole_corners[other])
                ):
                    raise ValueError("A hole must not lie inside another hole")


def validate_rings(ring_corners: list[Ring]) -> None:
    if any(len(corners) < 3 for corners in ring_corners):
        raise ValueError("A ring needs at least three corners")
    if sum(len(corners) for corners in ring_corners) > MAX_CORNERS_ON_EVENT_LOOP:
        raise ValueError(f"A polygon may have at most {MAX_CORNERS_ON_EVENT_LOOP} corners")
    ring_edges = [list(pairwise([*corners, corners[0]])) for corners in ring_corners]

    for edges in ring_edges:
        last = len(edges) - 1
        for i, j in combinations(range(len(edges)), 2):
            neighbours = j == i + 1 or (i == 0 and j == last)
            meet = _segments_cross_or_overlap if neighbours else _segments_intersect
            if meet(*edges[i], *edges[j]):
                raise ValueError("A ring crosses itself")

    for edges_a, edges_b in combinations(ring_edges, 2):
        if any(_segments_cross_or_overlap(*a, *b) for a in edges_a for b in edges_b):
            raise ValueError("Rings must not cross or share an edge")

    _validate_hole_placement(ring_corners, ring_edges)

    if _touches_split_interior(ring_corners, ring_edges):
        raise ValueError("Holes must not split the area")


def validate_lattice_polygon(ring_corners: list[Ring]) -> None:
    validate_rings(ring_corners)
    for corners in ring_corners:
        for previous, corner, following in zip(
            [corners[-1], *corners[:-1]], corners, [*corners[1:], corners[0]], strict=True
        ):
            ux, uy = corner[0] - previous[0], corner[1] - previous[1]
            wx, wy = following[0] - corner[0], following[1] - corner[1]
            if ux * ux + uy * uy < LATTICE_UNITS_PER_STEP**2:
                raise ValueError("An edge must be at least one grid step")
            dot = ux * wx + uy * wy
            turns_over_135_degrees = dot < 0 and 2 * dot * dot > (ux * ux + uy * uy) * (
                wx * wx + wy * wy
            )
            if turns_over_135_degrees:
                raise ValueError("A corner must be between 45 and 315 degrees")


def validate_polygon(value: Any) -> dict[str, Any]:
    """RFC 7946 sections 3.1.6 and 4."""
    if not isinstance(value, dict) or value.get("type") != "Polygon":
        raise ValueError("Expected a GeoJSON Polygon")
    rings = value.get("coordinates")
    if not isinstance(rings, list) or not rings:
        raise ValueError("A polygon needs at least one ring")
    for ring in rings:
        if not isinstance(ring, list) or len(ring) < 4:
            raise ValueError("A ring needs at least four positions")
        for position in ring:
            if (
                not isinstance(position, list)
                or len(position) not in (2, 3)
                or not all(isinstance(c, Real) and not isinstance(c, bool) for c in position)
            ):
                raise ValueError("A position must be [longitude, latitude]")
            if not (-180 <= position[0] <= 180 and -90 <= position[1] <= 90):
                raise ValueError("Coordinates must be WGS84 longitude and latitude")
        if ring[0] != ring[-1]:
            raise ValueError("A ring must be closed")
    return value


def _twice_signed_area(corners: Ring) -> float:
    return sum(x1 * y2 - x2 * y1 for (x1, y1), (x2, y2) in pairwise([*corners, corners[0]]))


def _interior_on_the_left(ring_corners: list[Ring]) -> list[Ring]:
    return [
        corners if (_twice_signed_area(corners) > 0) == (index == 0) else corners[::-1]
        for index, corners in enumerate(ring_corners)
    ]


def contains(ring_corners: list[Ring], point: Point) -> bool:
    inside = False
    for corners in ring_corners:
        if _inside(point, corners):
            inside = not inside
    return inside


def shared_edge_length(rings_a: list[Ring], rings_b: list[Ring]) -> float:
    total = 0.0
    edges_b = _edges(rings_b)
    for start, end in _edges(rings_a):
        dx, dy = end[0] - start[0], end[1] - start[1]
        squared_length = dx * dx + dy * dy
        for b1, b2 in edges_b:
            if _direction(start, end, b1) != 0 or _direction(start, end, b2) != 0:
                continue
            along = [(x - start[0]) * dx + (y - start[1]) * dy for x, y in (b1, b2)]
            overlap = min(squared_length, max(along)) - max(0, min(along))
            if overlap > 0:
                total += overlap / math.sqrt(squared_length)
    return total


def _pieces_with_insets(
    corners: Ring, outline: list[Ring] | None, interior_inset: int, exterior_inset: int
) -> list[tuple[Segment, int]]:
    outline_edges = _edges(outline) if outline else []
    outline_corners = [point for ring in outline or [] for point in ring]
    return [
        (
            piece,
            exterior_inset
            if any(_on_edge(edge, piece[0]) and _on_edge(edge, piece[1]) for edge in outline_edges)
            else interior_inset,
        )
        for edge in pairwise([*corners, corners[0]])
        for piece in _edge_pieces(edge, outline_corners)
    ]


def net_area(
    room: list[Ring], outline: list[Ring] | None, interior_inset: int, exterior_inset: int
) -> float:
    """Steiner per edge: A - sum(d_i L_i) + sum(d_in d_out tan(theta / 2)), theta the turn."""
    twice_gross = 0.0
    removed = 0.0
    corner_terms = 0.0
    for index, corners in enumerate(_interior_on_the_left(room)):
        twice_gross += _twice_signed_area(corners)
        pieces = _pieces_with_insets(corners, outline, interior_inset, exterior_inset)
        lengths = [math.hypot(end[0] - start[0], end[1] - start[1]) for (start, end), _ in pieces]
        shortened = [0.0] * len(pieces)
        for k, (((start, end), inset), ((_, following), next_inset)) in enumerate(
            pairwise([*pieces, pieces[0]])
        ):
            ux, uy = end[0] - start[0], end[1] - start[1]
            wx, wy = following[0] - end[0], following[1] - end[1]
            removed += inset * lengths[k]
            denominator = math.sqrt((ux * ux + uy * uy) * (wx * wx + wy * wy)) + ux * wx + uy * wy
            does_not_fold_back = denominator > 0
            if does_not_fold_back:
                tan_half_turn = (ux * wy - uy * wx) / denominator
                corner_terms += inset * next_inset * tan_half_turn
                shortened[k] += next_inset * tan_half_turn
                shortened[(k + 1) % len(pieces)] += inset * tan_half_turn
        corners_use_up_every_outer_edge = index == 0 and all(
            length <= used for length, used in zip(lengths, shortened, strict=True)
        )
        if corners_use_up_every_outer_edge:
            return 0.0
    gross = twice_gross / 2
    return min(max(gross - removed + corner_terms, 0.0), gross)


def _is_inside_outline(piece: Segment, outline: list[Ring], outline_edges: list[Segment]) -> bool:
    middle = _midpoint(piece)
    for edge in outline_edges:
        if _on_edge(edge, middle):
            (x1, y1), (x2, y2) = piece
            (ex1, ey1), (ex2, ey2) = edge
            return (x2 - x1) * (ex2 - ex1) + (y2 - y1) * (ey2 - ey1) > 0
    return contains(outline, middle)


def outline_relation(room: list[Ring], outline: list[Ring]) -> OutlineRelation:
    room = _interior_on_the_left(room)
    outline = _interior_on_the_left(outline)
    room_edges, outline_edges = _edges(room), _edges(outline)
    if any(_segments_cross_properly(*a, *b) for a in room_edges for b in outline_edges):
        return "crossing"
    room_corners = [point for corners in room for point in corners]
    for edge in outline_edges:
        for piece in _edge_pieces(edge, room_corners):
            middle = _midpoint(piece)
            if not _on_boundary(middle, room_edges) and contains(room, middle):
                return "crossing"
    outline_corners = [point for corners in outline for point in corners]
    first_piece = _edge_pieces(room_edges[0], outline_corners)[0]
    return "inside" if _is_inside_outline(first_piece, outline, outline_edges) else "outside"
