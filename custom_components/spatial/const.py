"""Keeps the integration's names and tuning values in one place."""

from fractions import Fraction
from typing import Final, NamedTuple

DOMAIN: Final = "spatial"

PANEL_URL_PATH: Final = "spatial"
PANEL_COMPONENT: Final = "spatial-panel"
STATIC_URL: Final = "/spatial_static"

STORAGE_KEY: Final = DOMAIN
STORAGE_VERSION: Final = 1
STORAGE_MINOR_VERSION: Final = 3

SAVE_DELAY_S: Final = 2

EVENT_SPATIAL_UPDATED: Final = "spatial_updated"

API_VERSION: Final = 1

ERR_CONFLICT: Final = "conflict"
ERR_OUTSIDE_OUTLINE: Final = "outside_outline"

ERR_SEARCH_FAILED: Final = "search_failed"

# Terms of this server: https://operations.osmfoundation.org/policies/nominatim/
DEFAULT_ADDRESS_SEARCH_SERVER: Final = "https://nominatim.openstreetmap.org"
CONF_ADDRESS_SEARCH_SERVER: Final = "address_search_server"
ADDRESS_SEARCH_USER_AGENT: Final = (
    "HomeAssistant-Spatial (+https://github.com/BIM-Tools/ha-spatial)"
)
ADDRESS_SEARCH_INTERVAL_S: Final = 1.0
ADDRESS_SEARCH_TIMEOUT_S: Final = 10
ADDRESS_SEARCH_LIMIT: Final = 5
ADDRESS_SEARCH_HALF_BOX_DEG: Final = 0.25

REV_LENGTH: Final = 12

WRITABLE_SITE_FIELDS: Final = ("bearing_deg", "origin", "outline")

WRITABLE_ROOM_PROPERTIES: Final = ("floors_up", "on_facade_override")

DEFAULT_FLOOR_HEIGHT_M: Final = 3.0

MIN_SHARED_EDGE_M: Final = 0.3

LATTICE_UNITS_PER_STEP: Final = 4


class UnitGrid(NamedTuple):
    step_m: Fraction
    interior_half_wall_steps: Fraction
    exterior_half_wall_steps: Fraction

    @property
    def lattice_unit_m(self) -> Fraction:
        return self.step_m / LATTICE_UNITS_PER_STEP

    @property
    def interior_inset_units(self) -> int:
        return int(self.interior_half_wall_steps * LATTICE_UNITS_PER_STEP)

    @property
    def exterior_inset_units(self) -> int:
        return int(self.exterior_half_wall_steps * LATTICE_UNITS_PER_STEP)


# Half of a 100 mm (4 in) partition and of a 300 mm (6 in) exterior wall.
METRIC_GRID: Final = UnitGrid(Fraction(1, 10), Fraction(1, 2), Fraction(3, 2))
US_CUSTOMARY_GRID: Final = UnitGrid(Fraction(254, 2500), Fraction(1, 2), Fraction(3, 4))

JSONFG_CORE: Final = "http://www.opengis.net/spec/json-fg-1/1.0/conf/core"
JSONFG_TYPES_SCHEMAS: Final = "http://www.opengis.net/spec/json-fg-1/1.0/conf/types-schemas"
BOT_SPACE: Final = "https://w3id.org/bot#Space"
