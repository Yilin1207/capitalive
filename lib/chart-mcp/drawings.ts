import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { ACTIVE_RESEARCH_SYMBOLS } from "../active-research-markets";
import { archiveDatabase } from "../archive";
import { parseCandleTime, TIMEFRAMES } from "../candle-data";
import { DrawingInputError, LEVEL_ROLES, LEVEL_STYLES, POINT_KINDS, TRADE_DIRECTIONS, TRADE_PARTS, ZONE_KINDS, type ChartDrawing, type DrawingType, type TradePart } from "./model";
import { normalizedColor } from "./style";

type Scope = Pick<ChartDrawing, "symbol" | "timeframe">;
type ModeledType<T extends DrawingType> = Extract<ChartDrawing, { type: T }>;
type Market = {
  getLatestPrice(symbol: Scope["symbol"], timeframe: Scope["timeframe"]): Promise<number>;
  getCandleOpen(symbol: Scope["symbol"], timeframe: Scope["timeframe"], time: number): Promise<number | null>;
};

function choice<T extends string>(value: unknown, allowed: readonly T[], name: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new DrawingInputError(`${name} must be one of ${allowed.join(", ")}.`);
  }
  return value as T;
}

function scopeFor(symbol: unknown, timeframe: unknown): Scope {
  return { symbol: choice(symbol, ACTIVE_RESEARCH_SYMBOLS, "symbol"), timeframe: choice(timeframe, TIMEFRAMES, "timeframe") };
}

function text(value: unknown, name: string, limit: number) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    throw new DrawingInputError(`${name} must contain 1–${limit} printable characters.`);
  }
  return value.trim();
}

function requireColor(value: unknown): string {
  const color = normalizedColor(value);
  if (!color) throw new DrawingInputError("Use a hex or basic named color.");
  return color;
}

function tradeColors(value: unknown) {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DrawingInputError("colors must be an object with entry, target or stop colors.");
  }
  const colors: Partial<Record<TradePart, string>> = {};
  for (const [part, color] of Object.entries(value)) {
    colors[choice(part, TRADE_PARTS, "trade part")] = requireColor(color);
  }
  return { colors };
}

function timestamp(value: unknown, name: string) {
  const iso = typeof value === "string" && /(?:Z|\+00:00)$/.test(value) ? parseCandleTime(value) : null;
  const t = iso ? Math.floor(Date.parse(iso) / 1000) : value;
  if (typeof t !== "number" || !Number.isSafeInteger(t) || t <= 0 || t > Math.floor(Date.now() / 1000)) {
    throw new DrawingInputError(`${name} must be a past or current Unix timestamp in seconds.`);
  }
  return t;
}

async function normalizeDrawing(type: DrawingType, args: Record<string, unknown>, market: Market): Promise<ChartDrawing> {
  const scope = scopeFor(args.symbol, args.timeframe);
  const base = { ...scope, layer: "claude" as const, id: randomUUID() };
  const reference = await market.getLatestPrice(scope.symbol, scope.timeframe);
  if (!Number.isFinite(reference) || reference <= 0) throw new Error("No recent price for drawing validation.");

  function price(name: string) {
    const value = args[name];
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || Math.abs(value - reference) > reference * 0.5) {
      throw new DrawingInputError(`${name} must be positive and within 50% of the recent market price.`);
    }
    return value;
  }

  async function anchor(name: string) {
    const requested = timestamp(args[name], name);
    const bar = await market.getCandleOpen(scope.symbol, scope.timeframe, requested);
    if (bar === null) throw new DrawingInputError(`${name} falls outside an available candle. Use a timestamp from get_candles.`);
    return bar;
  }

  if (type === "trade_plan") {
    const entry = price("entry"), stop = price("stop"), target = price("target");
    if (!(stop < entry && entry < target) && !(target < entry && entry < stop)) {
      throw new DrawingInputError("A trade plan requires stop < entry < target for long, or target < entry < stop for short.");
    }
    const rr = Math.abs((target - entry) / (entry - stop));
    return { ...base, type, entry, stop, target, rr, direction: target > entry ? "long" : "short",
      thesis: text(args.thesis, "thesis", 2000), time: await anchor("time"), ...tradeColors(args.colors) };
  }
  const color = args.color === undefined ? {} : { color: requireColor(args.color) };
  if (type === "note") {
    return { ...base, ...color, type, time: await anchor("time"), price: price("price"),
      text: text(args.text, "text", 2000).replace(/\r\n?/g, "\n") };
  }
  const label = text(args.label, "label", 160);
  const direction = args.direction === undefined || (type !== "point" && type !== "level") ? {} :
    { direction: choice(args.direction, TRADE_DIRECTIONS, "direction") };
  if (type === "point") {
    return { ...base, ...color, ...direction, type, label, price: price("price"), kind: choice(args.kind, POINT_KINDS, "kind"), time: await anchor("time") };
  }
  const start_time = await anchor("start_time");
  const end_time = args.end_time === undefined ? undefined : await anchor("end_time");
  if (end_time !== undefined && end_time <= start_time) throw new DrawingInputError("end_time must be on a later candle than start_time.");
  const range = { ...base, ...color, label, start_time, ...(end_time === undefined ? {} : { end_time }) };
  switch (type) {
    case "level":
      return { ...range, ...direction, type, price: price("price"), style: choice(args.style, LEVEL_STYLES, "style"),
        ...(args.role === undefined ? {} : { role: choice(args.role, LEVEL_ROLES, "role") }) };
    case "zone": {
      const top = price("top"), bottom = price("bottom");
      if (top <= bottom) throw new DrawingInputError("top must be greater than bottom.");
      return { ...range, type, top, bottom, kind: choice(args.kind, ZONE_KINDS, "kind") };
    }
    case "dr": {
      const high = price("high"), low = price("low");
      if (high <= low) throw new DrawingInputError("high must be greater than low.");
      return { ...range, type, high, low, eq: low + (high - low) / 2 };
    }
    default: throw new DrawingInputError("Unknown drawing type.");
  }
}

function namespace() {
  const env = process.env;
  const provider = new URL(env.CAPITAL_API_BASE_URL || "https://demo-api-capital.backend-capital.com").hostname;
  let deployment: (string | undefined)[];
  if (env.VERCEL || env.VERCEL_ENV || env.VERCEL_TARGET_ENV) {
    const tier = env.VERCEL_TARGET_ENV || env.VERCEL_ENV;
    const branch = env.VERCEL_GIT_COMMIT_REF || env.VERCEL_URL || env.VERCEL_DEPLOYMENT_ID;
    if (!tier || (tier !== "production" && !branch)) throw new Error("Chart drawing deployment scope is unavailable.");
    deployment = ["vercel", env.VERCEL_PROJECT_ID, tier, tier === "production" ? "" : branch];
  } else if (env.RAILWAY_ENVIRONMENT_ID) {
    deployment = ["railway", env.RAILWAY_PROJECT_ID, env.RAILWAY_SERVICE_ID, env.RAILWAY_ENVIRONMENT_ID];
  } else {
    deployment = ["local", process.cwd()];
  }
  return createHash("sha256").update(JSON.stringify([provider, ...deployment])).digest("hex");
}

type Database = Awaited<ReturnType<typeof archiveDatabase>>;
const initialized = new WeakMap<Database, Promise<void>>();

async function drawingsDatabase() {
  const db = await archiveDatabase();
  let init = initialized.get(db);
  if (!init) {
    init = (async () => {
      await db.query(`CREATE TABLE IF NOT EXISTS capital_claude_drawings (
        namespace TEXT NOT NULL, id TEXT NOT NULL, symbol TEXT NOT NULL, timeframe TEXT NOT NULL,
        created_ms BIGINT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(namespace, id))`);
      await db.query(`CREATE INDEX IF NOT EXISTS capital_claude_drawings_chart
        ON capital_claude_drawings(namespace, symbol, timeframe, created_ms, id)`);
    })().catch(error => { initialized.delete(db); throw error; });
    initialized.set(db, init);
  }
  await init;
  return db;
}

export function createDrawing<T extends DrawingType>(type: T, args: Record<string, unknown>, market?: Market): Promise<ModeledType<T>>;
export async function createDrawing(type: DrawingType, args: Record<string, unknown>, market?: Market): Promise<ChartDrawing> {
  const drawing = await normalizeDrawing(type, args, market ?? await import("./market"));
  const db = await drawingsDatabase();
  await db.query(`INSERT INTO capital_claude_drawings (namespace, id, symbol, timeframe, created_ms, payload)
    VALUES ($1,$2,$3,$4,$5,$6)`, [namespace(), drawing.id, drawing.symbol, drawing.timeframe, Date.now(), JSON.stringify(drawing)]);
  return drawing;
}

export async function listDrawings(symbol: string, timeframe: string): Promise<ChartDrawing[]> {
  const scope = scopeFor(symbol, timeframe);
  const db = await drawingsDatabase();
  const rows = await db.query(`SELECT payload FROM capital_claude_drawings
    WHERE namespace = $1 AND symbol = $2 AND timeframe = $3 ORDER BY created_ms, id`, [namespace(), scope.symbol, scope.timeframe]);
  return rows.map(row => JSON.parse(row.payload) as ChartDrawing);
}

export async function deleteDrawing(id: string): Promise<ChartDrawing | null> {
  if (typeof id !== "string" || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(id)) {
    throw new DrawingInputError("id must be a drawing UUID.");
  }
  const db = await drawingsDatabase();
  const rows = await db.query("DELETE FROM capital_claude_drawings WHERE namespace = $1 AND id = $2 RETURNING payload", [namespace(), id]);
  return rows.length ? JSON.parse(rows[0].payload) as ChartDrawing : null;
}

export async function clearDrawings(symbol: string, timeframe: string): Promise<string[]> {
  const scope = scopeFor(symbol, timeframe);
  const db = await drawingsDatabase();
  const rows = await db.query(`DELETE FROM capital_claude_drawings WHERE namespace = $1 AND symbol = $2
    AND timeframe = $3 RETURNING id AS payload`, [namespace(), scope.symbol, scope.timeframe]);
  return rows.map(row => row.payload);
}
