import { containingBarIndex, engineElementVisible, type ChartElement } from "@/lib/chart-mcp/chart-view";
import { placeChartLabels } from "@/lib/chart-mcp/label-layout";
import type {
  IChartApi,
  IPrimitivePaneRenderer,
  ISeriesApi,
  ISeriesPrimitive,
  UTCTimestamp,
} from "lightweight-charts";
import type { CandleResponse } from "@/lib/candle-data";
import type { ChartDrawing } from "@/lib/chart-mcp/model";
import {
  drawingColor,
  drawingTitle,
  formatDrawingPrice,
  tradePartStyle,
  wrapNoteLines,
} from "@/lib/chart-mcp/style";

const textBackground = "#131d2d";
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
type Bounds = { left: number; right: number; top: number; bottom: number };

function paintNote(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  anchor: number,
  at: number,
  text: string,
  color: string,
  occupied: Bounds[],
) {
  const padding = 8,
    leading = 16;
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
      const left = clamp(x, 0, width - cardWidth),
        top = clamp(y, 0, height - cardHeight);
      const right = left + cardWidth,
        bottom = top + cardHeight;
      const overlap = occupied.reduce(
        (sum, box) =>
          sum +
          Math.max(0, Math.min(right, box.right) - Math.max(left, box.left)) *
            Math.max(0, Math.min(bottom, box.bottom) - Math.max(top, box.top)),
        0,
      );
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
  visible.forEach((line, i) =>
    ctx.fillText(line, left + padding, top + padding + 12 + i * leading, cardWidth - padding * 2),
  );
  ctx.restore();
}

type Options = { selectedId?: string | null; elements?: ChartElement[]; showInactive?: boolean };
type Hit = Bounds & { id: string; priority: number };
type Tag = { id: string; text: string; tf: string; desiredY: number; at: number; color: string };

export function claudePrimitive(
  chart: IChartApi,
  series: ISeriesApi<"Candlestick">,
  data: CandleResponse,
  drawings: ChartDrawing[],
  options: Options = {},
): ISeriesPrimitive {
  const opens = data.candles.map((c) => Date.parse(c.time) / 1000);
  const hits: Hit[] = [];
  function renderer(foreground: boolean): IPrimitivePaneRenderer {
    return {
      draw(target) {
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
          if (!foreground) hits.length = 0;
          if (series.priceToCoordinate(0) === null || width < 20 || !opens.length) return;
          const scale = chart.timeScale();
          const project = (time: number, clipPast = false) => {
            if (clipPast && time < opens[0]) return 0;
            const index = containingBarIndex(opens, time, data.timeframe);
            return index < 0 ? null : scale.timeToCoordinate(opens[index] as UTCTimestamp);
          };
          const y = (price: number) => series.priceToCoordinate(price)!;
          const tags: Tag[] = [],
            occupied: Bounds[] = [];
          const notes: { anchor: number; at: number; drawing: Extract<ChartDrawing, { type: "note" }> }[] = [];
          const plans: Extract<ChartDrawing, { type: "trade_plan" }>[] = [];
          const selected = options.selectedId;
          ctx.save();
          ctx.font = "600 11px system-ui, sans-serif";
          function hit(
            id: string | undefined,
            left: number,
            right: number,
            top: number,
            bottom: number,
            priority: number,
          ) {
            if (id) hits.push({ id, left, right, top, bottom, priority });
          }
          function line(left: number, right: number, at: number, color: string, dashed = false, id?: string) {
            if (foreground) return;
            const pixel = Math.floor(at) + 0.5;
            ctx.strokeStyle = color;
            ctx.lineWidth = id && id === selected ? 2 : 1;
            ctx.setLineDash(dashed ? [5, 4] : []);
            ctx.beginPath();
            ctx.moveTo(left, pixel);
            ctx.lineTo(right, pixel);
            ctx.stroke();
            ctx.lineWidth = 1;
            ctx.setLineDash([]);
            hit(id, left, right, at - 4, at + 4, 1);
          }
          function band(
            left: number,
            right: number,
            a: number,
            b: number,
            color: string,
            id?: string,
            inactive = false,
          ) {
            if (foreground) return;
            if (!inactive) {
              ctx.fillStyle = color;
              ctx.globalAlpha = id ? 0.17 : 0.08;
              ctx.fillRect(left, Math.min(a, b), right - left, Math.abs(a - b));
              ctx.globalAlpha = 1;
            }
            line(left, right, a, color, inactive, id);
            line(left, right, b, color, inactive, id);
            hit(id, left, right, Math.min(a, b), Math.max(a, b), 0);
          }
          for (const e of options.elements ?? []) {
            const active = engineElementVisible(e, false);
            if (!active && !options.showInactive) continue;
            const pivot = e.type === "fractal_high" || e.type === "fractal_low";
            const anchor = project(e.time, !pivot);
            if (anchor === null || anchor > width) continue;
            if (pivot) {
              if (!foreground || anchor < 0) continue;
              const at = y(e.price ?? e.lower),
                dy = e.type === "fractal_high" ? -7 : 7;
              ctx.fillStyle = active ? "#bba3ff" : "#78869b";
              ctx.beginPath();
              ctx.moveTo(anchor, at);
              ctx.lineTo(anchor - 4, at + dy);
              ctx.lineTo(anchor + 4, at + dy);
              ctx.fill();
            } else {
              const lastX = project(opens[opens.length - 1]);
              const right = active && lastX !== null
                ? Math.min(width, lastX + scale.options().barSpacing / 2)
                : project(e.confirmed_at, true);
              if (right === null || right <= 0) continue;
              const color =
                e.type === "SNR"
                  ? "#e2bd75"
                  : e.type === "RB"
                    ? "#86b8f1"
                    : e.type === "DR"
                      ? "#96a5ff"
                      : "#71cbbb";
              const bounds = active && e.type === "FVG" && e.remaining_bounds ? e.remaining_bounds : e;
              band(Math.max(0, anchor), right, y(bounds.lower), y(bounds.upper), color, undefined, !active);
              if (e.type === "DR" && e.equilibrium != null) line(anchor, right, y(e.equilibrium), color, true);
            }
          }
          for (const d of drawings) {
            const tf = d.anchor_timeframe ?? d.timeframe;
            if (d.visible_on && !d.visible_on.includes(data.timeframe)) continue;
            const end = d.anchor_end_time ?? ("end_time" in d ? d.end_time : undefined);
            if (end !== undefined && end < opens[0]) continue;
            const point = d.type === "point" || d.type === "note";
            const projected = project(d.anchor_time ?? ("time" in d ? d.time : d.start_time), !point);
            if (projected === null || projected > width || (point && projected < 0)) continue;
            const anchor = Math.max(0, projected);
            function tag(text: string, at: number, color: string) {
              if (foreground && at >= 0 && at <= height)
                tags.push({ id: d.id, text, tf, color, at, desiredY: at - 4 });
            }
            if (d.type === "trade_plan") {
              const entry = y(d.entry);
              for (const part of ["stop", "target", "entry"] as const) {
                const { title, color } = tradePartStyle(d, part),
                  at = y(d[part]);
                if (part === "entry") line(anchor, width, at, color, false, d.id);
                else band(anchor, width, entry, at, color, d.id);
                tag(title, at, color);
              }
              if (foreground) plans.push(d);
              continue;
            }
            const color = drawingColor(d);
            if (d.type === "note" || d.type === "point") {
              if (!foreground) continue;
              const at = y(d.price);
              if (at < 0 || at > height) continue;
              if (d.type === "note") {
                notes.push({ anchor, at, drawing: d });
                continue;
              }
              const dy = d.kind === "fractal_high" ? -8 : d.kind === "fractal_low" ? 8 : 0;
              ctx.fillStyle = color;
              ctx.beginPath();
              if (dy) {
                ctx.moveTo(anchor, at);
                ctx.lineTo(anchor - 5, at + dy);
                ctx.lineTo(anchor + 5, at + dy);
                ctx.closePath();
              } else ctx.arc(anchor, at, 4, 0, Math.PI * 2);
              ctx.fill();
              if (d.id === selected) {
                ctx.strokeStyle = "white";
                ctx.stroke();
              }
              hit(d.id, anchor - 8, anchor + 8, at - 9, at + 9, 2);
              tag(drawingTitle(d), at, color);
            } else if (d.type === "level") {
              line(anchor, width, y(d.price), color, d.style === "dashed", d.id);
              tag(drawingTitle(d), y(d.price), color);
            } else {
              const high = d.type === "dr" ? d.high : d.top,
                low = d.type === "dr" ? d.low : d.bottom;
              band(anchor, width, y(low), y(high), color, d.id);
              tag(drawingTitle(d), y(high), color);
              if (d.type === "dr") {
                line(anchor, width, y(d.eq), color, true, d.id);
                tag("EQ 0.5 · " + formatDrawingPrice(d.symbol, d.eq), y(d.eq), color);
              }
            }
          }
          const gutter = Math.min(width - 4, Math.max(64, width * 0.2));
          const left = width - gutter;
          let cardTop = 4;
          for (const d of plans) {
            const maxRows = Math.min(5, Math.floor((height * 0.48 - cardTop - 20) / 15));
            if (maxRows < 1) break;
            ctx.font = "11px system-ui, sans-serif";
            const rows = wrapNoteLines(d.thesis, gutter - 16, (s) => ctx.measureText(s).width);
            const shown = rows.slice(0, maxRows);
            if (shown.length < rows.length) shown[shown.length - 1] += "…";
            const bottom = cardTop + 19 + 15 * shown.length;
            ctx.fillStyle = textBackground;
            ctx.fillRect(left + 2, cardTop, gutter - 4, bottom - cardTop);
            ctx.strokeStyle = selected === d.id ? "white" : "#435770";
            ctx.strokeRect(left + 2, cardTop, gutter - 4, bottom - cardTop);
            ctx.fillStyle = "#e7edf6";
            ctx.fillText(
              "Тезис · " + (d.anchor_timeframe ?? d.timeframe) + " · RR " + Number(d.rr.toFixed(2)),
              left + 8,
              cardTop + 13,
              gutter - 16,
            );
            shown.forEach((s, i) => ctx.fillText(s, left + 8, cardTop + 28 + i * 15, gutter - 16));
            occupied.push({ left, right: width, top: cardTop, bottom });
            hit(d.id, left, width, cardTop, bottom, 2);
            cardTop = bottom + 4;
          }
          for (const t of placeChartLabels(tags, { top: cardTop + 12, bottom: height - 3 })) {
            ctx.font = "600 11px system-ui, sans-serif";
            const badgeWidth = ctx.measureText(t.tf).width + 8;
            const length = Math.min(gutter - 6, ctx.measureText(t.text).width + badgeWidth + 7);
            const x = width - length - 3,
              baseline = t.baseline;
            if (Math.abs(baseline - t.desiredY) > 1) {
              ctx.strokeStyle = t.color;
              ctx.globalAlpha = 0.75;
              ctx.lineWidth = 0.8;
              ctx.beginPath();
              ctx.moveTo(left - 5, t.at);
              ctx.lineTo(x, baseline - 3);
              ctx.stroke();
              ctx.globalAlpha = 1;
              ctx.lineWidth = 1;
            }
            ctx.fillStyle = textBackground;
            ctx.fillRect(x, baseline - 11, length, 14);
            ctx.fillStyle = t.color;
            ctx.fillText(t.text, x + 2, baseline, Math.max(1, length - badgeWidth - 4));
            ctx.font = "9px system-ui, sans-serif";
            ctx.fillStyle = "#b9c4d2";
            ctx.fillText(t.tf, width - badgeWidth, baseline);
            if (selected === t.id) {
              ctx.strokeStyle = t.color;
              ctx.strokeRect(x, baseline - 11, length, 14);
            }
            occupied.push({ left: x, right: width, top: baseline - 11, bottom: baseline + 3 });
            hit(t.id, x, width, baseline - 11, baseline + 3, 2);
          }
          for (const { anchor, at, drawing } of notes) {
            const before = occupied.length;
            paintNote(
              ctx,
              width,
              height,
              anchor,
              at,
              (drawing.anchor_timeframe ?? drawing.timeframe) + "\n" + drawing.text,
              selected === drawing.id ? "white" : drawingColor(drawing),
              occupied,
            );
            if (occupied.length > before) {
              const b = occupied[before];
              hit(drawing.id, b.left, b.right, b.top, b.bottom, 2);
            }
            hit(drawing.id, anchor - 5, anchor + 5, at - 5, at + 5, 2);
          }
          ctx.restore();
        });
      },
    };
  }
  const background = renderer(false),
    foreground = renderer(true);
  const views = [
    { zOrder: () => "bottom" as const, renderer: () => background },
    { zOrder: () => "normal" as const, renderer: () => foreground },
  ];
  return {
    paneViews: () => views,
    attached: ({ requestUpdate }) => requestUpdate(),
    hitTest(x, y) {
      let best: Hit | undefined;
      let distance = Infinity;
      for (const h of hits) {
        if (x < h.left || x > h.right || y < h.top || y > h.bottom) continue;
        const gap = h.priority === 1 ? Math.abs(y - (h.top + h.bottom) / 2) : 0;
        if (!best || h.priority > best.priority || (h.priority === best.priority && gap <= distance)) {
          best = h;
          distance = gap;
        }
      }
      return best
        ? {
            externalId: best.id,
            zOrder: "top",
            cursorStyle: "pointer",
            distance,
            hitTestPriority: best.priority,
          }
        : null;
    },
  };
}
