// Keeps the panel's room edits in step with Home Assistant: the area strip, side lengths, and each edit saved at once with undo and redo.

import type { FeatureCollection, Polygon } from "geojson";
import { html } from "lit";
import type { Map as MapLibreMap } from "maplibre-gl";
import "./area-strip";
import { type AreaEntry, BUILDING, NEW_ROOM, firstToDraw, newAreaName, stripOrder } from "./areas";
import { BoxInteraction, type Drop, type EditorSnapshot } from "./box-interaction";
import { type TypedSide, applyLength, floorPlanOf } from "./drag-gesture";
import { dropMessage } from "./drop-message";
import { type Change, History, type RoomProperties, type SiteFields, clearChange, dropChange, roomProperties, startOverChange } from "./history";
import type { LayerColours } from "./map-paint";
import { byLevel } from "./map-view";
import type { Plan } from "./onboarding";
import { type ChangeOrRefusal, isAxisRectangle, overallSize, reshapeChange, ringChange } from "./plan";
import type { Outcome } from "./room-push";
import type { ResizeTarget, ScreenBox } from "./screen";
import { type SelectionView, addSelectionLayers, showCorners, showMapOutline, showMovingWall, showSelection } from "./selection-layers";
import type { Editing } from "./length-field";
import { type SideControls, type SideRoom, showSideControls } from "./side-controls";
import { type LatticePoint, type Side, lengthOf, tidy } from "./lattice";
import type { PlanFrame } from "./site-frame";
import { snapCandidatesFor } from "./snap";
import { type HassUnits, type Refusal, formatSize, isUsCustomary, lengthError, noLengthMessage, parseLength, refusalMessage, saveFailure } from "./units";

interface Connection {
  sendMessagePromise<T>(message: { type: string; [key: string]: unknown }): Promise<T>;
}

export interface FloorEntry {
  floor_id: string;
  name: string;
  level: number | null;
}

/** The parameters of Home Assistant's toast, the `hass-notification` event. */
export interface Toast {
  message: string;
  action?: { text: string; action: () => void };
  // In milliseconds; -1 keeps the toast until it is dismissed, 0 closes the toast with this id.
  duration?: number;
  dismissable?: boolean;
  id?: string;
}

/** What the editor needs from the panel that holds it. */
export interface EditorHost {
  requestUpdate(): void;
  reloadRooms(): Promise<void>;
  siteBearing(): number;
  aligned(): boolean;
  siteFrame(): PlanFrame | undefined;
  units(): HassUnits;
  toast(toast: Toast): void;
  buildingName(): string;
  canRenameBuilding(): boolean;
  // The rooms whose labels hide while a resize draft over them shows its lengths and area.
  hideLabels(areaIds: string[]): void;
  // Shows these shapes in place of the stored ones, null for none; undefined shows the stored ones again.
  previewRooms(shapes: ReadonlyMap<string, Polygon | null> | undefined): void;
  // The selected room, so a small one keeps its name chip; undefined when none is.
  activateLabel(areaId: string | undefined): void;
  // The screen boxes of the shown labels, which the side controls keep clear of.
  labelBoxes(): readonly ScreenBox[];
  // The cursor of a hover changed, a frame after the pointer moved.
  showCursor(): void;
  // The plan was emptied, back to picking the home's building.
  startedOver(): void;
}

// A later save that succeeds closes the failure toast through this id.
const SAVE_FAILED_ID = "spatial-save-failed";

// What Enter presses by itself.
const CONTROLS = "button, a[href], select, textarea, summary, [role=button], [role=menuitem], [role=option], [role=tab]";

export class RoomEditor {
  floors: FloorEntry[] = [];
  // Align picks a wall on the map, so rooms are not edited meanwhile.
  aligning = false;
  private readonly _history = new History();
  private _areas: AreaEntry[] = [];
  private _footprints = new Map<string, Polygon>();
  private _properties = new Map<string, RoomProperties>();
  private _floor: string | null | "all" = "all";
  // What shows handles and side lengths: a room with a shape, or the Building.
  private _selection?: string;
  // The pill without a shape the user picked as the next room.
  private _picked?: string;
  // The room the user clicked, or its pill: its add band is on while rooms remain to place.
  private _clicked?: string;
  // The area whose pill is a name field, or "".
  private _renaming = "";
  private _map?: MapLibreMap;
  private _interaction?: BoxInteraction;
  private _saving = false;
  private _saveFailedShown = false;
  private _writing: string[] = [];
  private _checkRetry?: () => void;
  private _sides?: SideControls;
  private _resizeLive = false;
  // The length field that is open or just closed, and after a refusal or a failed save what was typed.
  private _editing?: Editing;
  // Due at the first room of this visit, shown while the guide says lengths take typed sizes, then over.
  private _lengthTip: "due" | "shown" | "over" = "due";
  // The outline a map building offers, from the panel; never stored until Use outline.
  private _mapOutline?: Polygon;
  // Draw it myself answers the offer for this visit.
  private _mapOutlineDeclined = false;
  // After a new outline the guide asks to check one length, until Looks right.
  private _checkingLength = false;
  // Counts acknowledged saves and started refreshes, so an older refresh cannot undo a newer save.
  private _changes = 0;

  constructor(
    private readonly _connection: Connection,
    private readonly _host: EditorHost,
  ) {}

  get canUndo() {
    return !this._saving && (this._history.canUndo || Boolean(this._interaction?.ringOpen || this._question));
  }

  get canRedo() {
    return !this._saving && this._history.canRedo;
  }

  /** A shape is selected on a floor, outside Align, and nothing is saving. */
  get canRemove() {
    if (this._saving || this.aligning || this._floor === "all") return false;
    return Boolean(this._question) || (this._selected !== undefined && this._footprints.has(this._selected));
  }

  /** A room on the floor in view has a shape and nothing is saving; the outline is on no floor, so it does not count. */
  get canClear() {
    return !this._saving && this._floorClear() !== undefined;
  }

  /** A drag is held, or the outline's corners are being placed. */
  get gesture() {
    return Boolean(this._interaction?.ringOpen || this._interaction?.holding);
  }

  /** A drag has left its press, so the plan is changing under the pointer. */
  get dragging() {
    return this._interaction?.dragging ?? false;
  }

  /** The map's cursor for what a press would do; "" leaves the map's own. */
  get cursor() {
    return this._interaction?.cursor ?? "";
  }

  /** Any room footprint on any floor, or the outline. */
  get hasShapes() {
    return this._footprints.size > 0;
  }

  /** What the guide reads of the plan. */
  plan(floorName: (floor: string | null) => string): Pick<
    Plan,
    "outlineStored" | "outlineOffer" | "checkingLength" | "newRoom" | "lengthTip" | "outlineIsBox" | "floors" | "aligning" | "selected" | "addBand" | "next"
  > {
    const offered = this._offeredOutline();
    const frame = this._host.siteFrame();
    const outline = this._footprints.get(BUILDING);
    // Along the site axes; for any shape but a rectangle that is its overall extent.
    const size = offered && frame ? formatSize(...overallSize(frame, offered), this._host.units()) : undefined;
    const overall = offered && frame && !isAxisRectangle(frame, offered) ? " overall" : "";
    const floors = [...this.floors.map((entry) => entry.floor_id), null].map((floor) => ({
      floor,
      name: floorName(floor),
      areas: stripOrder(this._areas, floor).map(({ area_id, name }) => ({ area_id, name, shaped: this._footprints.has(area_id) })),
    }));
    return {
      outlineStored: this._footprints.has(BUILDING),
      outlineOffer: size && `${size}${overall}`,
      checkingLength: this._checkingLength && this._selected === BUILDING && this._footprints.has(BUILDING),
      newRoom: Boolean(this._question),
      lengthTip: this._lengthTip === "shown" && this._selected !== undefined && this._selected !== BUILDING,
      outlineIsBox: Boolean(outline && frame && isAxisRectangle(frame, outline)),
      floors,
      aligning: this.aligning,
      selected: this._selected,
      addBand: this._addBand,
      next: this._next(),
    };
  }

  // The drawn box the guide asks to add as a room.
  private get _question() {
    return this._interaction?.question;
  }

  // A room that lost its shape, as after an undo, is no longer selected.
  private get _selected(): string | undefined {
    const areaId = this._selection;
    return areaId === BUILDING || (areaId !== undefined && this._footprints.has(areaId)) ? areaId : undefined;
  }

  // The room the next box draws: the picked pill while it has no shape, else the first to draw.
  private _next(): string | undefined {
    if (this._floor === "all") return undefined;
    const order = this._order();
    const linked = this._linked();
    const picked = this._picked;
    if (picked !== undefined && !linked.has(picked) && (picked === BUILDING || order.some((area) => area.area_id === picked))) return picked;
    return firstToDraw(order, linked);
  }

  // The pill shown pressed: the selection, else the next room.
  private _pressed(): string | undefined {
    return this._selected ?? this._next();
  }

  // Off for a room just drawn, so the next room can start beside it; on once no room is left to place.
  private get _addBand() {
    const areaId = this._selected;
    if (areaId === undefined || areaId === BUILDING) return false;
    return this._clicked === areaId || this._order().every((area) => this._footprints.has(area.area_id));
  }

  attach(map: MapLibreMap) {
    this._map = map;
    this._interaction = new BoxInteraction(map, {
      snapshot: () => this._snapshot(),
      onDrop: (outcome, frame) => (outcome.areaId === NEW_ROOM ? this._ask({ outcome, frame }) : void this._drop(outcome, frame)),
      onPreview: (outcome, frame) =>
        this._previewShapes(outcome && new Map([...outcome.shapes].map(([id, rings]) => [id, rings && frame.polygonOf(rings)]))),
      onStateChanged: () => this._host.requestUpdate(),
      onRefused: (refusal) => this._refuse(refusal),
      onResize: (outline, resized, frame) => this._resize(reshapeChange(frame, BUILDING, outline, resized)),
      onResizing: (resizing) => this._resizing(resizing),
      onPickRoom: (areaId) => this._pickRoom(areaId),
      onRing: (corners, frame) => this._closeRing(corners, frame),
      onCursor: () => this._host.showCursor(),
    });
    window.addEventListener("keydown", this._keys);
    this._showSides();
  }

  /** Puts a held drag's preview back over the stored shapes a reload has drawn. */
  showPreview() {
    this._interaction?.showPreview();
  }

  addLayers(map: MapLibreMap, colours: LayerColours) {
    addSelectionLayers(map, colours, this._view());
    this._interaction?.addLayers(colours);
  }

  detach() {
    window.removeEventListener("keydown", this._keys);
    this._interaction?.destroy();
    this._interaction = undefined;
    this._map = undefined;
  }

  /** Takes the footprints from the requested feed and site, and re-reads the area and floor registries. */
  async refresh(feedRequest: Promise<FeatureCollection>, siteRequest: Promise<{ outline: Polygon | null }>) {
    const started = ++this._changes;
    const registries = Promise.all([
      this._connection.sendMessagePromise<AreaEntry[]>({ type: "config/area_registry/list" }),
      this._connection.sendMessagePromise<FloorEntry[]>({ type: "config/floor_registry/list" }),
    ]).catch((err) => {
      // The previous lists stay; the next update reads them again.
      console.error(err);
      return undefined;
    });
    const [feed, { outline }, lists] = await Promise.all([feedRequest, siteRequest, registries]);
    // A save acknowledged or a refresh started since then knows newer footprints.
    if (started !== this._changes) return;
    if (lists) {
      this._areas = lists[0];
      this.floors = [...lists[1]].sort(byLevel);
    }
    const before = this._footprints;
    this._footprints = new Map(feed.features.map((feature) => [String(feature.id), feature.geometry as Polygon]));
    if (outline) this._footprints.set(BUILDING, outline);
    this._dropStaleDraft(before);
    this._checkRetry?.();
    this._properties = new Map(feed.features.map((feature) => [String(feature.id), roomProperties(feature.properties)]));
    const onFloor = [BUILDING, ...this._order().map((area) => area.area_id)];
    if (this._selection !== undefined && !onFloor.includes(this._selection)) this._selection = undefined;
    this._showSelection();
    this._showSides();
    this._host.requestUpdate();
  }

  // The push was worked out on the shapes before this reload, so saving it would write them back.
  private _dropStaleDraft(before: ReadonlyMap<string, Polygon>) {
    const question = this._question;
    if (!question) return;
    const { outcome, frame } = question;
    if (this._changed(frame, [...outcome.shapes.keys()], before)) this.discardRoom();
  }

  // Whether these rooms or the outline differ now; on the lattice, as a reload words a saved shape in other floats.
  private _changed(frame: PlanFrame, rooms: readonly string[], before: ReadonlyMap<string, Polygon>) {
    const stored = (shapes: ReadonlyMap<string, Polygon>) => JSON.stringify([...rooms, BUILDING].map((id) => shapes.has(id) && frame.ringsOf(shapes.get(id)!)));
    return stored(before) !== stored(this._footprints);
  }

  setFloor(floor: string | null | "all") {
    this._floor = floor;
    this._picked = undefined;
    this._clicked = undefined;
    this._interaction?.modeChanged();
    this._select(undefined);
  }

  setAligning(aligning: boolean) {
    this.aligning = aligning;
    this._interaction?.modeChanged();
    this._select(this._selection);
  }

  /** The outline the map's building offers in the current site frame, or undefined when there is none. */
  setMapOutline(outline: Polygon | undefined) {
    if (JSON.stringify(outline) === JSON.stringify(this._mapOutline)) return;
    this._mapOutline = outline;
    showMapOutline(this._map, this._view());
    this._host.requestUpdate();
  }

  // While the Building on a floor has no outline and the offer is open, the map's outline offers
  // itself, dashed, as the guide's question.
  private _offeredOutline(): Polygon | undefined {
    if (this._mapOutlineDeclined || this.aligning || this._floor === "all" || this._pressed() !== BUILDING) return undefined;
    return this._mapGuide();
  }

  // Until an outline is stored, the map's outline is what the Building and the rooms snap to after
  // the rooms; it never stops a move, as the map is only roughly right. Once stored, the outline guides.
  private _mapGuide(): Polygon | undefined {
    return this.aligning || this._footprints.has(BUILDING) ? undefined : this._mapOutline;
  }

  // Dotted wherever rooms snap to it, unless the dashed offer shows the same line.
  private _shownGuide(): Polygon | undefined {
    return this._offeredOutline() ? undefined : this._mapGuide();
  }

  /** One write and one undo step; then the outline is selected, where its side lengths take a typed size. */
  useMapOutline = () => {
    const outline = this._offeredOutline();
    if (!outline) return;
    this._whileSaving(async () => {
      await this._apply({ before: { [BUILDING]: null }, after: { [BUILDING]: outline } });
      this._checkOutline();
    });
  };

  // A new outline stays selected, where its corners and sides can be corrected, and the guide
  // asks to check one length until Looks right.
  private _checkOutline() {
    this._checkingLength = true;
    this._select(BUILDING);
  }

  /** Answers the map's offer for this visit: corners by hand, with the map's outline as a dotted snap guide. */
  drawOutlineMyself = () => {
    this._mapOutlineDeclined = true;
    showMapOutline(this._map, this._view());
    this._host.requestUpdate();
  };

  /** Ends the length check and moves on to the first area to draw. */
  lengthChecked = () => {
    this._checkingLength = false;
    this._select(undefined);
  };

  // Nothing was made or saved for it yet, so it only leaves the map.
  discardRoom = () => {
    if (!this._saving) this._interaction?.discard();
  };

  // The view stays; with nothing selected no handles or lengths compete with the draft.
  private _ask(question: Drop) {
    this._select(undefined);
    this._interaction?.keepShape(question);
  }

  /** Makes the area, then saves the box and what it pushed in one write and one undo step, and opens its name. */
  addRoom = () => {
    const floor = this._floor;
    if (!this._question || this._saving || floor === "all") return;
    const box: Drop = { ...this._question };
    const name = newAreaName(this._areas.map((area) => area.name));
    // As at the click: what the user picks while the area is made stays picked.
    const at = this._picks();
    void this._whileSaving(async () => {
      // Once made, the box is the area's own, so Retry makes no second one.
      if (box.outcome.areaId === NEW_ROOM) {
        const areaId = await this._createArea(floor, name);
        const shapes = new Map([...box.outcome.shapes].map(([id, rings]) => [id === NEW_ROOM ? areaId : id, rings]));
        box.outcome = { ...box.outcome, areaId, shapes };
      }
      await this._dropSave(box.outcome, box.frame, undefined, at).save();
      if (this._selection !== box.outcome.areaId) return;
      this._renaming = box.outcome.areaId;
      this._host.requestUpdate();
    }, box);
  };

  private _picks() {
    return [this._floor, this._selection, this._picked] as const;
  }

  private async _createArea(floor: string | null, name: string): Promise<string> {
    const entry = await this._connection.sendMessagePromise<AreaEntry>({
      type: "config/area_registry/create",
      name,
      ...(floor === null ? {} : { floor_id: floor }),
    });
    this._areas = [...this._areas, entry];
    return entry.area_id;
  }

  // An empty history saves nothing, so it must not count as a save that supersedes a failed one. While the
  // outline's corners are placed, Undo takes back the last one instead.
  undo = () => {
    if (this._question) return this.discardRoom();
    if (this._interaction?.dropCorner() || !this._history.canUndo) return;
    void this._whileSaving(async () => {
      const change = this._history.undo();
      if (!change) return;
      await this._send(change, "before").catch((err) => {
        this._history.redo();
        throw err;
      });
    });
  };

  redo = () =>
    this._history.canRedo &&
    this._whileSaving(async () => {
      const change = this._history.redo();
      if (!change) return;
      await this._send(change, "after").catch((err) => {
        this._history.undo();
        throw err;
      });
    });

  /** The area strip; on All only the Building pill. */
  render(hovered?: string) {
    return html`<spatial-area-strip
      ?allFloors=${this._floor === "all"}
      .order=${this._order()}
      .linked=${this._linked()}
      .active=${this._pressed() ?? ""}
      .renaming=${this._renaming}
      .hovered=${hovered}
      .buildingName=${this._host.buildingName()}
      ?buildingRenamable=${this._host.canRenameBuilding()}
      @area-select=${(event: CustomEvent<{ areaId: string }>) => this._choose(event.detail.areaId)}
      @area-rename-start=${(event: CustomEvent<{ areaId: string }>) => {
        this._interaction?.discard();
        this._startRename(event.detail.areaId);
      }}
      @area-rename=${(event: CustomEvent<{ areaId: string; name: string }>) => this._rename(event.detail)}
      @area-rename-cancel=${() => this._endRename()}
      @area-create=${() => this._newArea()}
    ></spatial-area-strip>`;
  }

  private _linked() {
    return new Set(this._footprints.keys());
  }

  private _snapshot(): EditorSnapshot {
    return {
      aligning: this.aligning,
      floorPicked: this._floor !== "all",
      saving: this._saving,
      selected: this._selected,
      addBand: this._addBand,
      next: this._next() ?? NEW_ROOM,
      siteBearing: this._host.siteBearing(),
      siteFrame: this._host.siteFrame(),
      units: this._host.units(),
      nameOf: (areaId) => this._nameOf(areaId),
      floorAreaIds: this._order().map((area) => area.area_id),
      footprints: this._footprints,
      mapGuide: this._mapGuide(),
      outlineByCorners: this._outlineByCorners(),
    };
  }

  // Before the first Align a click on the map picks the home, so corners wait for the Building's own pill.
  private _outlineByCorners() {
    if (this._pressed() !== BUILDING || this._footprints.has(BUILDING)) return false;
    return this._host.aligned() || this._picked === BUILDING;
  }

  private _nameOf(areaId: string): string {
    if (areaId === BUILDING) return this._host.buildingName();
    return this._areas.find((area) => area.area_id === areaId)?.name ?? areaId;
  }

  private _order() {
    return this._floor === "all" ? [] : stripOrder(this._areas, this._floor);
  }

  // Nothing is selected on All, a view only.
  private _view(): SelectionView {
    const areaId = this._floor === "all" ? undefined : this._selected;
    return {
      areaId,
      footprint: areaId === undefined ? undefined : this._footprints.get(areaId),
      offered: this._offeredOutline(),
      guide: this._shownGuide(),
      moving: this._sides?.moving,
    };
  }

  private _showSelection() {
    const areaId = this._selected;
    this._host.activateLabel(areaId !== BUILDING ? areaId : undefined);
    showSelection(this._map, this._view());
  }

  private _select(areaId: string | undefined) {
    this._selection = areaId;
    if (areaId !== this._renaming) this._renaming = "";
    this._editing = undefined;
    this._showSelection();
    this._showSides();
    this._host.requestUpdate();
  }

  // A click on a room selects it and turns its add band on; on empty floor it deselects.
  private _pickRoom(areaId: string | undefined) {
    this._clicked = areaId;
    this._select(areaId);
  }

  // A pill without a shape picks the next room; one with a shape selects it, as a click on its room does.
  private _choose(areaId: string) {
    this._interaction?.cancel();
    if (this._footprints.has(areaId)) return this._pickRoom(areaId);
    this._picked = areaId;
    this._select(undefined);
  }

  private _startRename(areaId: string) {
    if (areaId !== this._pressed()) this._choose(areaId);
    // A click on the pressed pill of a room is a click on the room.
    else if (this._selected === areaId) this._clicked = areaId;
    this._renaming = areaId;
    this._host.requestUpdate();
  }

  private _endRename() {
    this._renaming = "";
    this._host.requestUpdate();
  }

  private _keys = (event: KeyboardEvent) => {
    // All floors is a view only, as its disabled Undo and Redo buttons show.
    if (this._floor === "all") return;
    if (event.composedPath()[0] instanceof HTMLInputElement) return;
    // A held drag saves against the shapes as pressed, which these would change under it.
    if (this._interaction?.holding) return;
    if (event.key === "Enter" && this._question) {
      const onControl = event.composedPath().some((node) => node instanceof Element && node.matches(CONTROLS));
      if (!onControl && !event.repeat) this.addRoom();
      return;
    }
    if (event.key === "Delete") {
      this.removeActiveShape();
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z") return;
    event.preventDefault();
    if (event.shiftKey) this.redo();
    else this.undo();
  };

  /** Removes the selected shape, the Building outline included, as one undo step. */
  removeActiveShape = () => {
    if (this._question) return this.discardRoom();
    const areaId = this._selected;
    if (areaId === undefined || !this.canRemove) return;
    const change = clearChange([areaId], this._footprints, this._properties);
    if (!change) return;
    // The removed room is the next one, so it can be drawn again at once.
    this._picked = areaId;
    const message = `${this._nameOf(areaId)} shape removed`;
    this._whileSaving(async () => {
      await this._apply(change);
      this._toastWithUndo(message, change);
    });
  };

  /** Removes every room shape on the floor in view in one save and one undo step; the toast's Undo takes back only that clear. */
  clearFloor = (floorName: string) => {
    const change = this._floorClear();
    if (!change || this._saving) return;
    this._whileSaving(async () => {
      await this._apply(change);
      this._toastWithUndo(`${floorName} cleared`, change);
    });
  };

  /**
   * Removes every footprint, the outline included, and the site's direction and origin in one save and
   * one undo step, back to picking the home's building; the toast's Undo takes back only that. Reads the
   * plan first, as the editor holds no origin.
   */
  startOver = () =>
    this._whileSaving(async () => {
      const [feed, site] = await Promise.all([
        this._connection.sendMessagePromise<FeatureCollection>({ type: "spatial/geojson" }),
        this._connection.sendMessagePromise<SiteFields>({ type: "spatial/site" }),
      ]);
      const change = startOverChange(feed, site);
      if (!change) return;
      await this._apply(change);
      this._mapOutlineDeclined = false;
      this._checkingLength = false;
      this._host.startedOver();
      this._picked = undefined;
      this._select(undefined);
      this._toastWithUndo("Started over", change);
    });

  // Its Undo does nothing once another change came after this one.
  private _toastWithUndo(message: string, change: Change) {
    const undo = () => {
      if (!this._history.isLatest(change)) return;
      // A draft was worked out on the plan before this undo, and would take the Undo for itself.
      this.discardRoom();
      this.undo();
    };
    this._host.toast({ message, action: { text: "Undo", action: undo } });
  }

  // All is a view, and No floor holds outdoor areas, not a floor to start over.
  private _floorClear() {
    if (this._floor === "all" || this._floor === null) return undefined;
    return clearChange(this._order().map((area) => area.area_id), this._footprints, this._properties);
  }

  private _showSides() {
    // The controls follow the draft until the resize ends; `_resizing` rebuilds them then. A held drag
    // hides them, so nothing is rebuilt from its press on.
    if (this._resizeLive || this._interaction?.holding) return;
    const focused = this._sides?.remove();
    if (focused) this._editing ??= { side: focused, closed: true };
    this._sides = undefined;
    showMovingWall(this._map);
    const map = this._map;
    const areaId = this._selected;
    const stored = areaId === undefined ? undefined : this._footprints.get(areaId);
    if (!map || this.aligning || this._floor === "all" || areaId === undefined || !stored) return;
    const frame = this._host.siteFrame();
    if (!frame) return;
    // A room's wall has one length, spare corners or not; each edge of the outline drags on its own.
    const footprint = areaId === BUILDING ? stored : frame.polygonOf(tidy(frame.ringsOf(stored)));
    const floorAreaIds = this._order().map((area) => area.area_id);
    const roomEdges = snapCandidatesFor(frame, floorAreaIds, this._footprints, areaId).roomEdges;
    const outline = areaId === BUILDING ? undefined : this._footprints.get(BUILDING);
    const room = { areaId, name: this._nameOf(areaId), footprint, frame, units: this._host.units(), roomEdges, outline: outline && frame.ringsOf(outline) };
    this._sides = showSideControls({
      map,
      room,
      // A field opens once the save before it has settled.
      editing: this._saving ? undefined : this._editing,
      actions: {
        edit: (side) => {
          this._editing = side ? { side } : this._editing && { side: this._editing.side, closed: true };
          this._showSides();
        },
        // In the frame the field was built in, as a newer one may be loading.
        type: (typed, text, then) => this._typeLength(room, typed, text, then),
      },
      avoid: () => this._host.labelBoxes(),
    });
    // Closed, or its side is gone: the field does not come back.
    if (!this._sides.moving && !this._saving) this._editing = undefined;
    showMovingWall(this._map, this._sides.moving);
    // The pointer hint would lie over the open field and its error.
    if (this._sides.moving) this._interaction?.planChanged();
  }

  private _resize(resized: ChangeOrRefusal) {
    if ("refusal" in resized) return this._refuse(resized.refusal);
    this._whileSaving(() => this._apply(resized.change));
  }

  private _refuse(refusal: Refusal) {
    this._host.toast({ message: refusalMessage(refusal, this._host.units()) });
  }

  // The outline is no room, so it is stretched alone and pushes nothing. A refused or unreadable length keeps its
  // field open and says why.
  private _typeLength({ areaId, footprint, frame, units: hass }: SideRoom, typed: TypedSide, text: string, then?: Side) {
    // A drag that started meanwhile has dropped the field.
    if (this._saving || !this._editing) return;
    const { side } = typed;
    // The open field's own object, which keeps its cursor for the rebuild.
    const fail = (error: string) => {
      Object.assign(this._editing!, { text, error });
      this._showSides();
    };
    const metres = parseLength(text, hass);
    const invalid = lengthError(metres, hass);
    if (invalid) return fail(invalid);
    const units = Math.round(metres! / frame.unitM);
    // The same length in other words writes nothing.
    if (units === lengthOf([side.from, side.to])) {
      this._editing = then ? { side: then } : { side, closed: true };
      return this._showSides();
    }
    const floor = floorPlanOf(frame, this._order().map((area) => area.area_id), this._footprints, isUsCustomary(hass));
    const plan = areaId === BUILDING ? { ...floor, rooms: new Map([[BUILDING, frame.ringsOf(footprint)]]), outline: undefined } : floor;
    const { result, stopped } = applyLength(plan, areaId, typed, units);
    if (typeof result === "string" || stopped === "wall") {
      return fail(noLengthMessage(typeof result === "string" ? result : "unchanged", stopped === "outline", hass));
    }
    // Set before the save, so a failed one leaves the field with what was typed.
    Object.assign(this._editing!, { text, then, error: undefined });
    if (areaId !== BUILDING) void this._drop(result, frame, stopped && noLengthMessage("unchanged", true, hass));
    else {
      const resized = reshapeChange(frame, BUILDING, footprint, frame.polygonOf(result.shapes.get(BUILDING)!));
      if ("refusal" in resized) return fail(refusalMessage(resized.refusal, hass));
      void this._whileSaving(() => this._apply(resized.change));
    }
    this._lengthTip = "over";
    this._showSides();
  }

  // A ring the plan refuses stays open, with the reason as a toast.
  private _closeRing(corners: readonly LatticePoint[], frame: PlanFrame): boolean {
    const drawn = ringChange(frame, BUILDING, corners);
    if ("refusal" in drawn) {
      this._refuse(drawn.refusal);
      return false;
    }
    const rings = frame.ringsOf(drawn.change.after[BUILDING]!);
    const outcome: Outcome = { areaId: BUILDING, shapes: new Map([[BUILDING, rings]]), lost: new Map(), gained: new Map(), covered: [], split: [], gaps: [] };
    void this._whileSaving(async () => {
      await this._apply(drawn.change);
      this._checkOutline();
    }, { outcome, frame });
    return true;
  }

  private _drop(outcome: Outcome, frame: PlanFrame, warning?: string) {
    const { first, save } = this._dropSave(outcome, frame, warning);
    this._host.hideLabels([]);
    return this._whileSaving(save, first ? { outcome, frame } : undefined);
  }

  // `warning` goes after what became of the rooms, so one drop is at most one toast.
  private _dropSave(outcome: Outcome, frame: PlanFrame, warning?: string, at = this._picks()) {
    const { areaId } = outcome;
    const change = dropChange(outcome, frame, this._footprints, this._properties);
    const first = !this._footprints.has(areaId) && Boolean(change.after[areaId]);
    const message = [dropMessage(outcome, (id) => this._nameOf(id)), warning].filter(Boolean).join(". ");
    const save = async () => {
      await this._apply(change);
      if (first && areaId !== BUILDING) this._lengthTip = this._lengthTip === "due" ? "shown" : "over";
      // A room picked while the save ran stays selected.
      if (first && this._picks().every((pick, index) => pick === at[index])) {
        this._picked = undefined;
        this._clicked = undefined;
        // The keyboard goes back to the plan, as after picking a room.
        this._renaming = "";
        this._select(areaId);
      }
      if (message) this._toastWithUndo(message, change);
    };
    return { first, save };
  }

  // Labels and side controls would stand at the old shapes.
  private _previewShapes(shapes: ReadonlyMap<string, Polygon | null> | undefined) {
    if (shapes) {
      this._editing = undefined;
      showMovingWall(this._map);
    }
    this._host.previewRooms(shapes);
    this._host.hideLabels(shapes ? [...shapes.keys()] : []);
    this._sides?.hide(Boolean(shapes));
    const { areaId, footprint } = this._view();
    showCorners(this._map, areaId === undefined ? undefined : (shapes?.get(areaId) ?? footprint));
    // A refresh during the drag left them as they were; a drag that saves nothing rebuilds nothing else.
    if (!shapes) this._showSides();
  }

  // Followed, not rebuilt, so the lengths count along with the drag; a save rebuilds them.
  private _resizing(resizing: { target: ResizeTarget; draft: Polygon } | undefined): readonly ScreenBox[] {
    if (Boolean(resizing) !== this._resizeLive) {
      this._resizeLive = Boolean(resizing);
      this._editing = undefined;
      showMovingWall(this._map);
      // Only the outline is resized, and its draft covers every room on the floor.
      this._host.hideLabels(resizing ? this._order().map((area) => area.area_id) : []);
    }
    if (resizing) return this._sides?.follow(resizing.draft, resizing.target) ?? [];
    if (!this._saving) this._showSides();
    return [];
  }

  private async _apply(change: Change) {
    await this._send(change, "after");
    this._history.record(change);
    // A typed field is answered once saved, also by Retry.
    const { side, text, then } = this._editing ?? {};
    if (text !== undefined) this._editing = { side: then ?? side!, closed: !then, moved: true };
  }

  // One action at a time: a second one before the first settles would build on a stale footprint.
  // Only a shape not stored yet is kept after a failure: a second outline reads as a second room.
  private async _whileSaving(action: () => Promise<void>, kept?: Drop) {
    if (this._saving) return;
    const floor = this._floor;
    const draft = this._interaction?.kept;
    const before = this._footprints;
    this._writing = [];
    this._saving = true;
    this._host.requestUpdate();
    let failure: { error: unknown } | undefined;
    try {
      await action();
    } catch (err) {
      console.error(err);
      failure = { error: err };
    }
    // Released before the reload, so a reload that hangs does not block input.
    this._saving = false;
    if (failure) {
      this._previewShapes(undefined);
      // A draft discarded while this ran stays gone.
      if (kept && this._floor === floor && (!draft || this._interaction?.kept)) this._interaction?.keepShape(kept);
      const rooms = [...this._writing, ...(kept?.outcome.shapes.keys() ?? [])];
      this._saveFailed(failure.error, () => this._whileSaving(action, kept), () => {
        if (!rooms.length || !this._changed(this._host.siteFrame()!, rooms, before)) return;
        if (this._interaction?.kept?.outcome === kept?.outcome) this.discardRoom();
        this._closeFailureToast();
      });
    } else {
      // Any save that succeeds supersedes a failed one, also a removal or an undo.
      this._interaction?.dropShape();
      this._host.hideLabels([]);
      this._closeFailureToast();
    }
    this._showSides();
    this._host.requestUpdate();
    this._interaction?.resume();
    if (failure) await this._host.reloadRooms().catch(console.error);
  }

  private _saveFailed(error: unknown, retry: () => void, checkRetry?: () => void) {
    this._saveFailedShown = true;
    const failure = saveFailure(error);
    this._checkRetry = failure.retry ? checkRetry : undefined;
    this._host.toast(
      failure.retry
        ? { id: SAVE_FAILED_ID, message: failure.message, action: { text: "Retry", action: retry }, duration: -1, dismissable: true }
        : { id: SAVE_FAILED_ID, message: failure.message },
    );
  }

  private _closeFailureToast() {
    if (!this._saveFailedShown) return;
    this._saveFailedShown = false;
    this._host.toast({ id: SAVE_FAILED_ID, message: "", duration: 0 });
  }

  // A batch holds either the site outline alone or areas, never both; a change with site fields carries
  // the outline in them. Areas take their properties in the same write.
  private async _send(change: Change, side: "before" | "after") {
    const batch = change[side];
    const site = change.site?.[side];
    const properties = Object.fromEntries(Object.entries(change.properties ?? {}).filter(([areaId]) => batch[areaId]));
    this._writing = Object.keys(batch);
    await this._connection.sendMessagePromise(
      site
        ? { type: "spatial/area/update_geometries", areas: batch, properties, site }
        : BUILDING in batch
          ? { type: "spatial/site/update", outline: batch[BUILDING] }
          : { type: "spatial/area/update_geometries", areas: batch, ...(change.properties && { properties }) },
    );
    this._changes++;
    const footprints = site ? { ...batch, [BUILDING]: site.outline } : batch;
    for (const [areaId, footprint] of Object.entries(footprints)) {
      if (footprint) this._footprints.set(areaId, footprint);
      else this._footprints.delete(areaId);
    }
    showCorners(this._map, this._view().footprint);
    showMapOutline(this._map, this._view());
    this._interaction?.planChanged();
    this._host.showCursor();
  }

  // The area exists in Home Assistant at once, so its name can be typed before it has a shape. It
  // waits for a pending save, as it changes the next room; Retry creates it on the same floor.
  private _newArea() {
    const floor = this._floor;
    if (floor === "all" || this._saving) return;
    const name = newAreaName(this._areas.map((area) => area.name));
    this._interaction?.discard();
    this._whileSaving(async () => {
      const areaId = await this._createArea(floor, name);
      if (this._floor === floor) this._startRename(areaId);
    });
  }

  private async _rename(change: { areaId: string; name: string }) {
    this._endRename();
    try {
      // The building's name is Home Assistant's location name.
      await this._connection.sendMessagePromise(
        change.areaId === BUILDING
          ? { type: "config/core/update", location_name: change.name }
          : { type: "config/area_registry/update", area_id: change.areaId, name: change.name },
      );
    } catch (err) {
      console.error(err);
      this._saveFailed(err, () => this._rename(change));
      return;
    }
    this._closeFailureToast();
    await this._host.reloadRooms().catch(console.error);
  }
}
