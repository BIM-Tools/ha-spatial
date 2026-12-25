// The length of a side as a field: a button that opens it, and the open field with why its text was not applied.

import { mdiAlertCircleOutline, mdiPencil } from "@mdi/js";
import type { TypedSide } from "./drag-gesture";
import { axisOf, type Side } from "./lattice";
import { coarsePointer } from "./screen";
import { planPill } from "./styles";
import { type HassUnits, typedLength } from "./units";

/** The side whose length field is open; after a refusal or a failed save also what was typed, and why. */
export interface Editing {
  side: Side;
  text?: string;
  error?: string;
  then?: Side; // whose field opens once the typed length is saved
  moved?: boolean; // by that save, so the field stands on the nearest side
  closed?: boolean; // the button of the side takes the focus back
  selection?: [number, number]; // in the field, for a rebuild
}

/** What the side controls ask of the editor. */
export interface SideActions {
  // Opens the field of `side`; with none it closes the open one.
  edit(side?: Side): void;
  // Enter or Tab on a new text; after Tab `then` is the side whose field opens next.
  type(typed: TypedSide, text: string, then?: Side): void;
}

// A field as a button: outlined, with a pencil, 44 px tall for a finger.
const fieldStyle = (coarse: boolean) =>
  `${planPill}; gap: 4px; border-radius: 6px; border-color: var(--secondary-text-color); cursor: pointer; ${
    coarse ? "height: 44px; min-width: 44px; padding: 0 10px; font-size: 13px; --mdc-icon-size: 15px" : "--mdc-icon-size: 12px"
  }`;
const icon = (path: string) => Object.assign(document.createElement("ha-svg-icon"), { path });

// The number, and a metric unit beside it in the secondary colour; feet and inches carry their own marks.
const lengthParts = (text: string): [string, ...(string | Node)[]] => {
  if (!text.endsWith(" m")) return [text];
  const unit = Object.assign(document.createElement("span"), { textContent: "m" });
  unit.style.color = "var(--secondary-text-color)";
  return [text.slice(0, -2), " ", unit];
};

const lengthName = (side: Side, room: string) => `${axisOf(side).along === 0 ? "Width" : "Depth"} of ${room}`;

/** Fills a button with its length. */
export function showLength(button: HTMLButtonElement, side: Side, room: string, text: string) {
  const pencil = icon(mdiPencil);
  pencil.style.color = "var(--primary-color)";
  button.replaceChildren(...lengthParts(text), pencil);
  // A touch stays with what it began on, so it must not begin on what the next redraw replaces.
  for (const child of button.children) (child as HTMLElement).style.pointerEvents = "none";
  button.setAttribute("aria-label", `${lengthName(side, room)}, ${text}. Edit`);
}

export function lengthButton(open: () => void) {
  const button = Object.assign(document.createElement("button"), { type: "button", className: "side-field" });
  button.style.cssText = fieldStyle(coarsePointer());
  button.addEventListener("click", open);
  return button;
}

// The open field: the number selected, its unit, and under them why it was not applied. `next` is the
// side Tab goes to, undefined when there is no other.
export function lengthField(name: string, units: HassUnits, editing: Editing, typed: TypedSide, metres: number, actions: SideActions, next: (back: boolean) => Side | undefined) {
  const coarse = coarsePointer();
  const [number, ...unit] = lengthParts(typedLength(metres, units));
  const element = document.createElement("div");
  element.style.cssText = "position: relative; display: inline-flex";
  const box = document.createElement("span");
  box.style.cssText = `${planPill}; gap: 4px; border: 2px solid var(--primary-color); border-radius: 6px; box-shadow: var(--ha-box-shadow-s, 0 1px 3px rgba(0, 0, 0, 0.18)); height: ${coarse ? 44 : 24}px`;
  const input = Object.assign(document.createElement("input"), { type: "text", value: editing.text ?? number, enterKeyHint: "done" });
  input.setAttribute("aria-label", lengthName(typed.side, name));
  // 16 px on a touch screen, under which iOS zooms in on a focused field.
  input.style.cssText = `width: ${Math.max(input.value.length, 3)}ch; border: none; outline: none; padding: 0; background: transparent; color: inherit; font: inherit; font-size: ${coarse ? 16 : 12}px`;
  box.append(input, ...unit.slice(1));
  element.append(box);
  let error: HTMLElement | undefined;
  if (editing.error) {
    error = document.createElement("span");
    error.setAttribute("role", "alert");
    error.id = "side-error";
    input.setAttribute("aria-describedby", error.id);
    error.style.cssText =
      "position: absolute; top: 100%; left: 50%; margin-top: 4px; transform: translateX(-50%); display: flex; align-items: center; gap: 4px; width: max-content; max-width: 240px; padding: 2px 6px; border-radius: 6px; background: var(--card-background-color); color: var(--error-color); font: 400 12px/16px var(--ha-font-family-body, Roboto, sans-serif); --mdc-icon-size: 13px";
    error.append(icon(mdiAlertCircleOutline), editing.error);
    input.setAttribute("aria-invalid", "true");
    element.append(error);
  }
  input.addEventListener("input", () => {
    // Kept for a rebuild, as a refresh makes while the field is open.
    editing.text = input.value;
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") return actions.edit();
    if (event.key !== "Enter" && event.key !== "Tab") return;
    event.preventDefault();
    const then = event.key === "Tab" ? next(event.shiftKey) : undefined;
    // An unchanged field writes nothing: saving its rounded length would shift the wall and add an undo step.
    if (input.value !== number) actions.type(typed, input.value, then);
    else actions.edit(then);
  });
  return { element, input, error };
}
