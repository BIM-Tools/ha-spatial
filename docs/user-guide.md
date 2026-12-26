# User guide

Draw your house once, on Home Assistant's own map: the building outline, then each room with a
drag, along the walls of your house. Every action saves at once and can be undone.

Needs an administrator account and Spatial installed (see the [README](../README.md#install)).

## How it works

| Concept | What it is |
| --- | --- |
| Floor | A Home Assistant floor; its level orders the floor buttons |
| Area | A Home Assistant area on a floor, with its name and icon; Spatial gives it an optional footprint |
| Footprint | One polygon per area, drawn on the wall axes (the middle of each wall), so neighbouring rooms share edges |
| Building | The outline on the axis of the exterior walls, one per installation; indoor rooms stay inside it. Its name is Home Assistant's location name |
| Site direction | The direction of one wall of your house; the map turns so that wall is horizontal, and boxes follow it |

## First run

Create floors and put areas on them first (Settings > Areas, labels & zones); areas without a
floor land under No floor. Open **Floor plan** from the sidebar (admins only; hide it by
long-pressing the sidebar title). The line at the top names the next step and lights the button
to press; finished steps are skipped and leaving resumes at the first unfinished one. The
Configure form also holds **Address search server**: leave it at OpenStreetMap unless you run
your own Nominatim server or OpenStreetMap asks you to change it.

**Find your home.** Type street, number and town, press **Search** or Enter. Pick a result (up
to five). No result: check spelling. Server unreachable: **Retry**. The magnifier on the map
controls reopens the card. What is sent: [README](../README.md#privacy).

**Click your home.** Click the building. A click inside a building picks it; on a terrace the
side of the shared wall decides. Wrong one: **Pick another building**. On a phone, tap.

**Home location.** After Align, a toast offers to move Home Assistant's home location to the
middle of the building (**Use as home** / **Move**, only beyond 25 m). Only latitude and
longitude change; **Undo** is offered. Needs an administrator.

1. **Align.** Press **Align** and click the wall the rooms follow; the map turns so it is
   horizontal. Later: More options > **Change alignment**.

   ![Align on the ground floor: the guide line on top, the wall under the pointer highlighted](images/align.png)

2. **Draw the building.** Use the map's outline (**Use outline**, dashed, offset to the wall
   axis) or **Draw it myself** (click each corner, click the first to close). Then check one
   length you know and press **Looks right**. Escape or Undo takes back the last corner.
3. **Draw the rooms.** Drag a box (on a phone, hold first) for the room the guide line names,
   then the next: neighbours share their walls. More in [Editing](#editing).

   ![The ground floor while its rooms are drawn: the guide line names the next room](images/draw.png)

4. **Next floor** opens the next floor with an area to draw.
5. **All** shows the floors stacked over the outline.

   ![All floors stacked in 3D; the strip shows only the building pill, Home](images/all.png)

## The panel

The map fills the page under a header with Back (to Spatial's integration page), Help and the
**More options** menu. The floor buttons float top left; Undo, Redo and Remove shape top right, with
Align until you have used it; the map controls bottom right and the area strip at the bottom.

### More options

| Entry | Does |
| --- | --- |
| Change alignment | Starts Align again: the view turns to the wall you click and the whole plan turns with it, by at most 45 degrees. Click the old wall to turn it back |
| Clear *floor* | Removes every room on this floor, one undo step, no confirmation; the outline stays |
| Start over | Removes all rooms, the outline, the site direction and grid origin; no confirmation. Areas, floors and home location stay |

### Floor buttons

| Button | Shows |
| --- | --- |
| All | Every floor stacked over the outline, seen from the front corner; view only |
| A floor | That floor's plan |
| No floor | Areas without a floor |

### Room labels

Each room on a floor shows its area's icon, name and net area, in m² or ft² as Home Assistant's
unit system says. A smaller room drops the area, then the name; a tiny room shows its name while pointed at, for 2 s after a tap, or while it is selected. The outline
shows the building's name until the floor has rooms.

### The area strip

| Pill | Means |
| --- | --- |
| Building | The outline, under Home Assistant's location name; always first |
| Filled square | The space has a shape |
| Dashed square | No shape yet |
| Highlighted | The selected shape, else the next room to draw |
| New area | Creates "Room 1" (the first free number) in Home Assistant at once, on this floor, makes it the next room to draw and opens its name |

Click the highlighted pill again to rename the area (the Building pill renames the Home
Assistant location, admins only).

### Editing

There are no tools to choose: what a drag does depends on where you press. The pointer says what
will happen before you press. Editing works on a floor, not on All.

![The ground floor with the living room selected, with its corners and side lengths](images/hero.png)

| Where you press | Drag | Click |
| --- | --- | --- |
| Empty floor | Draws the next room | Deselects |
| On or just inside a wall of a room that is not selected | Draws the next room beside it | Selects that room |
| Well inside a room that is not selected | Pans the map | Selects that room |
| Well inside the selected room | Moves it | |
| A wall of the selected room | Stretches that wall | |
| A corner of the selected room | Moves its two walls | |
| Just outside the selected room | Draws the next room, or [adds a piece](#add-a-piece-to-a-room) | |
| A length on the selected room | | Lets you [type it](#type-a-length) |

- The guide line names the next room. To draw another one first, click its pill.
- Points snap to nearby walls and corners, or in line with a corner, which light up, else to a
  10 cm (4 in) grid. A gap narrower than one grid step closes.
- A room must be wider than 30 cm (6 in), as its walls take that much. A piece you add needs sides
  of at least 10 cm (4 in).
- A drop saves at once. **Esc** during a drag puts everything back.

#### Rooms that meet

Rooms on a floor do not overlap: the one you drag wins. You see the result while you drag, and
dragging back restores it.

| You | The neighbour |
| --- | --- |
| Drag into it | Makes way; the floor it gives up is hatched |
| Leave a part of it 30 cm (6 in) wide or less | Loses that part, which joins the room you drag where it fits |
| Cover it, or leave only such a part | Goes back to the rooms to place |
| Cut it in two | Keeps its largest piece |
| Pull a wall in, away from it | Follows and grows |
| Move a room away from it | Stays as it is |
| Hold **Alt** | Still makes way, but never follows, so pulling a wall in leaves a gap |

- After the drop the result stays: a neighbour does not grow back when you move the room away
  later. **Undo** brings it back.
- A message says what happened to the neighbours, such as "Kitchen made room for Living room",
  and offers **Undo**.
- **Alt** also places without snapping, in steps of 2.5 cm (1 in).

#### Type a length

The selected room shows its lengths as fields. Click one, type the new length and press
**Enter**. **Tab** does the same and opens the next length; **Esc** cancels.

| Length | Wall that moves |
| --- | --- |
| Width | The right one; the left one when only the right one is on the outline |
| Depth | The bottom one; the top one when only the bottom one is on the outline |

- A rectangle shows one width and one depth; any other shape a length per wall. There the width
  moves the wall at the right end of the side, the depth the wall at its bottom end, with the same
  exception for the outline.
- Neighbours make way, but never follow.
- When the outline stops the wall, it goes as far as it can and a message says so.
- From 0.10 to 100 m, but a room stays wider than 30 cm (6 in). In US customary units from 4″ to 328′, typed as 12' 6", 12 6, 150" or 12.5'.
- A small room on screen shows fewer lengths: zoom in.

#### Add a piece to a room

For an L-shaped room:

1. Click the room.
2. Drag a box that starts just outside one of its walls.

Right after you draw a room, a drag just outside it draws the next room, so rooms in a row need
no clicks. Clicking the room turns adding on. Once every room on the floor has a shape, a selected
room takes a piece without that click. The second line of the guide says which it is.

#### The outline

Click the Building pill to correct the outline.

- Drag its corners and sides. A rectangle stays a rectangle.
- Click a length to type it, on a rectangle only.
- The outline does not move as a whole, and rooms never change with it. Spatial refuses
  an outline that cuts through a room; a room left wholly outside it counts as outdoor.
- An outline that crosses itself or has a side under 10 cm (4 in) shows in the warning colour and
  is not saved.
- Rooms stop at the outline. A room you start outside it stays outside, such as a terrace.

#### A room that is not in Home Assistant yet

Press **New area** and draw it. Or, once every room on the floor has a shape, drag on empty floor:
the box stays dashed and the guide asks `Add a new room?`.

- **Add room** or **Enter** creates the area and opens its name. Neighbours that made way change
  only now.
- **Discard**, **Esc** or a click on the map drops the box, and nothing is created.

#### Remove, undo and saving

- **Remove shape** or the **Delete** key removes the selected shape; the area stays. It is then
  the next room to draw, and a message offers **Undo**.
- **Undo** and **Redo** cover this session. One drop, neighbours included, is one step.
- Undo restores shapes only: an area you created stays in Home Assistant.
- Saving is silent. A failure shows a message with **Retry**, or says why Spatial refuses it.

#### Keys

| Key | Does |
| --- | --- |
| Space + drag, middle button + drag | Pan |
| Alt + drag | No snapping, no following |
| Ctrl Z, Ctrl Shift Z | Undo, redo |
| Esc | Cancel a drag or a new room; take back the last outline corner |
| Delete | Remove the selected shape |
| Enter | Add the new room; apply a typed length |
| Tab | Apply a typed length and open the next one |

### Map controls

| Control | Does |
| --- | --- |
| Find an address | Opens the address search card; picking a result flies the map there |
| Map | Shows or hides the map under the plan; off shows the plan on the page colour. Remembered in this browser |
| Zoom in, zoom out | Zooms the map |
| Compass | Turns with the map; a click turns back to the site direction ("Face the house"), or north up before any Align ("Face north") |

- The map is Home Assistant's own, light or dark with the theme, with tiles from Home Assistant;
  the plan takes its colours from the theme.
- On a floor the map lies flat, turned to the walls of your house; All also rotates and tilts.

### On a phone

![The ground floor on a phone, the living room selected](images/phone.png)

The floors are a chip row under the header; Undo, Redo and Remove are a bar at the bottom. A quick
drag pans the map. To draw, hold first:

| Touch | Does |
| --- | --- |
| Quick drag | Pans |
| Hold on empty floor, or on a wall of a room that is not selected, until the ring is full, then drag | Draws the room the label names |
| Hold inside the selected room, then drag | Moves it |
| Hold just outside a room you just drew, then drag | Draws the next room |
| Hold just outside a room you tapped, then drag | Adds a piece |
| Drag a wall or corner of the selected room, from on or just inside it | Stretches or resizes at once |
| Tap | Selects a room; on empty floor deselects; on a length lets you type |
| A second finger | Cancels the drag; pinch to zoom |
| Long press on a pill | Renames |

## Dashboard card

![The card fixed to the ground floor in a panel view](images/card.png)

Add `custom:spatial-map-card`, best in a Panel view. Everyone who can see the dashboard sees the
map; there are no tools.

| `floor` | Shows |
| --- | --- |
| not set | Floor buttons for the floors with rooms; pan and zoom |
| `all` | All floors' rooms stacked from the front corner, fixed, every floor at the same scale like an axonometric drawing; a floor without rooms shows "<floor> · not drawn" with a dashed outline |
| a `floor_id` | That floor as a plan, fixed |

| `show_map` | Shows |
| --- | --- |
| not set | No map under all floors (`floor: all`); the map under one floor or the floor buttons |
| `true` | The map |
| `false` | The plan on the card's own background |

| `colour_by` | Colours each room of a card fixed to one floor, and writes the value under its name |
| --- | --- |
| not set | The rooms as they are |
| `brightness` | The brightest `light` of the area that is on, 0 to 100 %, in Home Assistant's light colour (`Off` and no colour when none is on) |
| `temperature` | The temperature sensor chosen for the area in Home Assistant, else the average of the area's `sensor` entities with device class temperature, on a scale from cool at 15 °C through a neutral grey at 21 °C to heat at 28 °C (shown to one decimal in the sensor's own unit) |

An entity belongs to the area it is set to, else to the area of its device. Unavailable and
unknown states are left out. The all-floors view and the panel ignore `colour_by`. The card
editor offers `colour_by`; the other options are set in YAML.

## What Spatial computes

| Value | Where you see it |
| --- | --- |
| Net area: the footprint moved in by half a wall | Room labels in the panel; `area_m2` in the API |
| Neighbours: rooms sharing a wall axis | The API (`spatial/area/adjacent`) |
| On the facade: a room sharing the outline | The API (`on_facade`) |
| Outdoor: a room outside the outline | The API (`is_external`) |
| Room at a point | The API (`spatial/query_point`) |
| Stack: the floors in floor order, each room on every floor it occupies, the outline on the ground | All, and the card |

The sizes shown while drawing are previews.

## Set through the API only

The panel does not edit these; tools and scripts set them through the
[websocket API](../custom_components/spatial/README.md#websocket-api), and the
[importer](../tools/README.md) sets floor heights.

- Floor elevation and height (`spatial/floor/update`)
- `floors_up`
- `on_facade_override`
- Grid origin (the site's `origin`): only Align on an empty plan sets it from the panel

## Known limits

- Rooms follow the site direction. A wall at another angle, as where a room meets a slanted
  outline, cannot be drawn or stretched.
- A room that reaches up from another floor does not make way.
- Where a slanted outline cuts a room, a corner can land off the outline's own corners; then the
  room can lose its neighbour or facade along that wall.
- After the first room or the outline, a new Align keeps the grid origin, so the grid turns
  around the old origin.
- Align needs a building in the map tiles.
- The map's buildings are about 0.4 m accurate, so check one length. The map outline is
  straightened and small steps under 0.5 m are merged; draw them back if they matter.
- Undo covers this browser session only, and overwrites changes made elsewhere in the meantime.
- After a reload, Clear floor and Start over can no longer be undone either. Restore a Home
  Assistant backup instead: `.storage/spatial` is in every backup.
- The floors in All lie evenly apart in floor order, whatever elevation a floor has.
