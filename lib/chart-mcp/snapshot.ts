import "server-only";
import { chartPng } from "../chart-png";
import type { Timeframe } from "../candle-data";
import { INSTRUMENTS } from "../technical-analysis";
import { listDrawings } from "./drawings";
import { getCandles, getElements, MarketDataError, type ChartSymbol } from "./market";
import type { ChartDrawing } from "./model";
import { containingBarIndex, engineElementVisible, type ChartLayers } from "./chart-view";
import { placeChartLabels } from "./label-layout";
import { drawingColor, drawingTitle, formatDrawingPrice, tradePartStyle, wrapNoteLines } from "./style";
import { chartTheme, contrastLabel, labelBacking } from "./theme";

type Candle = Awaited<ReturnType<typeof getCandles>>["candles"][number];
type Element = Awaited<ReturnType<typeof getElements>>["elements"][number];

const left = 32, right = 1100, top = 58, bottom = 590;
const candleEdge = left + (right - left) * 0.8;
const labelLeft = Math.ceil(candleEdge + 12), labelRight = right - 4;
const labelWidth = labelRight - labelLeft;
type PendingLabel = {title:string; timeframe:Timeframe; color:string; lineY:number; desiredY:number};
const colors = {
  SNR: "#e2bd75", FVG: "#71cbbb", RB: "#86b8f1", DR: "#96a5ff",
  pivot: "#bba3ff", swept: "#78869b",
};
const escape = (value: string) => value.replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

// Conservative advances for the bundled 12px Noto Sans, including wide Cyrillic capitals.
function measure(value: string) {
  let width = 0;
  for (const c of value) {
    if (/[ il.':,!]/.test(c)) width += 4;
    else if (/[0-9_<>]/.test(c)) width += 7;
    else if (/[·]/u.test(c)) width += 4;
    else if (c === "&") width += 9;
    else if (/[WMЖШЩЮЫжшщюы—@]/u.test(c)) width += 13;
    else if (/[A-ZА-ЯЁmw]/u.test(c)) width += 10;
    else if (/[a-z0-9а-яё]/u.test(c)) width += 8;
    else width += 15;
  }
  return width;
}
function fitText(value: string, width: number, size: number) {
  const fits = (line:string) => measure(line) * size / 12 <= width;
  if (fits(value)) return value;
  const prefix: string[] = [];
  for (const c of value) {
    if (!fits(prefix.join("") + c + "…")) break;
    prefix.push(c);
  }
  return prefix.join("").trimEnd() + "…";
}
function text(x: number, y: number, content: string, color: string = chartTheme.text, size = 12, anchor = "start") {
  return `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" text-anchor="${anchor}">${escape(content)}</text>`;
}
function line(x1: number, y1: number, x2: number, y2: number, color: string, dash = "", weight = 1) {
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${weight}"${dash ? ` stroke-dasharray="${dash}"` : ""}/>`;
}

export function snapshotSvg(symbol: ChartSymbol, timeframe: Timeframe, candles: Candle[], elements: Element[], drawings: ChartDrawing[], layers: ChartLayers = "claude", showInactive = false, grid = false) {
  if (!candles.length) throw new MarketDataError("CANDLES_UNAVAILABLE", "No BID candles are available for the snapshot.");
  const first = candles[0], last = candles[candles.length - 1];
  const opens = candles.map(c => c.time);
  const step = (candleEdge - left) / candles.length;
  const x = (i: number) => left + step * (i + 0.5);
  const barX = new Map(candles.map((c, i) => [c.time, x(i)]));
  function anchorX(time: number) {
    const index = containingBarIndex(opens, time, timeframe);
    return index < 0 ? undefined : x(index);
  }
  // A horizontal span starting during a missing session begins at the next available bar.
  function spanX(time: number) {
    if (time < first.time) return left;
    const contained = anchorX(time);
    if (contained !== undefined) return contained;
    const next = opens.findIndex(open => open >= time);
    return next < 0 ? undefined : x(next);
  }

  const low = Math.min(...candles.map(c => c.low)), high = Math.max(...candles.map(c => c.high));
  const padding = Math.max((high - low) * 0.08, Math.abs(high) * 0.0001, 10 ** -INSTRUMENTS[symbol].precision);
  const floor = low - padding, ceiling = high + padding;
  const y = (price: number) => top + (ceiling - price) / (ceiling - floor) * (bottom - top);
  const visible = (price: number) => price >= floor && price <= ceiling;
  const fmt = (price: number) => price.toFixed(INSTRUMENTS[symbol].precision);
  const priceLine = (x1: number, x2: number, price: number, color: string, dash = "", weight = 1) =>
    visible(price) ? line(x1, y(price), x2, y(price), color, dash, weight) : "";
  function band(x1: number, x2: number, lower: number, upper: number, color: string, fill: number, borderOpacity = 1, dash = "") {
    if (lower > ceiling || upper < floor || x2 < x1) return "";
    if (upper === lower) return borderOpacity ? priceLine(x1, x2, lower, color, dash) : "";
    // Keep off-screen edges beyond the clipping rectangle rather than inventing a boundary on the axis.
    const a = Math.max(top - 2, y(upper)), b = Math.min(bottom + 2, y(lower));
    const border = borderOpacity ? ` stroke="${color}" stroke-width="1" stroke-opacity="${borderOpacity}"` : "";
    return `<rect x="${x1}" y="${a}" width="${x2 - x1}" height="${b - a}" fill="${color}" fill-opacity="${fill}"${border}${dash ? ` stroke-dasharray="${dash}"` : ""}/>`;
  }
  function triangle(xx: number, price: number, highPivot: boolean, color: string) {
    if (!visible(price)) return "";
    const dy = highPivot ? -1 : 1;
    return `<path d="M${xx} ${y(price) + 2 * dy}l-4 ${6 * dy}h8Z" fill="${color}"/>`;
  }
  const occupied: {left:number; right:number; top:number; bottom:number}[] = [];
  const pending: PendingLabel[] = [];
  function addLabel(d: ChartDrawing, price:number, title:string, color:string) {
    if (!visible(price)) return;
    const lineY = y(price);
    pending.push({title, color, lineY, desiredY:lineY - 4, timeframe:d.anchor_timeframe ?? d.timeframe});
  }
  function noteBox(xx: number, yy: number, value: string, color: string, anchorTf:Timeframe) {
    const maxWidth = 220, padding = 8, rowHeight = 16;
    const lines = wrapNoteLines(value, maxWidth - 2 * padding, measure);
    const maxRows = Math.floor((bottom - top - 2 * padding - 14) / rowHeight);
    if (lines.length > maxRows) {
      lines.length = maxRows;
      const tail = Array.from(lines[maxRows - 1]);
      while (measure(tail.join("") + "…") > maxWidth - 2 * padding) tail.pop();
      lines[maxRows - 1] = tail.join("") + "…";
    }
    const width = Math.min(maxWidth, 2 * padding + Math.max(24, ...lines.map(measure)));
    const height = lines.length * rowHeight + 2 * padding + 14;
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
    const backing = labelBacking(color);
    return line(xx, yy, edge, clamp(yy, y1, y1 + height), color) + `<circle cx="${xx}" cy="${yy}" r="2.5" fill="${color}"/>` +
      `<rect x="${x1}" y="${y1}" width="${width}" height="${height}" rx="4" fill="${backing}" stroke="${color}"/>` +
      text(x1 + padding, y1 + padding + 9, anchorTf, contrastLabel(backing), 9) +
      lines.map((value, i) => text(x1 + padding, y1 + padding + 26 + i * rowHeight, value, color)).join("");
  }

  const svg = [`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="640" viewBox="0 0 1200 640">
<defs><clipPath id="plot"><rect x="${left}" y="${top}" width="${right-left}" height="${bottom-top}"/></clipPath></defs>
<rect width="1200" height="640" fill="${chartTheme.background}"/><g font-family="Noto Sans" fill="${chartTheme.text}">`];
  const lastColor = last.close >= last.open ? chartTheme.up : chartTheme.down;
  svg.push(text(left, 33, `${symbol} · ${timeframe}`, chartTheme.text, 16),
    text(left + 160, 33, `O ${fmt(last.open)}    H ${fmt(last.high)}    L ${fmt(last.low)}    C ${fmt(last.close)}`, lastColor, 12),
    `<g opacity="0.04">${text((left + right) / 2, (top + bottom) / 2 + 18, `${symbol} · ${timeframe}`, "#FFFFFF", 64, "middle")}</g>`);
  for (let i = 0; i <= 6; i++) {
    const yy = top + (bottom - top) * i / 6;
    if (grid) svg.push(line(left, yy, right, yy, chartTheme.grid));
    if (Math.abs(yy - y(last.close)) >= 17) {
      svg.push(text(right + 8, yy + 4, fmt(ceiling - (ceiling - floor) * i / 6), chartTheme.axis, 12));
    }
  }
  const tickCount = Math.min(6, candles.length);
  for (let i = 0; i < tickCount; i++) {
    const idx = Math.round(i * (candles.length - 1) / Math.max(1, tickCount - 1));
    const stamp = new Date(candles[idx].time * 1000).toISOString();
    const label = timeframe === "H4" || timeframe === "H1" ? stamp.slice(5, 16).replace("T", " ") : stamp.slice(0, 10);
    if (grid) svg.push(line(x(idx), top, x(idx), bottom, chartTheme.grid));
    svg.push(text(x(idx), bottom + 20, label, chartTheme.axis, 11, i === 0 ? "start" : i === tickCount - 1 ? "end" : "middle"));
  }

  svg.push('<g clip-path="url(#plot)">');
  const pivots: string[] = [];
  for (const e of layers === "claude" ? [] : elements) {
    if (e.time > last.time || !engineElementVisible(e, showInactive)) continue;
    if (e.type === "fractal_high" || e.type === "fractal_low") {
      const anchor = barX.get(e.time);
      if (anchor !== undefined) pivots.push(triangle(anchor, e.price ?? e.lower, e.type === "fractal_high",
        e.status === "swept" ? colors.swept : colors.pivot));
      continue;
    }
    const active = (e.status === "active" || e.status === "tested") &&
      (e.type !== "FVG" || (e.fill_status !== "FILLED" && e.remaining_bounds != null));
    const x1 = spanX(e.time);
    if (x1 === undefined) continue;
    // Only active bands extend to the right. Other states retain their formation footprint.
    if (!active && e.confirmed_at < first.time) continue;
    const x2 = active ? candleEdge : Math.min(candleEdge, Math.max(x1 + 2, spanX(e.confirmed_at) ?? candleEdge));
    const color = colors[e.type];
    const bounds = active && e.type === "FVG" && e.remaining_bounds ? e.remaining_bounds : e;
    const fill = active ? (e.type === "FVG" ? 0.11 : 0.048) : 0;
    svg.push(band(x1, x2, bounds.lower, bounds.upper, color, fill, 1, active ? "" : "2 4"));
    if (e.type === "DR" && e.equilibrium != null) svg.push(priceLine(x1, x2, e.equilibrium, color, "5 4"));
  }
  const notes: {drawing:Extract<ChartDrawing, {type:"note"}>; xx:number}[] = [];
  const plans: Extract<ChartDrawing, {type:"trade_plan"}>[] = [];
  const zones: {drawing:Extract<ChartDrawing, {type:"zone"}>; x1:number}[] = [];
  const planFills: string[] = [], drawingLines: string[] = [];
  for (const d of layers === "engine" ? [] : drawings) {
    if (d.symbol !== symbol || (d.visible_on && !d.visible_on.includes(timeframe))) continue;
    if (d.type === "point" || d.type === "note") {
      const xx = anchorX(d.anchor_time ?? d.time);
      if (xx === undefined || !visible(d.price)) continue;
      if (d.type === "note") {
        notes.push({drawing:d, xx});
        continue;
      }
      const color = drawingColor(d);
      if (d.kind === "fractal_high" || d.kind === "fractal_low") pivots.push(triangle(xx, d.price, d.kind === "fractal_high", color));
      else pivots.push(`<circle cx="${xx}" cy="${y(d.price)}" r="3" fill="${color}"/>`);
      addLabel(d, d.price, drawingTitle(d), color);
      continue;
    }
    if (d.type === "trade_plan") {
      const x1 = spanX(d.anchor_time ?? d.time);
      if (x1 === undefined) continue;
      plans.push(d);
      for (const part of ["stop", "target", "entry"] as const) {
        const { color, title } = tradePartStyle(d, part), price = d[part];
        if (part !== "entry") {
          const fill = part === "stop" ? chartTheme.down : chartTheme.up;
          planFills.push(band(x1, right, Math.min(price, d.entry), Math.max(price, d.entry), fill, 0.12, 0));
        }
        drawingLines.push(priceLine(x1, right, price, color));
        addLabel(d,price,title,color);
      }
      continue;
    }
    const end = d.anchor_end_time ?? d.end_time;
    if (end !== undefined && end < first.time) continue;
    const x1 = spanX(d.anchor_time ?? d.start_time);
    if (x1 === undefined) continue;
    const color = drawingColor(d);
    if (d.type === "level") {
      drawingLines.push(priceLine(x1, right, d.price, color, d.style === "dashed" ? "6 4" : ""));
      addLabel(d,d.price,drawingTitle(d),color);
    } else if (d.type === "zone") {
      if (d.top < floor || d.bottom > ceiling) continue;
      svg.push(band(x1, right, d.bottom, d.top, color, 0.18, 0.4));
      zones.push({drawing:d, x1});
    } else {
      svg.push(band(x1, right, d.low, d.high, color, 0.18, 0.4));
      drawingLines.push(priceLine(x1, right, d.eq, color, "6 4"));
      addLabel(d,d.high,drawingTitle(d),color);
      addLabel(d,d.eq,"EQ 0.5 · " + formatDrawingPrice(symbol, d.eq),color);
    }
  }
  svg.push(planFills.join(""), priceLine(left, right, last.close, lastColor, "3 3"), drawingLines.join(""));
  candles.forEach((c, i) => {
    const color = c.close >= c.open ? chartTheme.up : chartTheme.down;
    const w = clamp(step * 0.67, 0.7, 18);
    svg.push(line(x(i), y(c.high), x(i), y(c.low), color),
      `<rect x="${x(i) - w / 2}" y="${y(Math.max(c.open, c.close))}" width="${w}" height="${Math.max(1, Math.abs(y(c.close) - y(c.open)))}" fill="${color}"/>`);
  });
  const labels: string[] = [], leaders: string[] = [], thesisCards: string[] = [];
  let cardY = top + 3, shownPlans = 0;
  const maxCardBottom = top + (bottom - top) * 0.4;
  for (const plan of [...plans].reverse()) {
    const lines = wrapNoteLines(plan.thesis, labelWidth - 16, measure);
    const rows = Math.min(lines.length, 5, Math.floor((maxCardBottom - cardY - 26) / 15));
    if (rows < 1) break;
    const height = 26 + rows * 15;
    const content = lines.slice(0, rows);
    if (rows < lines.length) content[rows - 1] = fitText(content[rows - 1] + "…", labelWidth - 16, 12);
    const anchorTf = plan.anchor_timeframe ?? plan.timeframe;
    thesisCards.push(`<g data-thesis-card=""><rect x="${labelLeft}" y="${cardY}" width="${labelWidth}" height="${height}" rx="4" fill="${chartTheme.background}" stroke="${chartTheme.grid}"/>` +
      text(labelLeft + 8, cardY + 15, "Тезис · RR " + Number(plan.rr.toFixed(2)), chartTheme.axis, 11) +
      text(labelRight - 8, cardY + 15, anchorTf, chartTheme.axis, 9, "end") +
      content.map((value,i) => text(labelLeft + 8, cardY + 33 + i * 15, value)).join("") + "</g>");
    occupied.push({left:labelLeft, right:labelRight, top:cardY, bottom:cardY + height});
    cardY += height + 4;
    shownPlans++;
  }
  if (shownPlans < plans.length) {
    thesisCards.push(text(labelRight - 4, cardY + 10, "Ещё тезисов: " + (plans.length - shownPlans), chartTheme.axis, 10, "end"));
    cardY += 17;
  }
  const zoneLabels: string[] = [];
  for (const {drawing:zone, x1} of zones) {
    const anchorTf = zone.anchor_timeframe ?? zone.timeframe;
    const startX = x1 + 6, available = right - 6 - startX;
    const title = drawingTitle(zone);
    const rows = measure(title) + 29 <= available ? [title] : wrapNoteLines(title, available - 29, measure);
    const width = Math.max(...rows.map(measure)) + 29, height = rows.length * 15;
    const zoneTop = Math.max(top, y(zone.top)), zoneBottom = Math.min(bottom, y(zone.bottom));
    // Center the label on very thin zones. In a taller zone, start just inside the top edge.
    const firstY = clamp(Math.min(zoneTop + 3, (zoneTop + zoneBottom - height) / 2), top, bottom - height);
    let xx = startX, yy = firstY;
    for (const box of occupied) {
      if (xx + width <= box.left || xx >= box.right || yy + height <= box.top || yy >= box.bottom) continue;
      if (box.bottom + height + 2 <= zoneBottom) yy = box.bottom + 2;
      else if (box.right + width + 3 <= right) xx = box.right + 3;
    }
    occupied.push({left:xx, right:xx + width, top:yy, bottom:yy + height});
    zoneLabels.push(`<g data-zone-label=""><rect x="${xx - 2}" y="${yy}" width="${width}" height="${height}" rx="2" fill="${chartTheme.background}"/>` +
      rows.map((value,i) => text(xx, yy + 12 + 15 * i, value)).join("") +
      text(xx + measure(rows[0]) + 5, yy + 12, anchorTf, chartTheme.text, 9) + "</g>");
  }
  const reserved = occupied.filter(box => box.right > labelLeft && box.left < labelRight)
    .map(box => ({top:-box.bottom - 13, bottom:5 - box.top}));
  // Lay out upwards first so the caption stays above its price line when there is room.
  const placed = placeChartLabels(pending.map(label => ({...label,desiredY:-label.desiredY})),
    {top:4 - bottom, bottom:-cardY - 12}, 16, reserved);
  for (const label of placed) {
    const {color, lineY} = label, baseline = -label.baseline;
    if (Math.abs(baseline + label.desiredY) > 0.5) {
      leaders.push(`<g data-leader="">${line(candleEdge + 1, lineY, labelLeft, baseline - 3, color, "", 0.8)}</g>`);
    }
    const labelTop = baseline - 11;
    occupied.push({left:labelLeft, right:labelRight, top:labelTop, bottom:baseline + 3});
    const backing = labelBacking(color);
    // Preserve the complete role and price even when a long optional comment is shortened.
    const roleTitle = /^[ABC] — [^·]+/u.exec(label.title)?.[0].trimEnd();
    const shortened = fitText(label.title, labelWidth - 30, 12);
    const title = roleTitle && !shortened.startsWith(roleTitle) ? roleTitle : shortened;
    labels.push(`<g data-line-label=""><rect x="${labelLeft}" y="${labelTop}" width="${labelWidth}" height="14" fill="${backing}"/>` +
      text(labelRight - 26, baseline, title, color, 12, "end") +
      text(labelRight - 3, baseline, label.timeframe, backing === chartTheme.background ? chartTheme.axis : contrastLabel(backing), 9, "end") + "</g>");
  }
  const cards = notes.map(({drawing:d,xx}) => noteBox(xx, y(d.price), d.text, drawingColor(d), d.anchor_timeframe ?? d.timeframe));
  svg.push(pivots.join(""), leaders.join(""), zoneLabels.join(""), cards.join(""), thesisCards.join(""), labels.join(""), "</g>");
  const closeText = fmt(last.close), closeY = y(last.close);
  svg.push(`<rect x="${right}" y="${closeY - 10}" width="${measure(closeText) + 16}" height="20" fill="${lastColor}"/>`,
    text(right + 8, closeY + 4, closeText, contrastLabel(lastColor)));
  if (placed.length < pending.length) svg.push(text(1168, 626, "Ещё подписей: " + (pending.length - placed.length), chartTheme.axis, 11, "end"));
  svg.push("</g></svg>");
  return svg.join("");
}

export async function getChartSnapshot(symbol: ChartSymbol, timeframe: Timeframe, limit = 150, layers:ChartLayers = "claude", showInactive = false, grid = false): Promise<Buffer> {
  const [history, pa, drawings] = await Promise.all([
    getCandles(symbol, timeframe, limit),
    layers === "claude" ? undefined : getElements(symbol, timeframe),
    layers === "engine" ? [] : listDrawings(symbol, timeframe),
  ]);
  return chartPng(snapshotSvg(symbol, timeframe, history.candles, pa?.elements ?? [], drawings, layers, showInactive, grid));
}
