// Derives the one instruction the floor plan shows from the plan itself, so a first visit is led step by step and a later one
// resumes where the plan stands, with nothing stored about the steps. Custom: the guide's own rules.

import { BUILDING } from "./areas";
import type { Floor } from "./floor-selector";

export interface PlanArea {
  area_id: string;
  name: string;
  shaped: boolean;
}

export interface PlanFloor {
  floor: string | null;
  name: string;
  areas: PlanArea[];
}

export interface Plan {
  homeKnown: boolean;
  buildingAtHome: boolean | undefined;
  searched: boolean;
  picked: boolean;
  zoomedOut: boolean;
  aligned: boolean;
  outlineStored: boolean;
  outlineOffer: string | undefined;
  checkingLength: boolean;
  newRoom: boolean;
  lengthTip: boolean;
  outlineTypable: boolean;
  ring: "open" | "closes" | undefined;
  floors: PlanFloor[];
  floor: Floor;
  aligning: boolean;
  selected: string | undefined;
  addBand: boolean;
  next: string | undefined;
  roomDrawn: boolean;
  coarse?: boolean;
}

export type Control = "no-building" | "use-map-direction" | "pick-again" | "draw-myself" | "use-outline" | "looks-right" | "discard" | "add-room" | "draw-outline" | "next-floor";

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
    | "new-room"
    | "check-length"
    | "draw-outline"
    | "room"
    | "floor-done"
    | "done";
  text?: string;
  detail?: string;
  buttons?: GuideButton[];
  lit?: Control;
  floor?: Floor;
}

export const fitsAfter = (last: Step["kind"] | undefined, kind: Step["kind"]) => {
  if (last === "choose-floor") return true;
  if (last === "pick") return kind === "align";
  if (last === "align") return ["outline-question", "check-length", "draw-outline", "room"].includes(kind);
  if (last === "outline-question" || last === "check-length") return ["check-length", "room", "draw-outline", "floor-done"].includes(kind);
  return last === "room" && kind === "floor-done";
};

export const aboutRoomList = (kind: Step["kind"]) => ["room", "floor-done", "done", "new-room"].includes(kind);

const CHOOSE_FLOOR = "Choose a floor to edit its rooms";
const ZOOM_IN = "Zoom in to your house.";

const unshaped = (floor: PlanFloor) => floor.areas.some((area) => !area.shaped);

const workFloor = (floors: PlanFloor[]): string | null =>
  (floors.find(unshaped) ?? floors.find((floor) => floor.areas.length) ?? floors[0])?.floor ?? null;

const nextFloor = (floors: PlanFloor[], current: Floor): PlanFloor | undefined => {
  const at = floors.findIndex((floor) => floor.floor === current);
  return [...floors.slice(at + 1), ...floors.slice(0, Math.max(at, 0))].find(unshaped);
};

const addLine = (plan: Plan, floor: PlanFloor): string | undefined => {
  const room = floor.areas.find((area) => area.area_id === plan.selected && area.shaped);
  if (!room) return undefined;
  if (!plan.addBand) return `${plan.coarse ? "Tap" : "Click"} ${room.name} to add to it`;
  return `${plan.coarse ? "Hold" : "Start a drag"} just outside ${room.name} to add to it`;
};

function alignStep(plan: Plan, floor: string | null, tap: string): Step {
  const useMapDirection: GuideButton = { control: "use-map-direction", label: "Use map direction" };
  if (!plan.picked && !plan.aligned) {
    return {
      kind: "align",
      text: "Turn the map until your street lies level",
      detail: plan.coarse ? "Twist with two fingers." : "Drag with the right mouse button.",
      buttons: [useMapDirection],
      lit: "use-map-direction",
      floor,
    };
  }
  return {
    kind: "align",
    text: `${tap} the front wall of your home`,
    detail: "The view turns so that wall lies flat.",
    buttons: plan.aligned ? [useMapDirection] : [{ control: "pick-again", label: "Pick another building" }],
    floor,
  };
}

function checkLengthStep(plan: Plan, floor: string | null, typeTip: string): Step {
  return {
    kind: "check-length",
    text: "Check one length you know",
    detail: plan.outlineTypable ? `For example the front of the house. ${typeTip}.` : "For example the front of the house.",
    buttons: [{ control: "looks-right", label: "Looks right" }],
    lit: "looks-right",
    floor,
  };
}

function outlineStep(plan: Plan, floor: string | null, tap: string): Step {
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
  const building = plan.ring ? "" : `, or ${tap.toLowerCase()} a building on the map`;
  return { kind: "draw-outline", text: "Draw the outline of your home", detail: plan.ring === "closes" ? `${tap} the first corner to finish.` : `${tap} each corner${building}.`, floor };
}

export function nextStep(plan: Plan): Step {
  const floor = plan.floor === "all" ? workFloor(plan.floors) : plan.floor;
  if (plan.newRoom) {
    return {
      kind: "new-room",
      text: "Add a new room?",
      buttons: [
        { control: "discard", label: "Discard" },
        { control: "add-room", label: "Add room" },
      ],
      lit: "add-room",
      floor,
    };
  }
  if (!plan.aligned && !plan.searched && (!plan.homeKnown || plan.buildingAtHome === false)) return { kind: "find", floor };
  const tap = plan.coarse ? "Tap" : "Click";
  const typeTip = `${tap} a length to type the exact size`;
  if (!plan.aligned && !plan.aligning) {
    const detail = plan.zoomedOut ? ZOOM_IN : plan.coarse ? "Tap its building on the map" : "Point at a building to light it up, then click it.";
    const buttons = plan.floor === "all" || plan.zoomedOut ? undefined : [{ control: "no-building" as const, label: "Not on the map" }];
    return { kind: "pick", text: `${tap} your home`, detail, buttons, floor };
  }
  const done = plan.aligned && plan.outlineStored && !plan.floors.some(unshaped);
  if (plan.floor === "all") return done ? { kind: "done", text: CHOOSE_FLOOR } : { kind: "choose-floor", text: CHOOSE_FLOOR, floor };
  if (plan.aligning) return alignStep(plan, floor, tap);
  if (plan.checkingLength) return checkLengthStep(plan, floor, typeTip);
  if ((plan.selected ?? plan.next) === BUILDING && !plan.outlineStored) return outlineStep(plan, floor, tap);
  const step = roomStep(plan, floor, done);
  return plan.lengthTip ? { ...step, text: plan.coarse ? typeTip : "Type the exact width, then Tab for the depth", detail: undefined } : step;
}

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
  const doneText = here.areas.length && (plan.roomDrawn || !plan.outlineStored) ? `${here.name} done` : undefined;
  const doneLine = { text: doneText ?? add, detail: doneText && add };
  if (done) return here.areas.length ? { kind: "done", ...doneLine } : { kind: "done" };
  const next = nextFloor(plan.floors, floor);
  const buttons: GuideButton[] = [];
  if (!plan.outlineStored) buttons.push({ control: "draw-outline", label: "Draw outline" });
  if (next && (doneText || !here.areas.length)) buttons.push({ control: "next-floor", label: "Next floor" });
  return {
    kind: "floor-done",
    ...(here.areas.length ? doneLine : { text: `No areas on ${here.name}`, detail: add }),
    buttons,
    lit: buttons.at(-1)?.control,
    floor: next?.floor ?? floor,
  };
}
