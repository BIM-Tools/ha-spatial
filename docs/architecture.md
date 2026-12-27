# Architecture

For developers. Using Spatial: [user guide](user-guide.md). Rules, settled decisions and
commands: [AGENTS.md](../AGENTS.md). Running it: [Getting started](../AGENTS.md#getting-started).

## At a glance

| What | Where |
| --- | --- |
| Stored, read and derived data | [Integration data](../custom_components/spatial/README.md#data) |
| Contract | `spatial/*` websocket commands, [versioned](../custom_components/spatial/README.md#compatibility) by `api_version` |
| Not in scope | Walls, doors, furniture, device positions, tracking, CAD or BIM files inside Home Assistant; bridges run outside, over the websocket API |

## Parts

```mermaid
flowchart LR
  subgraph ha[Home Assistant]
    registries[Area and floor registries]
    tiles[map_tiles proxy and map style]
    subgraph integration[custom_components/spatial]
      ws[websocket_api.py]
      coordinator[coordinator.py]
      geometry[geometry.py]
      store[store.py<br>.storage/spatial]
      search[address_search.py]
    end
  end
  nominatim[OpenStreetMap Nominatim]
  panel[Panel<br>admin, edits]
  card[Dashboard card<br>every user, read-only]
  tools[tools/<br>importer]
  ws --> coordinator
  coordinator --> geometry
  coordinator --> store
  coordinator -- names, levels, floors; removals --> registries
  ws --> search
  search -- explicit address searches only --> nominatim
  panel -- websocket API and registry commands --> ws
  card -- websocket API --> ws
  tools -- websocket API and registry commands --> ws
  panel --> tiles
  card --> tiles
```

| Part | Role | Reference |
| --- | --- | --- |
| Home Assistant registries | Own areas and floors: ids, names, icons, levels, floor assignment | |
| Integration | Stores, measures and serves the plan; the only API | [Integration](../custom_components/spatial/README.md) |
| Panel | Admin-only editor | [Frontend](../frontend/README.md) |
| Card | Read-only map on a dashboard, every user; can colour rooms by light or temperature | [Frontend](../frontend/README.md#serving) |
| Tools | GeoJSON import, frontend version sync | [Tools](../tools/README.md) |

## Repository layout

| Path | Content |
| --- | --- |
| `custom_components/spatial/` | [Integration](../custom_components/spatial/README.md) |
| `frontend/` | [Panel and card](../frontend/README.md) source |
| `tests/` | Integration tests against a real Home Assistant |
| `e2e/` | Browser smoke test |
| `tools/` | [Importer, example house, version sync](../tools/README.md) |
| `docs/` | This page, the user guide, images |
