"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CandlestickSeries, ColorType, CrosshairMode, LineStyle, createChart, createTextWatermark, type IChartApi, type ISeriesApi, type Time, type UTCTimestamp } from "lightweight-charts";
import { TIMEFRAMES, type Candle, type CandleResponse, type PriceSide, type Timeframe } from "@/lib/candle-data";
import "./market-tools.css";
import {Layout} from "./chart-layout";
import {MarketTools,ManualTools} from "./market-tools";
import {ACTIVE_RESEARCH_SYMBOLS,canonicalSymbol,canonicalFrame} from "@/lib/active-research-markets";
import AnalysisChart from "./analysis-chart";
import { ClaudeDrawingList, DrawingActions, useChartOwner, useClaudeDrawings } from "./claude-layer";
import { claudePrimitive } from "./claude-primitive";
import PriceAlertControls from "./price-alert-controls";
import { CHART_LAYERS, type ChartLayers, type ChartElement } from "@/lib/chart-mcp/chart-view";
import { chartTheme, contrastLabel } from "@/lib/chart-mcp/theme";

function utc(value: string) { return `${value.replace("T", " ").replace(".000Z", "").replace("Z", "")} UTC`; }
const number = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString("en-US", { maximumFractionDigits: 6 });

type ChartProps = { markets:string[]; instruments: { symbol: string; name: string }[] };
type ChartSelection = { symbol: string; timeframe: Timeframe; layers: ChartLayers | "none"; showInactive:boolean };
const defaultSelection: ChartSelection = { symbol: "NAS100", timeframe: "H4", layers:"claude", showInactive:false };
const layerLabels = {claude:"Claude",engine:"Движок",all:"Все"};
const emptyElements: ChartElement[] = [];

function fitCandles(chart: IChartApi) {
  chart.priceScale("right").setAutoScale(true);
  chart.timeScale().fitContent();
}

export default function CandleChart({ instruments,markets }: ChartProps) {
  const [selection, setSelection] = useState(defaultSelection);
  return <ChartPanel markets={markets} instruments={instruments} selection={selection} onChange={setSelection} legacyAnalysis />;
}

export function LinkedCandleChart({ instruments,markets }: ChartProps) {
  const query = useSearchParams();
  const symbol = canonicalSymbol(query.get("symbol")??defaultSelection.symbol);
  if(!markets.includes(symbol))return <p role="alert">Инструмент не поддерживается. <a href="/api/instruments">Список инструментов</a></p>;
  const timeframe = TIMEFRAMES.find(value => value === canonicalFrame(query.get("tf")??query.get("timeframe")??defaultSelection.timeframe));
  if(!timeframe)return <p role="alert">Недоступный период. Выберите MN1, W1, D1, H4 или H1.</p>;
  const layers = CHART_LAYERS.find(layer => layer === query.get("layers")) ?? (query.get("layer") === "none" || query.get("layers")==="none" ? "none" : "claude");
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
  return <ChartPanel markets={markets} instruments={instruments} selection={{ symbol, timeframe, layers, showInactive }} grid={query.get("grid") === "true"} onChange={update} />;
}

function ChartPanel({ instruments, markets, selection, onChange, legacyAnalysis, grid = false }: ChartProps & {
  selection: ChartSelection; onChange: (value: ChartSelection) => void; legacyAnalysis?:boolean; grid?:boolean;
}) {
  const { symbol, timeframe, layers, showInactive } = selection;
  const [clean,setClean]=useState(false);
  const rawOnly=!ACTIVE_RESEARCH_SYMBOLS.some(s=>s===symbol);
  const claudeVisible = !rawOnly && !clean && (layers === "claude" || layers === "all");
  const engineVisible = !rawOnly && !clean && (layers === "engine" || layers === "all");

  const [side, setSide] = useState<PriceSide>("bid");
  const { drawings, failed: drawingsFailed, remove } = useClaudeDrawings(symbol, timeframe, claudeVisible);
  const [selectedId, setSelectedId] = useState<string|null>(null);
  const selectedDrawing = drawings.find(d => d.id === selectedId) ?? null;
  const [overflowIds, setOverflowIds] = useState<string[]>([]);
  const overflowPlans = drawings.filter(d => d.type === "trade_plan").filter(d => overflowIds.includes(d.id));
  const owner = useChartOwner();
  const [engine, setEngine] = useState<{scope:string;elements:ChartElement[];failed:boolean}|null>(null);
  const scope = new URLSearchParams({symbol,timeframe}).toString();
  const currentEngine = engineVisible && engine?.scope === scope ? engine : null;
  const [loaded, setData] = useState<CandleResponse | null>(null);
  const data = loaded?.symbol===symbol&&loaded.timeframe===timeframe?loaded:null;
  const [selected, setSelected] = useState<Candle | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const rows = useRef(new Map<number, Candle>());
  const chartIdentity = useRef("");
  const ranges=useRef(new Map<string,{from:number;to:number}>());

  useEffect(() => {
    if (!container.current) return;
    const crosshairLine = { color: chartTheme.crosshair, style: LineStyle.Dashed, width: 1 as const, labelBackgroundColor: chartTheme.crosshair };
    const instance = createChart(container.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: chartTheme.background }, textColor: chartTheme.axis, fontSize: 12, attributionLogo: true },
      grid: { vertLines: { visible: false, color: chartTheme.grid }, horzLines: { visible: false, color: chartTheme.grid } },
      crosshair: { mode: CrosshairMode.Normal, vertLine: crosshairLine, horzLine: crosshairLine },
      timeScale: { timeVisible: true, secondsVisible: false, borderVisible: false },
      rightPriceScale: { borderVisible: false },
      localization: { locale: "en-GB", timeFormatter: (time: Time) => typeof time === "number" ? utc(new Date(time * 1000).toISOString()) : String(time) },
    });
    chart.current = instance;
    series.current = instance.addSeries(CandlestickSeries, {
      upColor: chartTheme.up, downColor: chartTheme.down, borderVisible: false,
      wickUpColor: chartTheme.up, wickDownColor: chartTheme.down,
      lastValueVisible: false, priceLineVisible: false,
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

  useEffect(() => {
    chart.current?.applyOptions({ grid: { vertLines: { visible: grid }, horzLines: { visible: grid } } });
  }, [grid]);

  useEffect(() => {
    if (!chart.current) return;
    const watermark = createTextWatermark(chart.current.panes()[0], {
      horzAlign: "center", vertAlign: "center",
      lines: [{ text: symbol + " · " + timeframe, color: "rgba(255,255,255,0.04)", fontSize: 72, fontStyle: "bold" }],
    });
    return () => { if (chart.current) watermark.detach(); };
  }, [symbol, timeframe]);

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
        if (!response.ok || !body.ok || body.symbol!==symbol || body.timeframe!==timeframe) {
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
    const reconnect=()=>{if(!abort.signal.aborted)setRefresh(n=>n+1)};
    window.addEventListener("online",reconnect);
    void load();
    return () => { abort.abort(); clearTimeout(timer); window.removeEventListener("online",reconnect); };
  }, [symbol, timeframe, refresh]);

  useEffect(() => {
    if (!series.current || !chart.current) return;
    const previous=chartIdentity.current;
    const visible=chart.current.timeScale().getVisibleLogicalRange();
    if(previous && visible && rows.current.size && previous!==`${symbol}:${timeframe}:${side}`){
      ranges.current.set(previous,{from:visible.from,to:visible.to});
    }
    rows.current = new Map();
    const currentData = data?.symbol === symbol && data.timeframe === timeframe ? data : null;
    const plotted = (currentData?.candles ?? []).map(candle => {
      const open = candle.open[side], high = candle.high[side], low = candle.low[side], close = candle.close[side];
      const time = Date.parse(candle.time) / 1000 as UTCTimestamp;
      if (open === null || high === null || low === null || close === null) return { time };
      rows.current.set(time, candle);
      return { time, open, high, low, close };
    });
    series.current.applyOptions({ priceFormat: { type: "price", precision: symbol==='JP225'?1:/USDJPY|USOIL|BRENT/.test(symbol) ? 3 : /EURUSD|GBPUSD/.test(symbol) ? 5 : /XAGUSD/.test(symbol) ? 3 : 2, minMove: symbol==='JP225'?0.1:/EURUSD|GBPUSD/.test(symbol) ? 0.00001 : /USDJPY|XAGUSD|USOIL|BRENT/.test(symbol) ? 0.001 : 0.01 } });
    series.current.setData(plotted);
    setSelected(null);
    const identity = `${symbol}:${timeframe}:${side}`;
    if (currentData && chartIdentity.current !== identity) {
      fitCandles(chart.current);
      const saved=ranges.current.get(identity);
      if(saved&&saved.from<plotted.length&&saved.to>=0)chart.current.timeScale().setVisibleLogicalRange(saved);
      chartIdentity.current = identity;
    }
    if(!currentData)chartIdentity.current="";
    const latest = plotted.findLast(bar => bar.close !== undefined);
    if (latest?.close !== undefined && latest.open !== undefined) {
      const target = series.current;
      const color = latest.close >= latest.open ? chartTheme.up : chartTheme.down;
      const line = target.createPriceLine({
        price: latest.close, color, lineWidth: 1, lineStyle: LineStyle.Dashed,
        axisLabelVisible: true, axisLabelColor: color, axisLabelTextColor: contrastLabel(color),
      });
      return () => { if (series.current === target) target.removePriceLine(line); };
    }
  }, [data, side, symbol, timeframe]);

  useEffect(() => {
    const target = series.current;
    if (!target || !chart.current || !data?.candles.length || (!drawings.length && !currentEngine?.elements.length) || data.symbol !== symbol || data.timeframe !== timeframe) {
      setOverflowIds([]);
      return;
    }
    const primitive = claudePrimitive(chart.current, target, data, drawings, {elements:currentEngine?.elements, showInactive, selectedId:selectedDrawing?.id, thesisOverflow:setOverflowIds});
    target.attachPrimitive(primitive);
    return () => { if (series.current === target) target.detachPrimitive(primitive); };
  }, [data, drawings, currentEngine, selectedDrawing?.id, showInactive, symbol, timeframe]);

  const candle = data ? selected ?? data.candles.at(-1) : null;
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
      {rawOnly?<span className="environment">RAW OHLC</span>:<><div className="control-group"><span>Слои</span><div className="segmented" role="group" aria-label="Слои">
        {CHART_LAYERS.map(layer => <button type="button" key={layer} aria-pressed={!clean&&layers === layer} onClick={() => {setClean(false);onChange({...selection,layers:layer})}}>{layerLabels[layer]}</button>)}
      </div></div>
      <button type="button" aria-pressed={clean} onClick={()=>setClean(!clean)}>Чистый график</button></> }
      {engineVisible && <label className="claude-toggle"><input type="checkbox" checked={showInactive} onChange={event => onChange({...selection,showInactive:event.target.checked})}/>Неактивные</label>}
      {engineVisible && side === "ask" && <span className="chart-source">PA · BID</span>}
      <button className="fit-button" onClick={() => chart.current && fitCandles(chart.current)}>Весь диапазон</button>
      {!rawOnly&&<DrawingActions key={symbol + timeframe} symbol={symbol} timeframe={timeframe} selected={selectedDrawing} owner={owner} remove={remove} />}
      <PriceAlertControls token={owner.token} />
    </div>
    <div className="chart-extras">
    <MarketTools chart={chart} series={series} side={side} symbol={symbol} data={data} clean={clean}/>
    {!rawOnly&&<ManualTools key={scope+side+!!data} chart={chart} series={series} side={side} symbol={symbol} data={data} clean={clean}/>}
    </div>
    <div className="ohlc" aria-live="polite">
      <strong>{symbol} · {timeframe} · {side.toUpperCase()}</strong>
      <span>O <b>{number(candle?.open[side])}</b></span><span>H <b>{number(candle?.high[side])}</b></span>
      <span>L <b>{number(candle?.low[side])}</b></span><span>C <b>{number(candle?.close[side])}</b></span>
    </div>
    {overflowPlans.length > 0 && <div className="chart-theses">
      {overflowPlans.map(plan => <button key={plan.id} type="button" aria-pressed={selectedId === plan.id} onClick={() => setSelectedId(plan.id)}>
        <strong>Тезис · {plan.anchor_timeframe ?? plan.timeframe} · RR {Number(plan.rr.toFixed(2))}</strong>
        <span>{plan.thesis}</span>
      </button>)}
    </div>}
    <Layout chart={chart} series={series} side={side} symbol={symbol} data={data} tf={timeframe} markets={markets}>
    <div className="chart-wrap">
      <div ref={container} tabIndex={0} className="chart-canvas" aria-label={`${symbol} ${timeframe}, цены ${side}, время UTC`} />
      {loading && <div className="chart-message" role="status">Загрузка свечей Capital.com…</div>}
      {error && <div className="chart-message" role="alert"><strong>Данные недоступны</strong><p>{error}</p><button onClick={() => setRefresh(value => value + 1)}>Повторить</button></div>}
    </div>
    </Layout>
    {drawingsFailed && <p className="data-warning" role="status">Не удалось обновить разметку Claude. Повторяем запрос.</p>}
    {currentEngine?.failed && <p className="data-warning" role="status">Элементы движка недоступны. Повторяем запрос.</p>}
    <ClaudeDrawingList drawings={drawings} selectedId={selectedDrawing?.id ?? null} select={setSelectedId} />
    <div className="chart-info">
      <span>Начало свечи: {candle ? utc(candle.time) : "—"}{candle && <b className={candle.is_closed ? "" : "forming"}> · {candle.is_closed ? "закрыта*" : "формируется*"}</b>}</span>
      <span>Загружено: {data ? utc(data.fetched_at) : "—"}</span>
    </div>
    <p className="chart-note">{data ? `${data.candles.length} свечей · ${data.epic} · ` : ""}Колесо мыши — масштаб, перетаскивание — история. Все даты в UTC. Обновление раз в минуту.</p>
    <p className="chart-note">*Статус рассчитан на момент загрузки по следующей свече или длительности периода. Провайдер не передаёт флаг закрытия.{last && !last.is_closed ? " Последняя свеча ещё может измениться." : ""}</p>
    {currentPeriod && currentPeriod.status !== "present" && <p className="data-warning" role="status">
      Свеча текущего периода {utc(currentPeriod.time)} отсутствует: {currentPeriod.status === "filtered_by_validation"
        ? "строка провайдера исключена проверкой цен" : currentPeriod.status === "not_yet_fetched"
          ? "период начался после загрузки данных" : "нет в ответе провайдера; торговое расписание не проверено"}.
      Последняя показанная свеча не заменяет текущую.
    </p>}
    {data?.metadata.insufficient_history && <p className="data-warning">Доступно меньше валидных свечей, чем запрошено: {data.metadata.returned} из {data.metadata.requested}.</p>}
    {(missingSide > 0 || (data?.metadata.discarded_rows ?? 0) > 0 || (data?.metadata.discarded_sides ?? 0) > 0) && <p className="data-warning">Проверка данных: пропущено строк — {data?.metadata.discarded_rows}; некорректных сторон — {data?.metadata.discarded_sides}; свечей без {side.toUpperCase()} — {missingSide}. Пропуски не заполняются.</p>}
    {legacyAnalysis && !rawOnly && !clean && data && <AnalysisChart data={data} side={side} />}
  </section>;
}
