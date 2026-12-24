// Words what a drag did to the other rooms, so nothing changes beside the dragged room unannounced.

import { type Rings, doubleArea } from "./lattice";
import type { Outcome, Side } from "./room-push";
import { type HassUnits, formatArea, formatLength } from "./units";

type NameOf = (areaId: string) => string;

const listed = (names: readonly string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];

/** The toast for a drop: only the most important change to the other rooms. */
export function dropMessage({ covered, split, lost, gained }: Outcome, areaId: string, name: NameOf): string | undefined {
  const subject = (ids: readonly string[]) => (ids.length > 2 ? `${ids.length} rooms` : listed(ids.map(name)));
  if (covered.length) return `${subject(covered)} ${covered.length > 1 ? "are" : "is"} back in the rooms to place`;
  if (split.length) return `${subject(split)} kept ${split.length > 1 ? "their" : "its"} largest piece`;
  if (lost.size) return `${subject([...lost.keys()])} made room for ${name(areaId)}`;
  if (gained.size) return `${subject([...gained.keys()])} grew with ${name(areaId)}`;
  return undefined;
}

const squareUnitsOf = (parts: readonly Rings[]): number =>
  parts.reduce((total, [outer, ...holes]) => {
    const inHoles = holes.reduce((sum, hole) => sum + Math.abs(doubleArea(hole)), 0);
    return total + (Math.abs(doubleArea(outer)) - inHoles) / 2;
  }, 0);

// A gap runs from a side along a site axis to the coordinate the side went to.
const gapUnits = ({ side, to }: { side: Side; to: number }): number =>
  Math.abs(to - side.from[side.from[0] === side.to[0] ? 0 : 1]);

/** The chips during a drag, each with the room it belongs on. */
export function dragChips(
  { covered, split, lost, gained, gaps }: Outcome,
  areaId: string,
  name: NameOf,
  metresPerUnit: number,
  units: HassUnits,
): { areaId: string; text: string }[] {
  const gaveWay = [...new Set([...covered, ...split, ...lost.keys()])];
  const chips = gaveWay.map((id) => {
    if (covered.includes(id)) return { areaId: id, text: `${name(id)} goes back to the rooms to place` };
    if (split.includes(id)) return { areaId: id, text: `${name(id)} keeps its largest piece` };
    const squareMetres = squareUnitsOf(lost.get(id)!) * metresPerUnit ** 2;
    return { areaId: id, text: `${name(id)} −${formatArea(squareMetres, units, 2)}` };
  });
  const followers = [...gained.keys()].filter((id) => !gaveWay.includes(id));
  if (followers.length) {
    chips.push({ areaId, text: `${listed(followers.map(name))} ${followers.length > 1 ? "follow" : "follows"}` });
  }
  if (gaps.length) {
    const sizes = new Set(gaps.map((gap) => `Gap ${formatLength(gapUnits(gap) * metresPerUnit, units)}`));
    for (const text of ["Alt: leave a gap", ...sizes]) chips.push({ areaId, text });
  }
  return chips;
}
