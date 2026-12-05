"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CandlestickSeries, ColorType, CrosshairMode, createChart, type IChartApi, type ISeriesApi, type Time, type UTCTimestamp } from "lightweight-charts";
import { TIMEFRAMES, type Candle, type CandleResponse, type PriceSide, type Timeframe } from "@/lib/candle-data";
import AnalysisChart from "./analysis-chart";
import { ClaudeDrawingList, DrawingActions, useChartOwner, useClaudeDrawings } from "./claude-layer";
import { claudePrimitive } from "./claude-primitive";
import { CHART_LAYERS, type ChartLayers, type ChartElement } from "@/lib/chart-mcp/chart-view";

function utc(value: string) { return `${value.replace("T", " ").replace(".000Z", "").replace("Z", "")} UTC`; }
const number = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString("en-US", { maximumFractionDigits: 6 });

type ChartProps = { instruments: { symbol: string; name: string }[] };
type ChartSelection = { symbol: string; timeframe: Timeframe; layers: ChartLayers | "none"; showInactive:boolean };
const defaultSelection: ChartSelection = { symbol: "NAS100", timeframe: "H4", layers:"claude", showInactive:false };
const layerLabels = {claude:"Claude",engine:"Движок",all:"Все"};
const emptyElements: ChartElement[] = [];

export default function CandleChart({ instruments }: ChartProps) {
  const [selection, setSelection] = useState(defaultSelection);
  return <ChartPanel instruments={instruments} selection={selection} onChange={setSelection} legacyAnalysis />;
}

export function LinkedCandleChart({ instruments }: ChartProps) {
  const query = useSearchParams();
  const symbol = instruments.find(item => item.symbol === query.get("symbol"))?.symbol ?? defaultSelection.symbol;
  const timeframe = TIMEFRAMES.find(value => value === query.get("tf")) ?? defaultSelection.timeframe;
  const layers = CHART_LAYERS.find(layer => layer === query.get("layers")) ?? (query.get("layer") === "none" ? "none" : "claude");
  const showInactive = query.get("show_inactive") === "true";
  function update(next: ChartSelection) {
    const url = new URL(window.location.href);
    url.searchParams.set("symbol", next.symbol);
    url.searchParams.set("tf", next.timeframe);
    url.searchParams.delete("layer");
    if (next.layers === "none") {url.searchParams.delete("layers"); url.searchParams.set("layer","none");}
    else url.searchParams.set("layers",next.layers);
    if (next.showInactive) url.searchParams.set("show_inactive","true");
    else url.searchParams.delete("show_inactive");
    window.history.pushState(null, "", url);
  }
  return <ChartPanel instruments={instruments} selection={{ symbol, timeframe, layers, showInactive }} onChange={update} />;
}

function ChartPanel({ instruments, selection, onChange, legacyAnalysis }: ChartProps & {
  selection: ChartSelection; onChange: (value: ChartSelection) => void; legacyAnalysis?:boolean;
}) {
  const { symbol, timeframe, layers, showInactive } = selection;
  const claudeVisible = layers === "claude" || layers === "all";
  const engineVisible = layers === "engine" || layers === "all";
  const [side, setSide] = useState<PriceSide>("bid");
  const { drawings, failed: drawingsFailed, remove } = useClaudeDrawings(symbol, timeframe, claudeVisible);
  const [selectedId, setSelectedId] = useState<string|null>(null);
  const selectedDrawing = drawings.find(d => d.id === selectedId) ?? null;
  const owner = useChartOwner();
  const [engine, setEngine] = useState<{scope:string;elements:ChartElement[];failed:boolean}|null>(null);
  const scope = new URLSearchParams({symbol,timeframe}).toString();
  const currentEngine = engineVisible && engine?.scope === scope ? engine : null;
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const [data, setData] = useState<CandleResponse | null>(null);
  const [selected, setSelected] = useState<Candle | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const rows = useRef(new Map<number, Candle>());
  const chartIdentity = useRef("");

  useEffect(() => {
    if (!container.current) return;
    const instance = createChart(container.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "#111a29" }, textColor: "#a8b8cd", attributionLogo: true },
      grid: { vertLines: { color: "#1c293b" }, horzLines: { color: "#1c293b" } },
      crosshair: { mode: CrosshairMode.Normal },
      timeScale: { timeVisible: true, secondsVisible: false, borderColor: "#2a3a51" },
      rightPriceScale: { borderColor: "#2a3a51" },
      localization: { locale: "en-GB", timeFormatter: (time: Time) => typeof time === "number" ? utc(new Date(time * 1000).toISOString()) : String(time) },
    });
    chart.current = instance;
    series.current = instance.addSeries(CandlestickSeries, {
      upColor: "#43d8b0", downColor: "#f37f89", borderVisible: false,
      wickUpColor: "#43d8b0", wickDownColor: "#f37f89",
    });
    instance.subscribeCrosshairMove(param => {
      setSelected(typeof param.time === "number" ? rows.current.get(param.time) ?? null : null);
    });
    instance.subscribeClick(param => {
      const id = param.hoveredInfo?.objectId ?? param.hoveredObjectId;
      setSelectedId(typeof id === "string" ? id : null);
      container.current?.focus({preventScroll:true});
    });
    const scale = instance.timeScale();
    let lastWidth = -1;
    function margin(width:number) {
      if (width <= 0 || lastWidth === width) return;
      lastWidth = width;
      scale.applyOptions({rightOffsetPixels:Math.round(width * 0.2)});
    }
    scale.subscribeSizeChange(margin);
    margin(scale.width());
    return () => { scale.unsubscribeSizeChange(margin); instance.remove(); chart.current = null; series.current = null; };
  }, []);

  useEffect(() => { setSelectedId(null); }, [symbol,timeframe,claudeVisible]);

  useEffect(() => {
    setEngine(null);
    if (!engineVisible) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await fetch("/api/chart-elements?" + scope, {cache:"no-store",signal:abort.signal});
        if (!response.ok) throw new Error();
        const {elements} = await response.json();
        if (!Array.isArray(elements)) throw new Error();
        if (!abort.signal.aborted) setEngine({scope,elements,failed:false});
      } catch {
        if (!abort.signal.aborted) setEngine({scope,elements:emptyElements,failed:true});
      } finally { if (!abort.signal.aborted) timer = setTimeout(poll,60000); }
    }
    void poll();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [engineVisible,scope]);

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    setData(null);
    setSelected(null);
    setError("");
    setLoading(true);
    async function load() {
      let delay = 60_000;
      try {
        const response = await fetch(`/api/candles?${new URLSearchParams({ symbol, timeframe })}`, { signal: abort.signal, cache: "no-store" });
        const body = await response.json();
        if (!response.ok || !body.ok) {
          delay = Math.max(delay, (Number(response.headers.get("Retry-After")) || 60) * 1000);
          throw new Error(body.error?.message ?? "Свечи недоступны");
        }
        if (!abort.signal.aborted) { setData(body); setError(""); }
      } catch (reason) {
        if (!abort.signal.aborted) {
          setData(null);
          setError(reason instanceof Error ? reason.message : "Не удалось загрузить свечи");
        }
      } finally {
        if (!abort.signal.aborted) {
          setLoading(false);
          timer = setTimeout(load, delay);
        }
      }
    }
    void load();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [symbol, timeframe, refresh]);

  useEffect(() => {
    if (!series.current || !chart.current) return;
    rows.current = new Map();
    const currentData = data?.symbol === symbol && data.timeframe === timeframe ? data : null;
    const plotted = (currentData?.candles ?? []).flatMap(candle => {
      const open = candle.open[side], high = candle.high[side], low = candle.low[side], close = candle.close[side];
      const time = Date.parse(candle.time) / 1000 as UTCTimestamp;
      if (open === null || high === null || low === null || close === null) return [{ time }];
      rows.current.set(time, candle);
      return [{ time, open, high, low, close, ...(!candle.is_closed ? { color: "#eebc61", wickColor: "#eebc61", borderColor: "#eebc61" } : {}) }];
    });
    series.current.applyOptions({ priceFormat: { type: "price", precision: symbol==='JP225'?1:/USDJPY/.test(symbol) ? 3 : /EURUSD|GBPUSD/.test(symbol) ? 5 : /XAGUSD/.test(symbol) ? 3 : 2, minMove: symbol==='JP225'?0.1:/EURUSD|GBPUSD/.test(symbol) ? 0.00001 : /USDJPY|XAGUSD/.test(symbol) ? 0.001 : 0.01 } });
    series.current.setData(plotted);
    setSelected(null);
    const identity = `${symbol}:${timeframe}:${side}`;
    if (currentData && chartIdentity.current !== identity) {
      chart.current.timeScale().fitContent();
      chartIdentity.current = identity;
    }
  }, [data, side, symbol, timeframe]);

  useEffect(() => {
    const target = series.current;
    if (!target || !chart.current || !data?.candles.length || (!drawings.length && !currentEngine?.elements.length) || data.symbol !== symbol || data.timeframe !== timeframe) return;
    const primitive = claudePrimitive(chart.current, target, data, drawings, {elements:currentEngine?.elements, showInactive, selectedId:selectedDrawing?.id});
    target.attachPrimitive(primitive);
    return () => { if (series.current === target) target.detachPrimitive(primitive); };
  }, [data, drawings, currentEngine, selectedDrawing?.id, showInactive, symbol, timeframe]);

  const candle = selected ?? data?.candles.at(-1);
  const last = data?.candles.at(-1);
  const missingSide = data?.candles.filter(row => row.open[side] === null).length ?? 0;
  const currentPeriod = data?.metadata.diagnostics.current_period;
  return <section className="chart-panel" aria-label="Свечной график">
    <div className="controls">
      <label>Инструмент<select value={symbol} onChange={event => onChange({ ...selection, symbol: event.target.value })}>
        {instruments.map(item => <option key={item.symbol} value={item.symbol}>{item.symbol} · {item.name}</option>)}
      </select></label>
      <div className="control-group"><span>Период</span><div className="segmented">
        {TIMEFRAMES.map(value => <button key={value} aria-pressed={value === timeframe} onClick={() => onChange({ ...selection, timeframe: value })}>{value}</button>)}
      </div></div>
      <div className="control-group"><span>Сторона цены</span><div className="segmented">
        {(["bid", "ask"] as const).map(value => <button key={value} aria-pressed={value === side} onClick={() => setSide(value)}>{value.toUpperCase()}</button>)}
      </div></div>
      <div className="control-group"><span>Слои</span><div className="segmented" role="group" aria-label="Слои">
        {CHART_LAYERS.map(layer => <button type="button" key={layer} aria-pressed={layers === layer} onClick={() => onChange({...selection,layers:layer})}>{layerLabels[layer]}</button>)}
      </div></div>
      {engineVisible && <label className="claude-toggle"><input type="checkbox" checked={showInactive} onChange={event => onChange({...selection,showInactive:event.target.checked})}/>Неактивные</label>}
      {engineVisible && side === "ask" && <span className="chart-source">PA · BID</span>}
      <button className="fit-button" onClick={() => chart.current?.timeScale().fitContent()}>Весь диапазон</button>
      <DrawingActions key={symbol + timeframe} symbol={symbol} timeframe={timeframe} selected={selectedDrawing} owner={owner} remove={remove} />
      <span className="environment">{data?.environment.toUpperCase() ?? "—"}</span>
    </div>
    <div className="ohlc" aria-live="polite">
      <strong>{symbol} · {timeframe} · {side.toUpperCase()}</strong>
      <span>O <b>{number(candle?.open[side])}</b></span><span>H <b>{number(candle?.high[side])}</b></span>
      <span>L <b>{number(candle?.low[side])}</b></span><span>C <b>{number(candle?.close[side])}</b></span>
    </div>
    <div className="chart-wrap">
      <div ref={container} tabIndex={0} className="chart-canvas" aria-label={`${symbol} ${timeframe}, цены ${side}, время UTC`} />
      {loading && <div className="chart-message" role="status">Загрузка свечей Capital.com…</div>}
      {error && <div className="chart-message" role="alert"><strong>Данные недоступны</strong><p>{error}</p><button onClick={() => setRefresh(value => value + 1)}>Повторить</button></div>}
    </div>
    {drawingsFailed && <p className="data-warning" role="status">Не удалось обновить разметку Claude. Повторяем запрос.</p>}
    {currentEngine?.failed && <p className="data-warning" role="status">Элементы движка недоступны. Повторяем запрос.</p>}
    <ClaudeDrawingList drawings={drawings} selectedId={selectedDrawing?.id ?? null} select={setSelectedId} />
    <div className="chart-info">
      <span>Начало свечи: {candle ? utc(candle.time) : "—"}{candle && <b className={candle.is_closed ? "" : "forming"}> · {candle.is_closed ? "закрыта*" : "формируется*"}</b>}</span>
      <span>Загружено: {data ? utc(data.fetched_at) : "—"}</span>
    </div>
    <p className="chart-note">{data ? `${data.candles.length} свечей · ${data.epic} · ` : ""}Колесо мыши — масштаб, перетаскивание — история. Все даты в UTC. Обновление раз в минуту.</p>
    <p className="chart-note"><span className="forming">● Янтарная свеча формируется.</span> *Статус рассчитан на момент загрузки по следующей свече или длительности периода; это не флаг закрытия от провайдера.{last && !last.is_closed ? " Последняя свеча ещё может измениться." : ""}</p>
    {currentPeriod && currentPeriod.status !== "present" && <p className="data-warning" role="status">
      Свеча текущего периода {utc(currentPeriod.time)} отсутствует: {currentPeriod.status === "filtered_by_validation"
        ? "строка провайдера исключена проверкой цен" : currentPeriod.status === "not_yet_fetched"
          ? "период начался после загрузки данных" : "нет в ответе провайдера; торговое расписание не проверено"}.
      Последняя показанная свеча не заменяет текущую.
    </p>}
    {data?.metadata.insufficient_history && <p className="data-warning">Доступно меньше валидных свечей, чем запрошено: {data.metadata.returned} из {data.metadata.requested}.</p>}
    {(missingSide > 0 || (data?.metadata.discarded_rows ?? 0) > 0 || (data?.metadata.discarded_sides ?? 0) > 0) && <p className="data-warning">Проверка данных: пропущено строк — {data?.metadata.discarded_rows}; некорректных сторон — {data?.metadata.discarded_sides}; свечей без {side.toUpperCase()} — {missingSide}. Пропуски не заполняются.</p>}
    {legacyAnalysis && data && <details className="legacy-analysis" open={analysisOpen} onToggle={event => setAnalysisOpen(event.currentTarget.open)}>
      <summary>Детальный технический анализ</summary>
      {analysisOpen && <AnalysisChart data={data} side={side} />}
    </details>}
  </section>;
}
