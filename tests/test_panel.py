"""Proves the panel and the card are registered and versioned for the browser."""

from pathlib import Path
from typing import Any

import pytest
from homeassistant.components.frontend import DATA_EXTRA_MODULE_URL
from homeassistant.core import HomeAssistant
from pytest_homeassistant.common import MockUser
from pytest_homeassistant.typing import WebSocketGenerator

import custom_components.spatial
from custom_components.spatial.const import PANEL_URL_PATH, STATIC_URL

from .common import call, setup_entry


async def panels_for_user(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> dict[str, Any]:
    msg = await call(await hass_ws_client(hass), type="get_panels")
    assert msg["success"], msg
    panels: dict[str, Any] = msg["result"]
    return panels


async def test_panel_for_admins_in_the_sidebar(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    await setup_entry(hass)

    panel = (await panels_for_user(hass, hass_ws_client))[PANEL_URL_PATH]
    assert panel["require_admin"]
    assert panel["title"] == "Floor plan"
    assert panel["icon"] == "mdi:floor-plan"
    assert panel["config_panel_domain"] is None


async def test_panel_hidden_from_non_admins(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, hass_admin_user: MockUser
) -> None:
    await setup_entry(hass)
    hass_admin_user.groups = []

    assert PANEL_URL_PATH not in await panels_for_user(hass, hass_ws_client)


async def test_panel_removed_on_unload_and_back_on_setup(hass: HomeAssistant) -> None:
    entry = await setup_entry(hass)

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert "spatial" not in hass.data["frontend_panels"]

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert "spatial" in hass.data["frontend_panels"]


async def test_static_path_registered(hass: HomeAssistant) -> None:
    await setup_entry(hass)

    prefixes = {resource.get_info().get("prefix") for resource in hass.http.app.router.resources()}
    assert STATIC_URL in prefixes


async def test_card_module_added_while_set_up(hass: HomeAssistant) -> None:
    entry = await setup_entry(hass)

    def card_urls() -> list[str]:
        return [
            url
            for url in hass.data[DATA_EXTRA_MODULE_URL].urls
            if url.startswith(f"{STATIC_URL}/spatial-card.js?v=")
        ]

    assert len(card_urls()) == 1

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert card_urls() == []


@pytest.fixture
def empty_frontend_folder(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    monkeypatch.setattr(custom_components.spatial, "FRONTEND_PATH", tmp_path)
    return tmp_path


def module_urls(hass: HomeAssistant) -> list[str]:
    return [url for url in hass.data[DATA_EXTRA_MODULE_URL].urls if url.startswith(STATIC_URL)]


async def test_module_url_follows_every_bundle(
    hass: HomeAssistant, empty_frontend_folder: Path
) -> None:
    (empty_frontend_folder / "spatial-card.js").write_text("card")
    (empty_frontend_folder / "spatial-panel.js").write_text("panel")
    (empty_frontend_folder / "maplibre-gl-worker.js").write_text("worker")
    entry = await setup_entry(hass)
    (url,) = module_urls(hass)
    seen = {url}

    for bundle in ("spatial-panel.js", "spatial-card.js", "maplibre-gl-worker.js"):
        assert await hass.config_entries.async_unload(entry.entry_id)
        await hass.async_block_till_done()
        (empty_frontend_folder / bundle).write_text("rebuilt")
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        (url,) = module_urls(hass)
        assert url not in seen
        seen.add(url)


async def test_card_url_removed_after_bundle_rebuilt_while_loaded(
    hass: HomeAssistant, empty_frontend_folder: Path
) -> None:
    (empty_frontend_folder / "spatial-card.js").write_text("first build")
    entry = await setup_entry(hass)

    (empty_frontend_folder / "spatial-card.js").write_text("second build")
    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    assert module_urls(hass) == []
