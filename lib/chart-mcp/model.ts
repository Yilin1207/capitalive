import type { ACTIVE_RESEARCH_SYMBOLS } from "../active-research-markets";
import type { Timeframe } from "../candle-data";

export class DrawingInputError extends Error {}

export const ZONE_KINDS = ["SNR", "FVG", "RB", "custom"] as const;
export const POINT_KINDS = ["fractal_high", "fractal_low", "A", "B", "C", "note"] as const;
export const LEVEL_STYLES = ["solid", "dashed"] as const;
export const LEVEL_ROLES = ["A", "B", "C"] as const;
export const TRADE_DIRECTIONS = ["long", "short"] as const;
export const TRADE_PARTS = ["entry", "target", "stop"] as const;
export type LevelRole = typeof LEVEL_ROLES[number];
export type TradeDirection = typeof TRADE_DIRECTIONS[number];
export type TradePart = typeof TRADE_PARTS[number];

type DrawingScope = {
  id: string;
  symbol: typeof ACTIVE_RESEARCH_SYMBOLS[number];
  /** Legacy alias for the timeframe on which the drawing was created. */
  timeframe: Timeframe;
  anchor_timeframe?: Timeframe;
  /** Original UTC instants for projection onto a different candle grid. */
  anchor_time?: number;
  anchor_end_time?: number;
  visible_on?: Timeframe[];
  layer: "claude";
};

type LabeledRange = { start_time: number; end_time?: number; label: string; color?: string };

export type ChartDrawing = DrawingScope & (
  | ({ type: "level"; price: number; role?: LevelRole; direction?: TradeDirection; style: typeof LEVEL_STYLES[number] } & LabeledRange)
  | ({ type: "zone"; top: number; bottom: number; kind: typeof ZONE_KINDS[number] } & LabeledRange)
  | ({ type: "dr"; high: number; low: number; eq: number } & LabeledRange)
  | { type: "point"; time: number; price: number; kind: typeof POINT_KINDS[number]; label: string; direction?: TradeDirection; color?: string }
  | { type: "note"; time: number; price: number; text: string; color?: string }
  | { type: "trade_plan"; entry: number; stop: number; target: number; time: number; thesis: string; rr: number; direction: TradeDirection; colors?: Partial<Record<TradePart, string>> }
);

export type DrawingType = ChartDrawing["type"];
