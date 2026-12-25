// Words what a drag did to the other rooms, so nothing changes beside the dragged room unannounced.

import { areaOf, axisOf } from "./lattice";
import type { MovedSide, Outcome } from "./room-push";
import { type HassUnits, formatArea, formatLength } from "./units";

type NameOf = (areaId: string) => string;

const listed = (names: readonly string[]): string => new Intl.ListFormat("en-GB").format(names);

/** The toast for a drop: only the most important change to the other rooms. */
export function dropMessage({ areaId, covered, split, lost, gained }: Outcome, name: NameOf): string | undefined {
  const subject = (ids: readonly string[]) => (ids.length > 2 ? `${ids.length} rooms` : listed(ids.map(name)));
  if (covered.length) return `${subject(covered)} ${covered.length > 1 ? "are" : "is"} back in the rooms to place`;
  if (split.length) return `${subject(split)} kept ${split.length > 1 ? "their" : "its"} largest piece`;
  if (lost.size) return `${subject([...lost.keys()])} made room for ${name(areaId)}`;
  if (gained.size) return `${subject([...gained.keys()])} grew with ${name(areaId)}`;
  return undefined;
}

// A gap runs from a side along a site axis to the coordinate the side went to.
const gapUnits = ({ side, to }: MovedSide): number => Math.abs(to - side.from[axisOf(side).across]);

/** A chip during a drag: the room it belongs on and what it tells: floor given up, followed, or a gap left. */
export interface DragChip {
  areaId: string;
  kind: "lost" | "follow" | "alt" | "gap";
  text: string;
  gap?: MovedSide; // of a "gap" chip: where it is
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
    chips.push({ areaId, kind: "follow", text: `${listed(followers.map(name))} ${followers.length > 1 ? "follow" : "follows"}` });
  }
  if (gaps.length) {
    chips.push({ areaId, kind: "alt", text: "Alt: leave a gap" });
    // Each size once, at the first gap of that size.
    const sizes = new Map<string, MovedSide>();
    for (const gap of gaps) {
      const text = `Gap ${formatLength(gapUnits(gap) * metresPerUnit, units)}`;
      if (!sizes.has(text)) sizes.set(text, gap);
    }
    for (const [text, gap] of sizes) chips.push({ areaId, kind: "gap", text, gap });
  }
  return chips;
}
