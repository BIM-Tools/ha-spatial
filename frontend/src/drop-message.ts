// Words what a drag did to the other rooms: chips in view while it runs, afterwards a toast for only what the floor in view cannot show.

import { BUILDING } from "./areas";
import { areaOf, axisOf } from "./lattice";
import type { MovedSide, Outcome } from "./room-push";
import { type FloorElsewhere, type HassUnits, type NameOf, formatArea, formatLength, roomCalled } from "./units";

const listed = (names: readonly string[]): string => new Intl.ListFormat("en-GB").format(names);

export function dropMessage({ covered, split, lost, gained }: Outcome, name: NameOf, floorElsewhere?: FloorElsewhere): string | undefined {
  const gone = covered.map((id) => roomCalled(id, name, floorElsewhere));
  const changed = [...new Set([...split, ...lost.keys(), ...gained.keys()])].filter(
    (id) => id !== BUILDING && !covered.includes(id) && floorElsewhere?.(id),
  );
  const floors = [...new Set(changed.map((id) => floorElsewhere!(id)))];
  const sentences = [
    gone.length && `${listed(gone)} ${gone.length > 1 ? "are" : "is"} back in the rooms to place`,
    changed.length && `${changed.length} ${changed.length > 1 ? "rooms" : "room"} changed on ${floors.length > 1 ? "other floors" : floors[0]}`,
  ];
  return sentences.filter(Boolean).join(". ") || undefined;
}

const gapWidthUnits = ({ side, to }: MovedSide): number => Math.abs(to - side.from[axisOf(side).across]);

export interface DragChip {
  areaId: string;
  kind: "lost" | "follow" | "alt" | "gap";
  text: string;
  gap?: MovedSide;
}

export function dragChips(
  { areaId, covered, split, lost, gained, gaps }: Outcome,
  name: NameOf,
  metresPerUnit: number,
  units: HassUnits,
): DragChip[] {
  const gaveWay = [...new Set([...covered, ...split, ...lost.keys()])];
  const chips = gaveWay.map((id): DragChip => {
    const chip = { areaId: id, kind: "lost" as const };
    if (covered.includes(id)) return { ...chip, text: `${name(id)} goes back to the rooms to place` };
    if (split.includes(id)) return { ...chip, text: `${name(id)} keeps its largest piece` };
    const squareMetres = areaOf(lost.get(id)!) * metresPerUnit ** 2;
    return { ...chip, text: `${name(id)} −${formatArea(squareMetres, units, 2)}` };
  });
  const followers = [...gained.keys()].filter((id) => !gaveWay.includes(id));
  if (followers.length) {
    chips.push({ areaId, kind: "follow", text: `${listed(followers.map(name))} ${followers.length > 1 ? "grow" : "grows"}` });
  }
  if (gaps.length) {
    chips.push({ areaId, kind: "alt", text: "Alt: leave a gap" });
    const sizes = new Map<string, MovedSide>();
    for (const gap of gaps) {
      const text = `Gap ${formatLength(gapWidthUnits(gap) * metresPerUnit, units)}`;
      if (!sizes.has(text)) sizes.set(text, gap);
    }
    for (const [text, gap] of sizes) chips.push({ areaId, kind: "gap", text, gap });
  }
  return chips;
}
