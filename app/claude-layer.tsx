import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Timeframe } from "@/lib/candle-data";
import type { ChartDrawing } from "@/lib/chart-mcp/model";
import { drawingTitle } from "@/lib/chart-mcp/style";

const empty: ChartDrawing[] = [];
type Snapshot = { scope: string; drawings: ChartDrawing[]; failed: boolean };

export function useClaudeDrawings(symbol: string, timeframe: Timeframe, visible: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const revision = useRef(0);
  const scope = new URLSearchParams({ symbol, timeframe }).toString();
  useEffect(() => {
    setSnapshot(null);
    if (!visible) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const startedAt = revision.current;
      try {
        const response = await fetch("/api/drawings?" + scope, { signal: abort.signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const body = await response.json() as { drawings: ChartDrawing[] };
        if (!Array.isArray(body.drawings)) throw new Error();
        const drawings = body.drawings.filter(d => d.symbol === symbol && d.timeframe === timeframe && d.layer === "claude");
        if (!abort.signal.aborted && revision.current === startedAt) setSnapshot({ scope, drawings, failed: false });
      } catch {
        if (!abort.signal.aborted && revision.current === startedAt) setSnapshot(old => ({ scope, drawings: old?.scope === scope ? old.drawings : empty, failed: true }));
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(poll, 4_000);
      }
    }
    void poll();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [visible, scope, symbol, timeframe]);
  const current = visible && snapshot?.scope === scope ? snapshot : null;
  async function clear(token: string) {
    const response = await fetch("/api/drawings?" + scope, {
      method: "DELETE", headers: { Authorization: "Bearer " + token }, cache: "no-store", redirect: "error",
    });
    if (!response.ok) return response.status;
    revision.current++;
    setSnapshot(old => old?.scope === scope ? { scope, drawings: empty, failed: false } : old);
    return response.status;
  }
  return { drawings: current?.drawings ?? empty, failed: current?.failed ?? false, clear };
}

function readToken(value: string) {
  const input = value.trim();
  if (/^[A-Za-z0-9_-]{43,128}$/.test(input)) return input;
  try {
    const url = new URL(input);
    if (url.protocol === "https:" || url.protocol === "http:") return url.pathname.match(/^\/mcp\/([A-Za-z0-9_-]{43,128})\/?$/)?.[1];
  } catch { /* Invalid connector URL. */ }
}

export function ClearClaudeDrawings({ scope, clear }: { scope: string; clear: (token: string) => Promise<number> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    const input = password.current;
    if (!input || busy) return;
    const token = readToken(input.value);
    input.value = "";
    if (!token) {
      setError("Проверьте формат токена или URL коннектора MCP.");
      input.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      const code = await clear(token);
      if (code >= 200 && code < 300) {
        dialog.current?.close();
        setStatus("Рисунки Claude удалены для " + scope + ".");
      } else if ([401, 403, 404].includes(code)) {
        setError("Нет доступа. Проверьте токен коннектора MCP.");
      } else {
        setError("Не удалось удалить рисунки. Повторите попытку.");
      }
    } catch {
      setError("Не удалось подтвердить удаление. Проверьте соединение и повторите попытку.");
    } finally {
      setBusy(false);
    }
  }
  return <>
    <button type="button" onClick={() => {
      setStatus("");
      setError("");
      dialog.current?.showModal();
    }}>Удалить рисунки Claude</button>
    {status && <span role="status" className="claude-clear-status">{status}</span>}
    <dialog ref={dialog} className="claude-dialog" aria-labelledby="clear-claude-title"
      onCancel={event => { if (busy) event.preventDefault(); }}
      onClose={() => { if (password.current) password.current.value = ""; }}>
      <form onSubmit={submit} autoComplete="off">
        <h2 id="clear-claude-title">Удалить рисунки Claude?</h2>
        <p>Все рисунки слоя Claude для <strong>{scope}</strong> будут удалены.</p>
        <label>Токен или URL коннектора MCP
          <input ref={password} type="password" required autoFocus autoComplete="off" spellCheck={false} disabled={busy} />
        </label>
        {error && <p role="alert">{error}</p>}
        <div className="claude-dialog-actions">
          <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>Отмена</button>
          <button type="submit" disabled={busy}>{busy ? "Удаляем…" : "Удалить"}</button>
        </div>
      </form>
    </dialog>
  </>;
}

export function ClaudeDrawingList({ drawings }: { drawings: ChartDrawing[] }) {
  if (!drawings.length) return null;
  const at = (seconds: number) => new Date(seconds * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC";
  return <details className="claude-list">
    <summary>Разметка Claude · {drawings.length}</summary>
    <ul>{drawings.map(d => {
      const description = d.type === "trade_plan"
        ? d.direction + " · RR " + d.rr.toLocaleString("en-US", { maximumFractionDigits: 2 })
          + " · Entry " + d.entry + " · Stop " + d.stop + " · Target " + d.target + " · " + d.thesis
        : drawingTitle(d) + (d.type === "dr" ? " · 0.5 = " + d.eq : "");
      return <li key={d.id}>{description}<small>{at("time" in d ? d.time : d.start_time)}
        {"end_time" in d && d.end_time !== undefined && " – " + at(d.end_time)}</small></li>;
    })}</ul>
  </details>;
}
