// Says at the pointer what a press there would do, beside a mouse and over a finger, so a drag is known before it starts.

import type { Pixel } from "./screen";
import { planPill, planTooltip } from "./styles";

// From the pointer to the hint's near corner, clear of the cursor.
const BESIDE = { x: 14, y: 20 };
const EDGE_PX = 4;
// From a finger to the middle of its label, clear of the fingertip.
const ABOVE_PX = 48;
// The ring around a finger that holds: wider than the fingertip.
const RING = { radius: 30, width: 4 };
const RING_HALF = RING.radius + RING.width / 2;
// From the top, clockwise; `pathLength` makes the whole circle 1, so the fill is a dash of it.
const circle = `<circle cx="${RING_HALF}" cy="${RING_HALF}" r="${RING.radius}" fill="none" stroke-width="${RING.width}"`;
const RING_SVG = `<svg width="${2 * RING_HALF}" height="${2 * RING_HALF}" style="display: block; transform: rotate(-90deg)">
  ${circle} style="stroke: var(--divider-color)"/>
  ${circle} style="stroke: var(--primary-color)" pathLength="1" stroke-dasharray="1"/>
</svg>`;

// Follows the pointer, so it is not read out.
const floating = (mark: string, style: string) => {
  const element = document.createElement("div");
  element.style.cssText = `${style}; position: absolute; z-index: 1; pointer-events: none`;
  element.setAttribute(mark, "");
  element.setAttribute("aria-hidden", "true");
  return element;
};

export class PointerHint {
  private readonly _element = floating("data-pointer-hint", `${planPill}; ${planTooltip}`);
  private readonly _label = floating("data-hold-label", `${planPill}; ${planTooltip}; height: 30px; font-size: 13px`);
  private readonly _ring = floating("data-hold-ring", `width: ${2 * RING_HALF}px; height: ${2 * RING_HALF}px`);

  constructor(private readonly _container: HTMLElement) {
    this._ring.innerHTML = RING_SVG;
  }

  /** Below and right of the pointer, or above or left of it where the map ends. */
  show(text: string, { x, y }: Pixel) {
    const [element, container] = [this._element, this._container];
    element.textContent = text;
    container.append(element);
    const place = (at: number, beside: number, size: number, limit: number) =>
      Math.max(EDGE_PX, limit && at + beside + size > limit - EDGE_PX ? at - beside - size : at + beside);
    element.style.left = `${place(x, BESIDE.x, element.offsetWidth, container.clientWidth)}px`;
    element.style.top = `${place(y, BESIDE.y, element.offsetHeight, container.clientHeight)}px`;
  }

  /** Over a finger, inside the map: below it where there is no room above. */
  above(text: string, { x, y }: Pixel) {
    const [element, container] = [this._label, this._container];
    element.textContent = text;
    container.append(element);
    const { offsetWidth: width, offsetHeight: height } = element;
    const left = Math.max(EDGE_PX, Math.min(x - width / 2, (container.clientWidth || Infinity) - width - EDGE_PX));
    const top = y - ABOVE_PX - height / 2;
    element.style.left = `${left}px`;
    element.style.top = `${top < EDGE_PX ? y + ABOVE_PX - height / 2 : top}px`;
  }

  /** The ring around a finger: it fills over `fillMs`, and stands full without it or with reduced motion. */
  ring({ x, y }: Pixel, fillMs?: number) {
    const filled = this._ring.querySelector("circle:last-of-type")!;
    Object.assign(this._ring.style, { left: `${x - RING_HALF}px`, top: `${y - RING_HALF}px` });
    this._container.append(this._ring);
    if (fillMs && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      filled.animate?.([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: fillMs });
    }
  }

  hide() {
    for (const element of [this._element, this._label, this._ring]) element.remove();
  }
}
