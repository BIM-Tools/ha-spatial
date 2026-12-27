"""Finds a house by its address, for owners whose house is not under Home Assistant's home.

Queries and results are personal data: nothing here logs them, keeps them after the
request, or puts them in an exception message. A search server is judged by the form of its
host, not by what the name resolves to.
"""

from __future__ import annotations

from asyncio import Lock, sleep
from collections.abc import Mapping
from ipaddress import ip_address
from time import monotonic
from typing import Any
from urllib.parse import urlsplit

from aiohttp import ClientError, ClientTimeout
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.util.hass_dict import HassKey

from .const import (
    ADDRESS_SEARCH_HALF_BOX_DEG,
    ADDRESS_SEARCH_INTERVAL_S,
    ADDRESS_SEARCH_LIMIT,
    ADDRESS_SEARCH_TIMEOUT_S,
    ADDRESS_SEARCH_USER_AGENT,
    CONF_ADDRESS_SEARCH_SERVER,
    DEFAULT_ADDRESS_SEARCH_SERVER,
    DOMAIN,
)

DATA_ADDRESS_SEARCH: HassKey[AddressSearch] = HassKey(f"{DOMAIN}_address_search")


def search_server(options: Mapping[str, Any]) -> str:
    server: str = options.get(CONF_ADDRESS_SEARCH_SERVER, DEFAULT_ADDRESS_SEARCH_SERVER)
    return server


def is_allowed_search_server(url: str) -> bool:
    if any(character.isspace() for character in url):
        return False
    try:
        parts = urlsplit(url)
        _raises_unless_port_is_numeric = parts.port
    except ValueError:
        return False
    host = parts.hostname
    if not host or parts.query or parts.fragment:
        return False
    if parts.scheme == "https":
        return True
    if parts.scheme != "http":
        return False
    try:
        address = ip_address(host)
    except ValueError:
        return host.endswith(".local") or "." not in host
    return address.is_private or address.is_loopback or address.is_link_local


class AddressSearchError(HomeAssistantError):
    pass


def parse_results(payload: Any) -> list[dict[str, Any]]:
    if not isinstance(payload, list):
        raise AddressSearchError("The search server gave an unreadable answer")
    places = []
    for entry in payload:
        try:
            place = {
                "label": str(entry["display_name"]),
                "lat": float(entry["lat"]),
                "lon": float(entry["lon"]),
                "bbox": None,
            }
        except KeyError, TypeError, ValueError:
            continue
        try:
            south, north, west, east = (float(value) for value in entry["boundingbox"])
            place["bbox"] = [west, south, east, north]
        except KeyError, TypeError, ValueError:
            pass
        places.append(place)
    return places


class AddressSearch:
    def __init__(self, hass: HomeAssistant) -> None:
        self._hass = hass
        self._one_request_at_a_time = Lock()
        self._last_request: float | None = None

    def _params(self, query: str) -> dict[str, str]:
        coarse_home_lon = round(self._hass.config.longitude, 1)
        coarse_home_lat = round(self._hass.config.latitude, 1)
        half = ADDRESS_SEARCH_HALF_BOX_DEG
        return {
            "q": query,
            "format": "jsonv2",
            "limit": str(ADDRESS_SEARCH_LIMIT),
            "accept-language": self._hass.config.language,
            "viewbox": (
                f"{coarse_home_lon - half},{coarse_home_lat + half},"
                f"{coarse_home_lon + half},{coarse_home_lat - half}"
            ),
        }

    async def async_search(self, query: str) -> list[dict[str, Any]]:
        async with self._one_request_at_a_time:
            if self._last_request is not None:
                wait = ADDRESS_SEARCH_INTERVAL_S - (monotonic() - self._last_request)
                if wait > 0:
                    await sleep(wait)
            try:
                return await self._async_request(query)
            finally:
                self._last_request = monotonic()

    async def _async_request(self, query: str) -> list[dict[str, Any]]:
        session = async_get_clientsession(self._hass)
        entries = self._hass.config_entries.async_entries(DOMAIN)
        server = search_server(entries[0].options if entries else {})
        try:
            async with session.get(
                f"{server}/search",
                params=self._params(query),
                headers={"User-Agent": ADDRESS_SEARCH_USER_AGENT},
                timeout=ClientTimeout(total=ADDRESS_SEARCH_TIMEOUT_S),
            ) as response:
                if response.status != 200:
                    raise AddressSearchError(
                        f"The search server answered with status {response.status}"
                    )
                payload = await response.json(content_type=None)
        except ClientError, TimeoutError:
            raise AddressSearchError("The search server could not be reached") from None
        except ValueError:
            raise AddressSearchError("The search server gave an unreadable answer") from None
        return parse_results(payload)


def address_search(hass: HomeAssistant) -> AddressSearch:
    if DATA_ADDRESS_SEARCH not in hass.data:
        hass.data[DATA_ADDRESS_SEARCH] = AddressSearch(hass)
    return hass.data[DATA_ADDRESS_SEARCH]
