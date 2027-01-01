# frontend

The map panel and the read-only dashboard card: one source, built into
`custom_components/spatial/frontend/`.

- Using them: [user guide](../docs/user-guide.md).
- Build and checks: [Getting started](../AGENTS.md#getting-started), [Commands](../AGENTS.md#commands).
- Package versions: [Single implementations](../AGENTS.md#single-implementations).

## Architecture

### Files

All in `src/`; unit tests in `test/` (vitest).

| Panel, card and chrome | Purpose |
| --- | --- |
| `spatial-panel.ts` | Panel element: map, style, Align, websocket calls |
| `panel-state.ts` | Site, frame, rooms, floors and bearing as received |
| `panel-header.ts` | Header, Help dialog, More options menu |
| `floor-selector.ts` | Floor buttons |
| `editor-toolbar.ts` | Align, Undo, Redo, Remove |
| `map-stack.ts` | Search button, map toggle, zoom, compass |
| `onboarding.ts` | Guide line: the one next step |
| `styles.ts` | Shared control styles from theme tokens |
| `spatial-card.ts` | Card wrapper, config validation, config form |

| Address and map | Purpose |
| --- | --- |
| `address-search.ts` | Find your home card |
| `address.ts` | Pure search rules and the home question |
| `outline.ts` | OSM building pick, wall bearing, Align fields |
| `map-view.ts` | Map bearing, style URL, tiles token, framing |
| `map-paint.ts` | Layer colours from the theme, fill by room value |
| `map-cursor.ts` | Mouse pointer outside drags |
| `floor-stack.ts` | The All view: stacked floors and their labels |
| `room-values.ts` | `colour_by` values per area |
| `room-labels.ts` | Room labels |
| `draft-labels.ts` | Placement of chips and names during drags |

| Editing | Purpose |
| --- | --- |
| `room-editor.ts` | Editor controller: saving, undo, area creation |
| `history.ts` | Session undo and redo |
| `areas.ts` | Area order, next room, new names |
| `area-strip.ts` | Area pills, rename |
| `box-interaction.ts` | Mouse, finger and key input into drags |
| `touch-press.ts` | Which finger pans or edits |
| `press-zone.ts` | What a press does, with hint and cursor |
| `drag-gesture.ts` | Press and pointer into a gesture |
| `outline-resize.ts` | Drag of outline corner or edge |
| `edge-drag.ts` | Pure outline resize and hit test |
| `corner-ring.ts` | Outline drawn corner by corner |
| `pointer-snap.ts` | Pointer on the lattice and snap marks |
| `snap.ts` | Pure snap engine |
| `snap-highlight.ts` | Highlight of what snaps |
| `pointer-hint.ts` | Mouse hint and held finger ring |
| `drag-preview.ts` | What a drag or unsaved draft shows |
| `drop-message.ts` | Toast and chip text after a drag |
| `selection-layers.ts` | Map layers of the selection |
| `side-controls.ts` | Lengths and grips per side |
| `length-field.ts` | Typed length field |

| Geometry | Purpose |
| --- | --- |
| `site-frame.ts` | Lon/lat to lattice and back |
| `lattice.ts` | Ring arithmetic on lattice points |
| `room-shape.ts` | Storable room shapes, cuts and joins |
| `room-push.ts` | What a drag does to other rooms |
| `plan.ts` | Lengths, ring checks, outline from map building |
| `screen.ts` | Screen geometry |
| `units.ts` | Home Assistant units, typed lengths, refusal texts |

### Serving

| Part | Rule |
| --- | --- |
| Bundles | `spatial-panel.js`, `spatial-card.js`, served under `/spatial_static`; the card is added to every page |
| Lazy card | The card module imports the panel bundle only when a card is created, with the same `?v=` so both share one module |
| Worker, chunks | `maplibre-gl-worker.js` counts in `?v=`; shared code goes to hashed `chunks/`, so old and new never mix |
| Clean build | Each build empties the output folder, except `.gitkeep` |

### Inside the panel

Header and controls

| Rule | Why or where |
| --- | --- |
| Own Lit elements; only `ha-icon-button`, `ha-svg-icon`, `ha-icon` | Others, such as `ha-button-menu` and `hass-subpage`, are undefined on a deep link |
| Help is a native `<dialog>`, the menu a list with `role="menu"` | Same reason |

Geometry

| Rule | Why or where |
| --- | --- |
| Plan geometry works on lattice integers in the `spatial/site` frame | Rebuilt on every site load, so a unit change reaches the next gesture |

Touch and press

| Rule | Why or where |
| --- | --- |
| Finger: pans, except on a handle (drags at once) or after a 300 ms hold | Over 8 px of movement during the hold is a pan |
| A move timed inside the hold aborts, even if the hold timer ran first | A busy page runs the timer late |
| A second finger on the map takes the drag back | It is a pinch |
| Count fingers from the browser's touches, not MapLibre's points | Those count every finger on the page |
| A closed length field passes touches to the map, never drags at once | Its click still opens it |
| Selected room's handles reach outside only while its add band is on | So the next room can start beside it |

Drawing and outline

| Rule | Why or where |
| --- | --- |
| Outline press hit-tests projected corners, then edges | So it follows a turned map |
| The map takes presses on walls and corners; grips only mark | Lengths open on click, so neither drags |
| A refused ring or a room that cannot take the shape warns during the drag and is not saved | Same `ringRefusal` rules as clicked corners, then `followOutline` |
| Straight corners stay in the write | The integration drops them on read |
| Room labels hide under a resize draft; Undo and Delete keys are ignored | The save is against the outline and rooms as grabbed |
| Map outline snaps after rooms, outline and axis lines; never stops a move | The map is only roughly right |

Saving and undo

| Rule | Why or where |
| --- | --- |
| One action is one write, one at a time, recorded in history | A second would build on stale shapes |
| Every plan edit: `spatial/area/update_geometries`, with `site` when the outline or site changes | `_send` |
| No expected revs are sent | Last writer wins |
| A retryable save failure toasts with `duration: -1` until a later save succeeds | Every failure reloads rooms, history position kept |
| A drop's toast says only what the floor in view cannot show, without Undo | The toolbar has Undo |

Align and the map building

| Rule | Why or where |
| --- | --- |
| Align sends `bearing_deg`; on an empty plan also `origin` | With shapes the origin stays; the plan [moves with the grid](../custom_components/spatial/README.md#data) |
| An Align on a drawn plan, or a new bearing from another client, clears session history, save Retry and new-room draft | Their shapes predate the move; an Align on an empty plan and own Start over, undo and redo keep them |
| After Align or a re-pick, offer the building's middle as home, unless within 25 m | `config/core/update`, with Undo |
| The address query is not logged or stored | Personal data |

Guide line

| Rule | Why or where |
| --- | --- |
| `nextStep` returns one step, derived from the plan each time | Nothing stored; one instruction on screen |
| `<Floor> done` and `Next floor` hide once the outline is stored, until a room's first shape in this visit to the floor | Else the line repeats the floor buttons |

New room

| Rule | Why or where |
| --- | --- |
| With all areas placed, a drawn box is a draft until `Add room` or Enter | Creates the area, then saves in one write; Undo keeps the area |
| A reload that changed a pushed room or the outline drops the draft | Its push was computed on the old shapes |
