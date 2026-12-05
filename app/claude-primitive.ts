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
import { chartTheme, contrastLabel, labelBacking } from "@/lib/chart-mcp/theme";
import {
  drawingColor,
  drawingTitle,
  formatDrawingPrice,
  tradePartStyle,
  wrapNoteLines,
} from "@/lib/chart-mcp/style";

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
  ctx.fillStyle = chartTheme.background;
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
  ctx.fillStyle = chartTheme.text;
  visible.forEach((line, i) =>
    ctx.fillText(line, left + padding, top + padding + 12 + i * leading, cardWidth - padding * 2),
  );
  ctx.restore();
}

type Options = {
  selectedId?: string | null;
  elements?: ChartElement[];
  showInactive?: boolean;
  thesisOverflow?: (ids: string[]) => void;
};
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
  // Paint zone fills first even when the user added them after a trade plan.
  const drawingsInPaintOrder = [
    ...drawings.filter(d => d.type === "dr" || d.type === "zone"),
    ...drawings.filter(d => d.type === "trade_plan"),
    ...drawings.filter(d => d.type !== "dr" && d.type !== "zone" && d.type !== "trade_plan"),
  ];
  const hits: Hit[] = [];
  let lastOverflow: string[] | undefined;
  function reportOverflow(ids: string[]) {
    if (lastOverflow?.length === ids.length && ids.every((id, index) => id === lastOverflow![index])) return;
    lastOverflow = ids;
    options.thesisOverflow?.(ids);
  }
  function renderer(foreground: boolean): IPrimitivePaneRenderer {
    return {
      draw(target) {
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
          if (!foreground) hits.length = 0;
          if (series.priceToCoordinate(0) === null || width < 20 || !opens.length) {
            if (foreground) reportOverflow([]);
            return;
          }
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
          const levelLines: { anchor: number; at: number; color: string; dashed: boolean; id: string }[] = [];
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
            ctx.lineWidth = 1;
            ctx.setLineDash(dashed ? [5, 4] : []);
            ctx.beginPath();
            ctx.moveTo(left, pixel);
            ctx.lineTo(right, pixel);
            ctx.stroke();
            ctx.setLineDash([]);
            hit(id, left, right, at - 4, at + 4, 1);
          }
          function fillBand(left: number, right: number, a: number, b: number, color: string, alpha: number) {
            ctx.fillStyle = color;
            ctx.globalAlpha = alpha;
            ctx.fillRect(left, Math.min(a, b), right - left, Math.abs(a - b));
            ctx.globalAlpha = 1;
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
            if (!inactive) fillBand(left, right, a, b, color, id ? 0.18 : 0.08);
            if (id) {
              ctx.strokeStyle = color;
              ctx.lineWidth = 1;
              ctx.globalAlpha = 0.4;
              ctx.strokeRect(Math.floor(left) + 0.5, Math.floor(Math.min(a, b)) + 0.5,
                Math.max(0, Math.ceil(right) - Math.floor(left) - 1), Math.abs(Math.floor(a) - Math.floor(b)));
              ctx.globalAlpha = 1;
              hit(id, left, right, a - 4, a + 4, 1);
              hit(id, left, right, b - 4, b + 4, 1);
              hit(id, left, right, Math.min(a, b), Math.max(a, b), 0);
            } else {
              line(left, right, a, color, inactive);
              line(left, right, b, color, inactive);
            }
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
          for (const d of drawingsInPaintOrder) {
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
                if (!foreground) {
                  if (part !== "entry") {
                    fillBand(anchor, width, entry, at, part === "stop" ? chartTheme.down : chartTheme.up, 0.12);
                    hit(d.id, anchor, width, Math.min(entry, at), Math.max(entry, at), 0);
                  }
                  levelLines.push({ anchor, at, color, dashed: false, id: d.id });
                }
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
              if (!foreground) levelLines.push({ anchor, at: y(d.price), color, dashed: d.style === "dashed", id: d.id });
              tag(drawingTitle(d), y(d.price), color);
            } else {
              const high = d.type === "dr" ? d.high : d.top,
                low = d.type === "dr" ? d.low : d.bottom;
              const upper = y(high), lower = y(low);
              band(anchor, width, lower, upper, color, d.id);
              if (foreground && d.type === "zone") {
                const top = Math.max(0, Math.min(upper, lower)), bottom = Math.min(height, Math.max(upper, lower));
                if (bottom > top) {
                  const left = anchor + 5;
                  const baseline = Math.min(top + 15, (top + bottom) / 2 + 4);
                  ctx.font = "9px system-ui, sans-serif";
                  const tfWidth = ctx.measureText(tf).width;
                  ctx.font = "12px system-ui, sans-serif";
                  const textWidth = Math.min(ctx.measureText(d.label).width, width - left - tfWidth - 9);
                  if (textWidth > 0) {
                    const right = left + textWidth + 5 + tfWidth;
                    ctx.fillStyle = chartTheme.background;
                    ctx.fillRect(left - 2, baseline - 12, right - left + 4, 15);
                    ctx.fillStyle = chartTheme.text;
                    ctx.fillText(d.label, left, baseline, textWidth);
                    ctx.font = "9px system-ui, sans-serif";
                    ctx.fillText(tf, left + textWidth + 5, baseline);
                    occupied.push({ left, right, top: baseline - 12, bottom: baseline + 3 });
                    hit(d.id, left, right, baseline - 12, baseline + 3, 2);
                  }
                }
              }
              if (d.type === "dr") {
                if (!foreground) levelLines.push({ anchor, at: y(d.eq), color, dashed: true, id: d.id });
                tag(drawingTitle(d), upper, color);
                tag("EQ 0.5 · " + formatDrawingPrice(d.symbol, d.eq), y(d.eq), color);
              }
            }
          }
          for (const rule of levelLines) line(rule.anchor, width, rule.at, rule.color, rule.dashed, rule.id);
          if (!foreground) {
            ctx.restore();
            return;
          }
          // Lay out from the bottom up so adjacent labels move above their price lines where possible.
          const fromBottom = tags.map(t => ({ ...t, desiredY: height - t.desiredY }));
          ctx.font = "600 12px system-ui, sans-serif";
          const tagLeft = width - tags.reduce((max,t) => Math.max(max,ctx.measureText(t.text).width),0) - 36;
          const reserved = occupied.filter(box => box.right > tagLeft)
            .map(box => ({top:height - box.bottom - 14, bottom:height - box.top + 5}));
          for (const t of placeChartLabels(fromBottom, { top: 3, bottom: height - 13 }, 17, reserved)) {
            ctx.font = "9px system-ui, sans-serif";
            const badgeWidth = ctx.measureText(t.tf).width + 7;
            ctx.font = "600 12px system-ui, sans-serif";
            const length = Math.min(width - 6, ctx.measureText(t.text).width + badgeWidth + 7);
            const x = width - length - 3,
              baseline = height - t.baseline;
            if (Math.abs(t.baseline - t.desiredY) > 1) {
              ctx.strokeStyle = t.color;
              ctx.beginPath();
              ctx.moveTo(x - 8, t.at);
              ctx.lineTo(x, baseline - 3);
              ctx.stroke();
            }
            const backing = labelBacking(t.color);
            ctx.fillStyle = backing;
            ctx.fillRect(x, baseline - 12, length, 15);
            ctx.fillStyle = t.color;
            ctx.fillText(t.text, x + 2, baseline, Math.max(1, length - badgeWidth - 4));
            ctx.font = "9px system-ui, sans-serif";
            ctx.fillStyle = contrastLabel(backing);
            ctx.fillText(t.tf, width - badgeWidth, baseline);
            if (selected === t.id) {
              ctx.strokeStyle = t.color;
              ctx.strokeRect(x, baseline - 12, length, 15);
            }
            occupied.push({ left: x, right: width, top: baseline - 12, bottom: baseline + 3 });
            hit(t.id, x, width, baseline - 12, baseline + 3, 2);
          }
          const overflow: string[] = [];
          if (plans.length) {
            const range = scale.getVisibleLogicalRange();
            const lastTime = range && series.barsInLogicalRange(range)?.to;
            const lastX = lastTime == null ? null : scale.timeToCoordinate(lastTime);
            // Include the last visible candle's full body, even if its center is at a pane edge.
            const firstBlankX = lastX === null ? width : Math.ceil(lastX + scale.options().barSpacing / 2) + 5;
            const right = width - 4;
            const left = Math.max(4, right - 250, firstBlankX);
            const cardWidth = right - left;
            let top = 4;
            for (const d of plans) {
              ctx.font = "12px system-ui, sans-serif";
              const heading = "Тезис · " + (d.anchor_timeframe ?? d.timeframe) + " · RR " + Number(d.rr.toFixed(2));
              if (cardWidth < Math.max(104, ctx.measureText(heading).width + 16)) {
                overflow.push(d.id);
                continue;
              }
              const rows = wrapNoteLines(d.thesis, cardWidth - 16, s => ctx.measureText(s).width);
              const cardHeight = 23 + rows.length * 16;
              for (const box of occupied.filter(box => box.right >= left && box.left <= right).sort((a, b) => a.top - b.top)) {
                if (top + cardHeight + 4 <= box.top) break;
                top = Math.max(top, box.bottom + 4);
              }
              if (top + cardHeight > height - 4) {
                overflow.push(d.id);
                continue;
              }
              const bottom = top + cardHeight;
              ctx.fillStyle = chartTheme.background;
              ctx.fillRect(left, top, cardWidth, cardHeight);
              ctx.strokeStyle = selected === d.id ? chartTheme.text : chartTheme.axis;
              ctx.strokeRect(left + 0.5, top + 0.5, cardWidth - 1, cardHeight - 1);
              ctx.fillStyle = chartTheme.text;
              ctx.fillText(heading, left + 8, top + 15);
              rows.forEach((row, i) => ctx.fillText(row, left + 8, top + 32 + i * 16));
              occupied.push({ left, right, top, bottom });
              hit(d.id, left, right, top, bottom, 2);
              top = bottom + 4;
            }
          }
          reportOverflow(overflow);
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
