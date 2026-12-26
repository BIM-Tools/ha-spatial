// Keeps what Spatial tells the panel in one place, so the panel, its map and the editor read it instead of relaying it.

import type { Feature, FeatureCollection, Polygon } from "geojson";
import type { ReactiveController, ReactiveControllerHost } from "lit";
import type { Floor } from "./floor-selector";
import { floorsByLevel } from "./map-view";
import { PlanFrame, type SiteFrameData } from "./site-frame";

export interface Site {
  lon: number;
  lat: number;
  bearing_deg: number | null;
  origin: [number, number] | null;
  outline: Polygon | null;
  frame: SiteFrameData;
  api_version?: number;
}

interface Connection {
  sendMessagePromise<T>(message: { type: string }): Promise<T>;
}

interface FootprintReader {
  refresh(feed: Promise<FeatureCollection>, site: Promise<Site>): Promise<void>;
}

export const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };
const EAST_DEG = 90;

export const alignPlace = (bearing: number | null | undefined): "toolbar" | "menu" | undefined => {
  if (bearing === undefined) return undefined;
  return bearing === null ? "toolbar" : "menu";
};

export class PanelState implements ReactiveController {
  areas: FeatureCollection = EMPTY;
  outline: Polygon | FeatureCollection = EMPTY;
  floorsWithRooms: (string | null)[] | undefined;
  frame: PlanFrame | undefined;
  private _floor: Floor = "all";
  private _bearing: number | null | undefined = undefined;

  constructor(private readonly _host: ReactiveControllerHost) {
    _host.addController(this);
  }

  hostConnected() {}

  get floor(): Floor {
    return this._floor;
  }

  set floor(floor: Floor) {
    if (floor === this._floor) return;
    this._floor = floor;
    this._host.requestUpdate();
  }

  get bearing(): number | null | undefined {
    return this._bearing;
  }

  set bearing(bearing: number | null) {
    if (bearing === this._bearing) return;
    this._bearing = bearing;
    this._host.requestUpdate();
  }

  get axisDeg(): number {
    return this._bearing ?? EAST_DEG;
  }

  roomsInView(): Feature<Polygon>[] {
    const rooms = this.areas.features as Feature<Polygon>[];
    return this._floor === "all" ? rooms : rooms.filter((room) => room.properties?.floor_id === this._floor);
  }

  hasNoRooms(fixedFloor: string | undefined): boolean {
    const floors = this.floorsWithRooms;
    if (!floors) return false;
    return fixedFloor && fixedFloor !== "all" ? !floors.includes(fixedFloor) : floors.length === 0;
  }

  async load(connection: Connection, editor?: FootprintReader): Promise<Site> {
    const feed = connection.sendMessagePromise<FeatureCollection>({ type: "spatial/geojson" });
    const site = connection.sendMessagePromise<Site>({ type: "spatial/site" }).then((reply) => {
      this.frame = PlanFrame.fromSite(reply.frame);
      return reply;
    });
    await editor?.refresh(feed, site);
    this.areas = await feed;
    this.floorsWithRooms = floorsByLevel(this.areas);
    this.outline = (await site).outline ?? EMPTY;
    this._host.requestUpdate();
    return site;
  }
}
