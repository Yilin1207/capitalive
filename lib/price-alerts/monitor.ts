import "server-only";
import { ACTIVE_RESEARCH_SYMBOLS } from "../active-research-markets";
import { capitalEnvironment, getHistoricalPrices, VERIFIED_MARKETS } from "../capital";
import { normalizeCandles } from "../candle-data";
import { drawingNamespace, drawingsDatabase, readDrawing } from "../chart-mcp/drawings";
import type { ChartDrawing, LevelRole } from "../chart-mcp/model";
import { levelRole } from "../chart-mcp/style";
import type { ArchivedQuote } from "../tick-data";
import { dispatchTouch, listAlertDevices } from "./store";

const MINUTE = 60_000;
const RETRY_WINDOW = 5 * MINUTE;
const MAX_TICK_ARRIVAL_LAG = 15_000;
type Symbol = ChartDrawing["symbol"];
type Level = { drawingId: string; role: LevelRole; price: number; createdMs: number; timeframe: ChartDrawing["timeframe"] };
type Observation = { kind: "tick" | "minute"; startMs: number; observedMs: number; low: number; high: number };
type Interval = { fromMs: number; toMs: number };
type Coverage = Interval & {
  symbol: Symbol;
  completeMinutes: number;
  missingMinutes: number[];
  tickOnlyIntervals: Interval[];
  matchingTicks: number;
  minuteSource: "ok" | "unavailable" | "not_due";
  tickSource: "ok" | "unavailable";
};

type ScanOptions = {
  now?: () => number;
  devices?: typeof listAlertDevices;
  dispatch?: typeof dispatchTouch;
  prices?: typeof getHistoricalPrices;
};

function drawingLevels(drawing: ChartDrawing, createdMs: number): Level[] {
  const anchor = drawing.anchor_timeframe ?? drawing.timeframe;
  const timeframe = drawing.visible_on && !drawing.visible_on.includes(anchor) ? drawing.visible_on[0] : anchor;
  const level = (role: LevelRole, price: number) => ({ drawingId: drawing.id, role, price, createdMs, timeframe });
  if (drawing.type === "trade_plan") return [level("A", drawing.entry), level("B", drawing.target), level("C", drawing.stop)];
  if (drawing.type === "level" || drawing.type === "point") {
    const { role } = levelRole(drawing);
    if (role) return [level(role, drawing.price)];
  }
  return [];
}

async function listLevels() {
  const db = await drawingsDatabase();
  const rows = await db.query("SELECT created_ms, payload FROM capital_claude_drawings WHERE namespace = $1", [drawingNamespace()]);
  const bySymbol = new Map<Symbol, Level[]>();
  for (const row of rows as { payload: string; created_ms: string | number }[]) {
    const drawing = readDrawing(row.payload);
    const createdMs = Number(row.created_ms);
    if (drawing.layer !== "claude" || !ACTIVE_RESEARCH_SYMBOLS.includes(drawing.symbol) || !Number.isSafeInteger(createdMs)) continue;
    const levels = drawingLevels(drawing, createdMs).filter(level => Number.isFinite(level.price) && level.price > 0);
    if (!levels.length) continue;
    const existing = bySymbol.get(drawing.symbol);
    if (existing) existing.push(...levels);
    else bySymbol.set(drawing.symbol, levels);
  }
  return bySymbol;
}

async function matchingTicks(symbol: Symbol, levels: Level[], fromMs: number, toMs: number): Promise<Observation[]> {
  const db = await drawingsDatabase();
  const rows = await db.query(`SELECT payload FROM capital_ticks
    WHERE environment = $1 AND symbol = $2 AND source_type = 'WEBSOCKET' AND provider_ms >= $3 AND provider_ms <= $4
      AND received_ms <= $5 AND received_ms >= provider_ms AND received_ms - provider_ms <= $6`,
    [capitalEnvironment(), symbol, fromMs, toMs, toMs, MAX_TICK_ARRIVAL_LAG]);
  const prices = new Set(levels.map(level => level.price));
  const exact: Observation[] = [];
  for (const row of rows) {
    const tick = JSON.parse(row.payload) as ArchivedQuote;
    if (!tick.provider_timestamp || tick.epic !== VERIFIED_MARKETS[symbol].epic || !prices.has(tick.bid)) continue;
    const time = Date.parse(tick.provider_timestamp);
    exact.push({ kind: "tick", startMs: time, observedMs: time, low: tick.bid, high: tick.bid });
  }
  return exact;
}

async function readEvidence(symbol: Symbol, levels: Level[], fromMs: number, toMs: number, prices: typeof getHistoricalPrices) {
  const firstOpen = Math.ceil(fromMs / MINUTE) * MINUTE;
  const currentOpen = Math.floor(toMs / MINUTE) * MINUTE;
  const expected = new Set<number>();
  for (let open = firstOpen; open < currentOpen; open += MINUTE) expected.add(open);
  const coverage: Coverage = { symbol, fromMs, toMs, completeMinutes: 0, missingMinutes: [], tickOnlyIntervals: [],
    minuteSource: "not_due", tickSource: "ok", matchingTicks: 0 };
  // A partially armed minute and a still-open minute can only supply exact, timestamped ticks.
  if (fromMs < firstOpen) coverage.tickOnlyIntervals.push({ fromMs, toMs: Math.min(toMs, firstOpen - 1) });
  if (firstOpen <= currentOpen) coverage.tickOnlyIntervals.push({ fromMs: currentOpen, toMs });
  const observations: Observation[] = [];
  try {
    const ticks = await matchingTicks(symbol, levels, fromMs, toMs);
    coverage.matchingTicks = ticks.length;
    for (const tick of ticks) observations.push(tick);
  } catch {
    coverage.tickSource = "unavailable";
  }
  if (expected.size) {
    try {
      const raw = await prices(VERIFIED_MARKETS[symbol].epic, "MINUTE", expected.size, undefined,
        { from: new Date(firstOpen).toISOString(), to: new Date(currentOpen - 1).toISOString() });
      const { candles } = normalizeCandles(raw, "M1", toMs);
      for (const bar of candles) {
        const startMs = Date.parse(bar.time);
        if (!expected.has(startMs) || bar.low.bid === null || bar.high.bid === null) continue;
        expected.delete(startMs);
        coverage.completeMinutes++;
        observations.push({ kind: "minute", startMs, observedMs: startMs + MINUTE - 1, low: bar.low.bid, high: bar.high.bid });
      }
      coverage.minuteSource = "ok";
    } catch {
      coverage.minuteSource = "unavailable";
    }
  }
  coverage.missingMinutes = [...expected];
  // Prefer an exact tick over its containing minute when both establish the same touch.
  observations.sort((a, b) => a.observedMs - b.observedMs);
  return { observations, coverage };
}

function notification(symbol: Symbol, level: Level, hit: Observation, now: number) {
  const iso = (ms: number) => new Date(ms).toISOString();
  const start = iso(hit.startMs);
  const end = iso(hit.observedMs + 1);
  const endTime = start.slice(0, 10) === end.slice(0, 10) ? end.slice(11, 16) : end.slice(0, 16).replace("T", " ");
  const evidence = hit.kind === "tick"
    ? `Тик BID в ${start.slice(0, -1).replace("T", " ")} UTC.`
    : `Уровень в диапазоне BID свечи ${start.slice(0,16).replace("T", " ")}–${endTime} UTC.`;
  const ageMinutes = Math.floor((now - hit.observedMs) / MINUTE);
  const delay = ageMinutes > 0 ? ` Задержка проверки ≥ ${ageMinutes} мин.` : "";
  const names = { A: "вход", B: "цель", C: "стоп" };
  return { title: `${symbol} · ${level.role} — ${names[level.role]}`,
    body: `${level.price} · ${level.timeframe}. ${evidence}${delay}`,
    tag: `capitalive-${level.drawingId}-${level.role}`, symbol, timeframe: level.timeframe };
}

export async function scanPriceAlerts(options: ScanOptions = {}) {
  const devices = await (options.devices ?? listAlertDevices)();
  const result = { devices: devices.length, levels: 0, matched: 0, dispatchErrors: 0, coverage: [] as Coverage[] };
  if (!devices.length) return result;
  const levelsBySymbol = await listLevels();
  if (!levelsBySymbol.size) return result;
  const dispatch = options.dispatch ?? dispatchTouch;
  const clock = options.now ?? Date.now;
  const firstDevice = devices.reduce((earliest, d) => Math.min(earliest, d.armedMs), Infinity);
  for (const [symbol, levels] of levelsBySymbol) {
    result.levels += levels.length;
    const now = clock();
    const firstDrawing = levels.reduce((earliest, level) => Math.min(earliest, level.createdMs), Infinity);
    const fromMs = Math.max(now - RETRY_WINDOW, firstDevice, firstDrawing);
    if (fromMs > now) continue;
    const { observations, coverage } = await readEvidence(symbol, levels, fromMs, now, options.prices ?? getHistoricalPrices);
    result.coverage.push(coverage);
    for (const device of devices) {
      for (const level of levels) {
        const armed = Math.max(level.createdMs, device.armedMs);
        const hit = observations.find(o => o.startMs >= armed && o.low <= level.price && level.price <= o.high);
        if (!hit) continue;
        result.matched++;
        try {
          await dispatch(device.id, level.drawingId, level.role, notification(symbol, level, hit, clock()), hit.observedMs, hit.startMs);
        } catch {
          result.dispatchErrors++;
        }
      }
    }
  }
  return result;
}
