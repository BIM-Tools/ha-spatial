// The space editor panel; the dashboard card embeds it to show the rooms on the map.

import booleanPointInPolygon from "@turf/boolean-point-in-polygon";
import distance from "@turf/distance";
import { lineString, point } from "@turf/helpers";
import nearestPointOnLine from "@turf/nearest-point-on-line";
import type { Feature, MultiPolygon, Polygon, Position } from "geojson";
import { LitElement, type PropertyValues, css, html, nothing } from "lit";
import polylabel from "polylabel";
import {
  type GeoJSONSource,
  type MapMouseEvent,
  Map as MapLibreMap,
  type Point,
  type PointLike,
  type StyleSpecification,
  setWorkerUrl,
} from "maplibre-gl";
import { type Place, cameraFor, homeQuestion, homeUnknown } from "./address";
import "./address-search";
import "./editor-toolbar";
import {
  CARD_FIELD_OF_VIEW_DEG,
  type FloorStack,
  FloorLabels,
  VIEW_PITCH_DEG,
  VIEW_TURN_DEG,
  floorLabelStyles,
  floorStack,
  metresForPixels,
  stackFloors,
  stackView,
} from "./floor-stack";
import type { Floor, FloorChoice } from "./floor-selector";
import "./floor-selector";
import { mapCursor } from "./map-cursor";
import "./map-stack";
import { type LayerColours, type MapPaint, layerColours, readMapPaint, repaint } from "./map-paint";
import { type ThemeState, darkModeOf, freeAreaPadding, mapBearing, styleUrl, withMapTilesToken, workerUrl } from "./map-view";
import { type AlignFields, type TileBuildings, alignFields, alignFieldsFromPoints, nearestBuilding, reachesUnreadTiles, wallAt } from "./outline";
import "./panel-header";
import type { MenuItem } from "./panel-header";
import { type Control, type Step, aboutRoomList, fitsAfter, nextStep } from "./onboarding";
import { EMPTY, PanelState, type Site, alignPlace } from "./panel-state";
import { mapOutline } from "./plan";
import type { PlanFrame } from "./site-frame";
import { BUILDING } from "./areas";
import { coarsePointer } from "./screen";
import { RoomEditor, type Toast } from "./room-editor";
import { type AreaInfo, RoomLabels, roomLabelStyles } from "./room-labels";
import { type ColourBy, type RoomHass, type RoomValue, roomValues } from "./room-values";
import { floatingSurface, litControl, phoneBar } from "./styles";
import { type HassUnits, formatDistance, saveFailure } from "./units";

interface Hass extends HassUnits, Partial<Pick<RoomHass, "states" | "entities" | "devices">> {
  config: HassUnits["config"] & { location_name: string; latitude?: number; longitude?: number };
  user?: { is_admin: boolean };
  connection: {
    sendMessagePromise<T>(message: { type: string; [key: string]: unknown }): Promise<T>;
    subscribeMessage(callback: () => void, message: { type: string }): Promise<() => Promise<void>>;
    subscribeEvents(callback: () => void, eventType: string): Promise<() => Promise<void>>;
    addEventListener(eventType: "ready", listener: () => void): void;
    removeEventListener(eventType: "ready", listener: () => void): void;
  };
  areas?: Record<string, AreaInfo>;
  floors?: Record<string, { name: string; level?: number | null }>;
  themes: ThemeState["themes"];
  selectedTheme?: ThemeState["selectedTheme"];
}

const WALL_BELOW_CENTRE_SHARE = 0.3;
const STACK_LAYERS_BOTTOM_UP: [string, string][] = [
  ["stack-outline", "outline"],
  ["stack-rooms", "room"],
  ["stack-room-edges", "edge"],
];
const REGISTRY_EVENTS = ["area_registry_updated", "floor_registry_updated"];
const START_ZOOM = 19;
const PHONE_QUERY = "(max-width: 600px)";
const DARK_QUERY = "(prefers-color-scheme: dark)";
const MAP_SHOWN_KEY = "spatial-show-map";
const GLOBE_CENTRE: [number, number] = [0, 20];
const GLOBE_ZOOM = 1.5;
const HOME_MIDDLE_PRECISION_DEG = 1e-6;
const MAX_BUILDING_READS = 3;
const PICK_TOLERANCE_PX = { mouse: 8, touch: 22 };
const PICK_MIN_ZOOM = 16;
const PICK_ZOOM = 18;

const isTouch = (event: MapMouseEvent) => {
  const pointerType = (event.originalEvent as Partial<PointerEvent> | undefined)?.pointerType;
  return pointerType ? pointerType === "touch" : coarsePointer();
};

const pickTolerancePx = (event: MapMouseEvent) => PICK_TOLERANCE_PX[isTouch(event) ? "touch" : "mouse"];

const tileId = (tile: TileBuildings) => `${tile.z}/${tile.x}/${tile.y}`;

const screenBox = (map: MapLibreMap, shape: Polygon): [PointLike, PointLike] => {
  const points = shape.coordinates[0].map(([lng, lat]) => map.project([lng, lat]));
  const [xs, ys] = [points.map((p) => p.x), points.map((p) => p.y)];
  return [
    [Math.min(...xs), Math.min(...ys)],
    [Math.max(...xs), Math.max(...ys)],
  ];
};

type HomeLocation = { latitude: number; longitude: number };

const MAP_TILES_TOKEN_REFRESH_MS = 20 * 60 * 1000;
const TOAST_CLEARANCE_PX = 64;
const MAP_ATTRIBUTION_LINE_PX = 32;
const HA_DEFAULT_TOAST_MS = 3000;
const UNTIL_ANSWERED = -1;
const MIN_WALL_M = 1;

const readMapShown = (): boolean => {
  try {
    return localStorage.getItem(MAP_SHOWN_KEY) !== "false";
  } catch {
    return true;
  }
};

const storeMapShown = (shown: boolean) => {
  try {
    localStorage.setItem(MAP_SHOWN_KEY, String(shown));
  } catch {
  }
};

const loadStyle = async (darkMode: boolean): Promise<StyleSpecification> => {
  const style = await (await fetch(styleUrl(darkMode))).json();
  // Concatenated, not new URL(), which would encode the `{fontstack}` placeholder in glyphs.
  style.sprite = style.sprite.map((sprite: { url: string }) => ({
    ...sprite,
    url: new URL(sprite.url, location.origin).href,
  }));
  style.glyphs = location.origin + style.glyphs;
  return style;
};

const plainStyle = (ground: string): StyleSpecification => ({
  version: 8,
  sources: {},
  layers: [{ id: "ground", type: "background", paint: { "background-color": ground } }],
});

class SpatialPanel extends LitElement {
  static properties = {
    hass: { attribute: false },
    card: { type: Boolean },
    floor: { attribute: false },
    showMap: { attribute: false },
    colourBy: { attribute: false },
    panel: { attribute: false },
    _failed: { state: true },
    _hovered: { state: true },
    _mapShown: { state: true },
    _isPhone: { state: true },
    _searchOpen: { state: true },
    _isSearchDone: { state: true },
    _pickedBuilding: { state: true },
    _zoomedOut: { state: true },
    _buildingAtHome: { state: true },
    _alignFrom: { state: true },
  };

  static styles = [
    roomLabelStyles,
    floorLabelStyles,
    css`
    :host {
      display: flex;
      flex-direction: column;
      /* The panel resolver around a custom panel has no height to fill. */
      height: 100dvh;
      background: var(--primary-background-color);
      color: var(--primary-text-color);
    }
    :host([card]) {
      height: 100%;
      background: none;
    }
    .stage {
      position: relative;
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }
    #map {
      position: absolute;
      inset: 0;
      -webkit-touch-callout: none;
      -webkit-user-select: none;
      user-select: none;
    }
    #map input {
      -webkit-user-select: text;
      user-select: text;
    }
    .top {
      position: absolute;
      top: var(--ha-space-4);
      right: var(--ha-space-4);
      left: var(--ha-space-4);
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      gap: var(--ha-space-2);
      pointer-events: none;
    }
    .top > * {
      pointer-events: auto;
    }
    .toolbar {
      margin-left: auto;
    }
    .top.phone {
      top: var(--ha-space-3);
      right: 68px;
      left: var(--ha-space-3);
    }
    .map-stack {
      position: absolute;
      right: var(--ha-space-4);
      bottom: 96px;
    }
    .map-stack[round] {
      top: 64px;
      right: var(--ha-space-3);
      bottom: auto;
    }
    .guide-row {
      display: flex;
      justify-content: center;
      pointer-events: none;
    }
    .top .guide-row {
      flex-basis: 100%;
      margin-top: 14px;
    }
    .top.phone .guide-row {
      margin-top: 0;
    }
    /* Out of the flow, not hidden: a screen reader only announces into a live region that already exists. */
    .guide-row:empty {
      position: absolute;
      margin: 0;
      padding: 0;
    }
    .bottom {
      position: absolute;
      right: var(--ha-space-4);
      bottom: var(--ha-space-4);
      left: var(--ha-space-4);
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: ${MAP_ATTRIBUTION_LINE_PX}px;
      pointer-events: none;
      transition: transform 200ms ease;
    }
    .stage:not(.with-strip) .bottom {
      bottom: 40px;
    }
    .bottom .guide-row {
      align-self: stretch;
    }
    .with-strip .bottom .guide-row {
      padding: 0 48px;
    }
    .guide {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
      min-height: 40px;
      box-sizing: border-box;
      padding: 0 var(--ha-space-4);
      ${floatingSurface}
      border-radius: 20px;
      font-size: var(--ha-font-size-m);
      pointer-events: auto;
    }
    .top.phone .guide {
      gap: var(--ha-space-2);
    }
    .guide .lines {
      display: flex;
      flex: 1 1 auto;
      flex-direction: column;
      min-width: 0;
    }
    .guide .text {
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .guide.two-lines {
      flex-wrap: wrap;
      max-width: 560px;
      border-radius: 24px;
      padding: var(--ha-space-2) var(--ha-space-2) var(--ha-space-2) var(--ha-space-4);
    }
    .guide.two-lines .text {
      font-weight: 500;
      white-space: normal;
    }
    .guide .detail {
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s);
    }
    .guide .actions {
      display: flex;
      gap: var(--ha-space-1);
      margin-left: auto;
    }
    .guide button {
      height: 36px;
      padding: 0 14px;
      border: none;
      border-radius: 18px;
      background: none;
      color: var(--primary-text-color);
      font: inherit;
      font-weight: 500;
      white-space: nowrap;
      cursor: pointer;
    }
    .guide button.lit {
      ${litControl}
    }
    @media (pointer: coarse) {
      .guide button {
        height: 44px;
        border-radius: 22px;
      }
    }
    .stage.with-strip .maplibregl-ctrl-bottom-right {
      bottom: 68px;
    }
    .stage.with-strip .maplibregl-ctrl-bottom-right .maplibregl-ctrl {
      margin: 0 var(--ha-space-4) var(--ha-space-1) 0;
    }
    .strip {
      ${floatingSurface}
      display: flex;
      box-sizing: border-box;
      width: fit-content;
      max-width: min(1352px, 100%);
      border-radius: 26px;
      pointer-events: auto;
    }
    :host([toasting]) .bottom,
    :host([toasting]) .strip-bar,
    :host([toasting]) spatial-editor-toolbar[bar] {
      transform: translateY(-${TOAST_CLEARANCE_PX}px);
    }
    .strip > * {
      min-width: 0;
    }
    .strip-bar {
      transition: transform 200ms ease;
      ${phoneBar}
      display: flex;
      border-top: 1px solid var(--divider-color);
    }
    spatial-address-search.sheet {
      ${phoneBar}
      position: absolute;
      top: 0;
      right: 0;
      left: 0;
      width: auto;
      border-bottom: 1px solid var(--divider-color);
    }
  `,
  ];

  declare hass: Hass | undefined;
  declare card: boolean;
  declare floor: string | undefined;
  declare showMap: boolean | undefined;
  declare colourBy: ColourBy | undefined;
  declare panel: object | undefined;
  declare _failed: boolean;
  declare _hovered: string | undefined;
  declare _mapShown: boolean;
  declare _isPhone: boolean;
  declare _searchOpen: boolean;
  declare _isSearchDone: boolean;
  declare _pickedBuilding: Polygon | undefined;
  declare _zoomedOut: boolean;
  declare _buildingAtHome: boolean | undefined;
  declare _alignFrom: Position | undefined;

  private readonly _state = new PanelState(this);
  private _map?: MapLibreMap;
  private _started = false;
  private _startGeneration = 0;
  private _shownStyleKey = "";
  private _fetchingStyleKey = "";
  private _mapBearingDeg = 0;
  private _token = "";
  private _tokenTimer?: ReturnType<typeof setInterval>;
  private _unsubscribe?: () => void;
  private _labels?: RoomLabels;
  private _roomValues: Record<string, RoomValue> = {};
  private _floorLabels?: FloorLabels;
  private _stack?: FloorStack;
  private _editor?: RoomEditor;
  private readonly _phoneQuery = window.matchMedia(PHONE_QUERY);
  private _opensOnGlobe = false;
  private _pointerToRead?: MapMouseEvent;
  private _pointedBuilding?: Polygon;
  private _previousStepKind?: Step["kind"];
  private _toastTimer?: ReturnType<typeof setTimeout>;
  private _searchedPlace?: Position;

  constructor() {
    super();
    this.card = false;
    this._hovered = undefined;
    this._mapShown = readMapShown();
    this._isPhone = false;
    this._searchOpen = false;
    this._isSearchDone = false;
    this._pickedBuilding = undefined;
    this._zoomedOut = false;
    this._buildingAtHome = undefined;
  }

  connectedCallback() {
    super.connectedCallback();
    this._isPhone = this._phoneQuery.matches;
    this._phoneQuery.addEventListener("change", this._phoneChanged);
  }

  private _phoneChanged = () => {
    this._isPhone = this._phoneQuery.matches;
  };

  private get _isAligning() {
    return Boolean(this._editor?.aligning);
  }

  private get _darkMode() {
    return darkModeOf(this.hass!, window.matchMedia(DARK_QUERY).matches);
  }

  private get _mapVisible() {
    if (this.card) return this.showMap ?? this.floor !== "all";
    return this._mapShown || this._isAligning;
  }

  render() {
    const editor = this._editor;
    const phone = this._isPhone && !this.card;
    const step = this._step();
    const searching = this._searchOpen || step?.kind === "find";
    return html`
      <link rel="stylesheet" href="/static/map/maplibre-gl.css" />
      ${this.card ? nothing : html`<spatial-panel-header ?narrow=${phone} .menu=${this._menu()}></spatial-panel-header>`}
      ${phone ? this._floorSelector(true) : nothing}
      <div class="stage ${editor && !phone ? "with-strip" : ""}">
        <div id="map"></div>
        <div class="top ${phone ? "phone" : ""}">
          ${phone ? nothing : this._floorSelector(false)}
          ${editor && !phone ? this._toolbar(editor, false) : nothing}
          ${searching && !phone ? html`<div class="guide-row">${this._searchCard(false)}</div>` : this._guideRow(step, false)}
        </div>
        ${editor
          ? html`<spatial-map-stack
              class="map-stack"
              ?round=${phone}
              .mapShown=${this._mapShown}
              .mapForced=${this._isAligning}
              .bearing=${this._mapBearingDeg}
              .aligned=${alignPlace(this._state.bearing) === "menu"}
              @map-toggle=${this._toggleMap}
              @zoom-in=${() => this._map?.zoomIn()}
              @zoom-out=${() => this._map?.zoomOut()}
              @compass=${this._faceSite}
              @address-search=${() => (this._searchOpen = true)}
            ></spatial-map-stack>`
          : nothing}
        <div class="bottom">
          ${searching && !phone ? nothing : this._guideRow(step, true)}
          ${editor && !phone ? html`<div class="strip" @area-hover=${this._hoverFromStrip}>${editor.render(this._hovered)}</div>` : nothing}
        </div>
        ${searching && phone ? this._searchCard(true) : nothing}
      </div>
      ${editor && phone ? html`<div class="strip-bar" @area-hover=${this._hoverFromStrip}>${editor.render(this._hovered)}</div>` : nothing}
      ${editor && phone ? this._toolbar(editor, true) : nothing}
    `;
  }

  private _floorSelector(chips: boolean) {
    const choices = this._floorChoices();
    if (!choices.length) return nothing;
    return html`<spatial-floor-selector
      ?chips=${chips}
      .choices=${choices}
      .selected=${this._state.floor}
      @floor-select=${(event: CustomEvent<{ floor: Floor }>) => this._showFloor(event.detail.floor)}
    ></spatial-floor-selector>`;
  }

  private _toolbar(editor: RoomEditor, bar: boolean) {
    return html`<spatial-editor-toolbar
      class=${bar ? "" : "toolbar"}
      ?bar=${bar}
      ?disabled=${this._state.floor === "all"}
      ?align=${editor.aligning || alignPlace(this._state.bearing) === "toolbar"}
      .aligning=${editor.aligning}
      .canUndo=${editor.canUndo}
      .canRedo=${editor.canRedo}
      .canRemove=${editor.canRemove}
      @align=${() => this._setAligning(!editor.aligning)}
      @undo=${editor.undo}
      @redo=${editor.redo}
      @remove=${editor.removeActiveShape}
    ></spatial-editor-toolbar>`;
  }

  private _menu(): MenuItem[] {
    const editor = this._editor;
    if (!editor) return [];
    const floor = this._state.floor;
    const onAll = floor === "all";
    const floorName = this._floorName(floor);
    const clear = {
      label: onAll || floor === null ? "Clear floor" : `Clear ${floorName}`,
      disabled: !editor.canClear,
      action: () => editor.clearFloor(floorName),
    };
    const startOver = {
      label: "Start over",
      disabled: !editor.hasShapes && typeof this._state.bearing !== "number",
      action: editor.startOver,
    };
    if (alignPlace(this._state.bearing) !== "menu") return [clear, startOver];
    return [{ label: "Change alignment", disabled: onAll, action: () => this._setAligning(true) }, clear, startOver];
  }

  private _step(): Step | undefined {
    const editor = this._editor;
    const bearing = this._state.bearing;
    if (!editor || bearing === undefined || !this.hass) return undefined;
    return nextStep({
      homeKnown: !homeUnknown(this.hass.config),
      buildingAtHome: this._buildingAtHome,
      searched: this._isSearchDone,
      picked: this._pickedBuilding !== undefined,
      zoomedOut: this._zoomedOut,
      aligned: bearing !== null,
      coarse: coarsePointer(),
      firstPoint: this._alignFrom !== undefined,
      floor: this._state.floor,
      ...editor.plan((floor) => this._floorName(floor)),
    });
  }

  private _guideRow(step: Step | undefined, atBottom: boolean) {
    return html`<div class="guide-row" role="status">${this._guide(step, atBottom)}</div>`;
  }

  private _guide(step: Step | undefined, atBottom: boolean) {
    const noRooms = this.card && this._state.hasNoRooms(this.floor);
    const line: Step | undefined = this._failed
      ? { kind: "done", text: "Map could not load" }
      : noRooms
        ? { kind: "done", text: "No rooms yet" }
        : step;
    if (!line?.text || this._editor?.dragging || atBottom !== (!this.card && !this._failed && aboutRoomList(line.kind))) return nothing;
    const buttons = line.buttons ?? [];
    return html`<div class="guide ${line.detail || buttons.length ? "two-lines" : ""}">
      <span class="lines"
        ><span class="text">${line.text}</span>${line.detail ? html`<span class="detail">${line.detail}</span>` : nothing}</span
      >
      ${buttons.length
        ? html`<span class="actions">
            ${buttons.map(
              ({ control, label }) =>
                html`<button class=${control === line.lit ? "lit" : ""} @click=${() => this._press(control, line)}>${label}</button>`,
            )}
          </span>`
        : nothing}
    </div>`;
  }

  private _press(control: Control, step: Step) {
    const editor = this._editor;
    if (control === "use-outline") editor?.useMapOutline();
    else if (control === "draw-myself") editor?.drawOutlineMyself();
    else if (control === "looks-right") editor?.lengthChecked();
    else if (control === "discard") editor?.discardRoom();
    else if (control === "add-room") editor?.addRoom();
    else if (control === "draw-outline") editor?.drawOutline();
    else if (control === "pick-again") this._setAligning(false);
    else if (control === "no-building") {
      this._setPick(undefined);
      this._setAligning(true);
    }
    else if (control === "start-again") this._setAlignFrom(undefined);
    else if (control === "next-floor" && step.floor !== undefined) this._showFloor(step.floor);
  }

  private _searchCard(sheet: boolean) {
    return html`<spatial-address-search
      class=${sheet ? "sheet" : ""}
      .search=${this._searchAddress}
      @place-pick=${this._flyToPlace}
      @search-close=${this._closeSearch}
    ></spatial-address-search>`;
  }

  private _closeSearch = () => {
    this._searchOpen = false;
    this._isSearchDone = true;
  };

  private _searchAddress = async (query: string): Promise<Place[]> =>
    (await this.hass!.connection.sendMessagePromise<{ places: Place[] }>({ type: "spatial/address/search", query })).places;

  private _flyToPlace = (event: CustomEvent<{ place: Place }>) => {
    this._closeSearch();
    this._searchedPlace = [event.detail.place.lon, event.detail.place.lat];
    this._setAlignFrom(undefined);
    if (this._state.bearing === null) {
      this._setPick(undefined);
      this._setAligning(false);
    }
    const map = this._map;
    if (!map) return;
    const camera = cameraFor(event.detail.place);
    if ("bounds" in camera) map.fitBounds(camera.bounds, { maxZoom: camera.maxZoom, bearing: map.getBearing(), padding: 48 });
    else map.flyTo({ center: camera.center, zoom: camera.zoom });
  };

  private get _canPickBuilding() {
    const editor = this._editor;
    if (!editor || editor.aligning || editor.gesture) return false;
    const kind = this._step()?.kind;
    return kind === "pick" || kind === "outline-question" || kind === "draw-outline";
  }

  private _pointAtBuilding(event: MapMouseEvent) {
    if (!this._canPickBuilding && !this._pointedBuilding) return;
    const scheduled = this._pointerToRead !== undefined;
    this._pointerToRead = event;
    if (scheduled) return;
    requestAnimationFrame(() => {
      const pointer = this._pointerToRead;
      this._pointerToRead = undefined;
      this._showPointedBuilding(pointer && this._canPickBuilding && !this._zoomedOut ? this._pickableUnder(pointer, 0) : undefined);
      this._showCursor();
    });
  }

  private _showPointedBuilding(building: Polygon | undefined) {
    this._pointedBuilding = building;
    this._map?.getSource<GeoJSONSource>("spatial-pick-hover")?.setData(building ?? EMPTY);
  }

  private _showCursor() {
    const [map, editor] = [this._map, this._editor];
    if (!map || !editor) return;
    const pickable = this._pointedBuilding !== undefined && !editor.gesture;
    map.getCanvas().style.cursor = mapCursor({ aligning: editor.aligning, pickable, cursor: editor.cursor });
  }

  private _pickableUnder(event: MapMouseEvent, tolerancePx: number): Polygon | undefined {
    const map = this._map;
    if (!map || this._state.bearing === null) return this._buildingUnder(event, tolerancePx);
    const picked = this._pickedBuilding;
    const at: Position = [event.lngLat.lng, event.lngLat.lat];
    const reachM = metresForPixels(pickTolerancePx(event), map.getZoom(), at[1]);
    const nearPick =
      picked &&
      (booleanPointInPolygon(at, picked) ||
        picked.coordinates.some((ring) => nearestPointOnLine(lineString(ring), point(at), { units: "meters" }).properties.dist <= reachM));
    return nearPick ? undefined : this._buildingUnder(event);
  }

  private _clickBuilding(event: MapMouseEvent) {
    if (!this._canPickBuilding || this._roomUnder(event)) return;
    const aligned = this._state.bearing !== null;
    if (this._zoomedOut) {
      if (aligned) return;
      event.preventDefault();
      this._map?.easeTo({ center: event.lngLat, zoom: PICK_ZOOM });
      return;
    }
    const building = this._pickableUnder(event, pickTolerancePx(event));
    if (!building) {
      if (!aligned) this._toast({ message: "No building here" });
      return;
    }
    event.preventDefault();
    this._setPick(building);
    if (aligned) this._offerHome(building);
    else if (this._state.floor !== "all") this._setAligning(true);
  }

  private _startedOver() {
    this._state.bearing = null;
    this._map?.easeTo({ bearing: mapBearing(this._state.axisDeg) });
    this._searchedPlace = undefined;
    this._isSearchDone = false;
    this._searchOpen = false;
    this._buildingAtHome = undefined;
    this._setPick(undefined);
    this._setAligning(false);
  }

  private _setPick(building: Polygon | undefined) {
    this._pickedBuilding = building;
    this._showPick();
    this._offerMapOutline();
  }

  private _offerHome(building: Polygon) {
    const [lon, lat] = polylabel(building.coordinates as [number, number][][], HOME_MIDDLE_PRECISION_DEG);
    const place = { lat, lon };
    const config = this.hass!.config;
    const question = homeQuestion(config, place);
    if (!question) return;
    const back = { latitude: config.latitude ?? 0, longitude: config.longitude ?? 0 };
    const to = { latitude: place.lat, longitude: place.lon };
    this._toast({
      message:
        question.kind === "use"
          ? "Use this as Home Assistant's home?"
          : `Move Home Assistant's home here? The home pin is ${formatDistance(question.metres, this.hass!)} away`,
      action: { text: question.kind === "use" ? "Use as home" : "Move", action: () => this._moveHome(to, back) },
      duration: UNTIL_ANSWERED,
      dismissable: true,
    });
  }

  private async _moveHome(to: HomeLocation, back: HomeLocation) {
    if (!(await this._writeHome(to))) return;
    this._toast({ message: "Home location moved", action: { text: "Undo", action: () => this._writeHome(back) } });
  }

  private async _writeHome(location: HomeLocation): Promise<boolean> {
    try {
      await this.hass!.connection.sendMessagePromise({ type: "config/core/update", ...location });
      return true;
    } catch (err) {
      this._toast({ message: saveFailure(err).message });
      return false;
    }
  }

  private _toast(toast: Toast) {
    this._lowerToast();
    this.setAttribute("toasting", "");
    if (toast.duration !== UNTIL_ANSWERED) this._toastTimer = setTimeout(() => this._lowerToast(), toast.duration ?? HA_DEFAULT_TOAST_MS);
    if (toast.action) {
      const run = toast.action.action;
      toast = { ...toast, action: { ...toast.action, action: () => (this._lowerToast(), run()) } };
    }
    this.dispatchEvent(new CustomEvent("hass-notification", { detail: toast, bubbles: true, composed: true }));
  }

  private _hoverFromStrip = (event: CustomEvent<{ areaId: string | undefined }>) => this._hover(event.detail.areaId);

  private _hover(areaId: string | undefined) {
    this._hovered = areaId;
    this._labels?.point(areaId === BUILDING ? undefined : areaId);
    const map = this._map;
    if (!map?.getLayer("spatial-hover")) return;
    map.setFilter("spatial-hover", ["==", ["get", "area_id"], areaId ?? ""]);
    map.setLayoutProperty("spatial-hover-building", "visibility", areaId === BUILDING ? "visible" : "none");
  }

  updated(changed: PropertyValues<this>) {
    if (changed.has("floor") && this._started) this._stop();
    this._followStep();
    this._highlightMapBuildingEdges();
    if (changed.has("colourBy") && this._map) {
      if (this._map.getLayer("areas-2d")) repaint(this._map, this._readPaint(), this._colourKind);
      this._colourRooms();
    }
    const previous = changed.get("hass") as Hass | undefined;
    if (previous && this.hass) {
      if (previous.themes !== this.hass.themes) this._repaintNextFrame();
      const unitsChanged = previous.config !== this.hass.config || previous.locale !== this.hass.locale;
      if (previous.areas !== this.hass.areas || unitsChanged) this._showLabels();
      if (previous.states !== this.hass.states || previous.entities !== this.hass.entities || previous.devices !== this.hass.devices || previous.areas !== this.hass.areas) {
        this._colourRooms();
      }
      if (previous.floors !== this.hass.floors) this._showFloorLabels();
    }
    if (!this.hass || !this.isConnected) return;
    if (!this._started) {
      this._started = true;
      this._failed = false;
      this._start(this.hass).catch((err) => {
        console.error(err);
        this._failed = true;
      });
    } else if (this._map && ![this._shownStyleKey, this._fetchingStyleKey].includes(this._wantedStyleKey())) {
      this._loadStyle()
        .then((style) => style && this._map?.setStyle(style, { diff: false }))
        .catch(console.error);
    }
  }

  private _followStep() {
    const step = this._step();
    const editor = this._editor;
    const last = this._previousStepKind;
    this._previousStepKind = step?.kind;
    if (!step || !editor || last === step.kind) return;
    if (!this._toastTimer) this._lowerToast();
    if (fitsAfter(last, step.kind)) this._frameHouse(true);
  }

  private _lowerToast() {
    clearTimeout(this._toastTimer);
    this._toastTimer = undefined;
    this.removeAttribute("toasting");
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearTimeout(this._toastTimer);
    this._phoneQuery.removeEventListener("change", this._phoneChanged);
    this._stop();
  }

  private _wantedStyleKey() {
    return `${this._darkMode} ${this._mapVisible}`;
  }

  private async _loadStyle(): Promise<StyleSpecification | undefined> {
    const key = this._wantedStyleKey();
    this._fetchingStyleKey = key;
    const darkMode = this._darkMode;
    try {
      const style = this._mapVisible
        ? await loadStyle(darkMode)
        : plainStyle(this._groundColour());
      if (key !== this._fetchingStyleKey) return undefined;
      this._shownStyleKey = key;
      return this._opensOnGlobe ? { ...style, projection: { type: "globe" } } : style;
    } finally {
      if (key === this._fetchingStyleKey) this._fetchingStyleKey = "";
    }
  }

  private _stop() {
    this._startGeneration++;
    this.hass?.connection.removeEventListener("ready", this._refreshTokenQuietly);
    clearInterval(this._tokenTimer);
    this._unsubscribe?.();
    this._editor?.detach();
    this._editor = undefined;
    this._alignFrom = undefined;
    this._labels?.destroy();
    this._labels = undefined;
    this._floorLabels?.destroy();
    this._floorLabels = undefined;
    this._map?.remove();
    this._map = undefined;
    this._originalEdgeColours.clear();
    this._started = false;
  }

  private _refreshToken = async () => {
    this._token = (
      await this.hass!.connection.sendMessagePromise<{ token: string }>({
        type: "map_tiles/access_token",
      })
    ).token;
  };

  private _refreshTokenQuietly = () => {
    this._refreshToken().catch(() => {});
  };

  private _createEditor(connection: Hass["connection"], reloadRooms: () => Promise<void>): RoomEditor {
    return new RoomEditor(connection, {
      requestUpdate: () => this.requestUpdate(),
      reloadRooms,
      siteBearing: () => this._state.axisDeg,
      aligned: () => typeof this._state.bearing === "number",
      siteFrame: () => this._state.frame,
      units: () => this.hass!,
      toast: (toast) => this._toast(toast),
      buildingName: () => this._buildingName(),
      canRenameBuilding: () => this.hass?.user?.is_admin === true,
      hideLabels: (areaIds) => this._labels?.hide(areaIds),
      previewRooms: (shapes) => this._previewRooms(shapes),
      activateLabel: (areaId) => this._labels?.activate(areaId),
      labelBoxes: () => this._labels?.boxes() ?? [],
      showCursor: () => this._showCursor(),
      startedOver: () => this._startedOver(),
    });
  }

  private async _loadAreas(connection: Hass["connection"], editor: RoomEditor | undefined) {
    const site = await this._state.load(connection, editor);
    this._map?.getSource<GeoJSONSource>("areas")?.setData(this._state.areas);
    this._map?.getSource<GeoJSONSource>("outline")?.setData(this._state.outline);
    this._buildStack();
    this._showLabels();
    this._offerMapOutline();
    this._showPick();
    editor?.showPreview();
    return site;
  }

  private async _start(hass: Hass) {
    const generation = this._startGeneration;
    const stopped = () => generation !== this._startGeneration;
    this._state.floor = this.floor ?? "all";
    await this._refreshToken();
    if (stopped()) return;
    this._tokenTimer = setInterval(this._refreshTokenQuietly, MAP_TILES_TOKEN_REFRESH_MS);
    hass.connection.addEventListener("ready", this._refreshTokenQuietly);

    const loadAreas = () => this._loadAreas(hass.connection, editor);
    const editor = this.card
      ? undefined
      : this._createEditor(hass.connection, async () => {
          await loadAreas();
        });
    this._editor = editor;
    const site = await loadAreas();
    if (stopped()) return;
    const unsubscribe = await this._followChanges(hass.connection, editor, loadAreas);
    if (stopped()) {
      unsubscribe();
      return;
    }
    this._unsubscribe = unsubscribe;

    this._state.bearing = site.bearing_deg;
    const opening = this._step();
    if (opening?.floor !== undefined) this._showFloor(opening.floor);
    const planDrawn = this._state.areas.features.length > 0 || this._state.outline.type === "Polygon";
    this._opensOnGlobe = Boolean(editor) && !planDrawn && homeUnknown(hass.config);
    const style = await this._loadStyle();
    if (stopped() || !style) return;
    setWorkerUrl(workerUrl(import.meta.url));
    const map = this._createMap(style, site);
    this._labels = new RoomLabels(map, !this.card, () => this.hass!, () => this._buildingName());
    this._floorLabels = new FloorLabels(map);
    this._colourRooms();
    this._showLabels();
    this._showFloorLabels();
    this._listenToMap(map, editor);
    this._frameHouse();
  }

  private async _followChanges(connection: Hass["connection"], editor: RoomEditor | undefined, loadAreas: () => Promise<Site>) {
    const onUpdate = async () => {
      // Read before the reload, which outlasts the editor's own save.
      const ownWrite = editor?.writingSite;
      const { bearing_deg } = await loadAreas();
      if (this.floor) {
        this._state.bearing = bearing_deg;
        this._frameHouse();
        return;
      }
      if (bearing_deg === this._state.bearing) return;
      if (!ownWrite) editor?.forgetHistory();
      this._state.bearing = bearing_deg;
      this._map?.setBearing(this._viewBearing());
    };
    const rereadRegistries = () => {
      loadAreas().catch(console.error);
    };
    const subscriptions = await Promise.all([
      connection.subscribeMessage(onUpdate, { type: "spatial/subscribe" }),
      ...(editor ? REGISTRY_EVENTS.map((eventType) => connection.subscribeEvents(rereadRegistries, eventType)) : []),
    ]);
    const unsubscribe = () => {
      for (const unsubscribeOne of subscriptions) unsubscribeOne();
    };
    return unsubscribe;
  }

  private _createMap(style: StyleSpecification, site: Site): MapLibreMap {
    this._mapBearingDeg = this._viewBearing();
    const map = new MapLibreMap({
      container: this.renderRoot.querySelector<HTMLElement>("#map")!,
      style,
      transformRequest: (url) => withMapTilesToken(url, location.origin, this._token),
      center: this._opensOnGlobe ? GLOBE_CENTRE : [site.lon, site.lat],
      zoom: this._opensOnGlobe ? GLOBE_ZOOM : START_ZOOM,
      pitch: this._state.floor === "all" && !this._opensOnGlobe ? VIEW_PITCH_DEG : 0,
      bearing: this._mapBearingDeg,
      interactive: !this.floor,
      dragRotate: !this.card,
      touchPitch: !this.card,
    });
    if (this.card) {
      map.touchZoomRotate.disableRotation();
      map.setVerticalFieldOfView(CARD_FIELD_OF_VIEW_DEG);
    }
    this._map = map;
    return map;
  }

  private _listenToMap(map: MapLibreMap, editor: RoomEditor | undefined) {
    map.on("style.load", () => {
      this._addAreas();
      this._originalEdgeColours.clear();
      this._highlightMapBuildingEdges();
    });
    this._zoomedOut = map.getZoom() < PICK_MIN_ZOOM;
    map.on("zoomend", () => {
      this._zoomedOut = map.getZoom() < PICK_MIN_ZOOM;
      if (this._state.floor === "all") this._buildStack();
    });
    map.on("mousemove", (event) => {
      this._previewWall(event);
      this._pointAtBuilding(event);
      this._hoverRoomUnder(event);
    });
    map.on("mouseout", () => {
      this._hover(undefined);
      this._showPointedBuilding(undefined);
    });
    if (editor) {
      this._showBearing(this._mapBearingDeg);
      map.on("rotate", () => this._showBearing(map.getBearing()));
      map.on("idle", () => {
        this._offerMapOutline();
        this._checkForBuildingAtHome();
        this._showPick();
      });
    }
    // Listener order matters: the building pick before editor.attach, Align and the room pick after it.
    map.on("click", (event) => this._clickBuilding(event));
    map.on("click", (event) => {
      const areaId = isTouch(event) ? this._roomUnder(event) : undefined;
      if (areaId) this._labels?.tap(areaId);
    });
    editor?.attach(map);
    map.on("mousemove", () => this._showCursor());
    map.on("click", (event) => {
      this._alignAt(event);
      this._hoverRoomUnder(event);
      this._showCursor();
    });
  }

  private _showBearing(bearingDeg: number) {
    this._mapBearingDeg = bearingDeg;
    const stack = this.renderRoot.querySelector<HTMLElement & { bearing: number }>("spatial-map-stack");
    if (stack) stack.bearing = bearingDeg;
  }

  private _frameHouse(animate = false) {
    if (this._state.floor === "all") {
      this._frameStack(false);
      return;
    }
    const outline = this._state.outline;
    const shapes: Feature<Polygon>[] = this._state.roomsInView();
    if (outline.type === "Polygon") shapes.push({ type: "Feature", properties: {}, geometry: outline });
    else if (!shapes.length && this._pickedBuilding) shapes.push({ type: "Feature", properties: {}, geometry: this._pickedBuilding });
    this._fitToFreeArea(shapes.flatMap((shape) => shape.geometry.coordinates[0]), animate);
  }

  // Not fitBounds or cameraForBounds: they frame a lng/lat box, which on a turned map leaves the house well short.
  private _fitToFreeArea(points: Position[], animate = false) {
    const map = this._map;
    if (!map || !points.length) return;
    const padding = this.card ? { top: 16, bottom: 16, left: 16, right: 16 } : freeAreaPadding(this._coveredByControls());
    const bearing = this._state.bearing === null ? map.getBearing() : mapBearing(this._state.axisDeg);
    // pitch 0 because a jump stops a running ease, such as the one leaving All, at whatever pitch it has reached.
    map.jumpTo({ bearing, pitch: 0 });
    const container = map.getContainer();
    const freeW = container.clientWidth - padding.left - padding.right;
    const freeH = container.clientHeight - padding.top - padding.bottom;
    if (freeW <= 0 || freeH <= 0) return;
    const pixels = points.map((point) => map.project(point as [number, number]));
    const [west, east] = [Math.min(...pixels.map((p) => p.x)), Math.max(...pixels.map((p) => p.x))];
    const [north, south] = [Math.min(...pixels.map((p) => p.y)), Math.max(...pixels.map((p) => p.y))];
    const gain = Math.min(freeW / Math.max(east - west, 1), freeH / Math.max(south - north, 1));
    const gap = [container.clientWidth / 2 - (padding.left + freeW / 2), container.clientHeight / 2 - (padding.top + freeH / 2)];
    const center = map.unproject([(west + east) / 2 + gap[0] / gain, (north + south) / 2 + gap[1] / gain]);
    const options = { center, zoom: map.getZoom() + Math.log2(gain), bearing, pitch: 0 };
    if (animate) map.easeTo(options);
    else map.jumpTo(options);
  }

  private _viewBearing() {
    return mapBearing(this._state.axisDeg + (this._state.floor === "all" ? VIEW_TURN_DEG : 0));
  }

  private _buildStack(zoom = this._map?.getZoom() ?? START_ZOOM) {
    const frame = this._state.frame;
    if (!frame) return;
    const rooms = this._state.areas.features as Feature<Polygon>[];
    const levels = new Map<string, number | null>();
    for (const room of rooms) levels.set(room.properties?.floor_id, room.properties?.level ?? null);
    const levelOf = (floorId: string) =>
      this._editor?.floors.find((entry) => entry.floor_id === floorId)?.level ??
      this.hass?.floors?.[floorId]?.level ??
      levels.get(floorId) ??
      null;
    const outline = this._state.outline.type === "Polygon" ? this._state.outline : undefined;
    const pixelM = metresForPixels(1, zoom, frame.fromLattice([0, 0])[1]);
    this._stack = floorStack(rooms, outline, stackFloors(rooms, levelOf, Object.keys(this.hass?.floors ?? {})), frame, pixelM);
    this._map?.getSource<GeoJSONSource>("stack")?.setData(this._stack.features);
    this._showFloorLabels();
  }

  private _showFloorLabels() {
    const floors = this._state.floor === "all" ? (this._stack?.floors ?? []) : [];
    this._floorLabels?.show(floors, this._state.frame, (floorId) => this._floorName(floorId));
  }

  private _frameStack(animate: boolean) {
    const map = this._map;
    const frame = this._state.frame;
    if (!map || !frame || !this._stack) return;
    const container = map.getContainer();
    const screen = { width: container.clientWidth, height: container.clientHeight, fovDeg: map.getVerticalFieldOfView() };
    const camera = stackView(this._stack, frame, this._state.axisDeg, screen, this._coveredByControls());
    if (!camera) return;
    this._buildStack(camera.zoom);
    if (animate) map.easeTo(camera);
    else map.jumpTo(camera);
  }

  private _coveredByControls() {
    const stage = this.renderRoot.querySelector(".stage")?.getBoundingClientRect();
    const bottomEl = this.renderRoot.querySelector<HTMLElement>(".bottom");
    const covers = (selector: string) => this.renderRoot.querySelector(selector)?.getBoundingClientRect();
    if (!stage) return { top: 0, right: 0, bottom: 0, left: 0 };
    const top = covers(".top");
    const bottom = covers(".bottom");
    const controls = covers(".map-stack:not([round])");
    const labels = this._floorLabels?.width ?? 0;
    return {
      top: top && top.height ? top.bottom - stage.top : 0,
      right: labels + (controls && controls.width ? stage.right - controls.left : 0),
      bottom: bottom && bottom.height && bottomEl ? stage.height - bottomEl.offsetTop : 0,
      left: 0,
    };
  }

  private _addAreas() {
    const map = this._map!;
    const colours = layerColours(this._readPaint(), this._colourKind);
    this._addStackLayers(map, colours);
    this._addAreaLayers(map, colours);
    this._addOutlineLayers(map, colours);
    if (this._editor) this._addPickLayers(map, colours);
    map.addSource("spatial-wall", { type: "geojson", data: EMPTY });
    map.addLayer({
      id: "spatial-wall",
      type: "line",
      source: "spatial-wall",
      paint: { ...colours["spatial-wall"], "line-width": 4 },
    });
    this._editor?.addLayers(map, colours);
    this._applyFloor();
    this._editor?.showPreview();
  }

  private _addStackLayers(map: MapLibreMap, colours: LayerColours) {
    map.addSource("stack", { type: "geojson", data: this._stack?.features ?? EMPTY });
    for (const [id, kind] of STACK_LAYERS_BOTTOM_UP) {
      map.addLayer({
        id,
        type: "fill-extrusion",
        source: "stack",
        filter: ["==", ["get", "kind"], kind],
        paint: {
          ...colours[id],
          "fill-extrusion-base": ["get", "base_m"],
          "fill-extrusion-height": ["get", "top_m"],
        },
      });
    }
  }

  private _addAreaLayers(map: MapLibreMap, colours: LayerColours) {
    map.addSource("areas", { type: "geojson", data: this._state.areas, promoteId: "area_id" });
    this._applyValues();
    map.addLayer({ id: "areas-2d", type: "fill", source: "areas", paint: colours["areas-2d"] });
    map.addLayer({
      id: "areas-outline",
      type: "line",
      source: "areas",
      paint: { ...colours["areas-outline"], "line-width": this._darkMode ? 2 : 1.5 },
    });
    if (this._editor) {
      map.addLayer({
        id: "spatial-hover",
        type: "line",
        source: "areas",
        filter: ["==", ["get", "area_id"], this._hovered ?? ""],
        paint: { ...colours["spatial-hover"], "line-width": 2 },
      });
    }
  }

  private _addOutlineLayers(map: MapLibreMap, colours: LayerColours) {
    map.addSource("outline", { type: "geojson", data: this._state.outline });
    map.addLayer({
      id: "spatial-outline",
      type: "line",
      source: "outline",
      paint: { ...colours["spatial-outline"], "line-width": 2 },
    });
    if (this._editor) {
      map.addLayer({
        id: "spatial-hover-building",
        type: "line",
        source: "outline",
        layout: { visibility: this._hovered === BUILDING ? "visible" : "none" },
        paint: { ...colours["spatial-hover-building"], "line-width": 2 },
      });
    }
  }

  private _addPickLayers(map: MapLibreMap, colours: LayerColours) {
    map.addSource("spatial-pick-hover", { type: "geojson", data: this._pointedBuilding ?? EMPTY });
    map.addLayer({ id: "spatial-pick-hover-fill", type: "fill", source: "spatial-pick-hover", paint: colours["spatial-pick-hover-fill"] });
    map.addLayer({
      id: "spatial-pick-hover",
      type: "line",
      source: "spatial-pick-hover",
      paint: { ...colours["spatial-pick-hover"], "line-width": 2 },
    });
    map.addSource("spatial-pick", { type: "geojson", data: EMPTY });
    map.addLayer({
      id: "spatial-pick",
      type: "line",
      source: "spatial-pick",
      paint: { ...colours["spatial-pick"], "line-width": 2, "line-dasharray": [2, 1] },
    });
    map.addLayer({
      id: "spatial-pick-aligned",
      type: "line",
      source: "spatial-pick",
      paint: { ...colours["spatial-pick-aligned"], "line-width": 1 },
    });
    map.addSource("spatial-place", { type: "geojson", data: EMPTY });
    map.addLayer({
      id: "spatial-place",
      type: "circle",
      source: "spatial-place",
      paint: { ...colours["spatial-place"], "circle-radius": 7, "circle-stroke-width": 2 },
    });
    this._showPick();
  }

  private _groundColour(): string {
    return (
      getComputedStyle(this).getPropertyValue(this.card ? "--card-background-color" : "--primary-background-color").trim() ||
      (this._darkMode ? "#111111" : "#fafafa")
    );
  }

  private _readPaint(): MapPaint {
    return readMapPaint(this, this._darkMode);
  }

  private _repaintNextFrame() {
    requestAnimationFrame(() => {
      if (!this._map?.getLayer("areas-2d") || !this.hass) return;
      repaint(this._map, this._readPaint(), this._colourKind);
      this._highlightMapBuildingEdges(true);
      if (this._map.getLayer("ground")) this._map.setPaintProperty("ground", "background-color", this._groundColour());
    });
  }

  private _buildingName() {
    return this.hass?.config.location_name || "Building";
  }

  private _showLabels() {
    if (!this._labels) return;
    const onFloor = this._state.floor !== "all";
    const rooms = onFloor ? this._state.roomsInView() : [];
    const outline = onFloor && this._state.outline.type === "Polygon" ? this._state.outline : undefined;
    const texts = Object.fromEntries(Object.entries(this._roomValues).map(([id, value]) => [id, value.text]));
    this._labels.show(rooms, outline, this.hass?.areas ?? {}, texts);
  }

  private get _colourKind(): ColourBy | undefined {
    return this.card && this.floor && this.floor !== "all" ? this.colourBy : undefined;
  }

  private _applyValues() {
    const map = this._map;
    if (!map?.getSource("areas")) return;
    map.removeFeatureState({ source: "areas" });
    for (const [id, { value }] of Object.entries(this._roomValues)) {
      if (value !== undefined) map.setFeatureState({ source: "areas", id }, { value });
    }
  }

  private _colourRooms() {
    const kind = this._colourKind;
    const values = kind && this.hass?.states && this.hass.entities && this.hass.devices ? roomValues(kind, this.hass as RoomHass) : {};
    if (JSON.stringify(values) === JSON.stringify(this._roomValues)) return;
    this._roomValues = values;
    this._applyValues();
    this._showLabels();
  }

  private _hoverRoomUnder(event: MapMouseEvent) {
    this._hover(this._roomUnder(event));
  }

  private _roomUnder(event: MapMouseEvent): string | undefined {
    if (!this._map?.getLayer("areas-2d")) return undefined;
    const [room] = this._map.queryRenderedFeatures(event.point, { layers: ["areas-2d"] });
    return room?.properties?.area_id === undefined ? undefined : String(room.properties.area_id);
  }

  private _floorChoices(): FloorChoice[] {
    if (this.floor) return [];
    const floors: Floor[] = this._editor
      ? ["all", ...this._editor.floors.map((entry) => entry.floor_id), null]
      : ["all", ...(this._state.floorsWithRooms ?? [])];
    return floors.map((floor) => ({ floor, name: this._floorName(floor) }));
  }

  private _floorName(floor: Floor): string {
    if (floor === "all") return "All";
    if (floor === null) return "No floor";
    return (
      this._editor?.floors.find((entry) => entry.floor_id === floor)?.name ?? this.hass?.floors?.[floor]?.name ?? floor
    );
  }

  private _faceSite() {
    if (this._state.floor === "all") this._frameStack(true);
    else this._map?.easeTo({ bearing: mapBearing(this._state.axisDeg) });
  }

  private _setAligning(aligning: boolean) {
    const editor = this._editor;
    if (!editor || editor.aligning === aligning) return;
    if (!aligning) this._setAlignFrom(undefined);
    editor.setAligning(aligning);
    this._showPointedBuilding(undefined);
    this._showCursor();
  }

  private _setAlignFrom(at: Position | undefined) {
    this._alignFrom = at;
    this._showWall();
    this._showPick();
  }

  private _previewRooms(shapes: ReadonlyMap<string, Polygon | null> | undefined) {
    const { areas } = this._state;
    const features = areas.features.flatMap((room) => {
      const shape = shapes?.get(String(room.id));
      if (shape === undefined) return [room];
      return shape ? [{ ...room, geometry: shape }] : [];
    });
    this._map?.getSource<GeoJSONSource>("areas")?.setData({ ...areas, features });
  }

  private _toggleMap() {
    this._mapShown = !this._mapShown;
    storeMapShown(this._mapShown);
  }

  private _showWall(wall?: [Position, Position]) {
    const data = wall ? lineString(wall) : EMPTY;
    this._map?.getSource<GeoJSONSource>("spatial-wall")?.setData(data);
  }

  private _buildingUnder(event: MapMouseEvent, tolerancePx = 0): Polygon | undefined {
    return this._buildingAt([event.lngLat.lng, event.lngLat.lat], event.point, tolerancePx);
  }

  private _originalEdgeColours = new Map<string, unknown>();
  private _highlightMapBuildingEdges(force = false) {
    const map = this._map;
    if (!map) return;
    const kind = this._step()?.kind;
    const on = this._darkMode && (kind === "pick" || kind === "align");
    if (!force && on === Boolean(this._originalEdgeColours.size)) return;
    for (const layer of map.getStyle()?.layers ?? []) {
      if (layer.type !== "fill" || layer["source-layer"] !== "buildings") continue;
      if (!this._originalEdgeColours.has(layer.id)) this._originalEdgeColours.set(layer.id, map.getPaintProperty(layer.id, "fill-outline-color"));
      const edge = on ? this._readPaint().mapBuildingEdge : this._originalEdgeColours.get(layer.id);
      map.setPaintProperty(layer.id, "fill-outline-color", edge as string);
      if (!on) this._originalEdgeColours.delete(layer.id);
    }
  }

  private _buildingLayers(): string[] {
    return (this._map?.getStyle()?.layers ?? [])
      .filter((layer) => "source-layer" in layer && layer["source-layer"] === "buildings")
      .map((layer) => layer.id);
  }

  private _buildingAt(at: [number, number], point?: Point, tolerancePx = 0): Polygon | undefined {
    const map = this._map;
    const layers = this._buildingLayers();
    if (!map || !layers.length) return undefined;
    const read = (where: PointLike | [PointLike, PointLike]): TileBuildings[] =>
      map.queryRenderedFeatures(where, { layers }).map((feature) => ({
        z: feature._z,
        x: feature._x,
        y: feature._y,
        geometry: feature.geometry as Polygon | MultiPolygon,
      }));
    const centre = point ?? map.project(at);
    let tiles = read(
      tolerancePx
        ? [
            [centre.x - tolerancePx, centre.y - tolerancePx],
            [centre.x + tolerancePx, centre.y + tolerancePx],
          ]
        : centre,
    );
    const zoom = Math.max(...tiles.map((tile) => tile.z));
    const maxM = metresForPixels(tolerancePx, map.getZoom(), at[1]);
    let building = nearestBuilding(tiles, at, maxM, zoom);
    for (let reads = 1; building && reads < MAX_BUILDING_READS && reachesUnreadTiles(building, tiles, zoom); reads++) {
      const known = new Set(tiles.map(tileId));
      const more = read(screenBox(map, building)).filter((tile) => !known.has(tileId(tile)));
      if (!more.length) break;
      tiles = [...tiles, ...more];
      building = nearestBuilding(tiles, at, maxM, zoom);
    }
    return building;
  }

  private _checkForBuildingAtHome() {
    const map = this._map;
    const config = this.hass?.config;
    if (!map || !config || this._buildingAtHome !== undefined || this._state.bearing !== null || homeUnknown(config)) return;
    const home: [number, number] = [config.longitude!, config.latitude!];
    const { x, y } = map.project(home);
    const container = map.getContainer();
    const inView = x >= 0 && y >= 0 && x <= container.clientWidth && y <= container.clientHeight;
    if (!inView || !this._buildingLayers().length) return;
    this._buildingAtHome = Boolean(this._buildingAt(home));
  }

  private _showPick() {
    const map = this._map;
    const pick = this._state.outline.type === "Polygon" ? undefined : this._pickedBuilding;
    map?.getSource<GeoJSONSource>("spatial-pick")?.setData(pick ?? EMPTY);
    if (map?.getLayer("spatial-pick")) {
      const aligned = this._state.bearing !== null;
      map.setLayoutProperty("spatial-pick", "visibility", aligned ? "none" : "visible");
      map.setLayoutProperty("spatial-pick-aligned", "visibility", aligned ? "visible" : "none");
    }
    const pin = this._alignFrom ?? (this._state.bearing === null && !this._pickedBuilding ? this._searchedPlace : undefined);
    this._map?.getSource<GeoJSONSource>("spatial-place")?.setData(pin ? point(pin) : EMPTY);
  }

  private _buildingAtOrigin(frame: PlanFrame): Polygon | undefined {
    const [lon, lat] = frame.fromLattice([frame.unitsPerStep, frame.unitsPerStep]);
    return this._buildingAt([lon, lat]);
  }

  private _offerMapOutline() {
    const [editor, frame] = [this._editor, this._state.frame];
    if (!editor || !frame) return;
    const aligned = this._state.bearing !== null && frame.bearingDeg === this._state.bearing;
    if (aligned && this._state.outline.type !== "Polygon" && !this._pickedBuilding) {
      this._pickedBuilding = this._buildingAtOrigin(frame);
    }
    editor.setMapOutline(aligned && this._pickedBuilding ? mapOutline(frame, this._pickedBuilding) : undefined);
  }

  private _previewWall(event: MapMouseEvent) {
    if (!this._isAligning) return;
    const at: Position = [event.lngLat.lng, event.lngLat.lat];
    if (this._alignFrom) {
      this._showWall([this._alignFrom, at]);
      return;
    }
    const building = this._buildingUnder(event, pickTolerancePx(event));
    this._showWall(building && wallAt(building, at));
  }

  private _alignAt(event: MapMouseEvent) {
    if (!this._isAligning || event.defaultPrevented) return;
    const at: Position = [event.lngLat.lng, event.lngLat.lat];
    const from = this._alignFrom;
    const building = from ? undefined : this._buildingUnder(event, pickTolerancePx(event));
    if (!from && !building) {
      this._setAlignFrom(at);
      return;
    }
    if (from && distance(from, at, { units: "meters" }) < MIN_WALL_M) return;
    this._setAligning(false);
    this._pickedBuilding = building ?? (this._state.bearing === null ? undefined : this._pickedBuilding);
    const hasShapes = this._editor?.hasShapes ?? false;
    const fields = building
      ? alignFields(building, at, hasShapes)
      : alignFieldsFromPoints(from!, at, this._map?.getBearing() ?? 0, hasShapes);
    const wallBelowCentre = (this._map?.getContainer().clientHeight ?? 0) * WALL_BELOW_CENTRE_SHARE;
    this._map?.easeTo({ bearing: mapBearing(fields.bearing_deg), center: event.lngLat, offset: [0, wallBelowCentre] });
    this._saveBearing(fields, this._state.bearing ?? null, () => building && this._offerHome(building));
    this._showPick();
  }

  private _saveBearing(fields: AlignFields, previousBearing: number | null, saved: () => void) {
    const newBearing = fields.bearing_deg;
    this._state.bearing = newBearing;
    this.hass!.connection.sendMessagePromise({ type: "spatial/site/update", ...fields }).then(() => {
      if (!fields.origin) this._editor?.forgetHistory();
      saved();
    }, (err) => {
      console.error(err);
      this._state.bearing = previousBearing;
      this._map?.easeTo({ bearing: mapBearing(this._state.axisDeg) });
      const failure = saveFailure(err);
      if (!failure.retry) {
        this._toast({ message: failure.message });
        return;
      }
      const retry = () => {
        this._map?.easeTo({ bearing: mapBearing(newBearing) });
        this._saveBearing(fields, previousBearing, saved);
      };
      this._toast({ message: failure.message, action: { text: "Retry", action: retry }, duration: UNTIL_ANSWERED, dismissable: true });
    });
  }

  private _applyFloor() {
    const map = this._map!;
    const flat = this._state.floor !== "all";
    for (const [id] of STACK_LAYERS_BOTTOM_UP) map.setLayoutProperty(id, "visibility", flat ? "none" : "visible");
    map.setLayoutProperty("spatial-outline", "visibility", flat ? "visible" : "none");
    for (const id of ["areas-2d", "areas-outline"]) {
      map.setLayoutProperty(id, "visibility", flat ? "visible" : "none");
      map.setFilter(id, flat ? ["==", ["get", "floor_id"], this._state.floor] : null);
    }
  }

  private _showFloor(floor: Floor) {
    const previous = this._state.floor;
    if (floor === previous) return;
    if (floor === "all" && this._isAligning) this._setAligning(false);
    this._state.floor = floor;
    this._editor?.setFloor(floor);
    this._showLabels();
    this._showFloorLabels();
    if (this._map?.getLayer("stack-outline")) this._applyFloor();
    if (floor === "all") this._frameStack(true);
    else if (previous === "all") this._map?.easeTo({ pitch: 0, bearing: mapBearing(this._state.axisDeg) });
  }
}

customElements.define("spatial-panel", SpatialPanel);
