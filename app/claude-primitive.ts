import type { IChartApi, IPrimitivePaneRenderer, ISeriesApi, ISeriesPrimitive, UTCTimestamp } from "lightweight-charts";
import type { CandleResponse } from "@/lib/candle-data";
import type { ChartDrawing } from "@/lib/chart-mcp/model";

const accent = "#d6acff";
const zoneColors = { SNR: "#e2bd75", FVG: "#71cbbb", RB: "#86b8f1", custom: accent };

export function claudePrimitive(chart: IChartApi, series: ISeriesApi<"Candlestick">, data: CandleResponse, drawings: ChartDrawing[]): ISeriesPrimitive {
  const first = Date.parse(data.candles[0].time) / 1000;
  const last = Date.parse(data.candles[data.candles.length - 1].time) / 1000;
  const renderer: IPrimitivePaneRenderer = {
    draw(target) {
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
        if (series.priceToCoordinate(0) === null) return;
        const scale = chart.timeScale();
        const x = (time: number) => scale.timeToCoordinate(time as UTCTimestamp);
        const y = (price: number) => series.priceToCoordinate(price)!;
        ctx.save();
        ctx.font = '600 11px system-ui, sans-serif';
        ctx.lineWidth = 1.5;
        function line(left: number, right: number, at: number, color: string, dashed = false) {
          ctx.strokeStyle = color;
          ctx.setLineDash(dashed ? [6, 4] : []);
          ctx.beginPath();
          ctx.moveTo(left, at);
          ctx.lineTo(right, at);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        function tag(text: string, at: number, baseline: number, color: string) {
          if (baseline < 0 || baseline > height + 12) return;
          const labelWidth = Math.min(width, ctx.measureText(text).width + 8);
          const left = Math.max(0, Math.min(width - labelWidth, at));
          const bottom = Math.max(15, Math.min(height, baseline));
          ctx.fillStyle = "#131d2d";
          ctx.fillRect(left, bottom - 15, labelWidth, 15);
          ctx.fillStyle = color;
          ctx.fillText(text, left + 4, bottom - 4, Math.max(1, labelWidth - 8));
        }
        function box(left: number, right: number, a: number, b: number, color: string) {
          const top = Math.min(a, b), h = Math.abs(a - b);
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.16;
          ctx.fillRect(left, top, right - left, h);
          ctx.globalAlpha = 1;
          ctx.strokeStyle = color;
          ctx.strokeRect(left, top, right - left, h);
        }
        for (const d of drawings) {
          // Saved anchors are candle opens. Clip spans to loaded history and
          // only place point or trade markers on their exact candle.
          const time = "time" in d ? d.time : Math.max(first, d.start_time);
          const anchor = x(time);
          if (anchor === null) continue;
          const end = "end_time" in d && d.end_time !== undefined ? x(Math.min(last, d.end_time)) : width;
          if (end === null) continue;
          const right = Math.min(width, end);
          const left = Math.max(0, anchor);
          if (d.type === "point") {
            if (anchor < 0 || anchor > width) continue;
            const at = y(d.price);
            if (at < 0 || at > height) continue;
            ctx.fillStyle = accent;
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
            tag(d.kind + " · " + d.label, anchor + 7, at, accent);
          } else if (d.type === "trade_plan") {
            if (anchor < 0 || anchor > width) continue;
            const length = Math.min(180, Math.max(70, scale.options().barSpacing * 12));
            const boxLeft = anchor + length > width ? Math.max(0, anchor - length) : anchor;
            const boxRight = boxLeft === anchor ? Math.min(width, anchor + length) : anchor;
            const entry = y(d.entry), stop = y(d.stop), take = y(d.target);
            box(boxLeft, boxRight, entry, take, "#65d7b3");
            box(boxLeft, boxRight, entry, stop, "#f28491");
            line(boxLeft, boxRight, entry, "#f3eadc");
            const thesis = d.thesis.length > 42 ? d.thesis.slice(0, 41) + "…" : d.thesis;
            tag("RR " + d.rr.toLocaleString("en-US", { maximumFractionDigits: 2 }) + " · " + thesis, boxLeft, entry, "#f3eadc");
          } else if (right >= left && anchor <= width) {
            switch (d.type) {
              case "level": {
                const at = y(d.price);
                line(left, right, at, d.color ?? accent, d.style === "dashed");
                tag(d.label, left, at - 3, d.color ?? accent);
                break;
              }
              case "zone": {
                const top = y(d.top);
                box(left, right, top, y(d.bottom), zoneColors[d.kind]);
                tag(d.kind + " · " + d.label, left, top, zoneColors[d.kind]);
                break;
              }
              case "dr": {
                const top = y(d.high), middle = y(d.eq);
                box(left, right, top, y(d.low), accent);
                line(left, right, middle, accent, true);
                tag("DR · " + d.label, left, top, accent);
                tag("0.5 · " + d.eq, left, middle, accent);
                break;
              }
            }
          }
        }
        ctx.restore();
      });
    },
  };
  const views = [{ renderer: () => renderer }];
  return { paneViews: () => views, attached: ({ requestUpdate }) => requestUpdate() };
}
