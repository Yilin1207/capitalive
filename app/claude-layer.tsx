import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Timeframe } from "@/lib/candle-data";
import type { ChartDrawing } from "@/lib/chart-mcp/model";
import { drawingTitle } from "@/lib/chart-mcp/style";

const empty: ChartDrawing[] = [];
type Snapshot = { scope: string; symbol: string; drawings: ChartDrawing[]; failed: boolean };
type Removal = { id: string } | "timeframe" | "asset";
const ownerKey = "capitalive.chart.owner";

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
        const drawings = body.drawings.filter(d => d.symbol === symbol && d.layer === "claude" && (!d.visible_on || d.visible_on.includes(timeframe)));
        if (!abort.signal.aborted && revision.current === startedAt) setSnapshot({ symbol, scope, drawings, failed: false });
      } catch {
        if (!abort.signal.aborted && revision.current === startedAt) setSnapshot(old => ({ symbol, scope, drawings: old?.scope === scope ? old.drawings : empty, failed: true }));
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(poll, 4000);
      }
    }
    void poll();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [visible, scope, symbol, timeframe]);

  async function remove(selection: Removal, token: string) {
    const params = new URLSearchParams({symbol});
    if (typeof selection === "object") params.set("id", selection.id);
    else if (selection === "asset") params.set("scope", "asset");
    else params.set("timeframe", timeframe);
    const response = await fetch("/api/drawings?" + params, {
      method: "DELETE", headers: { Authorization: "Bearer " + token }, cache: "no-store", redirect: "error",
    });
    if (response.ok) {
      const {deleted_ids} = await response.json() as {deleted_ids:string[]};
      if (!Array.isArray(deleted_ids)) throw new Error("Missing deletion result");
      // All views of the symbol refer to the same drawing IDs. Discard reads started before the write.
      const removed = new Set(deleted_ids);
      if (typeof selection === "object") removed.add(selection.id);
      revision.current++;
      setSnapshot(old => old?.symbol === symbol ? {...old, drawings:old.drawings.filter(d => !removed.has(d.id))} : old);
    }
    return response.status;
  }
  const current = visible && snapshot?.scope === scope ? snapshot : null;
  return { drawings: current?.drawings ?? empty, failed: current?.failed ?? false, remove };
}

function readToken(value: string) {
  const input = value.trim();
  if (/^[A-Za-z0-9_-]{43,128}$/.test(input)) return input;
  try {
    const url = new URL(input);
    if (url.protocol === "https:" || url.protocol === "http:") return url.pathname.match(/^\/mcp\/([A-Za-z0-9_-]{43,128})\/?$/)?.[1];
  } catch { /* Show the validation error in the form. */ }
}

async function verifyOwner(token: string, signal?: AbortSignal) {
  return fetch("/api/drawings?owner=1", {headers:{Authorization:"Bearer " + token}, signal, cache:"no-store", redirect:"error"});
}

export function useChartOwner() {
  const [token, setToken] = useState("");
  const version = useRef(0);
  const logout = useCallback(() => {
    version.current++;
    setToken("");
    try { localStorage.removeItem(ownerKey); } catch { /* In-memory login only. */ }
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    async function restore() {
      const current = ++version.current;
      setToken("");
      try {
        const saved = localStorage.getItem(ownerKey);
        if (!saved) return;
        const response = await verifyOwner(saved, abort.signal);
        if (current !== version.current || abort.signal.aborted) return;
        if (response.ok && (await response.json()).owner === true && current === version.current) setToken(saved);
        else if (response.status === 401) logout();
      } catch { /* The chart remains available for reading. */ }
    }
    void restore();
    const sync = (event: StorageEvent) => { if (event.key === ownerKey || event.key === null) void restore(); };
    window.addEventListener("storage", sync);
    return () => { version.current++; abort.abort(); window.removeEventListener("storage", sync); };
  }, [logout]);
  async function login(value: string) {
    const parsed = readToken(value);
    if (!parsed) throw new Error("Проверьте формат токена или URL коннектора MCP.");
    const current = ++version.current;
    const response = await verifyOwner(parsed);
    if (!response.ok || (await response.json()).owner !== true) throw new Error(response.status === 401 ? "Токен владельца не принят." : "Не удалось проверить доступ владельца.");
    if (current !== version.current) return;
    try { localStorage.setItem(ownerKey, parsed); } catch { throw new Error("Сохранение токена запрещено настройками браузера."); }
    setToken(parsed);
  }
  return {token, login, logout};
}

type Owner = ReturnType<typeof useChartOwner>;
type ActionProps = {
  symbol:string; timeframe:Timeframe; selected:ChartDrawing|null; owner:Owner;
  remove:(selection:Removal, token:string) => Promise<number>;
};

export function DrawingActions({symbol, timeframe, selected, owner, remove}: ActionProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<"login"|"clear">("login");
  const [scope, setScope] = useState<"timeframe"|"asset">("timeframe");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  function open(next:typeof mode) {
    setMode(next); setScope("timeframe"); setStatus(""); setError("");
    dialog.current?.showModal();
  }
  async function write(selection:Removal) {
    if (!owner.token || pending.current) return;
    pending.current = true;
    setBusy(true); setStatus(""); setError("");
    try {
      const code = await remove(selection, owner.token);
      if (code === 401) {
        owner.logout(); dialog.current?.close();
        setStatus("Доступ владельца истёк. Войдите снова.");
      } else if (code < 200 || code >= 300) {
        throw new Error();
      } else {
        dialog.current?.close();
        setStatus(typeof selection === "object" ? "Рисунок удалён." : "Рисунки Claude удалены для " + symbol + (selection === "timeframe" ? " · " + timeframe : "") + ".");
      }
    } catch {
      const message = "Не удалось подтвердить удаление. Повторите попытку.";
      if (dialog.current?.open) setError(message); else setStatus(message);
    } finally { pending.current = false; setBusy(false); }
  }
  useEffect(() => {
    if (!owner.token || !selected) return;
    function key(event:KeyboardEvent) {
      const target = event.target;
      if (event.key !== "Delete" || event.repeat || event.ctrlKey || event.altKey || event.metaKey ||
          document.querySelector("dialog[open]") || !(target instanceof HTMLElement) ||
          target.closest("input, textarea, select, [contenteditable=true]") || !selected) return;
      event.preventDefault();
      void write({id:selected.id});
    }
    document.addEventListener("keydown",key);
    return () => document.removeEventListener("keydown",key);
  });
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (mode === "clear") { await write(scope); return; }
    const input = password.current;
    if (!input) return;
    const value = input.value;
    input.value = "";
    setBusy(true); setError("");
    try {
      await owner.login(value);
      dialog.current?.close();
    } catch (e) { setError(e instanceof TypeError ? "Не удалось связаться с сервером." : e instanceof Error ? e.message : "Ошибка входа."); }
    finally { setBusy(false); }
  }
  return <>
    {owner.token ? <>
      {selected && <button type="button" className="drawing-delete-one" aria-label="Удалить выбранный рисунок" title="Удалить выбранный рисунок (Delete)" disabled={busy} onClick={() => void write({id:selected.id})}>×</button>}
      <button type="button" disabled={busy} onClick={() => open("clear")}>Удалить рисунки Claude</button>
      <button type="button" disabled={busy} onClick={() => {owner.logout(); setStatus("");}}>Выйти</button>
    </> : <button type="button" onClick={() => open("login")}>Режим владельца</button>}
    {status && <span role="status" className="claude-clear-status">{status}</span>}
    <dialog ref={dialog} className="claude-dialog" aria-labelledby="claude-dialog-title"
      onCancel={event => {if (busy) event.preventDefault();}}
      onClose={() => {if (password.current) password.current.value = "";}}>
      <form onSubmit={submit} autoComplete="off">
        <h2 id="claude-dialog-title">{mode === "login" ? "Режим владельца" : "Удалить рисунки Claude?"}</h2>
        {mode === "login" ? <>
          <p>Токен сохранится в этом браузере до выхода.</p>
          <label>Токен или URL коннектора MCP
            <input ref={password} type="password" autoComplete="off" required spellCheck={false} disabled={busy} />
          </label>
        </> : <fieldset disabled={busy}>
          <legend>{symbol}</legend>
          <label><input type="radio" name="clear-scope" value="timeframe" checked={scope === "timeframe"} onChange={() => setScope("timeframe")} />Этот ТФ · {timeframe}</label>
          <label><input type="radio" name="clear-scope" value="asset" checked={scope === "asset"} onChange={() => setScope("asset")} />Весь актив</label>
          <p>{scope === "timeframe" ? "Рисунки, созданные на " + timeframe + ", будут удалены со всех графиков " + symbol + "." : "Все рисунки Claude на всех таймфреймах " + symbol + " будут удалены."}</p>
        </fieldset>}
        {error && <p role="alert">{error}</p>}
        <div className="claude-dialog-actions">
          <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>Отмена</button>
          <button type="submit" disabled={busy}>{mode === "login" ? "Войти" : "Удалить"}</button>
        </div>
      </form>
    </dialog>
  </>;
}

export function ClaudeDrawingList({ drawings, selectedId, select }: {drawings: ChartDrawing[]; selectedId:string|null; select:(id:string)=>void}) {
  if (!drawings.length) return null;
  const at = (seconds: number) => new Date(seconds * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC";
  return <details className="claude-list">
    <summary>Разметка Claude · {drawings.length}</summary>
    <ul>{drawings.map(d => {
      const description = d.type === "trade_plan"
        ? d.direction + " · RR " + d.rr.toLocaleString("en-US", {maximumFractionDigits:2})
          + " · Entry " + d.entry + " · Stop " + d.stop + " · Target " + d.target + " · " + d.thesis
        : drawingTitle(d) + (d.type === "dr" ? " · 0.5 = " + d.eq : "");
      return <li key={d.id} data-drawing-id={d.id}><button type="button" aria-pressed={selectedId === d.id} onClick={() => select(d.id)}>{description}</button>
        <small>{d.anchor_timeframe ?? d.timeframe} · {at("time" in d ? d.time : d.start_time)}
          {"end_time" in d && d.end_time !== undefined && " – " + at(d.end_time)}</small></li>;
    })}</ul>
  </details>;
}
