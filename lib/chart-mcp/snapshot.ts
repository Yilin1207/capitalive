import "server-only";
import { chartPng } from "../chart-png";
import type { Timeframe } from "../candle-data";
import { INSTRUMENTS } from "../technical-analysis";
import { listDrawings } from "./drawings";
import { getCandles, getElements, MarketDataError, type ChartSymbol } from "./market";
import type { ChartDrawing } from "./model";
import { drawingColor, drawingTitle, formatDrawingPrice, tradePartStyle, wrapNoteLines } from "./style";

type Candle = Awaited<ReturnType<typeof getCandles>>["candles"][number];
type Element = Awaited<ReturnType<typeof getElements>>["elements"][number];

const left = 32, right = 1100, top = 86, bottom = 556;
const colors = {
  SNR: "#e2bd75", FVG: "#71cbbb", RB: "#86b8f1", DR: "#96a5ff",
  pivot: "#bba3ff", swept: "#78869b", claude: "#d6acff", text: "#b7c7dc",
};
const escape = (value: string) => value.replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

function text(x: number, y: number, content: string, color = colors.text, size = 12, anchor = "start") {
  return `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" text-anchor="${anchor}">${escape(content)}</text>`;
}
function line(x1: number, y1: number, x2: number, y2: number, color: string, dash = "", weight = 1) {
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${weight}"${dash ? ` stroke-dasharray="${dash}"` : ""}/>`;
}

export function snapshotSvg(symbol: ChartSymbol, timeframe: Timeframe, candles: Candle[], elements: Element[], drawings: ChartDrawing[]) {
  if (!candles.length) throw new MarketDataError("CANDLES_UNAVAILABLE", "No BID candles are available for the snapshot.");
  const first = candles[0], last = candles[candles.length - 1];
  const step = (right - left) / candles.length;
  const x = (i: number) => left + step * (i + 0.5);
  const barX = new Map(candles.map((c, i) => [c.time, x(i)]));
  // All positions use the same ordinal bar scale, including weekends and missing bars.
  function timeX(time: number) {
    if (time < first.time) return left;
    if (time > last.time) return right;
    const exact = barX.get(time);
    if (exact !== undefined) return exact;
    const next = candles.findIndex(c => c.time > time);
    return x(next - 1) + step * (time - candles[next - 1].time) / (candles[next].time - candles[next - 1].time);
  }

  const low = Math.min(...candles.map(c => c.low)), high = Math.max(...candles.map(c => c.high));
  const padding = Math.max((high - low) * 0.08, Math.abs(high) * 0.0001, 10 ** -INSTRUMENTS[symbol].precision);
  const floor = low - padding, ceiling = high + padding;
  const y = (price: number) => top + (ceiling - price) / (ceiling - floor) * (bottom - top);
  const visible = (price: number) => price >= floor && price <= ceiling;
  const fmt = (price: number) => price.toFixed(INSTRUMENTS[symbol].precision);
  const priceLine = (x1: number, x2: number, price: number, color: string, dash = "", weight = 1) =>
    visible(price) ? line(x1, y(price), x2, y(price), color, dash, weight) : "";
  function band(x1: number, x2: number, lower: number, upper: number, color: string, fill: number, dash = "") {
    if (lower > ceiling || upper < floor || x2 < x1) return "";
    if (upper === lower) return priceLine(x1, x2, lower, color, dash, 1.5);
    // Keep off-screen edges beyond the clipping rectangle rather than inventing a boundary on the axis.
    const a = Math.max(top - 2, y(upper)), b = Math.min(bottom + 2, y(lower));
    return `<rect x="${x1}" y="${a}" width="${x2 - x1}" height="${Math.max(1, b - a)}" fill="${color}" fill-opacity="${fill}" stroke="${color}"${dash ? ` stroke-dasharray="${dash}"` : ""}/>`;
  }
  function triangle(xx: number, price: number, highPivot: boolean, color: string) {
    if (!visible(price)) return "";
    const dy = highPivot ? -1 : 1;
    return `<path d="M${xx} ${y(price) + 2 * dy}l-4 ${6 * dy}h8Z" fill="${color}"/>`;
  }
  const occupied: {left:number; right:number; top:number; bottom:number}[] = [];
  function tag(xx: number, price: number, value: string, color: string, alignRight = true, offsetY = -4) {
    if (!visible(price)) return "";
    const tx = alignRight ? xx - 4 : xx + 4;
    const baseline = clamp(y(price) + offsetY, top + 13, bottom - 2);
    const width = Math.min(right - left, Array.from(value).length * 12);
    occupied.push({left:alignRight ? tx - width : tx, right:alignRight ? tx : tx + width, top:baseline - 13, bottom:baseline + 3});
    return `<g stroke="#101a29" stroke-width="3" stroke-linejoin="round" paint-order="stroke">${text(tx, baseline, value, color, 11, alignRight ? "end" : "start")}</g>`;
  }
  function noteBox(xx: number, yy: number, value: string, color: string) {
    const maxWidth = 220, padding = 8, rowHeight = 16;
    // Conservative advances for the bundled 12px Noto Sans, including wide Cyrillic capitals.
    function measure(line: string) {
      let width = 0;
      for (const c of line) {
        if (/[ il.':,!]/.test(c)) width += 4;
        else if (/[a-vxyz0-9а-яё]/u.test(c) && !/[mжшщюы]/u.test(c)) width += 9;
        else width += 15;
      }
      return width;
    }
    const lines = wrapNoteLines(value, maxWidth - 2 * padding, measure);
    const maxRows = Math.floor((bottom - top - 2 * padding) / rowHeight);
    if (lines.length > maxRows) {
      lines.length = maxRows;
      const tail = Array.from(lines[maxRows - 1]);
      while (measure(tail.join("") + "…") > maxWidth - 2 * padding) tail.pop();
      lines[maxRows - 1] = tail.join("") + "…";
    }
    const width = Math.min(maxWidth, 2 * padding + Math.max(...lines.map(measure)));
    const height = lines.length * rowHeight + 2 * padding;
    const x1 = xx + width + 8 <= right ? xx + 8 : xx - width - 8;
    const preferred = clamp(yy - height / 2, top + 1, bottom - height - 1);
    // Place the card in the nearest free vertical interval beside its anchor.
    const obstacles = occupied.filter(box => box.left <= x1 + width && box.right >= x1).sort((a, b) => a.top - b.top);
    let freeTop = top + 1;
    const positions: number[] = [];
    for (const box of obstacles) {
      if (box.top - 4 - freeTop >= height) positions.push(clamp(preferred, freeTop, box.top - 4 - height));
      freeTop = Math.max(freeTop, box.bottom + 4);
    }
    if (bottom - 1 - freeTop >= height) positions.push(clamp(preferred, freeTop, bottom - 1 - height));
    const y1 = positions.sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred))[0] ?? preferred;
    occupied.push({left:x1, right:x1 + width, top:y1, bottom:y1 + height});
    const edge = x1 > xx ? x1 : x1 + width;
    return line(xx, yy, edge, clamp(yy, y1, y1 + height), color) + `<circle cx="${xx}" cy="${yy}" r="2.5" fill="${color}"/>` +
      `<rect x="${x1}" y="${y1}" width="${width}" height="${height}" rx="4" fill="#172235" stroke="${color}"/>` +
      lines.map((value, i) => text(x1 + padding, y1 + padding + 12 + i * rowHeight, value, color)).join("");
  }

  const svg = [`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="640" viewBox="0 0 1200 640">
<defs><clipPath id="plot"><rect x="${left}" y="${top}" width="${right-left}" height="${bottom-top}"/></clipPath></defs>
<rect width="1200" height="640" fill="#101a29"/><g font-family="Noto Sans" fill="${colors.text}">`];
  svg.push(text(left, 34, `${symbol}   ${timeframe}   ·   BID`, "#f2f6fc", 25),
    text(1168, 33, "CAPITALIVE   /   CAPITAL.COM", "#81dbc1", 13, "end"),
    text(left, 64, `${candles.length} bars   ·   ${new Date(last.time * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC   ·   ${last.is_closed ? "Closed" : "Forming"}`),
    text(1168, 64, `O  ${fmt(last.open)}     H  ${fmt(last.high)}     L  ${fmt(last.low)}     C  ${fmt(last.close)}`, colors.text, 13, "end"));
  for (let i = 0; i <= 6; i++) {
    const yy = top + (bottom - top) * i / 6;
    svg.push(line(left, yy, right, yy, "#28364a"), text(right + 12, yy + 4, fmt(ceiling - (ceiling - floor) * i / 6)));
  }
  const tickCount = Math.min(6, candles.length);
  for (let i = 0; i < tickCount; i++) {
    const idx = Math.round(i * (candles.length - 1) / Math.max(1, tickCount - 1));
    const stamp = new Date(candles[idx].time * 1000).toISOString();
    const label = timeframe === "H4" || timeframe === "H1" ? stamp.slice(5, 16).replace("T", " ") : stamp.slice(0, 10);
    svg.push(line(x(idx), top, x(idx), bottom, "#1c2a3b"),
      text(x(idx), bottom + 20, label, colors.text, 11, i === 0 ? "start" : i === tickCount - 1 ? "end" : "middle"));
  }

  svg.push('<g clip-path="url(#plot)">');
  const pivots: string[] = [];
  for (const e of elements) {
    if (e.time > last.time) continue;
    if (e.type === "fractal_high" || e.type === "fractal_low") {
      const anchor = barX.get(e.time);
      if (anchor !== undefined) pivots.push(triangle(anchor, e.price ?? e.lower, e.type === "fractal_high",
        e.status === "swept" ? colors.swept : colors.pivot));
      continue;
    }
    const active = (e.status === "active" || e.status === "tested") &&
      (e.type !== "FVG" || (e.fill_status !== "FILLED" && e.remaining_bounds != null));
    const x1 = timeX(e.time);
    // Only active bands extend to the right. Other states retain their formation footprint.
    if (!active && e.confirmed_at < first.time) continue;
    const x2 = active ? right : Math.min(right, Math.max(x1 + 2, timeX(e.confirmed_at)));
    const color = colors[e.type];
    const bounds = active && e.type === "FVG" && e.remaining_bounds ? e.remaining_bounds : e;
    const fill = active ? (e.type === "FVG" ? 0.11 : 0.048) : 0;
    svg.push(band(x1, x2, bounds.lower, bounds.upper, color, fill, active ? "" : "2 4"));
    if (e.type === "DR" && e.equilibrium != null) svg.push(priceLine(x1, x2, e.equilibrium, color, "5 4"));
  }
  const labels: string[] = [];
  const notes: Extract<ChartDrawing, {type:"note"}>[] = [];
  for (const d of drawings) {
    if (d.type === "point" || d.type === "note" || d.type === "trade_plan") {
      const xx = barX.get(d.time);
      if (xx === undefined) continue;
      if (d.type === "note") {
        if (visible(d.price)) notes.push(d);
        continue;
      }
      if (d.type === "point") {
        if (!visible(d.price)) continue;
        const color = drawingColor(d);
        if (d.kind === "fractal_high" || d.kind === "fractal_low") pivots.push(triangle(xx, d.price, d.kind === "fractal_high", color));
        else pivots.push(`<circle cx="${xx}" cy="${y(d.price)}" r="3" fill="${color}"/>`);
        labels.push(tag(xx, d.price, drawingTitle(d), color, xx > (right + left) / 2));
      } else {
        const length = clamp(step * 12, 70, 180);
        const x1 = xx + length <= right ? xx : Math.max(left, xx - length);
        const x2 = x1 === xx ? Math.min(right, xx + length) : xx;
        for (const part of ["stop", "target", "entry"] as const) {
          const { color, title } = tradePartStyle(d, part);
          const price = d[part];
          if (part !== "entry") svg.push(band(x1, x2, Math.min(price, d.entry), Math.max(price, d.entry), color, 0.16));
          else svg.push(priceLine(x1, x2, price, color));
          labels.push(tag(x2, price, title, color));
        }
        const thesis = Array.from(d.thesis.replace(/\s+/g, " "));
        const summary = thesis.length > 52 ? thesis.slice(0, 51).join("") + "…" : thesis.join("");
        labels.push(tag(x2, d.entry, `RR ${Number(d.rr.toFixed(2))} · ${summary}`, colors.text, true, 14));
      }
      continue;
    }
    if (d.start_time > last.time || (d.end_time !== undefined && d.end_time < first.time)) continue;
    const x1 = timeX(d.start_time), x2 = d.end_time === undefined ? right : timeX(d.end_time);
    const color = drawingColor(d);
    if (d.type === "level") {
      svg.push(priceLine(x1, x2, d.price, color, d.style === "dashed" ? "6 4" : ""));
      labels.push(tag(x2, d.price, drawingTitle(d), color));
    } else if (d.type === "zone") {
      svg.push(band(x1, x2, d.bottom, d.top, color, 0.16));
      labels.push(tag(x2, d.top, drawingTitle(d), color));
    } else {
      svg.push(band(x1, x2, d.low, d.high, color, 0.16), priceLine(x1, x2, d.eq, color, "6 4"));
      labels.push(tag(x2, d.high, drawingTitle(d), color), tag(x2, d.eq, "EQ " + formatDrawingPrice(symbol, d.eq), color));
    }
  }
  candles.forEach((c, i) => {
    const color = !c.is_closed ? "#edbd64" : c.close >= c.open ? "#44d8b2" : "#ef8491";
    const w = clamp(step * 0.67, 0.7, 18);
    svg.push(line(x(i), y(c.high), x(i), y(c.low), color),
      `<rect x="${x(i) - w / 2}" y="${y(Math.max(c.open, c.close))}" width="${w}" height="${Math.max(1, Math.abs(y(c.close) - y(c.open)))}" fill="${color}"/>`);
  });
  const cards = notes.map(note => noteBox(barX.get(note.time)!, y(note.price), note.text, drawingColor(note)));
  svg.push(pivots.join(""), cards.join(""), labels.join(""), "</g>");
  const legend = [
    [left, "SNR", colors.SNR], [99, "FVG", colors.FVG], [169, "RB", colors.RB], [225, "DR / EQ", colors.DR],
    [320, "Fractal", colors.pivot], [414, "Swept", colors.swept], [509, "Claude drawings", colors.claude],
  ] as const;
  for (const [xx, name, color] of legend) svg.push(line(xx, 607, xx + 14, 607, color, "", 3), text(xx + 20, 611, name));
  svg.push(text(1168, 611, "Dotted PA bands mark non-active formations", colors.text, 12, "end"), "</g></svg>");
  return svg.join("");
}

export async function getChartSnapshot(symbol: ChartSymbol, timeframe: Timeframe, limit = 150): Promise<Buffer> {
  // The underlying history cache coalesces provider windows shared by candles and PA.
  const [history, pa, drawings] = await Promise.all([
    getCandles(symbol, timeframe, limit), getElements(symbol, timeframe), listDrawings(symbol, timeframe),
  ]);
  return chartPng(snapshotSvg(symbol, timeframe, history.candles, pa.elements, drawings));
}
