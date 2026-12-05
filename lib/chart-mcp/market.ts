import "server-only";
import { ACTIVE_RESEARCH_SYMBOLS } from "../active-research-markets";
import { HISTORY, TIMEFRAMES, type CandleResponse, type Timeframe } from "../candle-data";
import { getCandles as readHistory, HistoryError } from "../candles";
import { CapitalApiError } from "../capital";
import { DETAIL_TFS, TF_ORDER } from "../knowledge/detectors";
import { monthStart } from "../monthly-candles";
import { barGrid, buildPaEngine, type PaEngine, type PaEvidence } from "../pa-engine/core";
import { activeThesisRange } from "../pa-engine/thesis-location";

export type ChartSymbol = (typeof ACTIVE_RESEARCH_SYMBOLS)[number];
export class MarketDataError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}

function checkChart(symbol: ChartSymbol, timeframe: Timeframe) {
  if (!ACTIVE_RESEARCH_SYMBOLS.includes(symbol)) throw new MarketDataError("INVALID_SYMBOL", "Unsupported chart symbol.");
  if (!TIMEFRAMES.includes(timeframe)) throw new MarketDataError("INVALID_TIMEFRAME", "Unsupported chart timeframe.");
}

function checkTime(time: number) {
  if (!Number.isSafeInteger(time) || time < 0 || time > Date.now() / 1000)
    throw new MarketDataError("INVALID_TIME", "Use past or current UNIX seconds (UTC).");
}

function marketError(error: unknown) {
  if (error instanceof MarketDataError) return error;
  if (error instanceof HistoryError || error instanceof CapitalApiError) {
    if (error.code === "CANDLES_UNAVAILABLE") return new MarketDataError(error.code, "No candle history is available for this window.");
    if (error.code.endsWith("RATE_LIMIT")) return new MarketDataError(error.code, "Market data is rate limited. Retry later.");
  }
  return new MarketDataError("MARKET_DATA_UNAVAILABLE", "Capital.com chart data is unavailable.");
}

const seconds = (iso: string) => Date.parse(iso) / 1000;
type ChartCandle = { time: number; open: number; high: number; low: number; close: number; is_closed: boolean };

export async function getCandles(symbol: ChartSymbol, timeframe: Timeframe, limit = 200, to?: number, source = readHistory) {
  checkChart(symbol, timeframe);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw new MarketDataError("INVALID_LIMIT", "Candle limit must be an integer from 1 to 1000.");
  if (to !== undefined) checkTime(to);
  // The chart history loader caps individual monthly requests at 60 calendar bars.
  const pageLimit = timeframe === "MN1" ? 60 : 1000;
  try {
    let cursor = to, count = Math.min(pageLimit, limit), slots = 0;
    let candles: ChartCandle[] = [];
    const first = await source(symbol, timeframe, count, false, "utc", cursor);
    let page = first;
    while (true) {
      const older = page.candles.filter(c => cursor === undefined || seconds(c.time) <= cursor);
      const batch = older.flatMap(c => {
        const open = c.open.bid, high = c.high.bid, low = c.low.bid, close = c.close.bid;
        return open === null || high === null || low === null || close === null ? []
          : [{ time: seconds(c.time), open, high, low, close, is_closed: c.is_closed }];
      });
      candles = [...batch, ...candles];
      slots += older.length;
      if (slots >= limit || older.length < count) break;
      cursor = seconds(older[0].time) - 1;
      if (cursor < 0) break;
      count = Math.min(pageLimit, limit - slots);
      try {
        page = await source(symbol, timeframe, count, false, "utc", cursor);
      } catch (error) {
        if (error instanceof HistoryError && error.code === "CANDLES_UNAVAILABLE") break;
        throw error;
      }
    }
    return { symbol, timeframe, grid: barGrid(first), price_side: "bid" as const, environment: first.environment,
      provider: first.provider, fetched_at: seconds(first.fetched_at), limit, insufficient_history: slots < limit,
      missing_bid_bars: slots - candles.length, candles };
  } catch (error) { throw marketError(error); }
}

export async function getCandleOpen(symbol: ChartSymbol, timeframe: Timeframe, time: number, source = readHistory): Promise<number | null> {
  try {
    const { candles } = await getCandles(symbol, timeframe, 1, time, source);
    const open = candles[0]?.time;
    if (open === undefined) return null;
    const end = timeframe === "MN1" ? monthStart(open * 1000, 1) / 1000 : open + HISTORY[timeframe].seconds;
    return time < end ? open : null;
  } catch (error) {
    if (error instanceof MarketDataError && error.code === "CANDLES_UNAVAILABLE") return null;
    throw error;
  }
}

export async function isCandleOpen(symbol: ChartSymbol, timeframe: Timeframe, time: number): Promise<boolean> {
  return await getCandleOpen(symbol, timeframe, time) === time;
}

/** Latest chart BID close, including the forming candle, for the drawing distance check. */
export async function getLatestPrice(symbol: ChartSymbol, timeframe: Timeframe, source = readHistory): Promise<number> {
  const { candles } = await getCandles(symbol, timeframe, 1, undefined, source);
  if (!candles.length) throw new MarketDataError("CANDLES_UNAVAILABLE", "A reference BID price is unavailable.");
  return candles[0].close;
}

type ElementType = "SNR" | "FVG" | "RB" | "fractal_high" | "fractal_low" | "DR";
type ChartElement = {
  id: string; type: ElementType; lower: number; upper: number; price?: number; time: number;
  confirmed_at: number; status: string; native_status: string; rule_id?: string; role?: string | null;
  remaining_bounds?: PaEvidence["remaining_bounds"]; fill_status?: string | null; swept_at?: number | null;
  reclaim_status?: "reclaimed"; reclaim_evidence_id?: string; low_id?: string; high_id?: string;
  low_time?: number; high_time?: number; equilibrium?: number; selection?: string;
};

function projectElements(core: PaEngine, timeframe: Timeframe) {
  const evidence = core.evidence.filter(e => e.timeframe === timeframe);
  const reclaims = new Map(evidence.filter(e => e.kind === "RAID" && e.facts.close_back === true)
    .map(e => [e.facts.pivot_id, e]));
  const elements: ChartElement[] = [];
  for (const e of evidence) {
    const type = e.kind === "FRACTAL" ? (e.facts.polarity === "high" ? "fractal_high" : "fractal_low")
      : e.kind === "SNR_CLOSED_BREAK" ? "SNR" : e.kind === "RB_TWO_CANDLE" ? "RB" : e.kind === "FVG" ? "FVG" : null;
    if (!type || !e.bounds) continue;
    const fractal = e.kind === "FRACTAL", state = e.lifecycle, native = state?.state ?? "UNVERIFIED";
    const swept = fractal && state?.liquidity_consumed === true, reclaim = reclaims.get(e.id);
    // A tested SNR/RB remains active until an own-timeframe close breaks its far edge.
    const testedZone = (type === "SNR" || type === "RB") && native === "TESTED";
    const { lower, upper } = e.bounds;
    elements.push({
      id: e.id, type, lower, upper, ...(lower === upper ? { price: lower } : {}),
      time: seconds(fractal ? e.candle_evidence[1].time : e.origin), confirmed_at: seconds(e.confirmed_at),
      native_status: native, status: swept ? "swept" : testedZone ? "active" : native.toLowerCase(), rule_id: e.rule_id, role: e.formation_role,
      ...(fractal ? { swept_at: state?.first_raid ? seconds(state.first_raid.time) : null } : {}),
      ...(reclaim ? { reclaim_status: "reclaimed" as const, reclaim_evidence_id: reclaim.id } : {}),
      ...(type === "FVG" ? { remaining_bounds: e.remaining_bounds, fill_status: state?.fill?.state ?? null } : {}),
    });
  }
  const dr = core.dealing_ranges.find(r => r.timeframe === timeframe)!;
  const reference = timeframe === "H1" ? dr.reference.price : core.frames.H4.ohlc.at(-1)?.close;
  const active = reference == null ? null : activeThesisRange(core, timeframe, core.evaluated_through, reference);
  if (active) {
    const low = elements.find(e => e.id === active.low_id), high = elements.find(e => e.id === active.high_id);
    if (low && high) elements.push({
      id: `DR:${low.id}:${high.id}`, type: "DR", lower: active.low, upper: active.high, equilibrium: active.eq,
      low_id: low.id, high_id: high.id, low_time: low.time, high_time: high.time, time: Math.min(low.time, high.time),
      confirmed_at: seconds(active.confirmed_at), status: "active", native_status: active.selection, selection: active.selection,
    });
  }
  return { elements, dealing_range: {
    status: dr.status, selection: dr.balance?.selection ?? active?.selection ?? dr.revision,
    selection_status: dr.balance?.selection_status ?? null, balance_status: dr.balance?.balance_status ?? null,
    candidates: dr.balance?.candidates ?? [], reason: dr.reason,
  } };
}

export async function getElements(symbol: ChartSymbol, timeframe: Timeframe, source = readHistory) {
  checkChart(symbol, timeframe);
  try {
    const frames = {} as Record<Timeframe, CandleResponse>;
    // Same frames and limits as PA evidence; H1 participates only in an H1 detail request.
    for (const tf of timeframe === "H1" ? DETAIL_TFS : TF_ORDER)
      frames[tf] = await source(symbol, tf, HISTORY[tf].limit, false, "utc");
    const core = buildPaEngine(frames, "bid"), frame = core.frames[timeframe];
    if (!frame.closed_candles) throw new MarketDataError("NO_CLOSED_BARS", "PA evidence requires closed candles.");
    return { symbol, timeframe, grid: frame.grid, price_side: "bid" as const, as_of: seconds(core.as_of),
      engine_revision: core.revision, environment: frames[timeframe].environment, data_quality: frame.data_quality,
      warnings: frame.warnings, ...projectElements(core, timeframe) };
  } catch (error) { throw marketError(error); }
}
