// Words what a drag did to the other rooms, so nothing changes beside the dragged room unannounced.

import { BUILDING } from "./areas";
import { areaOf, axisOf } from "./lattice";
import type { MovedSide, Outcome } from "./room-push";
import { type FloorElsewhere, type HassUnits, type NameOf, formatArea, formatLength, roomCalled } from "./units";

const listed = (names: readonly string[]): string => new Intl.ListFormat("en-GB").format(names);

export function dropMessage(
  { areaId, covered, split, lost, gained }: Outcome,
  name: NameOf,
  floorElsewhere?: FloorElsewhere,
): string | undefined {
  const named = new Set([BUILDING]);
  const sentence = (ids: Iterable<string>, words: (several: boolean) => string): string[] => {
    const fresh = [...ids].filter((id) => !named.has(id));
    if (!fresh.length) return [];
    for (const id of fresh) named.add(id);
    const here = fresh.filter((id) => !floorElsewhere?.(id));
    const elsewhere = fresh.filter((id) => floorElsewhere?.(id));
    const subject = listed([
      ...(here.length > 2 ? [`${here.length} rooms`] : here.map(name)),
      ...elsewhere.map((id) => roomCalled(id, name, floorElsewhere)),
    ]);
    return [`${subject} ${words(fresh.length > 1)}`];
  };
  const target = areaId === BUILDING ? "the outline" : name(areaId);
  const sentences = [
    ...sentence(covered, (several) => `${several ? "are" : "is"} back in the rooms to place`),
    ...sentence(split, (several) => `kept ${several ? "their" : "its"} largest piece`),
    ...sentence(lost.keys(), () => `made room for ${target}`),
    ...sentence(gained.keys(), () => "grew"),
  ];
  return (areaId === BUILDING ? sentences.join(". ") : sentences[0]) || undefined;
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
