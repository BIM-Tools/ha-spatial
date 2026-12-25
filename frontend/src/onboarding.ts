// Derives the one instruction the floor plan shows from the plan itself, so a first visit is led step by step and a later one resumes where the plan stands, with nothing stored about the steps.

import { BUILDING } from "./areas";
import type { Floor } from "./floor-selector";

export interface PlanArea {
  area_id: string;
  name: string;
  shaped: boolean;
}

/** A floor of the floor selector, No floor included, with its areas in the strip's order. */
export interface PlanFloor {
  floor: string | null;
  name: string;
  areas: PlanArea[];
}

/** What the panel and the editor know about the plan, as plain data. */
export interface Plan {
  // Home Assistant has a home location.
  homeKnown: boolean;
  // Whether the map draws a building at the home location; undefined until the map has shown it there.
  buildingAtHome: boolean | undefined;
  // The address search was used or closed in this visit.
  searched: boolean;
  // A building on the map is picked as the home in this visit; never stored.
  picked: boolean;
  // The map is too far out to pick a building.
  zoomedOut: boolean;
  // The site has a direction.
  aligned: boolean;
  outlineStored: boolean;
  // The overall size of the outline the map's building offers, while that question is open.
  outlineOffer: string | undefined;
  // After Use outline or a closed outline, until Looks right.
  checkingLength: boolean;
  // The first room of this visit is drawn and no length is typed yet, with a room selected to type one on.
  lengthTip: boolean;
  // The stored outline is a rectangle along the site axes, whose sides take a typed length.
  outlineIsBox: boolean;
  // In the floor selector's order.
  floors: PlanFloor[];
  floor: Floor;
  aligning: boolean;
  // The area id of the selected room, or the Building's.
  selected: string | undefined;
  // A press just outside the selected room adds to it.
  addBand: boolean;
  // The area id the next box draws, or the Building's; undefined when every room has a shape.
  next: string | undefined;
  // The pointer is a finger, so the guide says tap.
  coarse?: boolean;
}

/** A button on the guide line, which the guide can light. */
export type Control = "pick-again" | "draw-myself" | "use-outline" | "looks-right" | "next-floor";

export interface GuideButton {
  control: Control;
  label: string;
}

export interface Step {
  kind:
    | "find"
    | "pick"
    | "choose-floor"
    | "align"
    | "outline-question"
    | "check-length"
    | "draw-outline"
    | "room"
    | "floor-done"
    | "done";
  text?: string;
  detail?: string;
  buttons?: GuideButton[];
  // The single control lit as the way on.
  lit?: Control;
  // Where the step happens: the floor to open, or the one Next floor opens.
  floor?: Floor;
}

/**
 * The guide moves that frame the house in the free area: the home pick (pick to align), Align done (align
 * to the outline question, its length check, drawing the outline or the first room), Use outline and Looks
 * right (out of the outline question or the length check), the floor done (room to floor-done) and a floor
 * chosen from All. Picking
 * or editing a room moves the guide too, but the map stays where it is under the pointer.
 */
export const fitsAfter = (last: Step["kind"] | undefined, kind: Step["kind"]) => {
  if (last === "choose-floor") return true;
  if (last === "pick") return kind === "align";
  if (last === "align") return ["outline-question", "check-length", "draw-outline", "room"].includes(kind);
  if (last === "outline-question" || last === "check-length") return ["check-length", "room", "draw-outline", "floor-done"].includes(kind);
  return last === "room" && kind === "floor-done";
};

const CHOOSE_FLOOR = "Choose a floor to edit its rooms";
const ZOOM_IN = "Zoom in to your house.";

const unshaped = (floor: PlanFloor) => floor.areas.some((area) => !area.shaped);

/** The floor to work on: the first with an area to draw, else the first with areas, else the first, else No floor. */
const workFloor = (floors: PlanFloor[]): string | null =>
  (floors.find(unshaped) ?? floors.find((floor) => floor.areas.length) ?? floors[0])?.floor ?? null;

/** The next floor after `current` with an area to draw, going round to the first. */
const nextFloor = (floors: PlanFloor[], current: Floor): PlanFloor | undefined => {
  const at = floors.findIndex((floor) => floor.floor === current);
  return [...floors.slice(at + 1), ...floors.slice(0, Math.max(at, 0))].find(unshaped);
};

// How to add to the selected room: a click turns its add band on first.
const addLine = (plan: Plan, floor: PlanFloor): string | undefined => {
  const room = floor.areas.find((area) => area.area_id === plan.selected && area.shaped);
  if (!room) return undefined;
  if (!plan.addBand) return `${plan.coarse ? "Tap" : "Click"} ${room.name} to add to it`;
  return `${plan.coarse ? "Hold" : "Start a drag"} just outside ${room.name} to add to it`;
};

/**
 * Custom. The one step the plan is at, in this order: find the home when Home Assistant has none or
 * the map draws no building there; pick the home's building unless aligning; on All, which floor to open;
 * align, with Pick another building before the first Align once a building is picked; check one length
 * after a new outline; the outline, as the map's question or drawn by hand; the next room to draw; the
 * floor done with Next floor; done. With a room selected the second line says how to add to it. While the
 * building is still to be picked and the map is too far out, the detail says to zoom in.
 */
export function nextStep(plan: Plan): Step {
  const floor = plan.floor === "all" ? workFloor(plan.floors) : plan.floor;
  if (!plan.aligned && !plan.searched && (!plan.homeKnown || plan.buildingAtHome === false)) return { kind: "find", floor };
  const tap = plan.coarse ? "Tap" : "Click";
  const typeTip = `${tap} a length to type the exact size`;
  if (!plan.aligned && !plan.aligning) {
    const detail = plan.zoomedOut ? ZOOM_IN : plan.coarse ? "Tap its building on the map" : "Point at a building to light it up, then click it.";
    return { kind: "pick", text: `${tap} your home`, detail, floor };
  }
  const done = plan.aligned && plan.outlineStored && !plan.floors.some(unshaped);
  if (plan.floor === "all") return done ? { kind: "done", text: CHOOSE_FLOOR } : { kind: "choose-floor", text: CHOOSE_FLOOR, floor };
  if (plan.aligning) {
    return {
      kind: "align",
      text: `${tap} the front wall of your home`,
      detail: "The view turns so that wall lies flat.",
      buttons: !plan.aligned && plan.picked ? [{ control: "pick-again", label: "Pick another building" }] : undefined,
      floor,
    };
  }
  if (plan.checkingLength) {
    return {
      kind: "check-length",
      text: "Check one length you know",
      detail: plan.outlineIsBox ? `For example the front of the house. ${typeTip}.` : "For example the front of the house.",
      buttons: [{ control: "looks-right", label: "Looks right" }],
      lit: "looks-right",
      floor,
    };
  }
  if ((plan.selected ?? plan.next) === BUILDING && !plan.outlineStored) {
    if (plan.outlineOffer) {
      return {
        kind: "outline-question",
        text: "Use the map's outline?",
        detail: `${plan.outlineOffer}. Or ${tap.toLowerCase()} another building.`,
        buttons: [
          { control: "draw-myself", label: "Draw it myself" },
          { control: "use-outline", label: "Use outline" },
        ],
        lit: "use-outline",
        floor,
      };
    }
    return { kind: "draw-outline", text: "Draw the outline of your home", detail: `${tap} each corner; ${tap.toLowerCase()} the first corner to finish. Or ${tap.toLowerCase()} another building.`, floor };
  }
  const step = roomStep(plan, floor, done);
  // Said once, in place of the step's lines; its button stays.
  return plan.lengthTip ? { ...step, text: typeTip, detail: undefined } : step;
}

// The next room to draw, the floor done, or done.
function roomStep(plan: Plan, floor: string | null, done: boolean): Step {
  const here = plan.floors.find((entry) => entry.floor === floor) ?? { floor, name: "", areas: [] };
  const add = addLine(plan, here);
  const at = here.areas.findIndex((area) => area.area_id === plan.next && !area.shaped);
  if (at >= 0) {
    const { name } = here.areas[at];
    const count = `${at + 1} of ${here.areas.length}`;
    return {
      kind: "room",
      text: plan.coarse ? `Hold and drag to draw ${name}` : `Next room: ${name}`,
      detail: add ?? (floor === null ? count : `${count} on the ${here.name}`),
      floor,
    };
  }
  if (done) return here.areas.length ? { kind: "done", text: `${here.name} done`, detail: add } : { kind: "done" };
  const next = nextFloor(plan.floors, floor);
  return {
    kind: "floor-done",
    text: here.areas.length ? `${here.name} done` : `No areas on ${here.name}`,
    detail: add,
    buttons: next ? [{ control: "next-floor", label: "Next floor" }] : undefined,
    lit: next ? "next-floor" : undefined,
    floor: next?.floor ?? floor,
  };
}
