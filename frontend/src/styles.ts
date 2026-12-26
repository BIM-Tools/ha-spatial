// One look for every control on the map, from Home Assistant's theme tokens, so custom and dark themes follow.

import { css } from "lit";

export const selectedFill = css`color-mix(in srgb, var(--primary-color) 14%, transparent)`;

export const litControl = css`
  background: ${selectedFill};
  box-shadow: 0 0 0 1.5px var(--primary-color);
  color: var(--primary-text-color);
`;

export const shapeFill = css`color-mix(in srgb, var(--primary-color) 28%, transparent)`;

export const floatingSurface = css`
  background: var(--card-background-color);
  border: 1px solid var(--divider-color);
  box-shadow: var(--ha-box-shadow-s, 0 1px 2px 0 rgba(0, 0, 0, 0.08), 0 1px 3px 0 rgba(0, 0, 0, 0.12));
`;

export const phoneBar = css`
  flex: none;
  border: none;
  border-radius: 0;
  box-shadow: none;
  background: var(--card-background-color);
`;

export const planPill =
  "display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; height: 22px; margin: 0; padding: 0 8px; border: 1px solid var(--divider-color); border-radius: 11px; background: var(--card-background-color); color: var(--primary-text-color); font: 500 12px var(--ha-font-family-body, Roboto, sans-serif); line-height: 20px; white-space: nowrap";

export const planTooltip = "border: none; border-radius: 4px; background: var(--primary-text-color); color: var(--card-background-color); font-weight: 400";

export const planPillHeld = { borderColor: "var(--primary-color)", boxShadow: "0 0 0 1px var(--primary-color)" };

export const pillButtons = css`
  :host {
    ${floatingSurface}
    display: flex;
    gap: 2px;
    padding: var(--ha-space-1);
    border-radius: var(--ha-border-radius-3xl);
  }
  button {
    display: flex;
    flex: none;
    align-items: center;
    gap: 6px;
    height: 36px;
    padding: 0 14px;
    border: none;
    border-radius: 18px;
    background: none;
    color: var(--secondary-text-color);
    font: inherit;
    font-size: var(--ha-font-size-m);
    cursor: pointer;
  }
  button[aria-pressed="true"] {
    background: ${selectedFill};
    color: var(--primary-text-color);
  }
  @media (pointer: coarse) {
    :host(:not([chips]):not([bar])) {
      border-radius: 26px;
    }
    :host(:not([chips]):not([bar])) button {
      height: 44px;
      border-radius: 22px;
    }
    :host(:not([chips]):not([bar])) button.icon {
      width: 44px;
    }
  }
`;
