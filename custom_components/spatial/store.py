"""Keeps footprints, floor dimensions and the site across restarts and upgrades."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypedDict

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.storage import Store

from .const import SAVE_DELAY_S, STORAGE_KEY, STORAGE_MINOR_VERSION, STORAGE_VERSION


class AreaSpatial(TypedDict):
    polygon: dict[str, Any]
    floors_up: int
    on_facade_override: bool | None


class FloorSpatial(TypedDict):
    elevation_m: float | None
    height_m: float | None


class Site(TypedDict):
    bearing_deg: float | None
    origin: list[float] | None
    outline: dict[str, Any] | None


class HomePin(TypedDict):
    answer: Literal["moved", "kept"]
    distance_m: float


class Onboarding(TypedDict):
    home_pin: HomePin | None


class SpatialData(TypedDict):
    site: Site
    floors: dict[str, FloorSpatial]
    areas: dict[str, AreaSpatial]
    onboarding: Onboarding


def default_origin(
    hass: HomeAssistant, site: Mapping[str, Any], areas: Mapping[str, Any]
) -> list[float]:
    if site["outline"]:
        return list(site["outline"]["coordinates"][0][0][:2])
    for area in areas.values():
        return list(area["polygon"]["coordinates"][0][0][:2])
    return [hass.config.longitude, hass.config.latitude]


def new_area(polygon: dict[str, Any]) -> AreaSpatial:
    return {"polygon": polygon, "floors_up": 0, "on_facade_override": None}


class _VersionedStore(Store[SpatialData]):
    async def _async_migrate_func(
        self, old_major_version: int, old_minor_version: int, old_data: dict[str, Any]
    ) -> dict[str, Any]:
        data = dict(old_data)
        if old_major_version == 1 and old_minor_version < 2:
            site = data.get("site") or {}
            data["site"] = {
                "bearing_deg": site.get("bearing_deg"),
                "origin": None,
                "outline": site.get("outline"),
            }
            data["areas"] = {
                area_id: new_area(area["polygon"])
                for area_id, area in (data.get("areas") or {}).items()
            }
            data["floors"] = {
                floor_id: {
                    "elevation_m": floor.get("elevation_m"),
                    "height_m": floor.get("height_m"),
                }
                for floor_id, floor in (data.get("floors") or {}).items()
            }
            data["onboarding"] = {"home_pin": None}
        if old_major_version == 1 and old_minor_version < 3:
            site = data["site"]
            if site["origin"] is None:
                data["site"] = {**site, "origin": default_origin(self.hass, site, data["areas"])}
        return data


class SpatialStore:
    def __init__(self, hass: HomeAssistant) -> None:
        self._store = _VersionedStore(
            hass,
            STORAGE_VERSION,
            STORAGE_KEY,
            minor_version=STORAGE_MINOR_VERSION,
            atomic_writes=True,
        )
        self.areas: dict[str, AreaSpatial] = {}
        self.floors: dict[str, FloorSpatial] = {}
        self.site: Site = {"bearing_deg": None, "origin": None, "outline": None}
        self.onboarding: Onboarding = {"home_pin": None}
        self._dirty = False

    async def async_load(self) -> None:
        if (data := await self._store.async_load()) is None:
            return
        self.areas = data["areas"]
        self.floors = data["floors"]
        self.site = data["site"]
        self.onboarding = data["onboarding"]

    def _take_pending_data(self) -> SpatialData:
        self._dirty = False
        return {
            "site": self.site,
            "floors": self.floors,
            "areas": self.areas,
            "onboarding": self.onboarding,
        }

    @callback
    def async_schedule_save(self) -> None:
        self._dirty = True
        self._store.async_delay_save(self._take_pending_data, SAVE_DELAY_S)

    async def async_flush(self) -> None:
        if self._dirty:
            await self._store.async_save(self._take_pending_data())
