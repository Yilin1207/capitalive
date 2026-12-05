import type { ACTIVE_RESEARCH_SYMBOLS } from "../active-research-markets";
import type { Timeframe } from "../candle-data";

export class DrawingInputError extends Error {}

export const ZONE_KINDS = ["SNR", "FVG", "RB", "custom"] as const;
export const POINT_KINDS = ["fractal_high", "fractal_low", "A", "B", "C", "note"] as const;
export const LEVEL_STYLES = ["solid", "dashed"] as const;

type DrawingScope = {
  id: string;
  symbol: typeof ACTIVE_RESEARCH_SYMBOLS[number];
  timeframe: Timeframe;
  layer: "claude";
};

type LabeledRange = { start_time: number; end_time?: number; label: string };

export type ChartDrawing = DrawingScope & (
  | ({ type: "level"; price: number; color?: string; style: typeof LEVEL_STYLES[number] } & LabeledRange)
  | ({ type: "zone"; top: number; bottom: number; kind: typeof ZONE_KINDS[number] } & LabeledRange)
  | ({ type: "dr"; high: number; low: number; eq: number } & LabeledRange)
  | { type: "point"; time: number; price: number; kind: typeof POINT_KINDS[number]; label: string }
  | { type: "trade_plan"; entry: number; stop: number; target: number; time: number; thesis: string; rr: number; direction: "long" | "short" }
);

export type DrawingType = ChartDrawing["type"];
