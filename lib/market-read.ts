import "server-only";
import { reconcileOhlc } from "./pa-engine/coverage";
import { getAnalysisQuote } from "./analysis-quote";
import { VERIFIED_MARKETS, type PublicSymbol } from "./capital";
import { ACTIVE_RESEARCH_SYMBOLS } from "./active-research-markets";
import { TRADABLE_METADATA } from "./market-context";
import {
  type CandleResponse,
  type PriceSide,
  type Timeframe,
} from "./candle-data";
import { getCandles, HistoryError } from "./candles";
import {
  historyJson,
  historySymbol,
  historyFailure,
  checkHistoryRequest,
} from "./history-http";

export function instrument(symbol: PublicSymbol) {
  const asset = TRADABLE_METADATA[symbol].asset_class;
  return {
    symbol,
    ...VERIFIED_MARKETS[symbol],
    provider: "Capital.com",
    instrument_type: asset === "energy" ? "spot_cfd" : "cfd",
    category: asset === "energy" || asset === "metal" ? "Commodities" : asset,
    ...(symbol === "USOIL"
      ? {
          aliases: ["WTI", "XTIUSD", "USOIL"],
          currency: "USD",
          provider_name: "Crude Oil Spot",
          expiry: null,
          price_increment: 0.001,
        }
      : {}),
    timeframes: ["MN1", "W1", "D1", "H4", "H1"],
    pa_supported: ACTIVE_RESEARCH_SYMBOLS.some((s) => s === symbol),
  };
}

type Quote = Awaited<ReturnType<typeof getAnalysisQuote>>;
export function inSession(session: Quote["session"], at: Date) {
  if (!session) return null;
  const day = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][at.getUTCDay()];
  const hhmm = at.toISOString().slice(11, 16);
  return (
    session.hours[day]?.some((window) => {
      const [from, to] = window.split(" - ");
      return hhmm >= from && (to === "00:00" || hhmm < to);
    }) ?? null
  );
}

export function freshness(
  q: Pick<
    Quote,
    | "bid"
    | "ask"
    | "market_status"
    | "source_type"
    | "age_seconds"
    | "delay_seconds"
    | "session"
  >,
  at = new Date(),
) {
  if (
    ["CLOSED", "EDITS_ONLY_CLOSED", "MARKET_CLOSED"].includes(
      q.market_status ?? "",
    )
  )
    return "CLOSED";
  if (q.bid === null || q.ask === null || q.ask < q.bid || q.bid <= 0)
    return "ERROR";
  const age = q.age_seconds;
  if (age === null || age < 0 || age > 300 || q.market_status !== "TRADEABLE")
    return "STALE";
  if (inSession(q.session, at) === false) return "STALE";
  if (q.source_type === "REST" && q.delay_seconds === null) return "STALE";
  if (
    age > (q.source_type === "WEBSOCKET" ? 60 : 30) ||
    (q.delay_seconds ?? 0) > 0
  )
    return "DELAYED";
  return "LIVE";
}

export function periods(data: CandleResponse, side: PriceSide) {
  const bars = data.candles,
    latest = bars.at(-1);
  // A previous session stays identifiable at weekends. Never relabel a past open as today's.
  const current =
    data.metadata.diagnostics.current_period.status === "present"
      ? latest
      : undefined;
  const previous = bars.findLast((c) => c.is_closed && c !== current);
  const january =
    data.timeframe === "MN1"
      ? bars.find((c) =>
          c.time.startsWith(
            data.metadata.diagnostics.current_period.time.slice(0, 4) + "-01-",
          ),
        )
      : undefined;
  return {
    open: current?.open[side] ?? null,
    open_at: current?.time ?? null,
    previous: previous
      ? {
          time: previous.time,
          high: previous.high[side],
          low: previous.low[side],
        }
      : null,
    ...(data.timeframe === "MN1"
      ? { year_open: january?.open[side] ?? null }
      : {}),
  };
}

export async function marketRead(
  request: Request,
  mode: "market" | "snapshot" | "analysis",
) {
  try {
    checkHistoryRequest(request);
    const p = new URL(request.url).searchParams,
      symbol = historySymbol(p),
      side = p.get("side") ?? "bid";
    if (side !== "bid" && side !== "ask")
      throw new HistoryError("INVALID_SIDE", "Use bid or ask", 400);
    for (const key of ["compact", "include_h1"]) {
      if (p.has(key) && !["0", "1"].includes(p.get(key)!))
        throw new HistoryError(
          "INVALID_FLAG",
          "compact and include_h1 must be 0 or 1",
          400,
        );
    }
    if (p.has("grid") && p.get("grid") !== "utc")
      throw new HistoryError(
        "INVALID_GRID",
        "Snapshots use UTC. Use /api/candles?grid=ny for NY H4/D1.",
        400,
      );
    const compact = p.get("compact") === "1" || mode === "snapshot";
    const size = p.get("limit") ?? (compact ? "3" : "30");
    if (!/^\d{1,3}$/.test(size) || +size < 1 || +size > 240)
      throw new HistoryError("INVALID_LIMIT", "Use 1 to 240 bars", 400);
    const frames: Timeframe[] =
      mode === "market" ? [] : ["MN1", "W1", "D1", "H4"];
    if (mode !== "market" && p.get("include_h1") === "1") frames.push("H1");
    const pending = getAnalysisQuote(symbol).catch(() => null);
    const issues: string[] = [];
    const series: Partial<Record<Timeframe, ReturnType<typeof frameData>>> = {};
    const levels: Partial<Record<Timeframe, ReturnType<typeof periods>>> = {};
    const sourceFrames: Partial<Record<Timeframe, CandleResponse>> = {};
    let retry = 0;
    for (const tf of frames) {
      if (retry) {
        issues.push(tf + ":SKIPPED_RATE_LIMIT");
        continue;
      }
      try {
        const bars = await getCandles(
          symbol,
          tf,
          tf === "MN1" ? Math.min(60, Math.max(+size, 13)) : Math.max(2, +size),
        );
        const info = bars.metadata;
        if (bars.candles.length < Math.min(+size, tf === "MN1" ? 60 : 240))
          issues.push(tf + ":SHORT_HISTORY");
        if (info.discarded_rows || info.discarded_sides)
          issues.push(tf + ":VALIDATION_LOSS");
        if (info.duplicate_rows) issues.push(tf + ":DUPLICATES");
        if (info.diagnostics.current_period.status !== "present")
          issues.push(tf + ":CURRENT_PERIOD_ABSENT");
        if (info.diagnostics.retrieval_status === "expired")
          issues.push(tf + ":EXPIRED_CACHE");
        if (bars.candles.some((b) => b.close[side] === null))
          issues.push(tf + ":MISSING_SIDE");
        if (
          bars.candles.some(
            (c) => c.open[side] !== null && c.high[side] === c.low[side],
          )
        )
          issues.push(tf + ":FLAT_PROVIDER_BAR");
        sourceFrames[tf] = bars;
        series[tf] = frameData(bars, side, +size);
        if (["MN1", "W1", "D1"].includes(tf)) levels[tf] = periods(bars, side);
      } catch (error) {
        if (error instanceof HistoryError && error.status === 429)
          retry = error.retryAfter || 60;
        issues.push(
          tf +
            ":" +
            (error instanceof HistoryError ? error.code : "UNAVAILABLE"),
        );
      }
    }
    const q = await pending,
      asOf = new Date();
    const age = q?.provider_timestamp
      ? (asOf.getTime() - Date.parse(q.provider_timestamp)) / 1000
      : null;
    const status = q ? freshness({ ...q, age_seconds: age }, asOf) : "ERROR";
    if (status === "ERROR" || status === "STALE")
      issues.push(
        q?.provider_timestamp ? "QUOTE_" + status : "NO_VERIFIED_QUOTE_TIME",
      );
    const reconciliation: Record<string, unknown> = {};
    if (!compact)
      for (const tf of frames) {
        if (!sourceFrames[tf]) continue;
        const result = reconcileOhlc(
          sourceFrames,
          tf,
          side,
          asOf.toISOString(),
        );
        if (!result) continue;
        if (result.mismatches.length) issues.push(tf + ":OHLC_MISMATCH");
        reconciliation[tf] = {
          source: result.source_timeframe,
          matched: result.matched,
          unverified: result.incomplete.length,
          outside: result.outside_overlap,
          mismatches: result.mismatches,
        };
      }
    const flat = Object.values(series).some((x) =>
      x.bars.some((b) => b.low !== null && b.low === b.high),
    );
    if (flat) issues.push("CHECK_HOLIDAY_OR_INACTIVITY");
    const ok =
      mode === "market" ? status !== "ERROR" : Object.keys(series).length > 0;
    if (retry && !Object.keys(series).length)
      throw new HistoryError(
        "HISTORY_RATE_LIMIT",
        "Retry after the history window resets",
        429,
        retry,
      );
    return historyJson(
      {
        ok,
        coverage:
          frames.length === Object.keys(series).length
            ? "REQUESTED_FRAMES_PRESENT"
            : "PARTIAL",
        layer: "RAW",
        ...(!compact && frames.length ? { reconciliation } : {}),
        ...instrument(symbol),
        environment: q?.environment ?? null,
        as_of: asOf.toISOString(),
        timezone: "UTC",
        session: q?.session ?? null,
        regular_session_open: inSession(q?.session, asOf),
        quote_type: side,
        market_status: q?.market_status ?? null,
        freshness: status,
        current_price: status === "LIVE" ? q?.[side] : null,
        mid: q?.mid ?? null,
        mid_source: "calculated_from_bid_ask",
        last_trade: null,
        bid: q?.bid ?? null,
        ask: q?.ask ?? null,
        spread:
          q && q.ask !== null && q.bid !== null
            ? Number((q.ask - q.bid).toFixed(9))
            : null,
        timestamp: q?.provider_timestamp ?? null,
        quote_fetched_at: q?.fetched_at_utc ?? null,
        delay_seconds: q?.delay_seconds ?? null,
        age_seconds: age,
        transport: q?.source_type ?? null,
        decimal_places: q?.decimal_places ?? null,
        issues,
        ...(frames.length
          ? {
              series,
              levels,
              session_completeness: "not_independently_verified",
            }
          : {}),
      },
      ok ? 200 : 503,
      retry,
    );
  } catch (error) {
    return historyFailure(error);
  }
}

function frameData(data: CandleResponse, side: PriceSide, limit: number) {
  const m = data.metadata;
  return {
    grid: m.grid,
    fetched_at: data.fetched_at,
    source: m.aggregation?.source ?? "Capital.com",
    current_period: m.diagnostics.current_period.status,
    available: data.candles.length >= limit ? limit : data.candles.length,
    requested: limit,
    nominal_gap_slots: m.diagnostics.provider_gap_slots,
    discarded_rows: m.discarded_rows,
    duplicates: m.duplicate_rows,
    bars: data.candles.slice(-limit).map((c) => ({
      time: c.time,
      open: c.open[side],
      high: c.high[side],
      low: c.low[side],
      close: c.close[side],
      is_closed: c.is_closed,
    })),
  };
}
