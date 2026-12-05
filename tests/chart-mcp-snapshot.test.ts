import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { chartPng } from "../lib/chart-png";
import type { getElements } from "../lib/chart-mcp/market";
import type { ChartDrawing } from "../lib/chart-mcp/model";
import { snapshotSvg } from "../lib/chart-mcp/snapshot";

type Element = Awaited<ReturnType<typeof getElements>>["elements"][number];
const start = Date.UTC(2025, 0, 10, 8) / 1000;
const candles = Array.from({ length: 15 }, (_, i) => ({
  time: start + 14400 * i, open: i % 2 ? 110 : 98, high: 115 + i / 3,
  low: 90 + i / 3, close: i % 2 ? 98 : 110, is_closed: i < 14,
}));
const base = { symbol: "NAS100", timeframe: "H4", layer: "claude", id: "one" } as const;
const span = { ...base, start_time: candles[2].time, end_time: candles[10].time, label: 'A<&B' };
const drawings: ChartDrawing[] = [
  { ...span, type: "level", style: "dashed", price: 101, color: "#ff00ff" },
  { ...span, type: "zone", kind: "SNR", top: 108, bottom: 101 },
  { ...span, type: "dr", high: 111, eq: 103, low: 95 },
  { ...base, type: "point", time: candles[6].time, price: 105, kind: "fractal_low", label: 'A<&B' },
  { ...base, type: "trade_plan", time: candles[7].time, entry: 105, stop: 97, target: 115, rr: 1.25, direction: "long", thesis: 'A<&B' },
];
const common = { id: "level", lower: 98, upper: 108, time: candles[4].time, confirmed_at: candles[6].time, status: "active", native_status: "ACTIVE" };
const elements: Element[] = [
  { ...common, type: "SNR" }, { ...common, type: "RB", upper: 98, price: 98 },
  { ...common, type: "FVG", remaining_bounds: { lower: 98, upper: 103 }, fill_status: "PARTIAL" },
  { ...common, type: "DR", equilibrium: 103 },
  { ...common, type: "fractal_high", price: 108, lower: 108 },
  { ...common, type: "fractal_low", price: 98, upper: 98, status: "swept", swept_at: candles[9].time },
];
const render = (pa: Element[] = [], notes: ChartDrawing[] = []) => snapshotSvg("NAS100", "H4", candles, pa, notes);
async function plot(svg: string) {
  return sharp(chartPng(svg)).extract({ left: 40, top: 110, width: 1020, height: 400 }).raw().toBuffer();
}

test("renders a bounded PNG with candle bodies and distinct plotted geometry for every overlay type", async () => {
  const png = chartPng(render());
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const { width, height } = await sharp(png).metadata();
  assert.ok(width! <= 1200 && height! > 400);
  const plain = await plot(render());
  const flat = candles.map(c => ({ ...c, open: c.close }));
  assert.ok(!plain.equals(await plot(snapshotSvg("NAS100", "H4", flat, [], []))), "candlestick bodies");
  for (const item of elements) assert.ok(!plain.equals(await plot(render([item]))), item.type);
  for (const item of drawings) assert.ok(!plain.equals(await plot(render([], [item]))), item.type);
});

test("only visible geometry is plotted and stored label text is escaped", async () => {
  const plain = await plot(render());
  const offscreen = [
    { ...span, type: "level", style: "solid", price: 20000 },
    { ...span, type: "level", style: "solid", price: 105, end_time: start - 1, start_time: start - 30000 },
    { ...base, type: "point", time: start - 30000, price: 105, kind: "A", label: "old" },
  ] satisfies ChartDrawing[];
  assert.ok(plain.equals(await plot(render([], offscreen))));
  for (const item of drawings) assert.ok(render([], [item]).includes("A&lt;&amp;B"));
  assert.ok(!render([], [{ ...span, type: "level", style: "solid", price: 101, color: 'url(https://example.org/image.svg)' }]).includes("url(https"));
  const pivot = elements.at(-1)!;
  const active = { ...pivot, status: "active", native_status: "ACTIVE", swept_at: null };
  assert.ok(!(await plot(render([pivot]))).equals(await plot(render([active]))), "swept fractal is visibly distinct");
});

test("a filled part of an FVG never projects across later candles", async () => {
  const later = (e: Element) => sharp(chartPng(render([e])))
    .extract({ left: 820, top: 110, width: 215, height: 390 }).raw().toBuffer();
  const partial = elements[2];
  const residual = { ...partial, upper: 103, lower: 98 };
  assert.ok((await later(partial)).equals(await later(residual)), "only residual bounds extend right");
  const filled = { ...partial, fill_status: "FILLED", remaining_bounds: null };
  assert.ok((await later(filled)).equals(await later({ ...filled, status: "invalidated" })), "no live band after full fill");
});
