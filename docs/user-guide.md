# User guide

Draw your home on Home Assistant's map. Every change saves at once.

You need Spatial [installed](../README.md#install), an administrator account, and areas on floors (**Settings › Areas, labels & zones**). Areas without a floor are under **No floor**.

## Draw your home

Open **Floor plan** in the sidebar. One line says what to do next: at the top during setup, above the bottom row once you draw rooms. Finished steps are skipped.

1. **Find your home** (only if the map shows no building there). Type your address, press **Search**, pick a result. **No address found**: add the town. Search unavailable: **Retry**, or pan the map.
2. **Click your home** on the map (phone: tap). **No building here**: click on the building itself. Your home not on the map: press **Not on the map**.
3. **Click the front wall of your home.** The map turns so that wall lies flat. Wrong building: **Pick another building**. Home not on the map: turn the map until your street lies level (drag with the right mouse button; phone: two fingers), then **Use map direction**.

   ![The wall under the pointer highlighted](images/align.png)

4. **Home location.** If asked, press **Move** or **Use as home** to set Home Assistant's home here, or close the message. **Undo** takes it back.
5. **Outline.** Press **Use outline**, or **Draw it myself**: click each outer corner (middle of the wall), then the first again. **Esc** takes back a corner. Wrong building: click another.
6. **Check one length you know**: click it, type the real length, press **Enter**, then **Looks right**. Nothing to click: drag a wall instead.
7. **Rooms.** Drag a box for the room named above the bottom row (phone: hold first), to the middle of each wall.

   ![The line names the next room](images/draw.png)

8. Press **Next floor** (shown once you draw the floor's last room) or pick a floor, and repeat. **All** shows your floors stacked. Skipped the outline: **Draw outline** appears when a floor is done.

   ![All floors stacked above the map](images/all.png)

## Change a room

Pick its floor (**All** is view only). The pointer shows what a drag will do.

![The living room selected, with its corners and side lengths](images/hero.png)

| Where you press | Drag | Click |
| --- | --- | --- |
| Empty floor | Draws the next room | Deselects |
| Wall of another room | Draws the next room beside it | Selects it |
| Inside another room | Pans the map; draws after a click on an undrawn name in the bottom row | Selects it |
| Inside the selected room | Moves it | |
| Wall or corner of the selected room | Stretches it | |
| Just outside the selected room | Draws the next room, or [adds a piece](#add-a-piece-to-a-room) | |
| Length on the selected room | | [Type it](#type-a-length) |

- Bottom row: your home, then the floor's areas. Dashed square: not drawn yet. Click one to draw it next, also inside another room.
- Click a highlighted name again to rename it. The first one renames your Home Assistant location.
- Drags snap to walls and corners, else to 10 cm (4 in). **Alt** gives 2.5 cm (1 in).
- A room must be wider than 30 cm (6 in).
- The bin button or **Delete** removes a drawing; the area stays.
- A room's size is the floor inside the walls (outer 30 cm or 6 in, inner 10 cm or 4 in). Side lengths run from wall middle to wall middle.
- Small room: point at it or tap it to see its name.

### Rooms that meet

Rooms do not overlap: the one you drag wins.

| You | The other room |
| --- | --- |
| Drag into it | Makes way; the lost floor is hatched |
| Leave a part of it 30 cm (6 in) wide or less | Loses that part, which joins your room where it fits |
| Cover it, or leave only such a part | Loses its drawing; draw it again |
| Cut it in two | Keeps the largest piece |
| Pull a wall in, away from it | Grows after it |
| Move a room away from it | Stays; takes the floor back if yours lay inside it without touching its outer walls |
| Hold **Alt** | Still makes way, but never grows: pulling a wall in leaves a gap |

A message names a room that lost its drawing and counts the rooms changed on other floors.

### Type a length

Click a length, type, press **Enter** (**Tab**: apply and open the next, **Esc**: cancel). Or just type: with a room or outline selected, a digit opens its width.

| Length | Wall that moves |
| --- | --- |
| Width | Right; left if only the right one is on the outline |
| Depth | Bottom; top if only the bottom one is on the outline |

- Other rooms make way but never grow. The wall stops at the outline.
- 0.10 to 100 m, or 4″ to 328′ (12' 6", 12 6, 150" or 12.5').
- Missing length: zoom in.

### Add a piece to a room

For an L-shaped room:

1. Click the room.
2. Drag a box starting just outside a wall and touching the room. Sides: at least 10 cm (4 in).

Once every room on the floor is drawn, the room you just drew takes a piece without step 1. The line above the bottom row says when a drag adds.

## Change the outline

Click your home's name in the bottom row.

- Drag sides and corners. A corner snaps square to its neighbours; drop it elsewhere for a slanted wall, and zoom in to place it finer. The outline cannot be moved as a whole.
- A straight wall takes a typed length if it has a square corner at one end, except in an outline with a courtyard.
- Rooms on every floor make way. Rooms follow a straight side pulled out 10 cm (4 in) or more; a slanted side only makes them make way.
- Dragging a corner, **Alt** or typing also only makes them make way.
- A room left outside, or 30 cm (6 in) wide or less, loses its drawing. So does a terrace the house grows over.
- A warning colour (outline crosses itself, a side under 10 cm or 4 in, or a room cannot take the shape): not saved.
- A room you start outside the outline stays outside, such as a terrace.

## Add a new room

Press **New area**, name it and draw it. Or, with every room drawn, drag on empty floor, then press **Add room** (or **Enter**). **Discard** or **Esc** drops it.

## Undo, saving and starting again

- A failed save says why, or offers **Retry**.
- **Undo** and **Redo** work until you leave or reload the page, or the alignment of a drawn plan changes. A new area stays in Home Assistant.
- Undo overwrites changes made meanwhile on another device.
- The three dots menu:

| Entry | Does |
| --- | --- |
| Change alignment | Turns the map to another wall you click, or to how you turned it (**Use map direction**); the plan turns with it, by at most 45 degrees. Fix a wrong alignment by aligning again |
| Clear (floor name) | Removes all rooms on this floor |
| Start over | Removes all rooms, the outline and the alignment. Areas, floors and home location stay |

No confirmation is asked. After a reload, only a Home Assistant backup brings your plan back.

## Map buttons

Bottom right: search an address, show or hide the map, zoom, and a compass that turns back to your house. **?** at the top explains symbols and keys.

## On a phone

![The living room selected on a phone](images/phone.png)

A quick drag pans. To draw, hold first.

| Touch | Does |
| --- | --- |
| Hold on empty floor or another room's wall until the ring is full, then drag; after a tap on an undrawn name, also inside another room | Draws a room |
| Hold inside the selected room, then drag | Moves it |
| Hold just outside a room you just drew, then drag | Draws the next room |
| Hold a little outside a room you tapped, then drag | Adds a piece |
| Drag a wall or corner of the selected room | Stretches at once |
| Tap | Selects, deselects, or opens a length |
| Second finger | Cancels the drag; pinch zooms |
| Long press on a name in the bottom row | Renames |

## Keys

| Key | Does |
| --- | --- |
| Space or middle button + drag | Pan |
| Alt + drag | No snapping, other rooms never grow |
| Ctrl Z, Ctrl Shift Z (Mac: Cmd) | Undo, redo |
| Esc | Cancel a drag or new room; take back an outline corner |
| Delete | Remove the selected drawing |
| 0-9 | Type the width of the selected drawing |

## Dashboard card

![The card showing the ground floor](images/card.png)

**Add card** › **Spatial map**, best in a Panel view. Anyone who sees the dashboard sees the map; it is view only.

```yaml
type: custom:spatial-map-card
floor: ground_floor
colour_by: brightness
```

The visual editor offers `colour_by`; set the others in the code editor.

| Option | Value | Shows |
| --- | --- | --- |
| `floor` | not set | Floor buttons for floors with rooms; pan and zoom |
| | `all` | All floors stacked, fixed. An empty floor says "not drawn" |
| | a floor id | That floor, fixed |
| `show_map` | not set | The map, except with `floor: all` |
| | `true` / `false` | The map / the plan on the card's background |
| `colour_by` | not set | No colours. The other two need one floor in `floor` |
| | `brightness` | The area's brightest light, 0 to 100 %, or `Off` |
| | `temperature` | The area's chosen temperature sensor, else its sensors' average. Cool 15 °C, neutral 21 °C, warm 28 °C |

An entity counts for its own area, else its device's. Unavailable and unknown are ignored.

| `colour_by: brightness` | `colour_by: temperature` |
| --- | --- |
| ![Rooms coloured by their brightest light](images/card-brightness.png) | ![Rooms coloured by temperature](images/card-temperature.png) |

## Known limits

| Limit | What you can do |
| --- | --- |
| A wall at another angle than the front wall cannot be drawn or stretched | Draw past a slanted outer wall: the room stops at the outline |
| A room reaching up from another floor does not make way | Keep that spot free yourself |
| Squaring a crooked corner outward leaves a narrow gap beside rooms already drawn | Square the outline first, or draw a box over the gap |
| At a slanted outline a room can lose its neighbour, or stop counting as on the outer wall | End the shared wall at an outline corner |
| The map's buildings are about 0.4 m off, steps under 0.5 m smoothed away | Check one length; for a missing step, remove the outline and draw it yourself |
| **All** spaces floors evenly, not by real height | Use it as an overview |

For tools and scripts: [websocket API](../custom_components/spatial/README.md#websocket-api).
