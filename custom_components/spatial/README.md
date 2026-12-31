# Spatial integration

An optional footprint per Home Assistant area and a height per floor, with a websocket API for
tools: which room holds a point, which rooms are neighbours.

- [Install](../../README.md#install); one instance.
- Draw in the panel ([user guide](../../docs/user-guide.md)) or [import](../../tools/README.md).
- Source files: [where to start](../../AGENTS.md#getting-started).

## Architecture

### Data

| Object | Keyed by | Fields |
| --- | --- | --- |
| Area footprint | `area_id` | `polygon` (GeoJSON, WGS84), `floors_up` (default 0), `on_facade_override` (null, true or false) |
| Floor | `floor_id` | `elevation_m`, `height_m` (both optional) |
| Site | - | `bearing_deg`, `origin` (`[lon, lat]`), `outline` (Polygon on the exterior wall axis); each may be null |
| Onboarding | - | `home_pin` (default null; no command sets it) |

| Site | Behaviour |
| --- | --- |
| Centre | Middle of the bounding box of all footprints, else of the outline, else the home location; computed on read, never stored |
| Bearing | Null until the first Align; the grid faces north meanwhile |
| Origin | Grid origin. The panel's Align sets it on an empty plan, to the left end of the picked wall; it never moves automatically |
| Default origin | First corner of the outline, else of the first footprint, else home. Stored by the first area or site write that sets no origin |
| Removed origin | The site is read on the default origin |
| Grid and lattice | 10 cm drawing grid (4 in with the US customary unit system) along the bearing from the origin; lattice a quarter step: 2.5 cm, or 1 in |
| Plane | One per site, from origin, bearing and the WGS84 radii at the origin's latitude |
| Stored coordinates | As written, until a new origin or bearing moves the plan. Every read snaps them to the lattice, derives from those points and returns them; snapping again changes nothing |
| New origin or bearing | The plan moves with the grid in that write: footprints and outline keep their shape on the lattice; a missing bearing is north; a removed origin moves nothing |
| Turn of the moved plan | At most 45 degrees: whole right angles are taken out |
| Shapes in the same write | Stored as sent |
| Moved footprints | New rev; writing the old bearing and origin back restores coordinates written on the lattice |
| New unit system | Moves no stored data; everything is read again on the new lattice |
| `frame` | Effective origin and bearing, `unit_m`, `units_per_step`, `to_lattice`: 2 x 2 matrix from `[lon - lon0, lat - lat0]` to lattice units |
| Clients | Apply `frame`, inverse to map back; do not compute their own |
| Slanted walls | Give both rooms a corner where they meet, or they lose adjacency; corners round one by one. Walls along the site axes need none |

| Storage | Behaviour |
| --- | --- |
| File | `.storage/spatial`, version 1.3, written atomically 2 s after the last change, and on unload and shutdown |
| Upgrade | Migrated on load: every key present; stored `area_m2` and site `lon`, `lat` dropped; a pre-1.3 site without origin gets the default. No geometry moves |
| Downgrade | An older release drops the newer fields on its first save |
| Registries | Names, levels and floor assignment are read from Home Assistant, never copied |
| Deleted area or floor | Its data is deleted. Deleted while Spatial was not loaded: dropped at next start, unless that registry knows none of the stored ids |
| Floor without data | Stacks at 3 m per level, 3 m high |
| `rev` (areas, site) | First 12 hex characters of the sha256 of the entry as sorted JSON; never stored, changes exactly when the content changes |

### Websocket API

| Command | Admin | Input (`?` optional) | Result |
| --- | --- | --- | --- |
| `spatial/geojson` | no | `floor_id`? (areas occupying it) | JSON-FG FeatureCollection of footprints |
| `spatial/query_point` | no | `lon`, `lat`, `floor_id`? (among the areas occupying it) | `{area_id}`: smallest area containing the point, or null |
| `spatial/area/adjacent` | no | `area_id` | `{area_ids}` |
| `spatial/site` | no | - | `{lon, lat, bearing_deg, origin, outline, rev, frame, api_version}`; `lon`, `lat` are the centre, outline on the lattice |
| `spatial/subscribe` | no | - | An empty event message on every change, until `unsubscribe_events` |
| `spatial/area/update_geometries` | yes | `areas`?, `properties`?, `site`?, `expected_rev`?, `expected_site_rev`? | `{area_m2, rev, site_rev}` |
| `spatial/floor/update` | yes | `floor_id`, `elevation_m`?, `height_m`? (above 0) | - |
| `spatial/site/update` | yes | At least one of `bearing_deg`, `origin`, `outline`; `expected_rev`? (site rev) | `{site_rev}` |
| `spatial/address/search` | yes | `query` (3 to 200 characters, trimmed) | `{places: [{label, lat, lon, bbox}]}`; `bbox` is `[west, south, east, north]` or null |

Omitted fields are kept, `null` removes. `bearing_deg`: 0 to under 360.

`spatial/area/update_geometries`:

| Field | Rule |
| --- | --- |
| `areas` | `{area_id: polygon or null}`; null removes |
| `properties` | `{area_id: {floors_up?, on_facade_override?}}`, at least one key; the area needs a footprint after the change |
| `floors_up` | Whole number, 0 to the number of floors above the area's floor (0 without a floor or level) |
| `on_facade_override` | null, true or false |
| `site` | `{bearing_deg?, origin?, outline?}`, at least one; same rules as `spatial/site/update` |
| `expected_rev` | `{area_id: rev or null}`; null expects no footprint |
| `expected_site_rev` | Site rev, as `expected_rev` of `spatial/site/update` |
| Required | At least one of `areas`, `properties`, `site` |
| Atomic | All written, saved once and announced with one event, or nothing |
| Revs | With expected revs, written only if all match. Without, the last writer wins |
| Result | `area_m2`: per footprint set; `rev`: per area in `areas` or `properties` (null if removed); `site_rev` |

Feature properties (`featureType` is `https://w3id.org/bot#Space`, `id` is the `area_id`):

| Property | Meaning |
| --- | --- |
| `area_id`, `name` | The area, named as in Home Assistant |
| `floor_id`, `level` | Its Home Assistant floor, the lowest it occupies; null without a floor |
| `area_m2` | Net area in m² |
| `base_m`, `top_m` | Bottom of its floor, top of the highest floor it occupies |
| `floors_up` | Stored: floors reached above its own, such as a stairwell |
| `floor_ids` | Derived: floors occupied, lowest first; empty without a floor |
| `on_facade_override` | Stored: null, or the value replacing `on_facade` |
| `on_facade` | Derived: shares at least 0.3 m of the outline, unless overridden |
| `is_external` | Derived: lies outside the outline, touching allowed (IFC `Pset_SpaceCommon.IsExternal`); false without outline |
| `rev` | Rev of its entry |

Errors:

| Code | When |
| --- | --- |
| `not_found` | Unknown area or floor |
| `invalid_format` | Bad input; a polygon invalid on the lattice (message names the area or `outline`); a room without net area; `properties` for an area without footprint; more `floors_up` than floors exist |
| `outside_outline` | An indoor room would cross the outline: a written room, or any room when the outline is written; lists area ids |
| `conflict` | An expected rev no longer matches; lists area ids and `site` |
| `search_failed` | Search server unreachable or no usable answer; the message says which, so offer a retry |
| `unauthorized` | Write command or search by a non-admin |
| `home_assistant_error` | Spatial is not loaded |

Address search:

| Item | Value |
| --- | --- |
| Sent | Query, Home Assistant's language, an identifying user agent, a box around home rounded to 0.1 degree; [Privacy](../../README.md#privacy) |
| Results | Up to 5, places near home first |
| Limits | One request per second across the integration (searches queue), 10 s timeout |
| Server | Option `address_search_server` (Settings > Devices & services > Spatial > Configure), default `https://nominatim.openstreetmap.org`, read on every search |
| Allowed URL | https; plain http only for a private, loopback or link-local IP, a `.local` or a single-label name; no query or fragment |
| Name check | By form, not by what the name resolves to |

Events: `spatial_updated` fires on every change, every area or floor registry change and every core
config change. Non-admins follow it through `spatial/subscribe`.

### Compatibility

The `spatial/*` commands are a public contract for tools, bridges and cards.

| Rule | Detail |
| --- | --- |
| `api_version` | Whole number in `spatial/site`, now 1. Check it first; stop or warn on an unknown version |
| Breaking change | A changed input schema or result shape raises `api_version`; named in the release notes |
| Additions | New optional input, result field or command; no raise. Ignore unknown fields |
| Before 1.0 | A breaking change can happen, never silently |
| Writing back | Send the revs you read (`expected_rev`, `expected_site_rev`), re-read on `conflict`. A one-off overwriting import may omit them |

### Panel and card

Admin-only panel `/spatial`, card `custom:spatial-map-card`, source in [frontend](../../frontend/README.md).

### Rules

| Rule | Value |
| --- | --- |
| Polygon | RFC 7946 `Polygon`, never MultiPolygon; closed rings of at least 4 positions; holes allowed |
| Checked | On the lattice as read; refused with `invalid_format` and one of the reasons below |
| Too few corners | "A ring needs at least three corners", also when corners snap together |
| Too many corners | "A polygon may have at most 500 corners" |
| Crossing | "A ring crosses itself", "Rings must not cross or share an edge"; rings may touch in points |
| Holes | "A hole must lie inside the outline", "A hole must not lie inside another hole", "Holes must not split the area" |
| Angle | "A corner must be between 45 and 315 degrees" |
| Edge | "An edge must be at least one grid step" (10 cm, or 4 in) |
| Straight corners | Dropped on read; stored as written; dropped when the plan moves |
| Adjacency | Wall axes, outer and inner rings, coincide on the lattice over at least 0.3 m on a floor both occupy |
| Without a floor | Site-level rooms are adjacent only to each other |
| Holes and adjacency | A room filling a hole is adjacent to the room around it |
| Rooms across floors | The area's floor plus `floors_up` floors of the next higher levels (same level: ordered by `floor_id`) |
| Floor deleted later | `floor_ids` gets shorter, `floors_up` stays as stored |
| Outline | Exterior wall axis. A room is inside or outside it, touching allowed, tested exactly on the lattice |
| Net area | Lattice polygon minus holes, each edge moved in by half a wall |
| Half wall on the outline | 15 cm (3 in); 5 cm (2 in) if `on_facade_override` is false |
| Half wall elsewhere | 5 cm (2 in) |
| Area accuracy | Exact for right angles; a diagonal corner between unequal insets is approximated |
| Point in polygon | PNPOLY on the lattice; a point in a hole is outside; on an edge it may fall either way |
