// Places the length chips and names around a shape on screen: outside its sides, apart from each other, kept on screen when drawn, and moved off a small shape.
// Custom: MapLibre does not move HTML chips apart; distances here are screen pixels.
// Limit: small and drawn shapes pick sides by screen direction, rough for a rotated or concave shape.

import type { Pixel, ScreenBox, ScreenSide, Size } from "./screen";

export interface LabelPlaces {
  sides: (Pixel | undefined)[];
  area: Pixel | undefined;
  name: Pixel | undefined;
  taken: ScreenBox[];
}

export interface LabelRequest {
  sides: readonly ScreenSide[];
  sideSizes: readonly Size[];
  box: Size;
  area: ScreenBox;
  controls?: readonly ScreenBox[];
  name?: Size;
  viewport?: Size;
  drawing?: boolean;
  open?: number;
}

const NAME_CHIP_INDEX = -1;
const CLEARANCE_PX = 8;
const CHIP_GAP_PX = 4;
const MIN_SIDE_PX = 48;
const SMALL_PX = 60;

export const isSmall = (box: Size) => Math.min(box.width, box.height) < SMALL_PX;

const MIN_AREA_LABEL_BOX: Size = { width: 96, height: 40 };

const overlaps = (a: ScreenBox, b: ScreenBox) =>
  Math.abs(a.centre.x - b.centre.x) < (a.size.width + b.size.width) / 2 && Math.abs(a.centre.y - b.centre.y) < (a.size.height + b.size.height) / 2;

const isOnScreen = ({ centre, size }: ScreenBox, view: Size | undefined) =>
  !view || (centre.x >= size.width / 2 && centre.x <= view.width - size.width / 2 && centre.y >= size.height / 2 && centre.y <= view.height - size.height / 2);

const clamp = (value: number, half: number, limit: number) => Math.max(CLEARANCE_PX + half, Math.min(limit - CLEARANCE_PX - half, value));

const furthest = (sides: readonly ScreenSide[], horizontal: boolean, towards: (side: ScreenSide) => number) => {
  const candidates = sides.map((side, index) => ({ side, index })).filter(({ side }) => (Math.abs(side.edge.x) >= Math.abs(side.edge.y)) === horizontal);
  return candidates.length ? candidates.reduce((best, next) => (towards(next.side) > towards(best.side) ? next : best)).index : undefined;
};

const isClockwiseOnScreen = (sides: readonly ScreenSide[]) => {
  const corners = sides.map(({ midpoint, edge }) => ({ x: midpoint.x - edge.x / 2, y: midpoint.y - edge.y / 2 }));
  const twiceSignedArea = corners.reduce((sum, { x, y }, index) => {
    const next = corners[(index + 1) % corners.length];
    return sum + x * next.y - next.x * y;
  }, 0);
  return twiceSignedArea > 0;
};

type Put = (index: number, offset: Pixel, size: Size) => void;

function drawingChips(sides: readonly ScreenSide[], sideSizes: readonly Size[], areaCentre: Pixel, viewport: Size | undefined) {
  const centre = viewport && { x: viewport.width / 2, y: viewport.height / 2 };
  return [true, false].flatMap((horizontal) => {
    const forward = furthest(sides, horizontal, ({ midpoint }) => (horizontal ? midpoint.y : midpoint.x));
    const backward = furthest(sides, horizontal, ({ midpoint }) => (horizontal ? -midpoint.y : -midpoint.x));
    if (forward === undefined || backward === undefined) return [];
    const facing = centre && (horizontal ? areaCentre.y > centre.y : areaCentre.x > centre.x) ? backward : forward;
    const size = sideSizes[facing];
    const sign = facing === forward ? 1 : -1;
    const offset = horizontal ? { x: 0, y: sign * (CLEARANCE_PX + size.height / 2) } : { x: sign * (CLEARANCE_PX + size.width / 2), y: 0 };
    const { midpoint } = sides[facing];
    const target = viewport
      ? { x: clamp(midpoint.x + offset.x, size.width / 2, viewport.width), y: clamp(midpoint.y + offset.y, size.height / 2, viewport.height) }
      : { x: midpoint.x + offset.x, y: midpoint.y + offset.y };
    return [{ index: facing, offset: { x: target.x - midpoint.x, y: target.y - midpoint.y }, size }];
  });
}

function placeSmallShapeChips(sides: readonly ScreenSide[], sideSizes: readonly Size[], putOrFlip: (index: number, other: number, offset: Pixel, size: Size) => void) {
  const bottom = furthest(sides, true, ({ midpoint }) => midpoint.y);
  const top = furthest(sides, true, ({ midpoint }) => -midpoint.y);
  const right = furthest(sides, false, ({ midpoint }) => midpoint.x);
  const left = furthest(sides, false, ({ midpoint }) => -midpoint.x);
  if (bottom !== undefined && top !== undefined) putOrFlip(bottom, top, { x: 0, y: CLEARANCE_PX + sideSizes[bottom].height / 2 }, sideSizes[bottom]);
  if (right !== undefined && left !== undefined) putOrFlip(right, left, { x: CLEARANCE_PX + sideSizes[right].width / 2, y: 0 }, sideSizes[right]);
}

function placeOutsideChips(sides: readonly ScreenSide[], sideSizes: readonly Size[], controls: readonly ScreenBox[], placed: readonly ScreenBox[], put: Put, open?: number) {
  const outward = isClockwiseOnScreen(sides) ? 1 : -1;
  sides.forEach(({ midpoint, edge }, index) => {
    const length = Math.hypot(edge.x, edge.y);
    if (length < MIN_SIDE_PX) return;
    const normal = { x: (outward * edge.y) / length, y: (-outward * edge.x) / length };
    const size = sideSizes[index];
    const distance = CLEARANCE_PX + (Math.abs(normal.x) * size.width + Math.abs(normal.y) * size.height) / 2;
    const offset = { x: normal.x * distance, y: normal.y * distance };
    const box = { centre: { x: midpoint.x + offset.x, y: midpoint.y + offset.y }, size };
    if (![...(index === open ? [] : controls), ...placed].some((other) => overlaps(box, other))) put(index, offset, size);
  });
}

export function placeLabels({ sides, sideSizes, box, area, controls = [], name, viewport, drawing = false, open }: LabelRequest): LabelPlaces {
  const offsets: (Pixel | undefined)[] = sides.map(() => undefined);
  const placed: ScreenBox[] = [];
  let nameOffset: Pixel | undefined;
  const small = sides.length > 0 && isSmall(box);
  const boxAt = (anchor: Pixel, offset: Pixel, size: Size): ScreenBox => ({ centre: { x: anchor.x + offset.x, y: anchor.y + offset.y }, size });
  const put = (index: number, offset: Pixel, size: Size) => {
    placed.push(boxAt(index === NAME_CHIP_INDEX ? area.centre : sides[index].midpoint, offset, size));
    if (index === NAME_CHIP_INDEX) nameOffset = offset;
    else offsets[index] = offset;
  };
  const isFree = (index: number, offset: Pixel, size: Size) => {
    const label = boxAt(index === NAME_CHIP_INDEX ? area.centre : sides[index].midpoint, offset, size);
    return isOnScreen(label, viewport) && ![...controls, ...placed].some((other) => overlaps(label, other));
  };
  const putOrFlip = (index: number, other: number, offset: Pixel, size: Size) => {
    const opposite = { x: -offset.x, y: -offset.y };
    if (isFree(index, offset, size) || !isFree(other, opposite, size)) put(index, offset, size);
    else put(other, opposite, size);
  };
  if (name && !drawing && sides.length) putOrFlip(NAME_CHIP_INDEX, NAME_CHIP_INDEX, { x: 0, y: -(box.height / 2 + CLEARANCE_PX + name.height / 2) }, name);
  if (drawing && sides.length) {
    for (const { index, offset, size } of drawingChips(sides, sideSizes, area.centre, viewport)) put(index, offset, size);
  } else if (small) {
    placeSmallShapeChips(sides, sideSizes, putOrFlip);
  } else {
    placeOutsideChips(sides, sideSizes, controls, placed, put, open);
  }
  const roomForArea = box.width >= MIN_AREA_LABEL_BOX.width && box.height >= MIN_AREA_LABEL_BOX.height && ![...placed, ...controls].some((other) => overlaps(area, other));
  if (roomForArea) placed.push(area);
  return { sides: offsets, area: roomForArea ? { x: 0, y: 0 } : undefined, name: nameOffset, taken: placed };
}

const CHIP_STEPS = [0, ...Array.from({ length: 12 }, (_, index) => [index + 1, -index - 1]).flat()];

export function placeChips(chips: readonly ScreenBox[], taken: readonly ScreenBox[], viewport?: Size): Pixel[] {
  const placed = [...taken];
  return chips.map(({ centre, size }) => {
    const spot = (step: number): ScreenBox => {
      const at = { x: centre.x, y: centre.y + step * (size.height + CHIP_GAP_PX) };
      return { size, centre: viewport ? { x: clamp(at.x, size.width / 2, viewport.width), y: clamp(at.y, size.height / 2, viewport.height) } : at };
    };
    const chip = CHIP_STEPS.map(spot).find((candidate) => !placed.some((other) => overlaps(candidate, other))) ?? spot(0);
    placed.push(chip);
    return { x: chip.centre.x - centre.x, y: chip.centre.y - centre.y };
  });
}
