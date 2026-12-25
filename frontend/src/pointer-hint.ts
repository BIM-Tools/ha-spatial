// Says beside the pointer what a press there would do, so a drag is known before it starts.

import type { Pixel } from "./screen";
import { planPill, planTooltip } from "./styles";

// From the pointer to the hint's near corner, clear of the cursor.
const BESIDE = { x: 14, y: 20 };
const EDGE_PX = 4;
export class PointerHint {
  private readonly _element = document.createElement("div");

  constructor(private readonly _container: HTMLElement) {
    this._element.style.cssText = `${planPill}; ${planTooltip}; position: absolute; z-index: 1; pointer-events: none`;
    this._element.dataset.pointerHint = "";
    // Follows every move, so it is not read out.
    this._element.setAttribute("aria-hidden", "true");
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

  hide() {
    this._element.remove();
  }
}
