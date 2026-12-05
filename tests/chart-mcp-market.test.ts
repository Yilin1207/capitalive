import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HISTORY, type CandleResponse, type Timeframe } from "../lib/candle-data";
import { getCandles as sourceCandles } from "../lib/candles";
import { getCandles, getElements, getCandleOpen, getLatestPrice } from "../lib/chart-mcp/market";
import { candle, data } from "./htf-test-helpers";

const second = (iso: string) => Date.parse(iso) / 1000;
const friday = second("2025-01-10T16:00:00Z");
const monday = second("2025-01-13T00:00:00Z");
const sample = [
  { ...candle(0, 125, 100, 110), time: new Date(friday * 1000).toISOString() },
  { ...candle(1, 135, 115, 120, false), time: new Date(monday * 1000).toISOString() },
];
const source: typeof sourceCandles = async (symbol, timeframe, limit, _refresh, grid, to) => {
  assert.equal(grid, "utc");
  const candles = sample.filter(c => to === undefined || second(c.time) <= to).slice(-limit);
  return { ...data(candles), symbol, timeframe, candles };
};

test("BID candles keep actual opens, forming bars and inclusive historical cutoff", async () => {
  const latest = await getCandles("NAS100", "H4", undefined, undefined, source);
  assert.deepEqual(latest.candles, [
    { time: friday, open: 110, high: 125, low: 100, close: 110, is_closed: true },
    { time: monday, open: 120, high: 135, low: 115, close: 120, is_closed: false },
  ]);
  assert.equal(latest.price_side, "bid");
  assert.deepEqual((await getCandles("NAS100", "H4", 1, friday, source)).candles, latest.candles.slice(0, 1));
  assert.equal(await getLatestPrice("NAS100", "H4", source), 120);
});

test("snap inside an actual bar only and respect calendar month boundaries", async () => {
  assert.equal(await getCandleOpen("NAS100", "H4", friday + 1, source), friday);
  assert.equal(await getCandleOpen("NAS100", "H4", friday + 4 * 3600, source), null);
  assert.equal(await getCandleOpen("NAS100", "H4", monday, source), monday);
  const monthSource: typeof sourceCandles = async () => ({
    ...data([{ ...sample[0], time: "2024-02-01T00:00:00.000Z" }]), timeframe: "MN1",
  });
  assert.equal(await getCandleOpen("NAS100", "MN1", second("2024-02-29T23:59:59Z"), monthSource), second("2024-02-01"));
  assert.equal(await getCandleOpen("NAS100", "MN1", second("2024-03-01"), monthSource), null);
});

test("market read failures have safe tool messages and validate before loading", async () => {
  const unavailable = async ():Promise<never> => { throw Error("private value from upstream"); };
  await assert.rejects(getCandles("NAS100", "H4", 0, undefined, unavailable), { code: "INVALID_LIMIT" });
  await assert.rejects(getCandles("NAS100", "H4", 2, Date.now(), unavailable), { code: "INVALID_TIME" });
  await assert.rejects(getCandles("NAS100", "H4", 2, undefined, unavailable), {
    code: "MARKET_DATA_UNAVAILABLE", message: "Capital.com chart data is unavailable.",
  });
});

test("missing BID chart slots stay gaps and cannot substitute an older drawing price", async () => {
  const missing = { ...sample[1], close: { bid: null, ask: 130 } };
  const missingSource: typeof sourceCandles = async (_s, timeframe, _n, _r, _g, to) => ({
    ...data(to === undefined ? [missing] : [sample[0]]), timeframe,
  });
  const rows = await getCandles("NAS100", "H4", 1, undefined, missingSource);
  assert.deepEqual(rows.candles, []);
  assert.equal(rows.missing_bid_bars, 1);
  await assert.rejects(getLatestPrice("NAS100", "H4", missingSource), { code: "CANDLES_UNAVAILABLE" });
});

test("monthly default combines full provider pages into one ascending unique history", async () => {
  const months = Array.from({ length: 204 }, (_, i) => ({
    ...sample[0], time: new Date(Date.UTC(2001, i, 1)).toISOString(),
  }));
  const monthly: typeof sourceCandles = async (_s, timeframe, n, _r, _g, to) => {
    assert.ok(n <= 60);
    return { ...data(months.filter(c => to === undefined || second(c.time) <= to).slice(-n)), timeframe };
  };
  const rows = await getCandles("NAS100", "MN1", undefined, undefined, monthly);
  assert.equal(rows.candles.length, 200);
  assert.deepEqual(rows.candles.map(c => c.time), months.slice(-200).map(c => second(c.time)));
});

test("a selected DR anchors its native boundary IDs to both pivot candles", async () => {
  const bars = [[12,8],[11,5],[12,8],[15,9],[14,10]].map(([high,low], i) => ({
    ...candle(i, high, low, (high+low)/2), time: new Date((monday + 14400*i)*1000).toISOString(),
  }));
  const result = await getElements("NAS100", "H4", async (symbol, timeframe) => ({
    ...data(timeframe === "H4" ? bars : []), timeframe, symbol,
  }));
  const dr = result.elements.find(e => e.type === "DR");
  assert.ok(dr);
  assert.equal(dr.selection, "BALANCE_GATED_DR");
  assert.deepEqual([dr.lower, dr.upper, dr.equilibrium], [5, 15, 10]);
  assert.deepEqual([dr.low_time, dr.high_time], [monday + 14400, monday + 43200]);
  assert.equal(result.elements.find(e => e.id === dr.high_id)?.type, "fractal_high");
  assert.equal(result.dealing_range.selection_status, "UNIQUE_OBSERVED_LEG");
});

test("PA projection keeps every source level, swept pivots and ambiguous DR candidates", async () => {
  const archive = JSON.parse(readFileSync("tests/fixtures/edge-v2/EURUSD.json", "utf8")).data as Record<Timeframe, CandleResponse>;
  const result = await getElements("EURUSD", "D1", async (symbol, timeframe, limit, _refresh, grid) => {
    assert.equal(symbol, "EURUSD");
    assert.equal(limit, HISTORY[timeframe].limit);
    assert.equal(grid, "utc");
    return archive[timeframe];
  });
  assert.equal(result.elements.length, 74 + 24 + 20 + 69);
  const pivot = result.elements.find(e => e.id === "EURUSD:D1:bid:FRACTAL:2026-04-14T00:00:00.000Z:3:low:2026-04-13T00:00:00.000Z");
  assert.ok(pivot && pivot.type === "fractal_low");
  assert.equal(pivot.price, 1.16639);
  assert.equal(pivot.time, second("2026-04-13"));
  assert.equal(pivot.status, "swept");
  assert.equal(pivot.native_status, "UNVERIFIED");
  assert.ok(result.elements.some(e => e.reclaim_status === "reclaimed" && e.status === "swept"));
  assert.ok(result.elements.some(e => e.type === "RB" && e.price === 1.16861));
  assert.ok(result.elements.some(e => e.type === "SNR" && e.lower === 1.15405 && e.upper === 1.16861));
  assert.ok(result.elements.some(e => e.type === "SNR" && e.native_status === "TESTED" && e.status === "active"));
  assert.ok(result.elements.some(e => e.type === "FVG" && e.status === "invalidated" && e.lower === 1.15715));
  assert.equal(result.dealing_range.status, "AMBIGUOUS");
  assert.equal(result.dealing_range.candidates.length, 4);
  assert.equal(result.elements.some(e => e.type === "DR"), false);
});
