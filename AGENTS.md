# AGENTS.md

Rules and gotchas the code does not show, for people and coding agents. Project facts are in
the READMEs.

## Getting started

Needs Git and Docker with Compose (Docker Desktop on macOS, Docker Engine on Linux), nothing else.
Windows Git Bash: prefix `docker` with `MSYS_NO_PATHCONV=1` and use `$(pwd -W)` for `$(pwd)`.

1. Clone:

   ```sh
   git clone https://github.com/BIM-Tools/ha-spatial && cd ha-spatial
   ```

2. Build the panel, and keep rebuilding on change. Wait for `build finished`, then press Ctrl+C:

   ```sh
   docker compose up -d frontend
   docker compose logs -f frontend
   ```

3. Start Home Assistant:

   ```sh
   docker compose up -d homeassistant
   ```

4. Open <http://localhost:8123>, create the account and finish onboarding.
5. **Settings > Devices & services > Add integration > Spatial**.
6. Your user name (bottom of the sidebar) > **Security > Long-lived access tokens > Create token**.
7. Import the example house, then open <http://localhost:8123/spatial>:

   ```sh
   docker compose run --rm test python tools/import_geojson.py tools/example_house.geojson --url http://homeassistant:8123 --token <token>
   ```

8. Change code, then reload the browser without cache:
   - `frontend/src/`: rebuilt by itself.
   - `custom_components/spatial/*.py`: `docker compose restart homeassistant`.
9. Run the checks: `docker compose stop frontend`, then coverage, mypy, lint, frontend, frontend versions
   (`--check`), E2E and hassfest, all in [Commands](#commands).

A VS Code devcontainer is included.

| I want to change | Start in |
| --- | --- |
| A websocket command or its schema | `custom_components/spatial/websocket_api.py`, [contract](custom_components/spatial/README.md#websocket-api) |
| Measurement geometry | `custom_components/spatial/geometry.py`, `tests/test_geometry.py` |
| Derived values, registry sync, queries | `custom_components/spatial/coordinator.py` |
| Stored data and migration | `custom_components/spatial/store.py`, `tests/test_store.py` |
| Address search, config and options flow | `address_search.py`, `config_flow.py` in `custom_components/spatial/` |
| Panel or card | [frontend files](frontend/README.md#files) |
| Import format, example house, version sync | [tools](tools/README.md) |
| What a user sees or does | also [user guide](docs/user-guide.md) |

## Principle: the smallest thing that works

Home Assistant is complex enough. Every line has to be maintained by someone and understood by
installers.

- Solve the case at hand, not the class it belongs to.
- A new concept (walls, doors, stairs, sub-areas, options) is a maintainer decision,
  proposed in an issue first, never a side effect of another change.
- No BIM, GIS or semantic-web tooling inside the integration. Such tools run outside Home
  Assistant and use the public websocket API.

## Commands

Everything runs in Docker. Git Bash on Windows: see [Getting started](#getting-started).

| Task | Command |
| --- | --- |
| Build the test image | `docker compose build test` (after changing `requirements_test.txt`) |
| All tests | `docker compose run --rm test` |
| Geometry | `docker compose run --rm test pytest tests/test_geometry.py` |
| Websocket API and storage | `docker compose run --rm test pytest tests/test_websocket_api.py tests/test_site.py` |
| Config flow | `docker compose run --rm test pytest tests/test_config_flow.py` |
| Coverage (fails under 99%) | `docker compose run --rm test pytest --cov=custom_components.spatial` |
| Type check (mypy strict) | `docker compose run --rm test mypy` |
| Lint and format | `docker compose run --rm test sh -c "ruff format . && ruff check ."` |
| hassfest | `docker run --rm --platform linux/amd64 -v "$(pwd)":/github/workspace:ro ghcr.io/home-assistant/hassfest` |
| Panel build, rebuilt on change | `docker compose up -d frontend` |
| Real Home Assistant | `docker compose up homeassistant` |
| Debug in VS Code | Add `debugpy:` to `.ha-config/configuration.yaml`; launch "Attach to Home Assistant" (starts the server) or "Restart and attach to Home Assistant"; the `frontend` service adds panel source maps |
| Server from VS Code, no debugger | Tasks "Start test server", "Restart test server" |
| Frontend (typecheck, test, build) | `docker run --rm -v "$(pwd)/frontend":/app -v "$(pwd)/custom_components":/custom_components -w /app node:24-alpine sh -c "npm ci && npm run typecheck && npm test && npm run build"` |
| E2E smoke test (build the panel first) | `docker compose run --rm e2e; docker compose rm -sf homeassistant-e2e` |
| Release | `git tag -a vX.Y.Z -m "<release notes>" && git push origin vX.Y.Z`; the workflow builds `spatial.zip` and publishes the full release with it |
| Sync frontend versions | `docker compose run --rm test python tools/sync_frontend_versions.py` (`--check` only compares) |
| Tools | Run them against the real Home Assistant, see `tools/README.md` |

## Settled decisions

Change these only through an issue that names the reason.

| Area | Decision |
| --- | --- |
| Coordinates | WGS84 GeoJSON, the same world as Home Assistant zones |
| Measurement | In the integration, in one fixed site frame (local tangent plane, exact WGS84 radii); never UTM, national grids, Mercator or screen space |
| Footprint | One area has at most one `Polygon`, inner rings (holes) allowed; no MultiPolygon, its parts cannot carry identity |
| Rooms across floors | `floors_up` per area: the Home Assistant floor is the main and lowest floor; the room occupies the floors above it, contiguous |
| Adjacency | Derived from shared edges, outer and inner rings, on every floor a room occupies; room edges are wall axes, compared exactly on the lattice, so on a slanted wall both rooms have a corner where they meet; never stored |
| Address search | The backend may call OpenStreetMap Nominatim only on an explicit search; country geocoders and authoritative outlines stay outside the integration; the server is the one option, default OpenStreetMap's public server |
| Home location | The panel may offer the picked building's middle as Home Assistant's home; nothing is remembered; a move changes latitude and longitude only, through core config, and can be undone |
| Units | Display follows Home Assistant's unit system; storage stays metric WGS84 |
| Area | `area_m2` is net: the axial polygon inset by half walls |
| Outdoor, facade | The outline is the exterior wall axis and a hard limit: an indoor room never extends beyond it; `is_external` means a room outside it (IFC `IsExternal`); `on_facade` is derived, with an optional override |
| Building, sub-spaces | Home Assistant labels; no code |
| Building name | Home Assistant's location name (`location_name` in core config); renaming the building in the panel renames the location; no own building name |
| Site anchor | One direction per installation; it aligns views only, so stored geometry never moves with it, except through the explicit, confirmed and undoable "Change alignment" |
| Site grid | Stored as written in WGS84, read on a lattice in the frame of the site origin and bearing; the integration publishes the frame in `spatial/site` and the panel draws in it |
| Dependencies | Pure Python in the integration; no shapely or other compiled packages |
| Finding the building | OSM buildings in Home Assistant's map tiles set the axis, act as an unstored snap guide, and can be copied once as the outline on an explicit choice; nothing about the map building is stored |
| Frontend packages | Packages shared with Home Assistant's frontend use the exact version that frontend ships |
| Domain | `spatial` |

## Reuse before writing

In this order:

1. Home Assistant: registries, `homeassistant.util.location`, websocket helpers, config flow
   features, registry websocket commands.
2. An established library. In frontend code: MapLibre, turf, polygon-clipping,
   home-assistant-js-websocket. Never hand-written polygon booleans.
3. A canonical algorithm, ported line for line with its licence notice and source link
   (see `_pnpoly` in `geometry.py`). Copied Home Assistant code names its source path
   (see `normalize_name` in `tools/import_geojson.py`).
4. Only then custom code; the file header says why no library does it.

State known limits in the file header, or in one line at the only function they concern, for example "a point exactly on an edge may fall either
way".

## Single implementations

- All measurement geometry is in `custom_components/spatial/geometry.py`; the panel applies the
  frame the integration publishes and does its drawing geometry on lattice integers; one module
  per rule. The files are listed in the [frontend README](frontend/README.md#files).
- Tools, bridges and frontends use only the websocket API; nothing else reads
  `.storage/spatial` or imports the integration.
- Home Assistant owns areas and floors. Data is keyed by `area_id` and `floor_id`; names,
  levels and floor assignment are read from the registries, never copied.
- Lengths and areas come from the integration, never from a map.
- Map tiles come from Home Assistant's `map_tiles` proxy, never from public tile servers.
- Frontend package versions follow the Home Assistant version in `requirements_test.txt`:
  Home Assistant's `components/frontend/manifest.json` names the frontend release, and that release
  tag's `package.json` names the versions. Never use the frontend's `dev` branch, which is ahead
  of what Home Assistant ships.

## UI design

The panel and the card should look as if they were always part of Home Assistant.

- Home Assistant's theme variables, components and Material Design Icons (`@mdi/js` at Home
  Assistant's version) only; no own colours, fonts or brand. Check the light and dark theme.
- In the panel, use only the components Home Assistant always loads (`ha-icon-button`,
  `ha-svg-icon`, `ha-button`, `ha-tooltip`, `ha-icon`); others are lazy and undefined on a deep
  link. The card may use `ha-card` and gets its editor from `getConfigForm`.
- Every action saves at once and can be undone: no save button, no dialogs in the main flow,
  no settings page. Messages use Home Assistant's toast (`hass-notification`); saving is silent.
- One instruction on screen at a time. A feature that needs explaining is cut or made visible.
- The plan is the content; controls float on it.
- Touch targets at least 44 px, text contrast 4.5:1, real buttons with `aria-pressed` or
  `aria-label`; colour is never the only signal.

## Home Assistant conventions

- `entry.runtime_data`, `single_config_entry`, websocket commands registered once in
  `async_setup`.
- Write commands: `@websocket_command(...)`, then `@require_admin`, then `@callback`, or
  `@async_response` only when the handler awaits.
  Read commands stay open to non-admin users.
- Unknown registry references return `not_found`; bad input returns `invalid_format`.
- Tests use the public interface: a config entry plus `hass_ws_client`. No tests of private
  attributes or store internals.
- Keep voluptuous schemas plain; Home Assistant is moving to Probatio.

## Non-negotiables

- Input validation at the websocket boundary and admin checks on every write.
- Geodetic correctness: test against an independent reference, never against the same formula.
- Privacy: a real home's location, footprint or address is personal data. Never commit one
  in fixtures, examples, screenshots or messages. Never commit or log an access token or an
  address search.

## Tests

- A test guards a public input or output: a websocket command, an exported function, a
  component's events and attributes, a callback a class calls. Never private fields, layer ids
  or call order inside a module.
- One rule, one test, at the lowest layer that owns it. Pure rules (geometry, lattice, snapping,
  parsing, ordering) are tested as pure functions; a stateful shell (panel, editor, coordinator)
  is tested only for its wiring: what it sends, records, reloads and shows.
- Cases of one rule go in one `test.each` or `pytest.mark.parametrize` table, not in copies.
- Stable modules keep only their API guards; a change touches a module's tests only where its
  inputs or outputs changed.
- A bug fix starts with a failing test, at the layer where the bug was.
- Before a pull request leaves draft, delete the tests that only served the development: one
  that cannot fail in CI, a one-time proof, or one that repeats the signal of another test.
- No tests that read back what they just set, or that assert a mock's return value.
- Logic sits in pure functions with plain input and output; classes hold state and call them.
  A rule testable only through the panel harness is a reason to extract it.
- An exported function's parameters or return shape, a callback interface, or a command's schema
  or result changes only with a reason in the pull request body; tests of the old shape are
  replaced, not added to.

## Changes and removals

- Replacing code deletes the old code in the same change.
- Renaming or removing a command, property or file: update every reference, including the
  READMEs and `tools/`.

## Writing

- English. No em or en dashes; use a plain hyphen.
- Descriptive names for functions and variables; the names carry the meaning, not comments.
- The comment at the top of a code file is its documentation: why it exists, its constraints and
  known limits, in 1 to 8 lines, never what it contains. The module docstring in Python, `//` in
  TypeScript and JavaScript, `#` in YAML, Dockerfiles and shell scripts. JSON is exempt.
- Any other comment is deleted, in tests and CSS too, unless removing it would bring back a
  specific bug that no name or test can prevent (a browser quirk, a race, a source link). Then it
  is one line. Rename or extract first.
- Docs hold only what a reader acts on or would get wrong without it, as list items and table
  rows; fragments are fine. Prose only in the user guide and the introduction of a README.
  Never a summary of what a file, function or change contains.
- Each part has one README: why it exists, how to use it, its architecture in lists and
  tables. The only other Markdown files are the user guide and the architecture in `docs/`.
- Never add a `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md`: Claude Code then stops
  reading this file. CI fails on the first two.

## Commits and pull requests

- One change per pull request, squash merged into `main`. That holds for UI polish too: each
  visible behaviour is its own pull request, and CI, tooling or dependency changes a feature
  needs land first in their own.
- Documentation screenshots in `docs/images/` are refreshed by the maintainer in their own
  `docs:` pull request (for example before a release), never inside a feature or fix.
- Conventional commits, subject at most 72 characters, a short body with what and why.
- A pull request description is the squash commit message: plain text without Markdown, only
  the why (one or two sentences, then a line per notable part with its reason); never the
  discussion, alternatives, verification logs or review history.
- No AI attribution in commits, pull requests or files: no `Co-Authored-By` trailers or
  "generated with" lines. The author is accountable for every line, however it was written.

## Review checklist

Run on every pull request before merge, item by item:

1. One change; no unrelated edits, screenshots or polish.
2. "Tests" holds; tests of replaced code are gone.
3. Every changed export, callback interface, command schema or result shape has a reason in the
   body; callers, READMEs and `tools/` are updated.
4. New logic is a pure function or sits in one; no new class state where a parameter would do.
5. "Reuse before writing" and "Single implementations" hold.
6. "Non-negotiables" and "Home Assistant conventions" hold for every write command.
7. No real location, address, footprint, token or search in code, fixtures, images or text.
8. "Writing" holds.
9. "UI design" holds, and `docs/user-guide.md` is updated.
10. Title is a conventional commit of at most 72 characters; body is plain text with only the
    why; no AI attribution; required checks green; threads resolved.

## Real gates

- On every push and pull request to `main`: `CI Tests` (tests, line coverage with a 99% floor,
  mypy strict), `Validate` (hassfest, HACS, ruff, no-`CLAUDE.md` check) and `Frontend` (tsc,
  vitest, a build, `sync_frontend_versions.py --check`).
- `E2E`: same triggers, not a required check yet. In the panel of a fresh Home Assistant, mouse
  and touch, it covers only: drawing, stretching and snapping rooms, a shared wall pulled, pushed
  and undone, a typed width, finger pan and hold to draw, a new room, five rooms drawn from empty.
- `Newer Home Assistant`, Mondays, not required: tests on the newest test package (betas
  included), e2e on the `stable` and `beta` images.
- On a pushed `v*` tag: `Release` builds the panel and `spatial.zip` (the integration with the
  bundle and licences, version taken from the tag), then creates the release with the zip and
  the tag message as notes.
- `main` is protected by a ruleset: pull request required, review threads resolved, squash
  merge only, checks `test`, `hassfest`, `ruff`, `agents-file`, `hacs` and `frontend` required, no
  force pushes or deletion.
- No automated review: the review checklist is run by hand or by a review agent on every pull
  request; nothing checks that it was.
- The frontend has no coverage floor, by choice: its tests are judged by the "Tests" rules, not
  by covered lines.
- `tools/sync_frontend_versions.py` has unit tests; `tools/import_geojson.py` has none, verify
  changes to it against a real Home Assistant.

## Gotchas

- Ruff reports `EXE002` on every file through the Windows bind mount; an artefact of the mount,
  not on Linux.
- Home Assistant runs on Linux only, not on Windows (`os.fchmod` in storage writes).
- Onboarding creates default areas (Living Room, Kitchen, Bedroom). Registries compare names
  after `normalize_name` (casefold, spaces removed); match names the same way.
- Deleting a floor detaches its areas; re-creating the floor does not re-attach them
  (`test_registry_removal_drops_spatial_data`).
- `OptionsFlow.config_entry` is read-only in current Home Assistant.
- `homeassistant.util.location.vincenty()` rounds to whole millimetres, which limits geodesic
  test tolerances on short edges.
- The `buildings` layer in Home Assistant's map tiles is one MultiPolygon without attributes
  per tile; each part is one building.
- Home Assistant's map tiles cut buildings at the tile edge plus a buffer of 8 of 4096 units, so
  the parts of one building overlap across a seam.
- MapLibre's rendered building features carry the zoom of the tiles it renders at the view's
  zoom (z18 at the panel's start), not the source's maximum zoom 14.
- Home Assistant's shipped map style uses root-relative sprite and glyph URLs; MapLibre
  needs them absolute.
- hassfest needs the repository root mounted, not the integration folder.
- The built panel is not in git. Run the `frontend` service or a build before using the panel
  locally. Keep `custom_components/spatial/frontend/.gitkeep`: without the folder Home
  Assistant registers `/spatial_static` as a single file and the panel 404s until a restart.
- `manifest.json`'s `version` in git is not the released one; the release workflow writes the
  tag into the zip.
- HACS offers the newest full release; with only a pre-release its default Download is the
  latest commit, which has no `spatial.zip` and fails. Publish releases as full releases.
