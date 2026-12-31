"""Keeps spatial data in step with the area and floor registries and answers queries.

Known limits: stored footprints are not validated again; the site centre is wrong across the
antimeridian; a lost registry that again holds one stored area or floor drops the others; a store
without an origin that gets a new outline and bearing in one write is read on the new default
origin.
"""

from __future__ import annotations

import hashlib
import logging
from typing import Any, NamedTuple, TypedDict

from homeassistant.components.websocket_api import ERR_INVALID_FORMAT
from homeassistant.const import EVENT_CORE_CONFIG_UPDATE
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import floor_registry as fr
from homeassistant.helpers.json import json_bytes_sorted
from homeassistant.util.unit_system import US_CUSTOMARY_SYSTEM

from .const import (
    BOT_SPACE,
    DEFAULT_FLOOR_HEIGHT_M,
    ERR_OUTSIDE_OUTLINE,
    EVENT_SPATIAL_UPDATED,
    JSONFG_CORE,
    JSONFG_TYPES_SCHEMAS,
    LATTICE_UNITS_PER_STEP,
    METRIC_GRID,
    MIN_SHARED_EDGE_M,
    REV_LENGTH,
    US_CUSTOMARY_GRID,
    WRITABLE_ROOM_PROPERTIES,
    WRITABLE_SITE_FIELDS,
    UnitGrid,
)
from .geometry import (
    OutlineRelation,
    Ring,
    SiteFrame,
    contains,
    net_area,
    outline_relation,
    shared_edge_length,
    validate_lattice_polygon,
)
from .store import AreaSpatial, Site, SpatialStore, default_origin, new_area

_LOGGER = logging.getLogger(__name__)


class SiteFrameView(TypedDict):
    origin: list[float]
    bearing_deg: float
    unit_m: float
    units_per_step: int
    to_lattice: list[list[float]]


class SiteView(TypedDict):
    lon: float
    lat: float
    bearing_deg: float | None
    origin: list[float] | None
    outline: dict[str, Any] | None
    rev: str
    frame: SiteFrameView


class _SiteGeometry(NamedTuple):
    frame: SiteFrame
    grid: UnitGrid
    outline: list[Ring] | None


class _Footprint(NamedTuple):
    corners: list[Ring]
    geometry: dict[str, Any]
    net_m2: float
    facade_m: float
    relation: OutlineRelation | None


def content_rev(entry: AreaSpatial | Site) -> str:
    return hashlib.sha256(json_bytes_sorted(entry)).hexdigest()[:REV_LENGTH]


def _exterior_inset(grid: UnitGrid, on_facade_override: bool | None) -> int:
    return grid.interior_inset_units if on_facade_override is False else grid.exterior_inset_units


def _measure(
    polygon: dict[str, Any], on_facade_override: bool | None, site: _SiteGeometry
) -> _Footprint:
    grid, outline = site.grid, site.outline
    corners = site.frame.snap(polygon)
    exterior_inset = _exterior_inset(grid, on_facade_override)
    unit_m = float(grid.lattice_unit_m)
    return _Footprint(
        corners,
        site.frame.to_polygon(corners),
        net_area(corners, outline, grid.interior_inset_units, exterior_inset) * unit_m * unit_m,
        shared_edge_length(corners, outline) * unit_m if outline else 0.0,
        outline_relation(corners, outline) if outline else None,
    )


def change_refusal(
    stored: dict[str, list[Ring]],
    written: dict[str, list[Ring] | None],
    outline: list[Ring] | None,
    on_facade_overrides: dict[str, bool | None],
    grid: UnitGrid,
    *,
    outline_written: bool,
) -> tuple[str, str] | None:
    footprints_set = {
        area_id: corners for area_id, corners in written.items() if corners is not None
    }
    to_validate = list(footprints_set.items())
    if outline_written and outline is not None:
        to_validate.append(("outline", outline))
    for name, corners in to_validate:
        try:
            validate_lattice_polygon(corners)
        except ValueError as err:
            return ERR_INVALID_FORMAT, f"{err} ({name})"

    rooms_after = {
        **{area_id: c for area_id, c in stored.items() if area_id not in written},
        **footprints_set,
    }
    checked = rooms_after if outline_written else footprints_set
    if outline is not None and (
        beyond := sorted(
            area_id
            for area_id, corners in checked.items()
            if outline_relation(corners, outline) == "crossing"
        )
    ):
        return ERR_OUTSIDE_OUTLINE, f"Beyond the building outline: {', '.join(beyond)}"
    if empty := sorted(
        area_id
        for area_id, corners in footprints_set.items()
        if net_area(
            corners,
            outline,
            grid.interior_inset_units,
            _exterior_inset(grid, on_facade_overrides.get(area_id)),
        )
        <= 0
    ):
        return ERR_INVALID_FORMAT, f"No net area: {', '.join(empty)}"
    return None


def floors_above(floor_id: str | None, levels: dict[str, int | None]) -> list[str]:
    if (base_level := levels.get(floor_id) if floor_id else None) is None:
        return []
    above = sorted(
        (level, other_id)
        for other_id, level in levels.items()
        if level is not None and level > base_level
    )
    return [other_id for _, other_id in above]


def occupied_floor_ids(
    floor_id: str | None, floors_up: int, levels: dict[str, int | None]
) -> list[str]:
    if floor_id is None:
        return []
    return [floor_id, *floors_above(floor_id, levels)[:floors_up]]


class SpatialCoordinator:
    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self.store = SpatialStore(hass)
        self._unsubscribe: list[Any] = []
        self._footprint_cache: dict[str, _Footprint] = {}
        self.card_url = ""

    async def async_setup(self) -> None:
        await self.store.async_load()
        self._footprint_cache.clear()
        self._drop_removed_while_unloaded()
        self._unsubscribe = [
            self.hass.bus.async_listen(ar.EVENT_AREA_REGISTRY_UPDATED, self._async_area_updated),
            self.hass.bus.async_listen(fr.EVENT_FLOOR_REGISTRY_UPDATED, self._async_floor_updated),
            self.hass.bus.async_listen(EVENT_CORE_CONFIG_UPDATE, self._async_core_config_updated),
        ]

    def _drop_removed_while_unloaded(self) -> None:
        areas, floors = ar.async_get(self.hass), fr.async_get(self.hass)
        gone_areas = [i for i in self.store.areas if areas.async_get_area(i) is None]
        gone_floors = [i for i in self.store.floors if floors.async_get_floor(i) is None]
        area_registry_was_rebuilt = len(gone_areas) == len(self.store.areas)
        if area_registry_was_rebuilt:
            gone_areas = []
        floor_registry_was_rebuilt = len(gone_floors) == len(self.store.floors)
        if floor_registry_was_rebuilt:
            gone_floors = []
        for area_id in gone_areas:
            del self.store.areas[area_id]
        for floor_id in gone_floors:
            del self.store.floors[floor_id]
        if gone_areas or gone_floors:
            _LOGGER.warning(
                "Dropped the data of removed areas %s and floors %s", gone_areas, gone_floors
            )
            self.store.async_schedule_save()

    async def async_teardown(self) -> None:
        for unsubscribe in self._unsubscribe:
            unsubscribe()
        self._unsubscribe = []
        await self.store.async_flush()

    @callback
    def _async_area_updated(self, event: Event[ar.EventAreaRegistryUpdatedData]) -> None:
        if event.data["action"] == "remove" and event.data["area_id"] in self.store.areas:
            del self.store.areas[event.data["area_id"]]
            self._changed()
        else:
            self.hass.bus.async_fire(EVENT_SPATIAL_UPDATED)

    @callback
    def _async_floor_updated(self, event: Event[fr.EventFloorRegistryUpdatedData]) -> None:
        if event.data["action"] == "remove" and event.data["floor_id"] in self.store.floors:
            del self.store.floors[event.data["floor_id"]]
            self._changed()
        else:
            self.hass.bus.async_fire(EVENT_SPATIAL_UPDATED)

    @callback
    def _async_core_config_updated(self, event: Event) -> None:
        self._footprint_cache.clear()
        self.hass.bus.async_fire(EVENT_SPATIAL_UPDATED)

    def _changed(self) -> None:
        self._footprint_cache.clear()
        self.store.async_schedule_save()
        self.hass.bus.async_fire(EVENT_SPATIAL_UPDATED)

    def area_rev(self, area_id: str) -> str | None:
        entry = self.store.areas.get(area_id)
        return content_rev(entry) if entry is not None else None

    def site_rev(self) -> str:
        return content_rev(self.store.site)

    def conflicts(
        self, expected_area_revs: dict[str, str | None], expected_site_rev: str | None
    ) -> list[str]:
        changed = sorted(
            area_id
            for area_id, expected in expected_area_revs.items()
            if self.area_rev(area_id) != expected
        )
        if expected_site_rev is not None and self.site_rev() != expected_site_rev:
            changed.append("site")
        return changed

    def _site_after(self, site_fields: dict[str, Any]) -> Site:
        site = self.store.site.copy()
        for key in WRITABLE_SITE_FIELDS:
            if key in site_fields:
                site[key] = site_fields[key]
        if site["origin"] is None and "origin" not in site_fields:
            site["origin"] = default_origin(self.hass, site, self.store.areas)
        return site

    def _site_geometry(self, site: Site) -> _SiteGeometry:
        grid = US_CUSTOMARY_GRID if self.hass.config.units is US_CUSTOMARY_SYSTEM else METRIC_GRID
        frame = SiteFrame(
            site["origin"] or default_origin(self.hass, site, self.store.areas),
            site["bearing_deg"] or 0.0,
            grid.lattice_unit_m,
        )
        outline = frame.snap(site["outline"]) if site["outline"] else None
        return _SiteGeometry(frame, grid, outline)

    def _realigned(self, site_fields: dict[str, Any]) -> tuple[Site, dict[str, dict[str, Any]]]:
        site_after = self._site_after(site_fields)
        polygons = {area_id: entry["polygon"] for area_id, entry in self.store.areas.items()}
        old = self._site_geometry(self.store.site).frame
        old_origin = old.lattice_transform()[0]
        new = SiteFrame(
            site_fields.get("origin") or old_origin, site_after["bearing_deg"] or 0.0, old.unit_m
        )
        if (new.lattice_transform()[0], new.bearing_deg) == (old_origin, old.bearing_deg):
            return site_after, polygons
        if site_after["outline"] and "outline" not in site_fields:
            site_after["outline"] = old.realigned(site_after["outline"], new)
        return site_after, {
            area_id: old.realigned(polygon, new) for area_id, polygon in polygons.items()
        }

    def change_problem(
        self,
        polygons: dict[str, dict[str, Any] | None],
        site_fields: dict[str, Any],
        room_properties: dict[str, dict[str, Any]],
    ) -> tuple[str, str] | None:
        site_after, stored = self._realigned(site_fields)
        site = self._site_geometry(site_after)
        outline_written = site_fields.get("outline") is not None
        return change_refusal(
            {area_id: site.frame.snap(polygon) for area_id, polygon in stored.items()}
            if outline_written
            else {},
            {
                area_id: site.frame.snap(polygon) if polygon is not None else None
                for area_id, polygon in polygons.items()
            },
            site.outline,
            {
                area_id: self._on_facade_override_after(area_id, room_properties)
                for area_id, polygon in polygons.items()
                if polygon is not None
            },
            site.grid,
            outline_written=outline_written,
        )

    def _on_facade_override_after(
        self, area_id: str, room_properties: dict[str, dict[str, Any]]
    ) -> bool | None:
        fields = room_properties.get(area_id, {})
        if "on_facade_override" in fields:
            override: bool | None = fields["on_facade_override"]
            return override
        entry = self.store.areas.get(area_id)
        return entry["on_facade_override"] if entry else None

    @callback
    def async_apply_change(
        self,
        polygons: dict[str, dict[str, Any] | None],
        site_fields: dict[str, Any],
        room_properties: dict[str, dict[str, Any]],
    ) -> dict[str, float]:
        site_after, stored = self._realigned(site_fields)
        self.store.site.update(site_after)
        for area_id, carried in stored.items():
            self.store.areas[area_id]["polygon"] = carried
        for area_id, polygon in polygons.items():
            if polygon is None:
                self.store.areas.pop(area_id, None)
            elif (entry := self.store.areas.get(area_id)) is not None:
                entry["polygon"] = polygon
            else:
                self.store.areas[area_id] = new_area(polygon)
        for area_id, fields in room_properties.items():
            entry = self.store.areas[area_id]
            for name in WRITABLE_ROOM_PROPERTIES:
                if name in fields:
                    entry[name] = fields[name]
        self._changed()
        return {
            area_id: self._area_m2(area_id)
            for area_id, polygon in polygons.items()
            if polygon is not None
        }

    @callback
    def async_update_floor(self, floor_id: str, fields: dict[str, float | None]) -> None:
        floor = self.store.floors.setdefault(floor_id, {"elevation_m": None, "height_m": None})
        for key in ("elevation_m", "height_m"):
            if key in fields:
                floor[key] = fields[key]
        self._changed()

    def _footprint(self, area_id: str) -> _Footprint:
        if (footprint := self._footprint_cache.get(area_id)) is None:
            data = self.store.areas[area_id]
            site = self._site_geometry(self.store.site)
            footprint = _measure(data["polygon"], data["on_facade_override"], site)
            self._footprint_cache[area_id] = footprint
        return footprint

    def _area_m2(self, area_id: str) -> float:
        return round(self._footprint(area_id).net_m2, 2)

    def get_site(self) -> SiteView:
        site = self._site_geometry(self.store.site)
        outline = site.frame.to_polygon(site.outline) if site.outline else None
        origin, to_lattice = site.frame.lattice_transform()
        rings = [
            self._footprint(area_id).geometry["coordinates"][0] for area_id in self.store.areas
        ]
        if not rings and outline:
            rings = [outline["coordinates"][0]]
        points = [position for ring in rings for position in ring]
        if not points:
            lon, lat = self.hass.config.longitude, self.hass.config.latitude
        else:
            lons, lats = [p[0] for p in points], [p[1] for p in points]
            lon, lat = (min(lons) + max(lons)) / 2, (min(lats) + max(lats)) / 2
        return {
            "lon": lon,
            "lat": lat,
            "bearing_deg": self.store.site["bearing_deg"],
            "origin": self.store.site["origin"],
            "outline": outline,
            "rev": self.site_rev(),
            "frame": {
                "origin": origin,
                "bearing_deg": site.frame.bearing_deg,
                "unit_m": float(site.grid.lattice_unit_m),
                "units_per_step": LATTICE_UNITS_PER_STEP,
                "to_lattice": to_lattice,
            },
        }

    def _floor_of(self, area_id: str) -> str | None:
        area = ar.async_get(self.hass).async_get_area(area_id)
        return area.floor_id if area else None

    def _floor_bounds(self, floor_id: str | None) -> tuple[float, float]:
        floor = fr.async_get(self.hass).async_get_floor(floor_id) if floor_id else None
        stored = self.store.floors.get(floor_id) if floor_id else None
        level = floor.level if floor and floor.level is not None else 0
        elevation = stored["elevation_m"] if stored else None
        height = stored["height_m"] if stored else None
        base = elevation if elevation is not None else level * DEFAULT_FLOOR_HEIGHT_M
        return base, base + (height if height is not None else DEFAULT_FLOOR_HEIGHT_M)

    def _floor_levels(self) -> dict[str, int | None]:
        return {
            floor.floor_id: floor.level for floor in fr.async_get(self.hass).async_list_floors()
        }

    def max_floors_up(self, area_id: str) -> int:
        return len(floors_above(self._floor_of(area_id), self._floor_levels()))

    def has_footprint(self, area_id: str) -> bool:
        return area_id in self.store.areas

    def _floor_ids(self, area_id: str, data: AreaSpatial) -> list[str]:
        return occupied_floor_ids(self._floor_of(area_id), data["floors_up"], self._floor_levels())

    def _floor_ids_or_site_level(self, area_id: str, data: AreaSpatial) -> set[str | None]:
        return set(self._floor_ids(area_id, data)) or {None}

    def _on_facade(self, area_id: str) -> bool:
        if (override := self.store.areas[area_id]["on_facade_override"]) is not None:
            return override
        return self._footprint(area_id).facade_m >= MIN_SHARED_EDGE_M

    def _is_external(self, area_id: str) -> bool:
        return self._footprint(area_id).relation == "outside"

    def get_geojson(self, floor_id: str | None = None) -> dict[str, Any]:
        area_registry = ar.async_get(self.hass)
        floor_registry = fr.async_get(self.hass)
        features = []
        for area_id, data in self.store.areas.items():
            floor_ids = self._floor_ids(area_id, data)
            if floor_id and floor_id not in floor_ids:
                continue
            area = area_registry.async_get_area(area_id)
            area_floor_id = area.floor_id if area else None
            floor = floor_registry.async_get_floor(area_floor_id) if area_floor_id else None
            base, _ = self._floor_bounds(area_floor_id)
            _, top = self._floor_bounds(floor_ids[-1] if floor_ids else None)
            features.append(
                {
                    "type": "Feature",
                    "id": area_id,
                    "featureType": BOT_SPACE,
                    "geometry": self._footprint(area_id).geometry,
                    "properties": {
                        "area_id": area_id,
                        "name": area.name if area else area_id,
                        "floor_id": area_floor_id,
                        "level": floor.level if floor else None,
                        "area_m2": self._area_m2(area_id),
                        "base_m": base,
                        "top_m": top,
                        "floors_up": data["floors_up"],
                        "floor_ids": floor_ids,
                        "on_facade_override": data["on_facade_override"],
                        "on_facade": self._on_facade(area_id),
                        "is_external": self._is_external(area_id),
                        "rev": content_rev(data),
                    },
                }
            )
        return {
            "type": "FeatureCollection",
            "conformsTo": [JSONFG_CORE, JSONFG_TYPES_SCHEMAS],
            "features": features,
        }

    def query_point(self, lon: float, lat: float, floor_id: str | None = None) -> str | None:
        point = self._site_geometry(self.store.site).frame.to_lattice_units(lon, lat)
        matches = [
            (footprint.net_m2, area_id)
            for area_id, data in self.store.areas.items()
            if (floor_id is None or floor_id in self._floor_ids(area_id, data))
            and contains((footprint := self._footprint(area_id)).corners, point)
        ]
        return min(matches)[1] if matches else None

    def adjacent_areas(self, area_id: str) -> list[str]:
        if (data := self.store.areas.get(area_id)) is None:
            return []
        levels = self._floor_ids_or_site_level(area_id, data)
        corners = self._footprint(area_id).corners
        unit_m = float(self._site_geometry(self.store.site).grid.lattice_unit_m)
        return sorted(
            other_id
            for other_id, other in self.store.areas.items()
            if other_id != area_id
            and not levels.isdisjoint(self._floor_ids_or_site_level(other_id, other))
            and shared_edge_length(corners, self._footprint(other_id).corners) * unit_m
            >= MIN_SHARED_EDGE_M
        )
