import "server-only";
import { createHash } from "node:crypto";
import { capitalEnvironment, createCapitalRequestContext, getMarketSnapshot, getMarketSummaries, VERIFIED_MARKETS } from "./capital";
import { liveQuotes } from "./live-quotes";
import { HistoryCache } from "./history-cache";
import { normalizeQuote, normalizeStreamingQuote, unavailable, type MarketQuote } from "./quote-normalization";
import { actionableLive, quoteQuality } from "./market-semantics";
import type { PublicSymbol,CapitalSnapshot } from "./capital";

export type Session = {hours:Record<string,string[]>;timezone:string};
export function sessionInfo(raw:unknown): Session|null {
  if(!raw||typeof raw!=='object')return null;
  const r=raw as Record<string,unknown>;
  if(r.zone!=="UTC")return null;
  const hours:Session["hours"]={};
  for(const day of ["sun","mon","tue","wed","thu","fri","sat"]){
    const rows=r[day];
    if(!Array.isArray(rows)||!rows.every(t=>typeof t==='string'&&/^\d\d:\d\d - \d\d:\d\d$/.test(t)))return null;
    hours[day]=rows;
  }
  return {timezone:"UTC",hours};
}
function describe(value?:CapitalSnapshot){
  const decimals=value?.snapshot?.decimalPlacesFactor;
  return {session:sessionInfo(value?.instrument?.openingHours),decimal_places:typeof decimals==='number'?decimals:null};
}
const cache = new HistoryCache<MarketQuote & ReturnType<typeof describe>>(5000, 20);
export function evaluateQuote(quote: MarketQuote, now = Date.now()): MarketQuote {
  const time = quote.provider_timestamp ?? quote.quote_time;
  const age = time && Number.isFinite(Date.parse(time)) ? (now - Date.parse(time)) / 1000 : null;
  const fresh = age !== null && age >= 0 && age <= 300 && (quote.source_type === "WEBSOCKET" || quote.delay_seconds === 0);
  return { ...quote, age_seconds: age, fresh, actionable_live: actionableLive(quote.market_status, fresh),
    quote_quality: quote.bid === null || quote.ask === null ? "unavailable" : quoteQuality(quote.source_type, age !== null, fresh) };
}

export async function getAnalysisQuote(symbol: PublicSymbol, sources={getMarketSnapshot,getMarketSummaries,liveQuotes}, refresh = false) {
  const environment = capitalEnvironment();
  const scope = createHash("sha256").update([process.env.CAPITAL_API_BASE_URL, process.env.CAPITAL_IDENTIFIER, process.env.CAPITAL_API_KEY, process.env.CAPITAL_API_PASSWORD].join("\n")).digest("hex");
  const { value, hit } = await cache.get(`${scope}:${symbol}`, async () => {
    const context = createCapitalRequestContext(), epic = VERIFIED_MARKETS[symbol].epic;
    const [snapshot, summaries, streaming] = await Promise.allSettled([
      sources.getMarketSnapshot(epic, context).then(value => ({ value, receivedAt: new Date().toISOString() })),
      sources.getMarketSummaries([epic], context), sources.liveQuotes([epic], context),
    ]);
    const now = Date.now(), retrieved = new Date(now).toISOString();
    if(summaries.status==='rejected')console.warn(JSON.stringify({event:'analysis_quote_optional_failure',stage:'provider',code:'MARKETS_BATCH_UNAVAILABLE',critical:false}));
    const validSnapshot=snapshot.status==="fulfilled"&&(!snapshot.value.value.instrument?.epic||snapshot.value.value.instrument.epic===epic);
    const rest = validSnapshot ? normalizeQuote(symbol, epic, snapshot.value.value,
      summaries.status === "fulfilled" ? summaries.value[epic] : undefined, snapshot.value.receivedAt, now) : null;
    const tick = streaming.status === "fulfilled" ? streaming.value.quotes[epic] : undefined;
    const ws = tick ? normalizeStreamingQuote(symbol, tick, rest, now) : null;
    const row = summaries.status === "fulfilled" ? summaries.value[epic] : undefined;
    const catalogue = row?.epic === epic ? normalizeQuote(symbol, epic, {
      instrument: {epic, name: row.instrumentName}, snapshot: row,
    }, row, retrieved, now) : null;
    // Prices and provider time always come from the same observation.
    const candidates = [ws, catalogue, rest].filter((q): q is MarketQuote =>
      !!q && q.epic === epic && q.bid !== null && q.bid > 0 && q.ask !== null &&
      (!q.quote_time || Date.parse(q.quote_time) <= now));
    candidates.sort((a,b) => Number(b.fresh) - Number(a.fresh) ||
      (Date.parse(b.quote_time ?? '') || 0) - (Date.parse(a.quote_time ?? '') || 0));
    const quote = candidates[0] ?? unavailable(symbol, epic);
    return { ...quote,...describe(validSnapshot?snapshot.value.value:undefined),provider_timestamp: quote.quote_time, environment, fetched_at_utc: retrieved,
      rest_fallback_reason: quote.source_type === "WEBSOCKET" ? null : "no_valid_stream_tick_for_analysis" };
  }, Date.now(), refresh);
  return { ...evaluateQuote(value), cache_hit: hit, evaluated_at: new Date().toISOString() };
}
