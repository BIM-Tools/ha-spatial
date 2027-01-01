// Checks the guide's one step for every state of a plan, with the steps a plan's data skips.
import { expect, test } from "vitest";
import { BUILDING } from "../src/areas";
import { type Plan, type PlanFloor, aboutRoomList, fitsAfter, nextStep } from "../src/onboarding";

const area = (area_id: string, shaped = false) => ({ area_id, name: area_id[0].toUpperCase() + area_id.slice(1), shaped });
const GROUND: PlanFloor = { floor: "ground", name: "Ground floor", areas: [area("kitchen", true), area("hall"), area("bath")] };
const LOFT: PlanFloor = { floor: "loft", name: "Loft", areas: [area("attic")] };
const NONE: PlanFloor = { floor: null, name: "No floor", areas: [] };
const shapedAll = (floor: PlanFloor): PlanFloor => ({ ...floor, areas: floor.areas.map((entry) => ({ ...entry, shaped: true })) });

const PLAN: Plan = {
  homeKnown: true,
  buildingAtHome: true,
  searched: false,
  picked: true,
  zoomedOut: false,
  aligned: true,
  outlineStored: true,
  outlineOffer: undefined,
  checkingLength: false,
  newRoom: false,
  lengthTip: false,
  outlineTypable: true,
  floors: [GROUND, LOFT, NONE],
  floor: "ground",
  aligning: false,
  selected: undefined,
  addBand: false,
  next: "hall",
  roomDrawn: true,
  ring: undefined,
};
const DONE = [shapedAll(GROUND), shapedAll(LOFT), NONE];
const USE_DIRECTION = [{ control: "use-map-direction", label: "Use map direction" }];

test.each<[string, Partial<Plan>, object]>([
  ["no home location: find it", { homeKnown: false, aligned: false, floor: "all" }, { kind: "find", floor: "ground" }],
  ["no building at the home: find it", { buildingAtHome: false, aligned: false }, { kind: "find", floor: "ground" }],
  [
    "a home on a building skips the search: pick the home",
    { aligned: false, picked: false },
    { kind: "pick", text: "Click your home", detail: "Point at a building to light it up, then click it.", buttons: [{ control: "no-building", label: "Not on the map" }], lit: undefined, floor: "ground" },
  ],
  ["a pick from too far out: zoom in", { aligned: false, picked: false, zoomedOut: true }, { kind: "pick", detail: "Zoom in to your house.", buttons: undefined }],
  ["a home not looked at yet skips the search", { buildingAtHome: undefined, aligned: false, picked: false }, { kind: "pick" }],
  ["a search used or closed skips it", { homeKnown: false, searched: true, aligned: false, picked: false }, { kind: "pick" }],
  ["on All the home is picked on the floor to open", { aligned: false, picked: false, floor: "all" }, { kind: "pick", floor: "ground", buttons: undefined }],
  [
    "Align switched on by hand with nothing picked: turn the map and use its direction",
    { aligned: false, picked: false, aligning: true },
    { kind: "align", text: "Turn the map until your street lies level", detail: "Drag with the right mouse button.", buttons: USE_DIRECTION, lit: "use-map-direction", floor: "ground" },
  ],
  ["two fingers turn the map", { aligned: false, picked: false, aligning: true, coarse: true }, { detail: "Twist with two fingers." }],
  ["an aligned site skips the search and the pick", { homeKnown: false, picked: false }, { kind: "room" }],
  [
    "the home picked: Align on, the wall to click, Pick another building",
    { aligned: false, aligning: true },
    { kind: "align", text: "Click the front wall of your home", buttons: [{ control: "pick-again", label: "Pick another building" }], lit: undefined, floor: "ground" },
  ],
  ["the home picked, Align off again: the pick step stays, nothing lit", { aligned: false, picked: true }, { kind: "pick", text: "Click your home", lit: undefined }],
  [
    "Change alignment offers the map direction too, not lit, even with a building picked",
    { picked: true, aligning: true },
    { kind: "align", text: "Click the front wall of your home", detail: "The view turns so that wall lies flat.", buttons: USE_DIRECTION, lit: undefined },
  ],
  [
    "a box waiting to become a room asks, ahead of the length tip",
    { newRoom: true, lengthTip: true, floors: DONE },
    {
      kind: "new-room",
      text: "Add a new room?",
      buttons: [
        { control: "discard", label: "Discard" },
        { control: "add-room", label: "Add room" },
      ],
      lit: "add-room",
    },
  ],
  ["All with work left opens the first floor with an area to draw", { floor: "all" }, { kind: "choose-floor", text: "Choose a floor to edit its rooms", floor: "ground" }],
  ["All on a done plan opens nothing", { floor: "all", floors: DONE }, { kind: "done", text: "Choose a floor to edit its rooms", floor: undefined }],
  ["All without areas opens No floor", { floor: "all", floors: [NONE], outlineStored: false }, { kind: "choose-floor", floor: null }],
  [
    "the map's outline question",
    { outlineStored: false, next: BUILDING, outlineOffer: "9.7 × 7.7 m" },
    {
      kind: "outline-question",
      text: "Use the map's outline?",
      detail: "9.7 × 7.7 m. Or click another building.",
      buttons: [
        { control: "draw-myself", label: "Draw it myself" },
        { control: "use-outline", label: "Use outline" },
      ],
      lit: "use-outline",
    },
  ],
  [
    "no map building: draw the outline",
    { outlineStored: false, next: BUILDING },
    { kind: "draw-outline", text: "Draw the outline of your home", detail: "Click each corner, or click a building on the map." },
  ],
  [
    "after Use outline: check one length",
    { checkingLength: true, selected: BUILDING },
    {
      kind: "check-length",
      text: "Check one length you know",
      detail: "For example the front of the house. Click a length to type the exact size.",
      buttons: [{ control: "looks-right", label: "Looks right" }],
      lit: "looks-right",
    },
  ],
  ["after Use outline of a shape with no wall to type: no tip", { checkingLength: true, outlineTypable: false, selected: BUILDING }, { kind: "check-length", detail: "For example the front of the house." }],
  ["the next room, by its place on the floor", {}, { kind: "room", text: "Next room: Hall", detail: "2 of 3 on the Ground floor" }],
  ["after the first room: a length takes a typed size", { lengthTip: true, selected: "kitchen" }, { kind: "room", text: "Type the exact width, then Tab for the depth", detail: undefined }],
  ["the same for a finger, on a done floor that keeps Next floor", { lengthTip: true, coarse: true, floors: [shapedAll(GROUND), LOFT, NONE], next: undefined, selected: "kitchen" }, { kind: "floor-done", text: "Tap a length to type the exact size", lit: "next-floor" }],
  ["a finger reads what to do", { coarse: true }, { kind: "room", text: "Hold and drag to draw Hall", detail: "2 of 3 on the Ground floor" }],
  ["No floor names no floor", { floor: null, floors: [GROUND, { ...NONE, areas: [area("garden")] }], next: "garden" }, { kind: "room", detail: "1 of 1" }],
  ["a room just drawn says how to turn its add band on", { selected: "kitchen" }, { kind: "room", text: "Next room: Hall", detail: "Click Kitchen to add to it" }],
  ["a clicked room says how to add to it", { selected: "kitchen", addBand: true }, { detail: "Start a drag just outside Kitchen to add to it" }],
  ["a clicked room on a touch screen", { selected: "kitchen", addBand: true, coarse: true }, { detail: "Hold just outside Kitchen to add to it" }],
  ["a tapped room on a touch screen", { selected: "kitchen", coarse: true }, { detail: "Tap Kitchen to add to it" }],
  [
    "a floor done keeps the add line of the selected room",
    { floors: [shapedAll(GROUND), LOFT, NONE], selected: "bath", addBand: true, next: undefined },
    { kind: "floor-done", text: "Ground floor done", detail: "Start a drag just outside Bath to add to it" },
  ],
  [
    "a floor done offers the next floor with an area to draw",
    { floors: [shapedAll(GROUND), LOFT, NONE], next: undefined },
    { kind: "floor-done", text: "Ground floor done", buttons: [{ control: "next-floor", label: "Next floor" }], lit: "next-floor", floor: "loft" },
  ],
  [
    "a floor done without an outline offers it ahead of Next floor, which stays lit",
    { floors: [shapedAll(GROUND), LOFT, NONE], next: undefined, outlineStored: false },
    {
      kind: "floor-done",
      text: "Ground floor done",
      detail: undefined,
      buttons: [
        { control: "draw-outline", label: "Draw outline" },
        { control: "next-floor", label: "Next floor" },
      ],
      lit: "next-floor",
    },
  ],
  ["with no next floor Draw outline is lit", { floors: DONE, next: undefined, outlineStored: false }, { kind: "floor-done", buttons: [{ control: "draw-outline", label: "Draw outline" }], lit: "draw-outline" }],
  ["Next floor goes round to the first", { floors: [GROUND, shapedAll(LOFT), NONE], floor: "loft", next: undefined }, { kind: "floor-done", floor: "ground" }],
  ["an empty floor says so", { floor: null, next: undefined }, { kind: "floor-done", text: "No areas on No floor", floor: "ground" }],
  ["every area drawn: the floor is done", { floors: DONE, next: undefined }, { kind: "done", text: "Ground floor done", detail: undefined }],
  ["a finished floor with no room drawn this visit says nothing", { floors: [shapedAll(GROUND), LOFT, NONE], next: undefined, roomDrawn: false }, { kind: "floor-done", text: undefined, detail: undefined, buttons: [], floor: "loft" }],
  ["then the add line stands alone", { floors: [shapedAll(GROUND), LOFT, NONE], next: undefined, roomDrawn: false, selected: "bath" }, { kind: "floor-done", text: "Click Bath to add to it", detail: undefined, buttons: [] }],
  ["without a stored outline the whole line stays", { floors: [shapedAll(GROUND), LOFT, NONE], next: undefined, roomDrawn: false, outlineStored: false }, { kind: "floor-done", text: "Ground floor done", buttons: [{ control: "draw-outline", label: "Draw outline" }, { control: "next-floor", label: "Next floor" }], lit: "next-floor" }],
  ["an empty floor keeps its line and button", { floor: null, next: undefined, roomDrawn: false }, { kind: "floor-done", text: "No areas on No floor", buttons: [{ control: "next-floor", label: "Next floor" }] }],
  ["a finished plan opened again says nothing", { floors: DONE, next: undefined, roomDrawn: false }, { kind: "done", text: undefined, detail: undefined }],
])("%s", (_name, change, expected) => {
  expect({ text: undefined, lit: undefined, floor: undefined, ...nextStep({ ...PLAN, ...change }) }).toMatchObject(expected);
});

test.each([
  [true, "Tap your home", "Tap its building on the map", "Tap the front wall of your home", "Or tap another building.", "Tap each corner, or tap a building on the map.", "Tap each corner.", "Tap the first corner to finish."],
  [false, "Click your home", "Point at a building to light it up, then click it.", "Click the front wall of your home", "Or click another building.", "Click each corner, or click a building on the map.", "Click each corner.", "Click the first corner to finish."],
])("with coarse %s the guide says tap or click", (coarse, pick, pickDetail, align, offerEnd, drawDetail, openDetail, closeDetail) => {
  expect(nextStep({ ...PLAN, aligned: false, coarse })).toMatchObject({ kind: "pick", text: pick, detail: pickDetail });
  expect(nextStep({ ...PLAN, aligned: false, aligning: true, coarse }).text).toBe(align);
  const offer = nextStep({ ...PLAN, outlineStored: false, next: BUILDING, outlineOffer: "9.8 × 7.6 m", coarse });
  expect(offer.detail).toBe(`9.8 × 7.6 m. ${offerEnd}`);
  expect(nextStep({ ...PLAN, outlineStored: false, next: BUILDING, coarse }).detail).toBe(drawDetail);
  expect(nextStep({ ...PLAN, outlineStored: false, next: BUILDING, coarse, ring: "open" }).detail).toBe(openDetail);
  expect(nextStep({ ...PLAN, outlineStored: false, next: BUILDING, coarse, ring: "closes" }).detail).toBe(closeDetail);
  expect(nextStep({ ...PLAN, outlineStored: false, next: BUILDING, outlineOffer: "9.80 x 7.60 m" }).detail).toBe("9.80 x 7.60 m. Or click another building.");
});

test.each([
  ["pick", "align", true],
  ["align", "room", true],
  ["outline-question", "check-length", true],
  ["check-length", "room", true],
  ["room", "floor-done", true],
  ["choose-floor", "room", true],
  ["floor-done", "room", false],
  ["align", "pick", false],
  [undefined, "room", false],
  ["room", "room", false],
] as const)("fitsAfter(%s, %s) is %s", (last, kind, fits) => {
  expect(fitsAfter(last, kind)).toBe(fits);
});

test.each([
  ["room", true],
  ["floor-done", true],
  ["done", true],
  ["new-room", true],
  ["pick", false],
  ["check-length", false],
  ["choose-floor", false],
] as const)("aboutRoomList(%s) is %s", (kind, about) => {
  expect(aboutRoomList(kind)).toBe(about);
});
