import type { IChartApi, IPrimitivePaneRenderer, ISeriesApi, ISeriesPrimitive, UTCTimestamp } from "lightweight-charts";
import type { CandleResponse } from "@/lib/candle-data";
import type { ChartDrawing } from "@/lib/chart-mcp/model";
import { drawingColor, drawingTitle, formatDrawingPrice, tradePartStyle, wrapNoteLines } from "@/lib/chart-mcp/style";

const textBackground = "#131d2d";
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
type Bounds = { left: number; right: number; top: number; bottom: number };

function paintNote(ctx: CanvasRenderingContext2D, width: number, height: number, anchor: number, at: number, text: string, color: string, occupied: Bounds[]) {
  const padding = 8, leading = 16;
  const maxWidth = Math.min(220, width - 8);
  if (maxWidth <= padding * 2 || height < leading + padding * 2) return;
  ctx.save();
  ctx.font = "12px system-ui, sans-serif";
  const measure = (line: string) => ctx.measureText(line).width;
  const lines = wrapNoteLines(text, maxWidth - padding * 2, measure);
  const visible = lines.slice(0, Math.max(1, Math.floor((height - padding * 2) / leading)));
  if (visible.length < lines.length) visible[visible.length - 1] += "…";
  const cardWidth = Math.min(maxWidth, Math.ceil(Math.max(...visible.map(measure))) + padding * 2);
  const cardHeight = visible.length * leading + padding * 2;
  const candidates = [];
  for (const y of [at - cardHeight, at + 8]) {
    for (const x of [anchor + 8, anchor - 8 - cardWidth]) {
      const left = clamp(x, 0, width - cardWidth), top = clamp(y, 0, height - cardHeight);
      const right = left + cardWidth, bottom = top + cardHeight;
      const overlap = occupied.reduce((sum, box) => sum +
        Math.max(0, Math.min(right, box.right) - Math.max(left, box.left)) *
        Math.max(0, Math.min(bottom, box.bottom) - Math.max(top, box.top)), 0);
      candidates.push({ left, top, right, bottom, overlap, shift: Math.abs(x - left) + Math.abs(y - top) });
    }
  }
  const best = candidates.sort((a, b) => a.overlap - b.overlap || a.shift - b.shift)[0];
  const { left, top } = best;
  occupied.push(best);
  ctx.fillStyle = textBackground;
  ctx.fillRect(left, top, cardWidth, cardHeight);
  ctx.strokeStyle = color;
  ctx.strokeRect(left + 0.5, top + 0.5, cardWidth - 1, cardHeight - 1);
  ctx.beginPath();
  ctx.moveTo(anchor, at);
  ctx.lineTo(clamp(anchor, left, left + cardWidth), clamp(at, top, top + cardHeight));
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(anchor, at, 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#e7edf6";
  visible.forEach((line, i) => ctx.fillText(line, left + padding, top + padding + 12 + i * leading, cardWidth - padding * 2));
  ctx.restore();
}

export function claudePrimitive(chart: IChartApi, series: ISeriesApi<"Candlestick">, data: CandleResponse, drawings: ChartDrawing[]): ISeriesPrimitive {
  const first = Date.parse(data.candles[0].time) / 1000;
  const last = Date.parse(data.candles[data.candles.length - 1].time) / 1000;
  function renderer(foreground: boolean): IPrimitivePaneRenderer {
    return { draw(target) {
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
        if (series.priceToCoordinate(0) === null || width < 12) return;
        const scale = chart.timeScale();
        const x = (time: number) => scale.timeToCoordinate(time as UTCTimestamp);
        const y = (price: number) => series.priceToCoordinate(price)!;
        ctx.save();
        ctx.font = "600 11px system-ui, sans-serif";
        ctx.lineWidth = 1;
        function line(left: number, right: number, at: number, color: string, dashed = false) {
          if (foreground) return;
          const pixel = Math.floor(at) + 0.5;
          ctx.strokeStyle = color;
          ctx.setLineDash(dashed ? [6, 4] : []);
          ctx.beginPath();
          ctx.moveTo(left, pixel);
          ctx.lineTo(right, pixel);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        const tags: { text: string; right: number; at: number; color: string }[] = [];
        const notes: { anchor: number; at: number; text: string; color: string }[] = [];
        function tag(text: string, right: number, at: number, color: string) {
          if (foreground && at >= 0 && at <= height) tags.push({text, right, at, color});
        }
        function band(left: number, right: number, a: number, b: number, color: string) {
          if (foreground) return;
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.17;
          ctx.fillRect(left, Math.min(a, b), right - left, Math.abs(a - b));
          ctx.globalAlpha = 1;
          line(left, right, a, color);
          line(left, right, b, color);
        }
        for (const d of drawings) {
          const anchor = x("time" in d ? d.time : Math.max(first, d.start_time));
          if (anchor === null) continue;
          if (d.type === "point" || d.type === "note") {
            if (!foreground || anchor < 0 || anchor > width) continue;
            const at = y(d.price);
            if (at < 0 || at > height) continue;
            const color = drawingColor(d);
            if (d.type === "note") {
              notes.push({anchor, at, text: d.text, color});
              continue;
            }
            ctx.fillStyle = color;
            ctx.beginPath();
            if (d.kind === "fractal_high" || d.kind === "fractal_low") {
              const offset = d.kind === "fractal_high" ? -8 : 8;
              ctx.moveTo(anchor, at);
              ctx.lineTo(anchor - 5, at + offset);
              ctx.lineTo(anchor + 5, at + offset);
              ctx.closePath();
            } else {
              ctx.arc(anchor, at, 4, 0, Math.PI * 2);
            }
            ctx.fill();
            const title = drawingTitle(d);
            tag(title, Math.min(width, anchor + 14 + ctx.measureText(title).width), at, color);
            continue;
          }
          if (d.type === "trade_plan") {
            if (anchor < 0 || anchor > width) continue;
            const length = Math.min(200, Math.max(150, scale.options().barSpacing * 12));
            const left = anchor + length > width ? Math.max(0, anchor - length) : anchor;
            const right = left === anchor ? Math.min(width, anchor + length) : anchor;
            const entry = y(d.entry), take = y(d.target), stop = y(d.stop);
            const targetStyle = tradePartStyle(d, "target"), stopStyle = tradePartStyle(d, "stop");
            band(left, right, entry, take, targetStyle.color);
            band(left, right, entry, stop, stopStyle.color);
            for (const part of ["entry", "target", "stop"] as const) {
              const {color, title} = tradePartStyle(d, part);
              line(left, right, y(d[part]), color);
              tag(title, right, y(d[part]), color);
            }
            const thesis = d.thesis.length > 42 ? d.thesis.slice(0, 41) + "…" : d.thesis;
            tag("RR " + d.rr.toLocaleString("en-US", {maximumFractionDigits:2}) + " · " + thesis, right, Math.min(take, stop) - 17, "#e7edf6");
            continue;
          }
          const end = d.end_time === undefined ? width : x(Math.min(last, d.end_time));
          if (end === null || end < 0 || anchor > width || end < anchor) continue;
          const left = Math.max(0, anchor), right = Math.min(width, end);
          const color = drawingColor(d);
          if (d.type === "level") {
            line(left, right, y(d.price), color, d.style === "dashed");
            tag(drawingTitle(d), right, y(d.price), color);
          } else if (d.type === "zone") {
            band(left, right, y(d.top), y(d.bottom), color);
            tag(drawingTitle(d), right, y(d.top), color);
          } else {
            band(left, right, y(d.high), y(d.low), color);
            line(left, right, y(d.eq), color, true);
            tag(drawingTitle(d), right, y(d.high), color);
            tag("EQ 0.5 · " + formatDrawingPrice(d.symbol, d.eq), right, y(d.eq), color);
          }
        }
        // Keep neighboring prices legible when their levels fall within one text line.
        const occupied: Bounds[] = [];
        for (const t of tags.sort((a, b) => b.at - a.at)) {
          const labelWidth = Math.min(width, ctx.measureText(t.text).width + 8);
          const left = clamp(t.right - labelWidth, 0, width - labelWidth);
          let bottom = Math.max(15, t.at - 2);
          for (const other of occupied) {
            if (left < other.right && left + labelWidth > other.left && Math.abs(bottom - other.bottom) < 16) {
              bottom = Math.max(15, other.bottom - 16);
            }
          }
          occupied.push({ left, right: left + labelWidth, top: bottom - 15, bottom });
          ctx.fillStyle = textBackground;
          ctx.fillRect(left, bottom - 15, labelWidth, 15);
          ctx.fillStyle = t.color;
          ctx.fillText(t.text, left + 4, bottom - 4, labelWidth - 8);
        }
        for (const note of notes) paintNote(ctx, width, height, note.anchor, note.at, note.text, note.color, occupied);
        ctx.restore();
      });
    } };
  }
  const background = renderer(false), foreground = renderer(true);
  const views = [
    { zOrder: () => "bottom" as const, renderer: () => background },
    { zOrder: () => "normal" as const, renderer: () => foreground },
  ];
  return { paneViews: () => views, attached: ({ requestUpdate }) => requestUpdate() };
}
