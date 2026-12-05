import { HISTORY, type Timeframe } from "../candle-data";
import type { getElements } from "./market";

export const CHART_LAYERS = ["claude", "engine", "all"] as const;
export type ChartLayers = (typeof CHART_LAYERS)[number];
export type ChartElement = Awaited<ReturnType<typeof getElements>>["elements"][number];

export function engineElementVisible(element: ChartElement, showInactive = false) {
  if (showInactive) return true;
  if (element.status !== "active" && element.status !== "tested") return false;
  if (element.swept_at != null) return false;
  return element.type !== "FVG" || (element.fill_status !== "FILLED" && element.remaining_bounds != null);
}

/** UTC bar intervals are half-open. Gaps in the recorded feed do not extend a bar. */
export function containingBarIndex(opens: readonly number[], timestamp: number, timeframe: Timeframe) {
  let left = 0,
    right = opens.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (opens[middle] <= timestamp) left = middle + 1;
    else right = middle;
  }
  if (left === 0) return -1;
  const open = opens[left - 1];
  const month = new Date(open * 1000);
  const end =
    timeframe === "MN1"
      ? Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1) / 1000
      : open + HISTORY[timeframe].seconds;
  return timestamp < end ? left - 1 : -1;
}
