import { useEffect, useState } from "react";
import type { Timeframe } from "@/lib/candle-data";
import type { ChartDrawing } from "@/lib/chart-mcp/model";

const empty: ChartDrawing[] = [];
type Snapshot = { scope: string; drawings: ChartDrawing[]; failed: boolean };

export function useClaudeDrawings(symbol: string, timeframe: Timeframe, visible: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const scope = new URLSearchParams({ symbol, timeframe }).toString();
  useEffect(() => {
    setSnapshot(null);
    if (!visible) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await fetch("/api/drawings?" + scope, { signal: abort.signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const body = await response.json() as { drawings: ChartDrawing[] };
        if (!Array.isArray(body.drawings)) throw new Error();
        const drawings = body.drawings.filter(d => d.symbol === symbol && d.timeframe === timeframe && d.layer === "claude");
        if (!abort.signal.aborted) setSnapshot({ scope, drawings, failed: false });
      } catch {
        if (!abort.signal.aborted) setSnapshot(old => ({ scope, drawings: old?.scope === scope ? old.drawings : empty, failed: true }));
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(poll, 4_000);
      }
    }
    void poll();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [visible, scope, symbol, timeframe]);
  const current = visible && snapshot?.scope === scope ? snapshot : null;
  return { drawings: current?.drawings ?? empty, failed: current?.failed ?? false };
}

export function ClaudeDrawingList({ drawings }: { drawings: ChartDrawing[] }) {
  if (!drawings.length) return null;
  const at = (seconds: number) => new Date(seconds * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC";
  return <details className="claude-list">
    <summary>Разметка Claude · {drawings.length}</summary>
    <ul>{drawings.map(d => {
      let description: string;
      switch (d.type) {
        case "level": description = d.label + " · " + d.price; break;
        case "zone": description = d.kind + " · " + d.label + " · " + d.bottom + " – " + d.top; break;
        case "dr": description = "DR · " + d.label + " · " + d.low + " – " + d.high + " · 0.5 = " + d.eq; break;
        case "point": description = d.kind + " · " + d.label + " · " + d.price; break;
        case "trade_plan": description = d.direction + " · RR " + d.rr.toLocaleString("en-US", { maximumFractionDigits: 2 })
          + " · Entry " + d.entry + " · Stop " + d.stop + " · Target " + d.target + " · " + d.thesis; break;
      }
      return <li key={d.id}>{description}<small>{at("time" in d ? d.time : d.start_time)}
        {"end_time" in d && d.end_time !== undefined && " – " + at(d.end_time)}</small></li>;
    })}</ul>
  </details>;
}
