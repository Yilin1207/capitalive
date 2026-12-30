"use client";
import { useEffect, useState, type RefObject } from "react";
import { LineStyle, type IChartApi, type ISeriesApi } from "lightweight-charts";
import type { CandleResponse, PriceSide } from "@/lib/candle-data";
import { ACTIVE_RESEARCH_SYMBOLS } from "@/lib/active-research-markets";
import { INSTRUMENTS, type AnalysisSymbol } from "@/lib/technical-analysis";
import type { ChartDrawing } from "@/lib/chart-mcp/model";
import { claudePrimitive } from "./claude-primitive";

type Props = {
  chart: RefObject<IChartApi | null>;
  series: RefObject<ISeriesApi<"Candlestick"> | null>;
  data: CandleResponse | null;
  side: PriceSide;
  symbol: string;
  clean: boolean;
};
type Snapshot = {
  symbol: string;
  environment: string;
  instrument_type: string;
  provider: string;
  freshness: string;
  timestamp: string | null;
  as_of: string;
  age_seconds: number | null;
  transport: string;
  market_status: string;
  issues: string[];
  session?: { hours: Record<string, string[]> };
  levels?: Record<
    string,
    {
      previous: { high: number; low: number } | null;
      open: number | null;
      year_open?: number | null;
    }
  >;
  bid: number | null;
  ask: number | null;
};
const periods = ["D1", "W1", "MN1"];
const names = [
  "PDH",
  "PDL",
  "D Open",
  "PWH",
  "PWL",
  "W Open",
  "PMH",
  "PML",
  "M Open",
  "Y Open",
];
const titles = [
  "Максимум прошлого дня",
  "Минимум прошлого дня",
  "Открытие дня",
  "Максимум прошлой недели",
  "Минимум прошлой недели",
  "Открытие недели",
  "Максимум прошлого месяца",
  "Минимум прошлого месяца",
  "Открытие месяца",
  "Открытие года",
];
export function useMarket(symbol: string, side: PriceSide, levels: boolean) {
  const [value, setValue] = useState<{
    key: string;
    body: Snapshot | null;
  } | null>(null);
  const key =
    (levels ? "/api/snapshot" : "/api/market") +
    "?symbol=" +
    symbol +
    "&side=" +
    side;
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>,
      busy = false;
    async function load() {
      if (busy || abort.signal.aborted) return;
      clearTimeout(timer);
      if (document.hidden) {
        timer = setTimeout(load, 60000);
        return;
      }
      busy = true;
      try {
        const res = await fetch(key, {
          signal: abort.signal,
          cache: "no-store",
        });
        const body = await res.json();
        if (!abort.signal.aborted)
          setValue({
            key,
            body: res.ok && body.symbol === symbol ? body : null,
          });
      } catch {
        if (!abort.signal.aborted) setValue({ key, body: null });
      } finally {
        busy = false;
        if (!abort.signal.aborted) timer = setTimeout(load, 60000);
      }
    }
    const resume = () => {
      if (!document.hidden) void load();
    };
    void load();
    window.addEventListener("online", load);
    document.addEventListener("visibilitychange", resume);
    return () => {
      abort.abort();
      clearTimeout(timer);
      window.removeEventListener("online", load);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [key, symbol]);
  return value?.key === key ? value.body : undefined;
}

export function MarketTools({
  chart,
  series,
  data,
  side,
  symbol,
  clean,
}: Props) {
  const [enabled, setEnabled] = useState<string[]>([]);
  const [restore, setRestore] = useState(false);
  const [show, setShow] = useState(false);
  const [tick, setTick] = useState(0);
  const snap = useMarket(symbol, side, !clean && enabled.length > 0);
  const levels = snap?.levels;
  const tf = data?.timeframe;
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem("capitalive.htf") ?? "[]");
      if (Array.isArray(v)) setEnabled(names.filter((x) => v.includes(x)));
    } catch {}
    setRestore(true);
  }, []);
  useEffect(() => {
    if (restore)
      try {
        localStorage.setItem("capitalive.htf", JSON.stringify(enabled));
      } catch {}
  }, [enabled, restore]);
  useEffect(() => {
    if (!snap) return;
    const start = performance.now();
    setTick(0);
    const id = setInterval(
      () => setTick(Math.floor((performance.now() - start) / 1000)),
      5000,
    );
    return () => clearInterval(id);
  }, [snap]);
  useEffect(() => {
    const s = series.current;
    if (!s || !levels || clean || !data) return;
    const values = [
      ...periods.flatMap((k) => [
        levels[k]?.previous?.high,
        levels[k]?.previous?.low,
        levels[k]?.open,
      ]),
      levels.MN1?.year_open,
    ];
    const lines = values.flatMap((price, i) =>
      price != null && enabled.includes(names[i])
        ? [
            s.createPriceLine({
              price,
              color: ["#77d6c4", "#81adeb", "#d7ac72", "#cf95d3"][
                Math.floor(i / 3)
              ],
              title: names[i],
              lineStyle: LineStyle.Dashed,
              lineWidth: 1,
              axisLabelVisible: true,
            }),
          ]
        : [],
    );
    return () => {
      if (series.current === s) for (const l of lines) s.removePriceLine(l);
    };
  }, [series, levels, data, enabled, clean]);
  const age =
    snap?.age_seconds == null ? null : Math.round(snap.age_seconds + tick);
  const status =
    !data && snap !== undefined
      ? "ERROR"
      : snap === undefined
        ? "…"
        : !snap
          ? "ERROR"
          : snap.freshness === "CLOSED"
            ? "CLOSED"
            : age !== null && age > 300
              ? "STALE"
              : snap.freshness === "LIVE" &&
                  (data?.metadata.diagnostics.current_period.status !==
                    "present" ||
                    (age !== null && age > 60))
                ? "STALE"
                : snap.freshness;
  const meta = data?.metadata;
  return (
    <div className="market-tools">
      <button
        type="button"
        className={"feed " + status}
        aria-expanded={show}
        onClick={() => setShow(!show)}
      >
        ● {status} {(snap?.environment ?? data?.environment)?.toUpperCase()}
      </button>
      <details>
        <summary>Уровни HTF {enabled.length || ""}</summary>
        <div className="desk-options">
          {names.map((key, i) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={enabled.includes(key)}
                onChange={() =>
                  setEnabled((active) =>
                    active.includes(key)
                      ? active.filter((v) => v !== key)
                      : [...active, key],
                  )
                }
              />
              {titles[i]}
            </label>
          ))}
        </div>
        {enabled.length > 0 && (
          <small>
            {clean
              ? "Скрыты в чистом режиме"
              : !levels
                ? "Ожидание данных HTF"
                : "Отображаются только доступные уровни UTC"}
          </small>
        )}
      </details>
      {tf && (
        <>
          <a
            aria-label="Данные для ИИ"
            href={"/ai?symbol=" + symbol + "&side=" + side + "&include_h1=1"}
            target="_blank"
            rel="noreferrer"
          >
            ИИ ↗
          </a>
          {ACTIVE_RESEARCH_SYMBOLS.some((s) => s === symbol) && (
            <a
              href={`/api/chart?symbol=${symbol}&tf=${tf}&side=${side}&clean=1&format=png`}
              target="_blank"
              rel="noreferrer"
            >
              PNG ↗
            </a>
          )}
        </>
      )}
      {show && (
        <div className="feed-info">
          <span>
            Capital.com · {snap?.instrument_type ?? "CFD"} ·{" "}
            {side.toUpperCase()} · {snap?.transport ?? "—"} ·{" "}
            {snap?.market_status ?? "—"}
          </span>
          <span>
            Bid {snap?.bid ?? "—"} / Ask {snap?.ask ?? "—"} · Котировка{" "}
            {snap?.timestamp ?? "время неизвестно"} · Задержка{" "}
            {age === null ? "—" : age + " с"}
          </span>
          <span>
            Обновление {snap?.as_of ?? "—"} · Свеча{" "}
            {data?.candles.at(-1)?.time ?? "—"} · Загрузка{" "}
            {data?.fetched_at ?? "—"}
          </span>
          <span>
            Сессии UTC ·{" "}
            {snap?.session
              ? Object.entries(snap.session.hours)
                  .map(
                    ([day, slots]) =>
                      day + " " + (slots.join(", ") || "закрыто"),
                  )
                  .join(" · ")
              : "расписание недоступно"}
          </span>
          <span>
            Исключено строк {meta?.discarded_rows ?? "—"} · Дубли{" "}
            {meta?.duplicate_rows ?? "—"} · Пустые интервалы сетки с учётом
            выходных {meta?.diagnostics.provider_gap_slots ?? "—"} ·{" "}
            {snap?.issues.join(" · ")} Праздничные исключения отдельно не
            подтверждены.
          </span>
        </div>
      )}
    </div>
  );
}

const tools = [
  "Линейка",
  "Диапазон DR",
  "Линия",
  "Луч",
  "Прямоугольник",
  "Заметка",
  "Long",
  "Short",
] as const;
type Tool = (typeof tools)[number];
type Point = { time: number; price: number };
type Mark = { tool: Tool; points: Point[]; text: string; id: string };
const price = (p: number) => Number(p.toFixed(6));
function describe(m: Mark, data: CandleResponse, last: number | null) {
  const [a, b, c] = m.points;
  if (!b) return m.tool + " · " + price(a.price) + " " + m.text;
  const delta = b.price - a.price;
  if (c)
    return (
      m.tool +
      " · RR " +
      price(Math.abs((c.price - a.price) / delta)) +
      " · " +
      [a, b, c].map((v) => price(v.price)).join(" / ")
    );
  if (m.tool === "Диапазон DR") {
    const lo = Math.min(a.price, b.price),
      hi = Math.max(a.price, b.price),
      eq = (hi + lo) / 2;
    return (
      "DR " +
      price(lo) +
      " – " +
      price(hi) +
      " · EQ " +
      price(eq) +
      (last == null
        ? ""
        : ` · ${last < lo ? "Ниже DR" : last > hi ? "Выше DR" : last === eq ? "EQ" : last > eq ? "Premium" : "Discount"} ${(((last - lo) / (hi - lo)) * 100).toFixed(1)}% · до границ ${price(Math.abs(last - lo))} / ${price(Math.abs(hi - last))}`)
    );
  }
  const count = data.candles.filter((v) => {
    const t = Date.parse(v.time) / 1000;
    return t > Math.min(a.time, b.time) && t <= Math.max(a.time, b.time);
  }).length;
  return (
    m.tool +
    " · Δ " +
    price(delta) +
    " (" +
    ((delta / a.price) * 100).toFixed(3) +
    "%) · " +
    price(delta / INSTRUMENTS[data.symbol as AnalysisSymbol].unit_size) +
    " п. · " +
    count +
    " свеч. · " +
    Math.abs(b.time - a.time) / 3600 +
    " ч"
  );
}

function shape(m: Mark, data: CandleResponse): ChartDrawing {
  const {
    id,
    tool,
    points: [a, b, c],
  } = m;
  const base = {
    id,
    symbol: data.symbol as AnalysisSymbol,
    timeframe: data.timeframe,
    layer: "claude" as const,
  };
  if (tool === "Заметка") return { ...base, type: "note", ...a, text: m.text };
  if (c)
    return {
      ...base,
      type: "trade_plan",
      time: a.time,
      entry: a.price,
      stop: b.price,
      target: c.price,
      direction: tool === "Long" ? "long" : "short",
      rr: Math.abs((c.price - a.price) / (b.price - a.price)),
      thesis: "Ручной расчёт",
    };
  if (!b)
    return {
      ...base,
      type: "level",
      label: "Уровень",
      price: a.price,
      style: "solid",
      start_time:
        tool === "Линия" ? Date.parse(data.candles[0].time) / 1000 : a.time,
    };
  const low = Math.min(a.price, b.price),
    high = Math.max(a.price, b.price),
    start_time = Math.min(a.time, b.time);
  if (tool === "Диапазон DR")
    return {
      ...base,
      type: "dr",
      high,
      low,
      eq: (low + high) / 2,
      start_time,
      label: "DR",
    };
  return {
    ...base,
    type: "zone",
    top: high,
    bottom: low,
    start_time,
    end_time: Math.max(a.time, b.time),
    kind: "custom",
    label: tool === "Линейка" ? price(b.price - a.price).toString() : "",
  };
}

export function ManualTools({ chart, series, data, side }: Props) {
  const [tool, setTool] = useState<Tool | null>(null),
    [points, setPoints] = useState<Point[]>([]),
    [marks, setMarks] = useState<Mark[]>([]);
  const [text, setText] = useState(""),
    [error, setError] = useState("");
  const key =
    "capitalive.user." + data?.symbol + "." + data?.timeframe + "." + side;
  useEffect(() => {
    try {
      const items = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (Array.isArray(items))
        setMarks(
          items.filter(
            (m) =>
              tools.includes(m?.tool) &&
              Array.isArray(m.points) &&
              m.points.length &&
              m.points.every(
                (p: Point) =>
                  Number.isFinite(p?.time) && Number.isFinite(p?.price),
              ),
          ),
        );
    } catch {}
  }, [key]);
  function save(next: Mark[]) {
    setMarks(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      setError("Доступно только до закрытия страницы");
    }
  }
  const required =
    tool === "Long" || tool === "Short"
      ? 3
      : tool === "Линия" || tool === "Луч" || tool === "Заметка"
        ? 1
        : 2;
  useEffect(() => {
    const instance = chart.current,
      s = series.current;
    if (!instance || !s || !tool || !data) return;
    const current = tool;
    function click(
      e: Parameters<Parameters<IChartApi["subscribeClick"]>[0]>[0],
    ) {
      if (!e.point || typeof e.time !== "number") return;
      const y = s!.coordinateToPrice(e.point.y);
      if (y == null || y <= 0) return;
      const p = Number(
        y.toFixed(INSTRUMENTS[data!.symbol as AnalysisSymbol].precision),
      );
      const all = [...points, { time: e.time, price: p }];
      if (
        points.length &&
        (p === points[0].price ||
          (required === 3 &&
            p > points[0].price !==
              ((current === "Long") === (points.length === 2))))
      )
        return setError("Проверьте сторону и цену границы");
      if (current === "Заметка" && !text.trim())
        return setError("Введите текст заметки");
      setError("");
      if (all.length < required) {
        setPoints(all);
        return;
      }
      save([
        ...marks,
        {
          tool: current,
          points: all,
          text: text.trim(),
          id: "user-" + crypto.randomUUID(),
        },
      ]);
      setTool(null);
      setPoints([]);
      setText("");
    }
    instance.subscribeClick(click);
    return () => instance.unsubscribeClick(click);
  }, [chart, series, tool, points, text, marks, data, required, key]);
  useEffect(() => {
    const s = series.current;
    if (!s || !chart.current || !data?.candles.length || !marks.length) return;
    const overlay = claudePrimitive(
      chart.current,
      s,
      data,
      marks.map((m) => shape(m, data)),
    );
    s.attachPrimitive(overlay);
    return () => {
      if (series.current === s) s.detachPrimitive(overlay);
    };
  }, [data, marks, series, chart]);
  if (!data) return null;
  return (
    <div className="manual-tools">
      <details
        onToggle={(e) => {
          if (!e.currentTarget.open) {
            setTool(null);
            setPoints([]);
          }
        }}
      >
        <summary>Инструменты {marks.length || ""}</summary>
        <div className="desk-options">
          {tools.map((t) => (
            <button
              type="button"
              key={t}
              aria-pressed={t === tool}
              onClick={() => {
                setTool(t === tool ? null : t);
                setPoints([]);
                setError("");
              }}
            >
              {t}
            </button>
          ))}
        </div>
        {tool === "Заметка" && (
          <input
            aria-label="Текст заметки"
            maxLength={160}
            placeholder="Текст заметки"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        )}
        <small>
          {tool
            ? `Выберите на графике · ${points.length + 1}/${required} · ${required === 3 ? ["вход", "стоп", "цель"][points.length] : required === 2 ? "две границы" : "точка"} ${points.map((p) => p.price).join(" / ")}`
            : "Ваши рисунки сохраняются в этом браузере для текущего инструмента, периода и стороны."}{" "}
          {error}
        </small>
      </details>
      {marks.map((m) => (
        <div key={m.id}>
          <button
            aria-label="Удалить рисунок"
            onClick={() => save(marks.filter((x) => x !== m))}
          >
            ×
          </button>{" "}
          {describe(m, data, data.candles.at(-1)?.close[side] ?? null)}
        </div>
      ))}
    </div>
  );
}
