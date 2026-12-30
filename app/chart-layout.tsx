"use client";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  createChart,
  CandlestickSeries,
  ColorType,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
  type Time,
} from "lightweight-charts";
import {
  TIMEFRAMES,
  type Timeframe,
  type PriceSide,
  type CandleResponse,
} from "@/lib/candle-data";
import { chartTheme } from "@/lib/chart-mcp/theme";
import { INSTRUMENTS, type AnalysisSymbol } from "@/lib/technical-analysis";

type ChartRef = RefObject<IChartApi | null>;
type SeriesRef = RefObject<ISeriesApi<"Candlestick"> | null>;
type Base = {
  chart: ChartRef;
  series: SeriesRef;
  data: CandleResponse | null;
  side: PriceSide;
};
type Layout = "1" | "2" | "4" | "compare";
const decimals = (s: string) =>
  INSTRUMENTS[s as AnalysisSymbol]?.precision ??
  ({ USDJPY: 3, XAGUSD: 3, GBPUSD: 5, BRENT: 3 } as Record<string, number>)[
    s
  ] ??
  2;
const comparison: Record<string, string> = {
  USOIL: "BRENT",
  NAS100: "US500",
  UK100: "GER40",
  GER40: "UK100",
  EU50: "GER40",
  JP225: "USDJPY",
  EURUSD: "GBPUSD",
};
function Pane({
  chart,
  series,
  data,
  side,
  symbol,
  tf,
  sync,
  compare,
}: { symbol: string; tf: Timeframe; sync: boolean; compare: boolean } & Base) {
  const host = useRef<HTMLDivElement>(null);
  const [other, setOther] = useState<CandleResponse | null>(null);
  const [inverse, setInverse] = useState(false),
    [error, setError] = useState(false);
  const current =
    other?.timeframe === tf && other.symbol === symbol ? other : null;
  const range = useRef<[number, number] | null>(null);
  const [change, setChange] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    setOther(null);
    setError(false);
    async function read() {
      try {
        if (document.hidden) return;
        const response = await fetch(
          "/api/candles?symbol=" + symbol + "&tf=" + tf,
          { signal: controller.signal },
        );
        const body = await response.json();
        if (!response.ok || body.symbol !== symbol || body.timeframe !== tf)
          throw Error();
        if (!controller.signal.aborted) {
          setOther(body);
          setError(false);
        }
      } catch {
        if (!controller.signal.aborted) {
          setOther(null);
          setError(true);
        }
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(read, 60000);
      }
    }
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
      range.current = null;
    };
  }, [symbol, tf]);
  useEffect(() => {
    const parent = chart.current,
      original = series.current;
    if (!host.current || !parent || !original || !current || !data) return;
    const instance = createChart(host.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: chartTheme.background },
        textColor: chartTheme.axis,
        fontSize: 11,
      },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      timeScale: { timeVisible: true },
      rightPriceScale: { invertScale: inverse },
    });
    const precision = decimals(symbol);
    const child = instance.addSeries(CandlestickSeries, {
      priceFormat: { type: "price", precision, minMove: 10 ** -precision },
      upColor: chartTheme.up,
      downColor: chartTheme.down,
      wickUpColor: chartTheme.up,
      wickDownColor: chartTheme.down,
      borderVisible: false,
    });
    const primaryClose = new Map(
      data.candles.map((c) => [Date.parse(c.time) / 1000, c.close[side]]),
    );
    const rows = current.candles.flatMap((c) =>
      c.close[side] == null
        ? []
        : [
            {
              time: (Date.parse(c.time) / 1000) as UTCTimestamp,
              open: c.open[side]!,
              high: c.high[side]!,
              low: c.low[side]!,
              close: c.close[side]!,
            },
          ],
    );
    child.setData(rows);
    const first = rows[0]?.time,
      last = rows.at(-1)?.time;
    let busy = false;
    function crosshair(
      t: Time | undefined,
      target: IChartApi,
      s: ISeriesApi<"Candlestick">,
      bars: CandleResponse,
    ) {
      if (busy) return;
      busy = true;
      try {
        const c =
          typeof t === "number"
            ? bars.candles.findLast((b) => Date.parse(b.time) <= t * 1000)
            : null;
        const start = c ? Date.parse(c.time) : 0;
        const end =
          bars.timeframe === "MN1"
            ? new Date(start).setUTCMonth(new Date(start).getUTCMonth() + 1)
            : start +
              { W1: 168, D1: 24, H4: 4, H1: 1 }[bars.timeframe] * 3600000;
        if (!c || c.close[side] === null || Number(t) * 1000 >= end)
          target.clearCrosshairPosition();
        else
          target.setCrosshairPosition(
            c.close[side]!,
            (start / 1000) as UTCTimestamp,
            s,
          );
      } finally {
        busy = false;
      }
    }
    const follow = ({ time }: { time?: Time }) =>
      crosshair(time, instance, child, current);
    const send = ({ time }: { time?: Time }) =>
      crosshair(time, parent, original, data);
    function align() {
      const r = parent!.timeScale().getVisibleRange();
      if (!r || !first || !last) return;
      const from = Math.max(Number(r.from), first),
        to = Math.min(Number(r.to), last);
      const common = rows.filter(
        (x) =>
          x.time >= from && x.time <= to && primaryClose.get(x.time) != null,
      );
      if (common.length < 2) {
        setChange("Недостаточно общих свечей");
        return;
      }
      const a = common[0],
        b = common.at(-1)!;
      const at = (t: number) => primaryClose.get(t)!;
      const pct = (x: number, y: number) =>
        ((y / x - 1) * 100).toFixed(2) + "%";
      setChange(
        `${data!.symbol} ${pct(at(a.time), at(b.time))} · ${symbol} ${pct(a.close, b.close)} · ${common.length} общих свечей`,
      );
      instance.timeScale().setVisibleRange({ from: a.time, to: b.time });
    }
    if (sync) {
      parent.subscribeCrosshairMove(follow);
      instance.subscribeCrosshairMove(send);
    }
    if (compare && sync) {
      align();
      parent.timeScale().subscribeVisibleTimeRangeChange(align);
    } else if (
      range.current &&
      Math.max(first, range.current[0]) < Math.min(last!, range.current[1])
    )
      instance
        .timeScale()
        .setVisibleRange({
          from: range.current[0] as UTCTimestamp,
          to: range.current[1] as UTCTimestamp,
        });
    else instance.timeScale().fitContent();
    return () => {
      const r = instance.timeScale().getVisibleRange();
      if (r) range.current = [Number(r.from), Number(r.to)];
      if (chart.current === parent) {
        parent.unsubscribeCrosshairMove(follow);
        parent.timeScale().unsubscribeVisibleTimeRangeChange(align);
      }
      instance.remove();
    };
  }, [current, data, side, sync, inverse, chart, series, compare, symbol]);
  return (
    <section className="extra-pane">
      <div className="pane-label">
        {symbol} · {tf} · {side.toUpperCase()}{" "}
        <button
          type="button"
          aria-pressed={inverse}
          onClick={() => setInverse(!inverse)}
        >
          Инверсия
        </button>
      </div>
      {compare && sync && current && <small>{change}</small>}
      <div ref={host} className="extra-host">
        {!current && (error ? "Данные недоступны" : "Загрузка…")}
      </div>
    </section>
  );
}

function Extremes({ symbol, side }: { symbol: string; side: PriceSide }) {
  const [result, setResult] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const r = await fetch(
          "/api/snapshot?symbol=" + symbol + "&side=" + side,
          { signal: abort.signal },
        );
        const body = await r.json();
        if (!r.ok || body.symbol !== symbol || !body.levels) throw Error();
        if (!abort.signal.aborted)
          setResult(
            ["D1", "W1"]
              .map((k) => {
                const x = body.levels[k]?.previous;
                return (
                  k +
                  " " +
                  (x
                    ? x.time.slice(0, 10) + " · " + x.low + " / " + x.high
                    : "—")
                );
              })
              .join(" · "),
          );
      } catch {
        if (!abort.signal.aborted) setResult("Недоступно");
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(load, 60000);
      }
    }
    void load();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [symbol, side]);
  return (
    <div>
      {symbol} · {result}
    </div>
  );
}

export function Layout({
  children,
  symbol,
  tf,
  markets,
  ...base
}: Base & {
  children: ReactNode;
  symbol: string;
  tf: Timeframe;
  markets: string[];
}) {
  const [layout, setLayout] = useState<Layout>("1"),
    [sync, setSync] = useState(true),
    [linked, setLinked] = useState(true);
  const [peer, setPeer] = useState(""),
    [second, setSecond] = useState<Timeframe>("D1");
  const comparing = layout === "compare",
    other = peer && peer !== symbol ? peer : (comparison[symbol] ?? "NAS100");
  const more: Timeframe[] =
    layout === "4"
      ? (["MN1", "W1", "D1", "H4"] as Timeframe[])
          .filter((x) => x !== tf)
          .slice(0, 3)
      : layout === "2"
        ? [second === tf ? (tf === "H4" ? "D1" : "H4") : second]
        : comparing
          ? [tf]
          : [];
  const peerSymbol = comparing || !linked ? other : symbol;
  return (
    <>
      <div className="layouts">
        <div className="segmented">
          {(["1", "2", "4", "compare"] as const).map((v) => (
            <button
              type="button"
              key={v}
              aria-label={
                v === "compare"
                  ? "Сравнить"
                  : v === "1"
                    ? "1 график"
                    : v + " графика"
              }
              aria-pressed={layout === v}
              onClick={() => setLayout(v)}
            >
              {v === "compare" ? "Сравнить" : v}
            </button>
          ))}
        </div>
        {layout !== "1" && (
          <>
            {layout === "2" && (
              <select
                aria-label="Второй период"
                value={more[0]}
                onChange={(e) => setSecond(e.target.value as Timeframe)}
              >
                {TIMEFRAMES.filter((v) => v !== tf).map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            )}
            {!comparing && (
              <label>
                <input
                  type="checkbox"
                  checked={linked}
                  onChange={() => setLinked(!linked)}
                />
                Один актив
              </label>
            )}
            {(comparing || !linked) && (
              <select
                value={other}
                aria-label="Второй инструмент"
                onChange={(e) => setPeer(e.target.value)}
              >
                {markets
                  .filter((v) => v !== symbol)
                  .map((v) => (
                    <option key={v}>{v}</option>
                  ))}
              </select>
            )}
            <label>
              <input
                type="checkbox"
                checked={sync}
                onChange={() => setSync(!sync)}
              />
              Синхронизация UTC
            </label>
          </>
        )}
      </div>
      <div
        className={
          layout === "1"
            ? "single-pane"
            : "multi-pane " + (layout === "4" ? "four" : "two")
        }
      >
        {children}
        {more.map((period) => (
          <Pane
            key={peerSymbol + period}
            symbol={peerSymbol}
            tf={period}
            sync={sync}
            compare={comparing}
            {...base}
          />
        ))}
      </div>
      {comparing && (
        <div className="extremes">
          Предыдущие минимум / максимум UTC · каждая сессия отдельно
          {[symbol, other].map((s) => (
            <Extremes key={s + base.side} symbol={s} side={base.side} />
          ))}
        </div>
      )}
    </>
  );
}
