# frontend

The map panel and the dashboard card. Source here, built into `custom_components/spatial/frontend/`.

## Why

- Draw and show the footprints on Home Assistant's own map, in its look, with no dashboard needed
  for the editor.
- One source for the admin panel and the read-only card, so both show the same plan.

## How to use

Using the panel and the card: [user guide](../docs/user-guide.md).

| Task | Command (Git Bash, from the repository root) |
| --- | --- |
| Install, test, typecheck, build | `MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W)/frontend":/app -v "$(pwd -W)/custom_components":/custom_components -w /app node:24-alpine sh -c "npm ci && npm run typecheck && npm test && npm run build"` |
| Build on every change | `docker compose up -d frontend` (runs `npm run watch`) |
| Draw and resize rooms in a real browser (after a build) | `docker compose run --rm e2e; docker compose rm -sf homeassistant-e2e`, see `e2e/draw_room.py` |

Package versions follow Home Assistant's frontend; to update them, see
[tools](../tools/README.md).

The build output is not in git. Run a build or the `frontend` service before opening the panel
locally. On a pushed `v*` tag, `.github/workflows/release.yml` builds it, adds the
licence of every bundled package (listed in that workflow) and creates the release with
`spatial.zip`, which HACS installs.

## Architecture

### Files

| File | Purpose |
| --- | --- |
| `src/spatial-panel.ts` | The panel element: layout, the MapLibre map and its style, Align, websocket calls |
| `src/panel-state.ts` | The panel's reactive controller for what Spatial sends: site, frame, rooms, the floors with rooms, the floor in view and the stored bearing; `alignPlace` says whether Align sits in the toolbar or the header menu |
| `src/panel-header.ts` | The panel's header in the look of Home Assistant's subpage: Back, title, Help and its sheet in a native dialog, and the More options menu the panel fills |
| `src/floor-selector.ts` | Floor buttons: a floating segmented control, or a chip row on a phone |
| `src/editor-toolbar.ts` | Align until the site has a direction, Undo, Redo and Remove: floating, or a bottom bar on a phone |
| `src/map-stack.ts` | Address search button, map toggle, zoom and compass |
| `src/address-search.ts` | The Find your home card: field, Search, up to five results, the no result and unavailable states; sends one `spatial/address/search` per Enter or press, never while typing |
| `src/address.ts` | Pure rules of the address search: when a query may be sent, the street and town lines of a result, where the map goes for it, when Home Assistant has no home location, and whether to offer the home for a picked place (turf's distance, 25 m) |
| `src/map-paint.ts` | The map layers' colours, read from Home Assistant's theme at style load and on a theme change; a room's fill by its value (MapLibre feature state) for a card with `colour_by` |
| `src/map-cursor.ts` | The map's mouse pointer while no drag or press zone sets it |
| `src/floor-stack.ts` | All floors as an exploded stack of their rooms, pure and in site frame metres: floor order, floor heights, room fills and walls, the outline on the ground, the camera fit from the front corner, and the floor labels beside each floor |
| `src/room-values.ts` | `colour_by`: per area the brightest light that is on, or the temperature (the area's chosen sensor, else the average of its sensors), as the text under the name and the number its colour follows |
| `src/draft-labels.ts` | The one placement rule for length chips, room names and the chips of a drag on screen: outside the sides, apart from each other and from other labels, kept on screen, moved off a small shape |
| `src/room-labels.ts` | Room labels: area icon, name and net area in the panel, or the card's live value, placed and stepped by the room's size on screen |
| `src/styles.ts` | The floating card, pill buttons and phone bar shared by the controls, from Home Assistant's theme tokens |
| `src/onboarding.ts` | `nextStep`: the guide line's one step and its lit control, derived from the plan every time |
| `src/room-editor.ts` | The space editor controller: the area strip, what the guide reads of the plan, the map's outline offered to the Building, undo and redo, saving each action, area creation and rename, asking before a drawn box becomes a new room |
| `src/selection-layers.ts` | The map layers of the selection, the map's outline and the wall a typed length moves |
| `src/side-controls.ts` | Which sides of the selected shape show a length or a grip, and where |
| `src/length-field.ts` | The length of a side as a button and as an open field, with why its text was not applied |
| `src/box-interaction.ts` | Mouse, fingers and keys on the map turned into drags of rooms and room picks |
| `src/touch-press.ts` | Which finger pans or pinches the map and which one edits |
| `src/outline-resize.ts` | The drag of a corner or edge of the outline |
| `src/drag-preview.ts` | What a drag, a ring of corners or a drop kept unsaved shows: the shape, what it changes beside it, lengths and chips |
| `src/pointer-hint.ts` | The hint beside a mouse, and the ring and label of a held finger |
| `src/screen.ts` | Screen geometry shared by handles, press zones and labels |
| `src/pointer-snap.ts` | The pointer in lattice units, what it can snap to, and the marks that show it |
| `src/corner-ring.ts` | The outline drawn corner by corner |
| `src/snap.ts` | The snap engine, pure and in lattice units, per axis in tiers: room walls and corners, then the outline, then the axis lines through corners, then the map's building while there is no outline, else the grid |
| `src/lattice.ts` | Ring arithmetic on lattice points, one copy for drawing, snapping and dragging |
| `src/room-shape.ts` | Which room shapes can be stored, and the cuts and joins that keep them so |
| `src/room-push.ts` | What one drag does to every room of a floor: the dragged room wins |
| `src/press-zone.ts` | What a press at the pointer does, with its hint, touch label and cursor, so these cannot disagree |
| `src/drag-gesture.ts` | Which gesture a press and the pointer make, snapped unless Alt, and which wall a typed length moves |
| `src/drop-message.ts` | The words for what a drag did to the other rooms: the toast and the chips |
| `src/snap-highlight.ts` | The map layer that lights up what a point snaps to, in the theme's accent colour: a dot on a corner, a line on an edge, a line from a far corner it lines up with |
| `src/edge-drag.ts` | Edge and corner drag of the outline in any shape, pure and in lattice units, and which one a pointer grabs |
| `src/area-strip.ts` | The strip of pills, Building first: rename field, long press, arrow keys |
| `src/areas.ts` | Order of the areas, the next one to draw and names for new ones, apart from the strip |
| `src/history.ts` | Session undo and redo; a change that removes rooms keeps their floors and facade for the undo |
| `src/spatial-card.ts` | The card: wraps the panel element, without the header and tools; validates `colour_by`, and its editor (`getConfigForm`) offers `colour_by` only; loads the panel bundle when created |
| `src/map-view.ts` | Pure helpers: map bearing, style URL, map tiles token, floor order, room framing |
| `src/outline.ts` | The OSM building under or nearest a click, the bearing of its nearest wall, with turf, and the fields an Align pick writes |
| `src/site-frame.ts` | Applies the site frame from `spatial/site`: lon/lat to lattice units and back, for points and whole polygons; the minimum width of a room per unit system |
| `src/plan.ts` | Side lengths and area labels of a shape, the rings a clicked or reshaped outline may have, and the outline copied from a map building |
| `src/units.ts` | Lengths, map distances and areas shown in Home Assistant's unit system and number format (metric to two decimals, one for the outline size the guide offers, US feet and inches with primes), typed lengths read back in metres, and the toast text of a refused gesture (`refusalMessage`) or save (`saveFailure`) |
| `test/` | Unit tests (vitest) |

### Serving

| Part | How |
| --- | --- |
| Bundles | esbuild writes `spatial-panel.js` and `spatial-card.js`; the integration serves the folder under `/spatial_static`, registers the panel and adds the card to every page |
| Lazy loading | The card module is about 1 kB; it imports `spatial-panel.js`, with MapLibre, only when a card is created, at the same `?v=` URL as the panel so both share one module |
| MapLibre worker and shared chunk | esbuild also bundles MapLibre's worker as `maplibre-gl-worker.js`; code it shares with the panel goes to `chunks/`, named by content hash, so a browser never mixes an old chunk with a new bundle. The panel loads the worker from next to itself with its own `?v=`, and the integration counts the worker in that version. Each build first empties the output folder, except `.gitkeep` |
| Versions | Packages shared with Home Assistant's frontend use its exact versions, set by `tools/sync_frontend_versions.py` |

### Inside the panel

- The header, floor buttons, toolbar and map stack are own Lit elements styled with Home Assistant's theme
  variables; they use only the Home Assistant elements that are always loaded (`ha-icon-button`,
  `ha-svg-icon`, `ha-icon`), as `hass-subpage`, its toggle groups and Home Assistant's dialog are
  undefined on a deep link; the help sheet is a native `<dialog>` and the More options menu a
  plain list of buttons with `role="menu"`, as `ha-button-menu` is lazy too. Icons are `@mdi/js` named
  imports. The phone layout applies at a width of 600 px or less.
- Plan geometry works on lattice integers in the site frame that `spatial/site` publishes, rebuilt
  on every site load, so a unit system change reaches the next gesture; turf finds the wall bearing
  and cuts and joins rooms.
- A finger pans, except on a handle, where it drags at once, and after a hold of 300 ms, which
  draws, moves or adds. More than 8 px of movement before that is a pan; a second finger on the map
  takes the drag back. The time of the move itself counts: when a busy page runs the hold before a move
  made in time, nothing is drawn. A selected room's handles reach outside it only while its add band is on, so
  the next room can start beside the last. A closed length field passes its touches to the map and
  never drags at once; its click still opens it. MapLibre's touch points count every finger on the page, so `touch-press.ts`
  reads the browser's own.
- A press on the selected outline (`isResizable`) is hit-tested on its projected corners, then its
  edges, within the snap radius or 22 px of a finger, so it follows the outline on a turned map. A corner of a rectangle
  takes its two walls along. An outline corner snaps as a drawn corner and to the axis lines
  through the outline's corners that stay; a ring that would cross itself or get a side under one
  grid step shows in the warning colour and is refused on release with `reshapeChange` in
  `plan.ts`, the same ring rules as a ring of clicked corners. Straight corners stay in the write;
  the integration drops them. The map takes every press on a wall or corner; a grip only marks
  one, and a length opens its field on a click, so neither drags. A length is not shown where it
  would cover a corner or the middle of another wall of the shape. While a resize is
  live they follow the draft instead: each to its side, on a rectangle matched by place as the
  draft's ring may start at another corner, as plain lengths that count along, the held edge's one primary. The
  room labels under the draft hide, as the draft shows the area, and undo, redo and Delete are
  ignored, as the save is made against the room as grabbed.
- Every drop (with the rooms it pushed or pulled), outline resize, removal, floor clear, start over,
  undo and redo is one save, one at a time: `spatial/site/update` with `outline` for the building,
  a change with site fields (start over) as one `spatial/area/update_geometries` with `site`, else one
  `spatial/area/update_geometries` batch; all are recorded in the session history. No expected revs
  are sent, so the last writer wins. The toasts of a floor clear and a start over offer Undo, which
  is the editor's own undo. A refused save reloads the rooms and
  keeps the history position; its toast is a `hass-notification` with `duration: -1`, closed by
  the next save that succeeds.
- A typed length moves the wall at the right or bottom end of its side, or at the other end when
  that one lies on the outline. What the outline stops is saved as far as it goes, with a toast; a
  wall that does not get there for another reason saves nothing and keeps the field open.
- Align sends `bearing_deg`: the direction of the OSM building's outer edge nearest the click, with
  the building on its left. On an empty plan (no footprint and no outline) it also sends `origin`,
  that edge's left end in the aligned view. Once the site has a bearing, Align leaves the toolbar
  and the header menu's Change alignment starts the same tool.
  Change alignment is the one move of stored geometry: the integration turns the whole plan with the
  new bearing in the same write, by at most 45 degrees. It is not in the session history; aligning to
  the old wall again turns the plan back.
- The picked building: one polygon held in the panel, never stored. A click picks it before Align,
  and again until an outline is stored (once aligned only one that holds the click, clear of the picked
  one, before the first corner); the Align click picks the clicked wall's
  building. `nearestBuilding` in `outline.ts` takes the building under the click, else the one whose
  edge is nearest within 8 px (mouse) or 22 px (touch). While a building can be picked, the one
  under the pointer is lit, read at most once per animation frame; below zoom 16 nothing is lit and
  a click zooms in to 18.
- The map's outline: the panel offers the picked building, or after a reload finds the building a
  grid step inside the site origin once the map is idle, and `mapOutline` in `plan.ts` turns its outer ring into the
  outline: first steps under 0.5 m between near-parallel walls are merged into the longer wall;
  then walls within 3 degrees of a site axis, or at most one map tile unit (zoom 14, 4096 units
  a tile) across it, are straightened onto it (diagonal walls stay), an inset of 150 mm as a
  negative buffer (the shape minus a band along every edge and a square on every corner, with
  `@turf/difference`; the largest part stays, parts narrower than 300 mm disappear), corners
  rounded to the lattice, and no offer when nothing is left, an edge falls under one grid step
  or the ring touches itself. In the length check after Use outline or a closed ring, as for any selected
  outline, a shape that is no axis rectangle gets a plain length on every side (`showSideControls` in
  `side-controls.ts`). While the Building pill is active without an outline, the editor shows it
  dashed with the guide line's question; otherwise, until an outline is stored, it shows dotted.
  Either way every gesture snaps to it in the tier after the axis lines, and it never stops a move.
  Use outline saves it in one write and one undo step; nothing about the map
  building is stored.
- Without a home location in Home Assistant (unset or 0, 0) and with nothing drawn, the panel
  starts on MapLibre's globe with the search card open. A picked result fits the map to its box,
  else flies to its point at building zoom, and closes the card. The query lives only in the
  card: it is not logged or stored.
- After a saved Align, and after a click on another building while the map's outline is offered,
  the panel offers the building's middle (polylabel) as Home Assistant's home in a
  `hass-notification` toast (none within 25 m of the home); its action writes latitude and
  longitude with `config/core/update`, and the next toast's Undo writes the old ones back. A
  search pick and a click before Align ask nothing; nothing is stored.
- The guide line: `nextStep` in `onboarding.ts` takes the plan as plain data (home location and
  whether the map draws a building there, search used, bearing, outline, the map outline's
  question or length check, every floor with its areas and which have a shape, the floor in view,
  whether Align is on, the selected and the next room, a drawn box that waits to become a room) and
  returns the one step: that box's question, find the home, choose a floor (on All), align,
  the outline question or drawing it, the length check, the next area to draw, the floor done
  with Next floor, or done. Its line is the only instruction on screen, and the one button on that line it
  needs gets the tinted fill and 1.5 px ring (`litControl` in `styles.ts`). Picking
  the building turns Align on. Nothing is stored: at start
  a plan with work left opens on the step's floor, and a skipped or finished step follows from
  the data. Before any Align the picked building shows dashed and Align is on.
- With every area of the floor placed, a drag from empty floor leaves an unsaved draft and the guide
  asks `Add a new room?`. `Add room` or Enter creates the area, then saves the box and what it pushed
  in one geometry write; Undo takes back the shapes, the area stays. Discard, Esc, Delete, Undo, a
  press on the plan and a floor change drop the draft, and so does a reload in which a pushed room or
  the outline changed. A failed `Add room` keeps the question while no area was made.
- Areas are created and renamed with Home Assistant's area registry commands; renaming the
  building sends `config/core/update` with `location_name`.
