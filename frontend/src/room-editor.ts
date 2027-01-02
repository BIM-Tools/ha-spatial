// Keeps the panel's room edits in step with Home Assistant: the area strip, side lengths, and each edit saved at once with undo and redo.

import type { FeatureCollection, Polygon } from "geojson";
import { html } from "lit";
import type { Map as MapLibreMap } from "maplibre-gl";
import "./area-strip";
import { type AreaEntry, BUILDING, NEW_ROOM, firstToDraw, newAreaName, stripOrder } from "./areas";
import { BoxInteraction, type BoxInteractionCallbacks, type Drop, type EditorSnapshot } from "./box-interaction";
import { type TypedSide, applyLength, floorPlanOf, floorPlansOf, typedMove, typedOutline } from "./drag-gesture";
import { dropMessage } from "./drop-message";
import { type Change, History, type RoomProperties, type SiteFields, clearChange, dropChange, roomProperties, startOverChange } from "./history";
import type { LayerColours } from "./map-paint";
import { byLevel } from "./map-view";
import type { Plan } from "./onboarding";
import { outlineResult } from "./outline-resize";
import { isAxisRectangle, overallSize, ringChange } from "./plan";
import { type Outcome, followOutline } from "./room-push";
import type { ScreenBox } from "./screen";
import { type SelectionView, addSelectionLayers, showCorners, showMapOutline, showMovingWall, showSelection } from "./selection-layers";
import type { Editing } from "./length-field";
import { type SideControls, type SideRoom, outlineTakesLength, showSideControls } from "./side-controls";
import { type LatticePoint, type Side, lengthOf, tidy } from "./lattice";
import type { PlanFrame } from "./site-frame";
import { snapCandidatesFor } from "./snap";
import { type HassUnits, type Refusal, formatSize, isUsCustomary, lengthError, noLengthMessage, parseLength, refusalMessage, saveFailure, isLengthKey, unfitMessage } from "./units";

interface Connection {
  sendMessagePromise<T>(message: { type: string; [key: string]: unknown }): Promise<T>;
}

export interface FloorEntry {
  floor_id: string;
  name: string;
  level: number | null;
}

export interface Toast {
  message: string;
  action?: { text: string; action: () => void };
  duration?: number;
  dismissable?: boolean;
  id?: string;
}

export interface EditorHost {
  requestUpdate(): void;
  reloadRooms(): Promise<void>;
  siteBearing(): number;
  aligned(): boolean;
  siteFrame(): PlanFrame | undefined;
  units(): HassUnits;
  toast(toast: Toast): void;
  buildingName(): string;
  floorName(floor: string | null): string;
  canRenameBuilding(): boolean;
  hideLabels(areaIds: string[]): void;
  previewRooms(shapes: ReadonlyMap<string, Polygon | null> | undefined): void;
  activateLabel(areaId: string | undefined): void;
  labelBoxes(): readonly ScreenBox[];
  showCursor(): void;
  startedOver(): void;
}

const SAVE_FAILED_ID = "spatial-save-failed";
const TOAST_UNTIL_DISMISSED_MS = -1;
const CLOSE_TOAST_MS = 0;
const LOST_ROOM_TOAST_MS = 10_000;

const polygonsOf = ({ shapes }: Outcome, frame: PlanFrame) =>
  new Map([...shapes].map(([id, rings]) => [id, rings && frame.polygonOf(rings)]));

const ENTER_PRESSABLE_CONTROLS = "button, a[href], select, textarea, summary, [role=button], [role=menuitem], [role=option], [role=tab]";

export class RoomEditor {
  floors: FloorEntry[] = [];
  aligning = false;
  private readonly _history = new History();
  private _areas: AreaEntry[] = [];
  private _footprints = new Map<string, Polygon>();
  private _properties = new Map<string, RoomProperties>();
  private _floor: string | null | "all" = "all";
  private _selection?: string;
  private _pickedNext?: string;
  private _clickedRoom?: string;
  private _renaming = "";
  private _map?: MapLibreMap;
  private _interaction?: BoxInteraction;
  private _saving = false;
  private _writingSite = false;
  private _saveFailedShown = false;
  private _writing: string[] = [];
  private _checkRetry?: () => void;
  private _sides?: SideControls;
  private _resizeLive = false;
  private _editing?: Editing;
  private _typedAhead = "";
  private _lengthTip: "due" | "shown" | "over" = "due";
  private _mapOutline?: Polygon;
  private _mapOutlineDeclined = false;
  private _checkingLength = false;
  private _roomDrawn = false;
  private _savesAndRefreshes = 0;

  constructor(
    private readonly _connection: Connection,
    private readonly _host: EditorHost,
  ) {}

  get writingSite() {
    return this._writingSite;
  }

  forgetHistory() {
    this._history.clear();
    this._closeFailureToast();
    this._interaction?.discardKeptDrop();
    this._host.requestUpdate();
  }

  get canUndo() {
    return !this._saving && (this._history.canUndo || Boolean(this._interaction?.ringOpen || this._pendingNewRoom));
  }

  get canRedo() {
    return !this._saving && this._history.canRedo;
  }

  get canRemove() {
    if (this._saving || this.aligning || this._floor === "all") return false;
    return Boolean(this._pendingNewRoom) || (this._selected !== undefined && this._footprints.has(this._selected));
  }

  get canClear() {
    return !this._saving && this._floorClear() !== undefined;
  }

  get gesture() {
    return Boolean(this._interaction?.ringOpen || this._interaction?.holding);
  }

  get dragging() {
    return this._interaction?.dragging ?? false;
  }

  get cursor() {
    return this._interaction?.cursor ?? "";
  }

  get hasShapes() {
    return this._footprints.size > 0;
  }

  plan(floorName: (floor: string | null) => string): Pick<
    Plan,
    "outlineStored" | "outlineOffer" | "checkingLength" | "newRoom" | "lengthTip" | "outlineTypable" | "ring" | "floors" | "aligning" | "selected" | "addBand" | "next" | "roomDrawn"
  > {
    const offered = this._offeredOutline();
    const frame = this._host.siteFrame();
    const outline = this._footprints.get(BUILDING);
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
      newRoom: Boolean(this._pendingNewRoom),
      lengthTip: this._lengthTip === "shown" && this._selected !== undefined && this._selected !== BUILDING,
      outlineTypable: Boolean(outline && frame && outlineTakesLength(frame, outline)),
      ring: this._interaction?.ringCloses ? "closes" : this._interaction?.ringOpen ? "open" : undefined,
      floors,
      aligning: this.aligning,
      selected: this._selected,
      addBand: this._addBand,
      next: this._nextToDraw(),
      roomDrawn: this._roomDrawn,
    };
  }

  private get _pendingNewRoom() {
    return this._interaction?.pendingNewRoom;
  }

  private get _selected(): string | undefined {
    const areaId = this._selection;
    return areaId === BUILDING || (areaId !== undefined && this._footprints.has(areaId)) ? areaId : undefined;
  }

  private _nextToDraw(): string | undefined {
    if (this._floor === "all") return undefined;
    const order = this._order();
    const linked = this._linked();
    const picked = this._pickedNext;
    if (picked !== undefined && !linked.has(picked) && (picked === BUILDING || order.some((area) => area.area_id === picked))) return picked;
    return firstToDraw(order, linked);
  }

  private _pressedPill(): string | undefined {
    return this._selected ?? this._nextToDraw();
  }

  private get _addBand() {
    const areaId = this._selected;
    if (areaId === undefined || areaId === BUILDING) return false;
    return this._clickedRoom === areaId || this._order().every((area) => this._footprints.has(area.area_id));
  }

  private get _drawInsideRooms() {
    return this._selection === undefined && this._clickedRoom !== undefined && this._clickedRoom === this._nextToDraw();
  }

  attach(map: MapLibreMap) {
    this._map = map;
    this._interaction = new BoxInteraction(map, {
      snapshot: () => this._snapshot(),
      onDrop: (outcome, frame) => (outcome.areaId === NEW_ROOM ? this._askForNewRoom({ outcome, frame }) : void this._drop(outcome, frame)),
      onPreview: (outcome, frame) => this._previewShapes(outcome && polygonsOf(outcome, frame)),
      onStateChanged: () => this._host.requestUpdate(),
      onRefused: (refusal) => this._refuse(refusal),
      onUnfit: (areaId) => this._host.toast({ message: unfitMessage(areaId, (id) => this._nameOf(id), this._floorElsewhere) }),
      onResizing: (resizing) => this._resizing(resizing),
      onPickRoom: (areaId) => this._pickRoom(areaId),
      onRing: (corners, frame) => this._closeRing(corners, frame),
      onCursor: () => this._host.showCursor(),
    });
    window.addEventListener("keydown", this._onKeyDown);
    this._showSides();
  }

  showPreview() {
    this._interaction?.showPreview();
  }

  placeSides() {
    this._sides?.place();
  }

  addLayers(map: MapLibreMap, colours: LayerColours) {
    addSelectionLayers(map, colours, this._view());
    this._interaction?.addLayers(colours);
  }

  detach() {
    window.removeEventListener("keydown", this._onKeyDown);
    this._interaction?.destroy();
    this._interaction = undefined;
    this._map = undefined;
  }

  async refresh(feedRequest: Promise<FeatureCollection>, siteRequest: Promise<{ outline: Polygon | null }>) {
    const started = ++this._savesAndRefreshes;
    const registries = Promise.all([
      this._connection.sendMessagePromise<AreaEntry[]>({ type: "config/area_registry/list" }),
      this._connection.sendMessagePromise<FloorEntry[]>({ type: "config/floor_registry/list" }),
    ]).catch((err) => {
      console.error(err);
      return undefined;
    });
    const [feed, { outline }, lists] = await Promise.all([feedRequest, siteRequest, registries]);
    if (started !== this._savesAndRefreshes) return;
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

  private _dropStaleDraft(before: ReadonlyMap<string, Polygon>) {
    const pending = this._pendingNewRoom;
    if (!pending) return;
    const { outcome, frame } = pending;
    if (this._differsFromStored(frame, [...outcome.shapes.keys()], before)) this.discardRoom();
  }

  private _differsFromStored(frame: PlanFrame, rooms: readonly string[], before: ReadonlyMap<string, Polygon>) {
    const stored = (shapes: ReadonlyMap<string, Polygon>) => JSON.stringify([...rooms, BUILDING].map((id) => shapes.has(id) && frame.ringsOf(shapes.get(id)!)));
    return stored(before) !== stored(this._footprints);
  }

  setFloor(floor: string | null | "all") {
    this._floor = floor;
    this._roomDrawn = false;
    this._pickedNext = undefined;
    this._clickedRoom = undefined;
    this._interaction?.modeChanged();
    this._select(undefined);
  }

  setAligning(aligning: boolean) {
    this.aligning = aligning;
    this._interaction?.modeChanged();
    this._select(this._selection);
  }

  setMapOutline(outline: Polygon | undefined) {
    if (JSON.stringify(outline) === JSON.stringify(this._mapOutline)) return;
    this._mapOutline = outline;
    showMapOutline(this._map, this._view());
    this._host.requestUpdate();
  }

  private _offeredOutline(): Polygon | undefined {
    if (this._mapOutlineDeclined || this.aligning || this._floor === "all" || this._pressedPill() !== BUILDING) return undefined;
    return this._mapGuide();
  }

  private _mapGuide(): Polygon | undefined {
    return this.aligning || this._footprints.has(BUILDING) ? undefined : this._mapOutline;
  }

  private _shownGuide(): Polygon | undefined {
    return this._offeredOutline() ? undefined : this._mapGuide();
  }

  useMapOutline = () => {
    const outline = this._offeredOutline();
    if (!outline) return;
    this._newOutline(outline, this._host.siteFrame()!, false);
  };

  private _checkOutline() {
    this._checkingLength = true;
    this._select(BUILDING);
  }

  drawOutlineMyself = () => {
    this._mapOutlineDeclined = true;
    showMapOutline(this._map, this._view());
    this._host.requestUpdate();
  };

  drawOutline = () => this._choose(BUILDING);

  lengthChecked = () => {
    this._checkingLength = false;
    this._select(undefined);
  };

  discardRoom = () => {
    if (!this._saving) this._interaction?.discardKeptDrop();
  };

  private _askForNewRoom(pending: Drop) {
    this._select(undefined);
    this._interaction?.keepDrop(pending);
  }

  addRoom = () => {
    const floor = this._floor;
    if (!this._pendingNewRoom || this._saving || floor === "all") return;
    const box: Drop = { ...this._pendingNewRoom };
    const name = newAreaName(this._areas.map((area) => area.name));
    const at = this._picks();
    void this._whileSaving(async () => {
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
    return [this._floor, this._selection, this._pickedNext] as const;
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

  undo = () => {
    if (this._pendingNewRoom) return this.discardRoom();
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

  render(hovered?: string) {
    return html`<spatial-area-strip
      ?allFloors=${this._floor === "all"}
      .order=${this._order()}
      .linked=${this._linked()}
      .active=${this._pressedPill() ?? ""}
      .renaming=${this._renaming}
      .hovered=${hovered}
      .buildingName=${this._host.buildingName()}
      ?buildingRenamable=${this._host.canRenameBuilding()}
      @area-select=${(event: CustomEvent<{ areaId: string }>) => this._choose(event.detail.areaId)}
      @area-rename-start=${(event: CustomEvent<{ areaId: string }>) => {
        this._interaction?.discardKeptDrop();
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
      drawInsideRooms: this._drawInsideRooms,
      next: this._nextToDraw() ?? NEW_ROOM,
      siteBearing: this._host.siteBearing(),
      siteFrame: this._host.siteFrame(),
      units: this._host.units(),
      nameOf: (areaId) => this._nameOf(areaId),
      floorAreaIds: this._order().map((area) => area.area_id),
      areas: this._areas,
      footprints: this._footprints,
      mapGuide: this._mapGuide(),
      outlineByCorners: this._outlineByCorners(),
    };
  }

  private _outlineByCorners() {
    if (this._pressedPill() !== BUILDING || this._footprints.has(BUILDING)) return false;
    return this._host.aligned() || this._pickedNext === BUILDING;
  }

  private _nameOf(areaId: string): string {
    if (areaId === BUILDING) return this._host.buildingName();
    return this._areas.find((area) => area.area_id === areaId)?.name ?? areaId;
  }

  private _floorElsewhere = (areaId: string): string | undefined => {
    const floor = this._areas.find((area) => area.area_id === areaId)?.floor_id ?? null;
    return this._floor === "all" || floor === this._floor ? undefined : this._host.floorName(floor);
  };

  private _order() {
    return this._floor === "all" ? [] : stripOrder(this._areas, this._floor);
  }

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

  private _pickRoom(areaId: string | undefined) {
    this._clickedRoom = areaId;
    this._typedAhead = "";
    this._select(areaId);
  }

  private _choose(areaId: string) {
    this._interaction?.cancel();
    if (this._footprints.has(areaId)) return this._pickRoom(areaId);
    this._pickedNext = areaId;
    this._clickedRoom = areaId;
    this._select(undefined);
  }

  private _startRename(areaId: string) {
    if (areaId !== this._pressedPill()) this._choose(areaId);
    else {
      if (this._selected === undefined) this._selection = undefined;
      this._clickedRoom = areaId;
    }
    this._renaming = areaId;
    this._host.requestUpdate();
  }

  private _endRename() {
    this._renaming = "";
    this._host.requestUpdate();
  }

  private _onKeyDown = (event: KeyboardEvent) => {
    if (this._floor === "all") return;
    if (event.composedPath()[0] instanceof HTMLInputElement) return;
    if (this._interaction?.holding) return;
    if (isLengthKey(event, Boolean(this._typedAhead)) && this._typeSize(event.key)) return event.preventDefault();
    if (event.key === "Enter" && this._pendingNewRoom) {
      const onControl = event.composedPath().some((node) => node instanceof Element && node.matches(ENTER_PRESSABLE_CONTROLS));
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

  private _typeSize(text: string, side?: Side): boolean {
    if (this._saving) {
      this._typedAhead += text;
      return true;
    }
    const open = side ?? (this._editing?.closed ? undefined : this._editing?.side) ?? this._sides?.typing;
    if (!open) return false;
    this._editing = { side: open, text, selection: [text.length, text.length] };
    this._showSides();
    return true;
  }

  removeActiveShape = () => {
    if (this._pendingNewRoom) return this.discardRoom();
    const areaId = this._selected;
    if (areaId === undefined || !this.canRemove) return;
    const change = clearChange([areaId], this._footprints, this._properties);
    if (!change) return;
    this._pickedNext = areaId;
    const message = `${this._nameOf(areaId)} shape removed`;
    this._whileSaving(async () => {
      await this._apply(change);
      this._toastWithUndo(message, change);
    });
  };

  clearFloor = (floorName: string) => {
    const change = this._floorClear();
    if (!change || this._saving) return;
    this._whileSaving(async () => {
      await this._apply(change);
      this._toastWithUndo(`${floorName} cleared`, change);
    });
  };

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
      this._pickedNext = undefined;
      this._clickedRoom = undefined;
      this._select(undefined);
      this._toastWithUndo("Started over", change);
    });

  private _toastWithUndo(message: string, change: Change) {
    const undo = () => {
      if (!this._history.isLatest(change)) return;
      this.discardRoom();
      this.undo();
    };
    this._host.toast({ message, action: { text: "Undo", action: undo } });
  }

  private _floorClear() {
    if (this._floor === "all" || this._floor === null) return undefined;
    return clearChange(this._order().map((area) => area.area_id), this._footprints, this._properties);
  }

  private _showSides() {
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
    const footprint = areaId === BUILDING ? stored : frame.polygonOf(tidy(frame.ringsOf(stored)));
    const floorAreaIds = this._order().map((area) => area.area_id);
    const roomEdges = snapCandidatesFor(frame, floorAreaIds, this._footprints, areaId).roomEdges;
    const outline = areaId === BUILDING ? undefined : this._footprints.get(BUILDING);
    const room = { areaId, name: this._nameOf(areaId), footprint, frame, units: this._host.units(), roomEdges, outline: outline && frame.ringsOf(outline) };
    this._sides = showSideControls({
      map,
      room,
      editing: this._saving ? undefined : this._editing,
      actions: {
        edit: (side, text) => {
          if (text) return void this._typeSize(text, side);
          this._editing = side ? { side } : this._editing && { side: this._editing.side, closed: true };
          this._showSides();
        },
        type: (typed, text, then) => this._typeLength(room, typed, text, then),
      },
      avoid: () => this._host.labelBoxes(),
    });
    if (!this._sides.moving && !this._saving) this._editing = undefined;
    showMovingWall(this._map, this._sides.moving);
    if (this._sides.moving) this._interaction?.planChanged();
  }

  private _refuse(refusal: Refusal) {
    this._host.toast({ message: refusalMessage(refusal, this._host.units()) });
  }

  private _typeLength({ areaId, footprint, frame, units: hass }: SideRoom, typed: TypedSide, text: string, then?: Side) {
    if (this._saving || !this._editing) return;
    const { side } = typed;
    const fail = (error: string) => {
      Object.assign(this._editing!, { text, error });
      this._showSides();
    };
    const metres = parseLength(text, hass);
    const invalid = lengthError(metres, hass);
    if (invalid) return fail(invalid);
    const units = Math.round(metres! / frame.unitM);
    if (units === lengthOf([side.from, side.to])) {
      this._editing = then ? { side: then } : { side, closed: true };
      return this._showSides();
    }
    if (areaId === BUILDING) {
      const floors = floorPlansOf(frame, this._areas, this._footprints, isUsCustomary(hass));
      const result = outlineResult(frame, floors, footprint, typedOutline(frame, footprint, typed, units), true);
      if ("refusal" in result) return fail(refusalMessage(result.refusal, hass));
      if ("unfit" in result) return fail(unfitMessage(result.unfit, (id) => this._nameOf(id), this._floorElsewhere));
      const move = typedMove(typed, units);
      const moved = ({ from, to }: Side) => ({ from: move(from), to: move(to) });
      Object.assign(this._editing, { text, side: moved(side), then: then && moved(then), error: undefined });
      void this._drop(result, frame);
    } else {
      const plan = floorPlanOf(frame, this._order().map((area) => area.area_id), this._footprints, isUsCustomary(hass));
      const { result, stopped } = applyLength(plan, areaId, typed, units);
      if (typeof result === "string" || stopped === "wall") {
        return fail(noLengthMessage(typeof result === "string" ? result : "unchanged", stopped === "outline", hass));
      }
      Object.assign(this._editing, { text, then, error: undefined });
      void this._drop(result, frame, stopped && noLengthMessage("unchanged", true, hass));
    }
    this._lengthTip = "over";
    this._showSides();
  }

  private _closeRing(corners: readonly LatticePoint[], frame: PlanFrame): boolean {
    const drawn = ringChange(frame, BUILDING, corners);
    if ("refusal" in drawn) {
      this._refuse(drawn.refusal);
      return false;
    }
    return this._newOutline(drawn.change.after[BUILDING]!, frame, true);
  }

  private _newOutline(outline: Polygon, frame: PlanFrame, keepDraft: boolean): boolean {
    const floors = floorPlansOf(frame, this._areas, this._footprints, isUsCustomary(this._host.units()));
    const result = followOutline(floors, undefined, frame.ringsOf(outline), true);
    if ("unfit" in result) {
      this._host.toast({ message: unfitMessage(result.unfit, (id) => this._nameOf(id), this._floorElsewhere) });
      return false;
    }
    const { save } = this._dropSave(result, frame);
    void this._whileSaving(async () => {
      await save();
      this._checkOutline();
    }, keepDraft ? { outcome: result, frame } : undefined);
    return true;
  }

  private _drop(outcome: Outcome, frame: PlanFrame, warning?: string) {
    const { first, save } = this._dropSave(outcome, frame, warning);
    this._host.hideLabels([]);
    return this._whileSaving(save, first ? { outcome, frame } : undefined);
  }

  private _dropSave(outcome: Outcome, frame: PlanFrame, warning?: string, at = this._picks()) {
    const { areaId } = outcome;
    const change = dropChange(outcome, frame, this._footprints, this._properties);
    const first = !this._footprints.has(areaId) && Boolean(change.after[areaId]);
    const message = [dropMessage(outcome, (id) => this._nameOf(id), this._floorElsewhere), warning].filter(Boolean).join(". ");
    const save = async () => {
      await this._apply(change);
      if (first && areaId !== BUILDING) {
        this._lengthTip = this._lengthTip === "due" ? "shown" : "over";
        if (this._floor === at[0]) this._roomDrawn = true;
      }
      if (first && this._picks().every((pick, index) => pick === at[index])) {
        this._pickedNext = undefined;
        this._clickedRoom = undefined;
        this._renaming = "";
        this._select(areaId);
      }
      if (message) this._host.toast({ message, duration: outcome.covered.length ? LOST_ROOM_TOAST_MS : undefined });
    };
    return { first, save };
  }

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
    if (!shapes) this._showSides();
  }

  private _resizing(resizing: Parameters<BoxInteractionCallbacks["onResizing"]>[0]): readonly ScreenBox[] {
    if (Boolean(resizing) !== this._resizeLive) {
      this._resizeLive = Boolean(resizing);
      this._editing = undefined;
      showMovingWall(this._map);
      this._host.hideLabels(resizing ? this._order().map((area) => area.area_id) : []);
    }
    if (resizing) {
      this._host.previewRooms(resizing.outcome && polygonsOf(resizing.outcome, resizing.frame));
      return this._sides?.follow(resizing.draft, resizing.target) ?? [];
    }
    if (!this._saving) {
      this._host.previewRooms(undefined);
      this._showSides();
    }
    return [];
  }

  private async _apply(change: Change) {
    await this._send(change, "after");
    this._history.record(change);
    const { side, text, then } = this._editing ?? {};
    if (text !== undefined) this._editing = { side: then ?? side!, closed: !then, moved: true };
  }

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
    // Before the reload, so a reload that hangs does not block the editor.
    this._saving = false;
    if (failure) {
      this._previewShapes(undefined);
      if (kept && this._floor === floor && (!draft || this._interaction?.kept)) this._interaction?.keepDrop(kept);
      const rooms = [...this._writing, ...(kept?.outcome.shapes.keys() ?? [])];
      this._saveFailed(failure.error, () => this._whileSaving(action, kept), () => {
        if (!rooms.length || !this._differsFromStored(this._host.siteFrame()!, rooms, before)) return;
        if (this._interaction?.kept?.outcome === kept?.outcome) this.discardRoom();
        this._closeFailureToast();
      });
    } else {
      this._interaction?.forgetKeptDrop();
      this._host.hideLabels([]);
      this._closeFailureToast();
    }
    this._showSides();
    this._host.requestUpdate();
    this._interaction?.resume();
    const typed = this._typedAhead;
    this._typedAhead = "";
    if (typed && !failure && !this._renaming && !this._interaction?.holding) this._typeSize(typed);
    if (failure) await this._host.reloadRooms().catch(console.error);
  }

  private _saveFailed(error: unknown, retry: () => void, checkRetry?: () => void) {
    this._saveFailedShown = true;
    const failure = saveFailure(error);
    this._checkRetry = failure.retry ? checkRetry : undefined;
    this._host.toast(
      failure.retry
        ? { id: SAVE_FAILED_ID, message: failure.message, action: { text: "Retry", action: retry }, duration: TOAST_UNTIL_DISMISSED_MS, dismissable: true }
        : { id: SAVE_FAILED_ID, message: failure.message },
    );
  }

  private _closeFailureToast() {
    if (!this._saveFailedShown) return;
    this._saveFailedShown = false;
    this._host.toast({ id: SAVE_FAILED_ID, message: "", duration: CLOSE_TOAST_MS });
  }

  private async _send(change: Change, side: "before" | "after") {
    const { [BUILDING]: outline, ...areas } = change[side];
    const site = change.site?.[side] ?? (outline === undefined ? undefined : { outline });
    const properties = Object.fromEntries(Object.entries(change.properties ?? {}).filter(([areaId]) => areas[areaId]));
    this._writing = Object.keys(change[side]);
    this._writingSite = Boolean(change.site);
    try {
      await this._connection.sendMessagePromise({
        type: "spatial/area/update_geometries",
        areas,
        ...(change.properties && { properties }),
        ...(site && { site }),
      });
    } finally {
      this._writingSite = false;
    }
    this._savesAndRefreshes++;
    const footprints = site ? { ...areas, [BUILDING]: site.outline } : areas;
    for (const [areaId, footprint] of Object.entries(footprints)) {
      if (footprint) this._footprints.set(areaId, footprint);
      else this._footprints.delete(areaId);
    }
    showCorners(this._map, this._view().footprint);
    showMapOutline(this._map, this._view());
    this._interaction?.planChanged();
    this._host.showCursor();
  }

  private _newArea() {
    const floor = this._floor;
    if (floor === "all" || this._saving) return;
    const name = newAreaName(this._areas.map((area) => area.name));
    this._interaction?.discardKeptDrop();
    this._whileSaving(async () => {
      const areaId = await this._createArea(floor, name);
      if (this._floor === floor) this._startRename(areaId);
    });
  }

  private async _rename(change: { areaId: string; name: string }) {
    this._endRename();
    try {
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
