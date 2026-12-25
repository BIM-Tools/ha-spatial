# tools

Development tools, not part of the integration.

## How to use

| Task | Command |
| --- | --- |
| Import the example house | [Getting started](../AGENTS.md#getting-started), steps 1 to 7 |
| Import your own file | `docker compose run --rm test python tools/import_geojson.py <file in the repo> --url http://homeassistant:8123 --token <token>` |
| Import from the host (needs `aiohttp`) | `python tools/import_geojson.py <file> --token <token>`; `--url` defaults to `http://localhost:8123` |
| Sync frontend package versions | `python tools/sync_frontend_versions.py`, `--check` only compares and exits 1 on a difference |
| Regenerate the brand icons | `docker run --rm -v "$PWD":/w -w /w alpine sh -c "apk add -q rsvg-convert python3 && python3 tools/brand/make_icons.py"` |

The token is a long-lived access token of an administrator.

## Files

| File | Purpose |
| --- | --- |
| `import_geojson.py` | Imports a GeoJSON file over the websocket API |
| `example_house.geojson` | Fictional house on a public square, with areas still to draw |
| `sync_frontend_versions.py` | Sets `requirements_test.txt`, `frontend/package.json` and `.nvmrc` to what Home Assistant's frontend ships |
| `brand/make_icons.py` | Writes every brand icon and tile from one plan geometry |

## Import format

A GeoJSON FeatureCollection in WGS84.

| Part | Content |
| --- | --- |
| `features[].geometry` | `Polygon`, or `null` for an area without a shape yet |
| `features[].properties.area` | Area name, required |
| `features[].properties.floor` | Floor name; without it the area has no floor |
| `features[].properties.icon` | Optional `mdi:` name, set on the area |
| `floors[]` (optional) | `name` (required), `level`, `elevation_m`, `height_m` |
| `site` (optional) | `bearing_deg`, `origin`, `outline`; `lon` and `lat` in older files are ignored |

- Names match as Home Assistant matches them: case and spaces ignored.
- Missing areas are created. Floors are created only from `floors[]`; `level` applies only then.
- A feature's floor that neither exists nor is in `floors[]` counts as no floor.
- Existing areas move to the floor in the file; without one they are taken off their floor.
- All footprints and the site go in one `spatial/area/update_geometries` call, so footprints are read in the file's frame.
