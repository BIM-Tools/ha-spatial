# Spatial

[![Home Assistant Marketplace](https://img.shields.io/badge/Marketplace%20(HACS)-add%20from%20link-41BDF5.svg)](https://github.com/BIM-Tools/ha-spatial#install)
[![Release](https://img.shields.io/github/v/release/BIM-Tools/ha-spatial)](https://github.com/BIM-Tools/ha-spatial/releases)

Room footprints for Home Assistant areas, drawn on Home Assistant's own map.

Home Assistant knows your floors and areas, but not where they are. Spatial gives each area a
footprint and each floor a height, on the same map as your zones. No walls, furniture or 3D modelling.

![The Floor plan panel: the ground floor on Home Assistant's map, the living room selected](https://raw.githubusercontent.com/BIM-Tools/ha-spatial/main/docs/images/hero.png)

![All floors stacked above Home Assistant's map](https://raw.githubusercontent.com/BIM-Tools/ha-spatial/main/docs/images/all.png)

- Draw the outline of your home, then drag a box for each room.
- Spatial works out how big each room is and which rooms touch.
- A dashboard card shows one floor or all floors, and can colour rooms by light or temperature.
- Your plan stays in Home Assistant and is in every backup.
- Tools can read the rooms and ask which room a point is in
  ([websocket API](https://github.com/BIM-Tools/ha-spatial/blob/main/custom_components/spatial/README.md#websocket-api)).

## Install

Spatial installs from the new **Marketplace**: HACS, built into Home Assistant since 2026.11.

1. Open **Settings › Marketplace**, choose **Add from link**, paste
   `https://github.com/BIM-Tools/ha-spatial`, press **Add** and install Spatial from the page
   that opens.
2. Restart Home Assistant.
3. Open **Settings › Devices & services › Add integration**, search for **Spatial** (or use
   the button below) and press **Open floor plan** in the last step. Later, **Floor plan** is in
   the sidebar.

   [![Add Spatial to Home Assistant](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=spatial)

Needs Home Assistant 2026.11 or newer. Like every Marketplace project, Spatial is a community
project, not tested or supported by the Home Assistant project.

<details>
<summary>Install by hand</summary>

Download `spatial.zip` from the [latest release](https://github.com/BIM-Tools/ha-spatial/releases),
unzip it into `config/custom_components/spatial/`, restart Home Assistant and continue with
step 3. Use the release zip, not a copy of this repository: the panel and card are built into
the zip and are not in git.

</details>

## First steps

1. Create your floors and put your areas on them: **Settings › Areas, labels & zones**.
2. Open **Floor plan** in the sidebar and follow the line at the top: find your home, click its
   front wall, draw the outline, then the rooms.

The [user guide](https://github.com/BIM-Tools/ha-spatial/blob/main/docs/user-guide.md) has every step.

## Put it on a dashboard

Edit a dashboard, choose **Add card** and pick **Spatial map**. To show one floor and colour its
rooms, open the code editor (`floor` is a floor id):

```yaml
type: custom:spatial-map-card
floor: ground_floor     # one floor, or "all" to stack every floor
colour_by: brightness   # or temperature (one floor only)
```

All options: [user guide](https://github.com/BIM-Tools/ha-spatial/blob/main/docs/user-guide.md#dashboard-card).

## Privacy

Your plan never leaves Home Assistant. Only an address search does, when you press **Search**.
It goes to [OpenStreetMap Nominatim](https://nominatim.org/), the same service Home Assistant
uses to find your home during setup, and Spatial keeps nothing. To use your own server, set
**Address search server** under **Settings › Devices & services › Spatial › Configure**.

<details>
<summary>What an address search sends</summary>

- When: only when an administrator presses **Search** (or Enter, or **Retry**). Never while typing.
- Sent: the typed text, Home Assistant's language, a user agent naming this integration, and an
  area of about 50 km around your home location rounded to 0.1 degree. Nominatim also sees your
  IP address: [OSMF privacy policy](https://osmfoundation.org/wiki/Privacy_Policy).
- Kept: the integration logs and stores nothing. Home Assistant's websocket debug logging, if you
  switch it on, records every message, searches included.

</details>

## Remove

1. **Settings › Devices & services › Spatial › ⋮ › Delete.**
2. In **Settings › Marketplace › Installed**, open Spatial's **⋮** menu, choose **Uninstall**
   and restart Home Assistant.
3. For a clean slate, delete `.storage/spatial` too.

## Help and feedback

Spatial is young: the storage format can still change. See
[Known limits](https://github.com/BIM-Tools/ha-spatial/blob/main/docs/user-guide.md#known-limits). Questions, ideas and bugs:
[GitHub issues](https://github.com/BIM-Tools/ha-spatial/issues).

## For developers

Start with [Getting started](https://github.com/BIM-Tools/ha-spatial/blob/main/AGENTS.md#getting-started).

| Document | For |
| --- | --- |
| [AGENTS.md](https://github.com/BIM-Tools/ha-spatial/blob/main/AGENTS.md) | Rules, commands and checks |
| [Architecture](https://github.com/BIM-Tools/ha-spatial/blob/main/docs/architecture.md) | How the parts fit together |
| [Integration](https://github.com/BIM-Tools/ha-spatial/blob/main/custom_components/spatial/README.md) | Websocket API, storage and geometry rules |
| [Frontend](https://github.com/BIM-Tools/ha-spatial/blob/main/frontend/README.md) | Panel and card |
| [Tools](https://github.com/BIM-Tools/ha-spatial/blob/main/tools/README.md) | GeoJSON importer, example house, version sync |

### Contributing

You are responsible for every line you submit, however it was written
([Home Assistant AI policy](https://developers.home-assistant.io/docs/ai_policy)).

## License

[MIT](https://github.com/BIM-Tools/ha-spatial/blob/main/LICENSE)
