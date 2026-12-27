"""Proves footprints are read on the site lattice, walls on its axes, the outline a limit."""

from typing import Any

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import floor_registry as fr
from pytest_homeassistant.common import MockConfigEntry, async_capture_events
from pytest_homeassistant.typing import WebSocketGenerator

from custom_components.spatial.const import DOMAIN, EVENT_SPATIAL_UPDATED, METRIC_GRID
from custom_components.spatial.geometry import SiteFrame

from .common import FRAME, call, lonlat, rect, setup_entry

OUTLINE = rect(0, 0, 10, 10)


@pytest.fixture(autouse=True)
async def setup_integration(hass: HomeAssistant) -> MockConfigEntry:
    ground = fr.async_get(hass).async_create("Ground floor", level=0)
    areas = ar.async_get(hass)
    areas.async_create("Kitchen", floor_id=ground.floor_id)
    areas.async_create("Hall", floor_id=ground.floor_id)
    areas.async_create("Garden", floor_id=ground.floor_id)
    return await setup_entry(hass)


async def _write(client: Any, **command: Any) -> dict[str, Any]:
    return await call(client, type="spatial/area/update_geometries", **command)


async def _features(client: Any) -> dict[str, dict[str, Any]]:
    msg = await call(client, type="spatial/geojson")
    return {feature["id"]: feature for feature in msg["result"]["features"]}


def polygon(*corners: tuple[float, float]) -> dict[str, Any]:
    return {"type": "Polygon", "coordinates": [[lonlat(x, y) for x, y in (*corners, corners[0])]]}


def notched(stub: float) -> dict[str, Any]:
    return polygon((0, 0), (4, 0), (4, 3), (stub, 3), (stub, 3 - stub), (0, 3 - stub))


SPIKED_OUTLINE = polygon((0, 0), (10, 0), (0, 9.9))


async def test_a_fresh_site_can_be_drawn_on_before_align(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    await hass.config.async_update(longitude=lonlat(-3, -2)[0], latitude=lonlat(-3, -2)[1])
    client = await hass_ws_client(hass)

    msg = await _write(client, areas={"kitchen": rect(0, 0, 4, 3)})

    assert msg["result"]["area_m2"] == {"kitchen": 11.31}
    site = (await call(client, type="spatial/site"))["result"]
    assert (site["origin"], site["bearing_deg"]) == (
        [hass.config.longitude, hass.config.latitude],
        None,
    )


async def test_first_write_puts_the_origin_on_the_outline(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    client = await hass_ws_client(hass)
    msg = await _write(client, site={"bearing_deg": 10.0, "outline": rect(2, 3, 10, 10)})
    assert msg["success"], msg
    assert (await call(client, type="spatial/site"))["result"]["origin"] == lonlat(2, 3)


async def test_cleared_origin_reads_on_the_default_one(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    client = await hass_ws_client(hass)
    await _write(client, site=FRAME, areas={"kitchen": rect(0, 0, 4, 3)})

    assert (await call(client, type="spatial/site/update", origin=None))["success"]

    assert (await call(client, type="spatial/site"))["result"]["origin"] is None
    assert (await _features(client))["kitchen"]["properties"]["area_m2"] == 11.31
    lon, lat = lonlat(1, 1)
    msg = await call(client, type="spatial/query_point", lon=lon, lat=lat)
    assert msg["result"] == {"area_id": "kitchen"}


async def test_unit_switch_reads_on_the_new_grid(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    client = await hass_ws_client(hass)
    await hass.config.async_update(unit_system="us_customary")
    msg = await _write(client, site=FRAME, areas={"kitchen": rect(0, 0, 3.048, 2.4384)})
    inch_m = 0.0254
    assert msg["result"]["area_m2"] == {"kitchen": round(116 * inch_m * 92 * inch_m, 2)}
    events = async_capture_events(hass, EVENT_SPATIAL_UPDATED)

    await hass.config.async_update(unit_system="metric")
    await hass.async_block_till_done()

    assert events
    assert (await _features(client))["kitchen"]["properties"]["area_m2"] == round(2.95 * 2.35, 2)


async def test_frame_and_rooms_in_one_write(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    client = await hass_ws_client(hass)
    msg = await _write(
        client, site={**FRAME, "outline": OUTLINE}, areas={"kitchen": rect(0, 0, 5, 4)}
    )
    assert msg["success"], msg
    assert msg["result"]["area_m2"] == {"kitchen": pytest.approx(4.8 * 3.8)}


async def test_reads_are_on_the_lattice_and_storage_keeps_the_written_coordinates(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
    setup_integration: MockConfigEntry,
) -> None:
    client = await hass_ws_client(hass)
    site = {"origin": lonlat(0.123, 0.456), "bearing_deg": 71.5}
    written = polygon((1.0012, 1.0034), (5.0071, 1.0029), (5.0063, 4.0088), (1.0041, 4.0013))
    outline = polygon((-0.0049, -0.0021), (10.0033, 0.0011), (9.9971, 9.9964), (0.0022, 10.0047))
    assert (await _write(client, site={**site, "outline": outline}))["success"]
    assert (await _write(client, areas={"kitchen": written}))["success"]

    frame = SiteFrame(site["origin"], site["bearing_deg"], METRIC_GRID.lattice_unit_m)
    read = (await _features(client))["kitchen"]["geometry"]
    assert read != written
    assert frame.to_polygon(frame.snap(read)) == read
    assert read == frame.to_polygon(frame.snap(written))
    read_outline = (await call(client, type="spatial/site"))["result"]["outline"]
    assert read_outline == frame.to_polygon(frame.snap(outline))

    assert await hass.config_entries.async_unload(setup_integration.entry_id)
    await hass.async_block_till_done()
    stored = hass_storage[DOMAIN]["data"]
    assert stored["areas"]["kitchen"]["polygon"] == written
    assert stored["site"]["outline"] == outline


async def test_new_frame_carries_the_plan(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    client = await hass_ws_client(hass)
    plan = {"kitchen": rect(0, 0, 5, 4), "hall": rect(5, 0, 8, 4), "garden": rect(10, 0, 14, 3)}
    await _write(client, site={**FRAME, "outline": OUTLINE}, areas=plan)
    before = await _features(client)
    site_before = (await call(client, type="spatial/site"))["result"]
    events = async_capture_events(hass, EVENT_SPATIAL_UPDATED)

    msg = await call(client, type="spatial/site/update", bearing_deg=33.0)
    await hass.async_block_till_done()

    assert msg["success"], msg
    assert len(events) == 1
    turned = await _features(client)
    for area_id, feature in before.items():
        assert turned[area_id]["geometry"] != feature["geometry"]
        for derived in ("area_m2", "on_facade", "is_external"):
            assert turned[area_id]["properties"][derived] == feature["properties"][derived]
    msg = await call(client, type="spatial/area/adjacent", area_id="kitchen")
    assert msg["result"] == {"area_ids": ["hall"]}
    assert (await call(client, type="spatial/site"))["result"]["outline"] != site_before["outline"]

    undo = {key: site_before[key] for key in ("bearing_deg", "origin", "outline")}
    assert (await _write(client, site=undo))["success"]

    assert await _features(client) == before
    assert (await call(client, type="spatial/site"))["result"] == site_before


async def test_shapes_written_with_a_new_frame_are_stored_as_sent(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    client = await hass_ws_client(hass)
    await _write(
        client,
        site={**FRAME, "outline": OUTLINE},
        areas={"kitchen": rect(0, 0, 5, 4), "hall": rect(5, 0, 8, 4)},
    )
    new = SiteFrame(FRAME["origin"], 33.0, METRIC_GRID.lattice_unit_m)
    hall = new.to_polygon([[(0, -360), (160, -360), (160, -200), (0, -200)]])
    outline = new.to_polygon([[(0, -400), (400, -400), (400, 0), (0, 0)]])

    msg = await _write(client, site={"bearing_deg": 33.0, "outline": outline}, areas={"hall": hall})

    assert msg["success"], msg
    features = await _features(client)
    assert features["hall"]["geometry"] == hall
    assert features["kitchen"]["properties"]["area_m2"] == pytest.approx(4.8 * 3.8)
    assert (await call(client, type="spatial/site"))["result"]["outline"] == outline


async def test_only_an_origin_given_moves_the_plan(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    client = await hass_ws_client(hass)
    await _write(client, site=FRAME, areas={"kitchen": rect(1, 1, 5, 4)})

    assert (await call(client, type="spatial/site/update", origin=lonlat(3, 4)))["success"]
    shifted = (await _features(client))["kitchen"]["geometry"]
    assert (await call(client, type="spatial/site/update", origin=None))["success"]
    cleared = (await _features(client))["kitchen"]["geometry"]

    for geometry in (shifted, cleared):
        for position, expected in zip(
            geometry["coordinates"][0], rect(4, 5, 8, 8)["coordinates"][0], strict=True
        ):
            assert position == pytest.approx(expected, abs=1e-9)


async def test_footprints_are_checked_as_snapped(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    client = await hass_ws_client(hass)
    await _write(client, site=FRAME)
    touches_itself_once_snapped = polygon((0, 0), (4, 0), (4, 3), (2.004, 0.003), (0, 3))

    msg = await _write(client, areas={"kitchen": touches_itself_once_snapped})

    assert msg["error"] == {"code": "invalid_format", "message": "A ring crosses itself (kitchen)"}


@pytest.mark.parametrize(
    "command",
    [
        {"type": "spatial/site/update", **FRAME, "outline": SPIKED_OUTLINE},
        {"type": "spatial/area/update_geometries", "site": {**FRAME, "outline": SPIKED_OUTLINE}},
    ],
    ids=["site_update", "update_geometries"],
)
async def test_bad_outline_is_named(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, command: dict[str, Any]
) -> None:
    client = await hass_ws_client(hass)
    msg = await call(client, **command)
    assert msg["error"] == {
        "code": "invalid_format",
        "message": "A corner must be between 45 and 315 degrees (outline)",
    }


@pytest.mark.parametrize(
    ("hall", "adjacent"),
    [
        (rect(4, 0, 6, 3), True),
        (rect(4, 2.5, 6, 6), True),
        (rect(4, 2.75, 6, 6), False),
        (rect(4.025, 0, 6, 3), False),
    ],
    ids=["whole_wall", "half_a_metre", "a_quarter_metre", "one_unit_apart"],
)
async def test_adjacency_is_exact_on_the_lattice(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, hall: dict[str, Any], adjacent: bool
) -> None:
    client = await hass_ws_client(hass)
    await _write(client, site=FRAME, areas={"kitchen": rect(0, 0, 4, 3), "hall": hall})

    msg = await call(client, type="spatial/area/adjacent", area_id="kitchen")
    assert msg["result"] == {"area_ids": ["hall"] if adjacent else []}


@pytest.mark.parametrize(
    ("room", "override", "area_m2", "on_facade"),
    [
        (rect(0, 0, 5, 4), None, 4.8 * 3.8, True),
        (rect(0, 0, 5, 4), False, 4.9 * 3.9, False),
        (rect(2, 2, 7, 6), True, 4.9 * 3.9, True),
        (rect(2, 0, 2.2, 4), None, 0.1 * 3.8, False),
        (rect(10, 0, 14, 3), None, 3.8 * 2.9, True),
    ],
    ids=["corner_room", "marked_off_the_facade", "marked_on_the_facade", "short_facade", "outdoor"],
)
async def test_facade_insets_follow_the_outline(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    room: dict[str, Any],
    override: bool | None,
    area_m2: float,
    on_facade: bool,
) -> None:
    client = await hass_ws_client(hass)
    msg = await _write(
        client,
        site={**FRAME, "outline": OUTLINE},
        areas={"garden": room},
        properties={"garden": {"on_facade_override": override}},
    )
    assert msg["success"], msg

    properties = (await _features(client))["garden"]["properties"]
    assert properties["area_m2"] == pytest.approx(area_m2, abs=0.005)
    assert properties["on_facade"] is on_facade


async def test_us_customary_minimum_edge(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    client = await hass_ws_client(hass)
    await hass.config.async_update(unit_system="us_customary")
    msg = await _write(client, site=FRAME, areas={"kitchen": notched(3 * 0.0254)})
    assert msg["error"] == {
        "code": "invalid_format",
        "message": "An edge must be at least one grid step (kitchen)",
    }
    msg = await _write(client, site=FRAME, areas={"kitchen": notched(0.1016)})
    assert msg["success"], msg


async def test_corners_on_a_straight_line_are_not_read(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    client = await hass_ws_client(hass)
    written = await _write(
        client, site=FRAME, areas={"kitchen": polygon((0, 0), (2, 0), (4, 0), (4, 3), (0, 3))}
    )
    written_read = (await _features(client))["kitchen"]
    clean = await _write(client, areas={"kitchen": polygon((0, 0), (4, 0), (4, 3), (0, 3))})

    assert written_read["geometry"] == (await _features(client))["kitchen"]["geometry"]
    assert written["result"]["area_m2"] == clean["result"]["area_m2"]
