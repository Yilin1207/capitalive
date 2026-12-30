import {canonicalSymbol,canonicalFrame} from '@/lib/active-research-markets';
import {DETAIL_TFS} from '../knowledge/detectors';
import {hourlyExecution} from './hourly-execution';
import {eventItems} from './thesis-observations';
import {balanceFields} from './report';
import {activeThesisRange,comparisonQ9Range,idmItems,thesisRanges} from './thesis-location';
import 'server-only';
import {reconcileOhlc} from './coverage';
import {HistoryCache} from '../history-cache';
import {freshnessPolicy} from '../research-bridge/freshness';
import {getCandles} from '../candles';
import {getAnalysisQuote} from '../analysis-quote';
import {HISTORY,type CandleResponse,type Timeframe,type PriceSide} from '../candle-data';
import {checkHistoryRequest} from '../history-http';
import {buildPaEngine,interactionsForEvidence} from './core';
import {buildPaReport,engineCommit,engineInfo,paError,PA_CONTRACT,PA_TFS,snapshotHash,type PaEngine} from './report';
import {bucketStart,GRIDS,type Grid} from '../ny-grid';
import {ACTIVE_RESEARCH_SYMBOLS} from '../active-research-markets';
import {validatePaBrief,validatePaReport} from './contract';
import {buildPaBrief,BATCH_BRIEF_MAX_BYTES,BRIEF_MAX_CANDLES} from './brief';
import {createHash} from 'node:crypto';

const KINDS=['FRACTAL','FVG','FVG_CLOSED_BREACH','RAID','TOUCH','RB_TWO_CANDLE','SNR_CLOSED_BREAK','FRACTAL_INSIDE_POI','DEALING_RANGE','PREMIUM_DISCOUNT'];
const eventSections=['kl_events','new_rb','new_snr','new_fractal3','strong_near_price'] as const;
const LIFECYCLES=['ACTIVE','CONSUMED','TESTED','BROKEN','INVALIDATED','UNVERIFIED','CANDIDATE','FILLED','PARTIALLY_FILLED'];
/** Human-readable hints for API clients (including AI agents); the error code stays authoritative. */
const HINTS:Record<string,string>={
 METHOD_NOT_ALLOWED:'Use GET (POST only for refresh=1 from the site itself).',
 INTERPRETATION_DISABLED:'anchor_id/target_id and request bodies are not accepted: Capitalive returns technical PA evidence only.',
 REFRESH_REQUIRES_POST:'refresh=1 requires POST; plain GET already returns the current snapshot.',
 ORIGIN_REJECTED:'Cross-origin POST is rejected; use GET.',
 INVALID_TIMEFRAME:'timeframe must be one of MN1, W1, D1, H4, H1 (H1 detail via pa-candles or pa-evidence).',
 INVALID_GRID:'grid must be ny (default: H4/D1 close at 17:00 America/New_York) or utc (provider UTC grid).',
 INVALID_PAGE:'offset must be an integer >= 0; limit 1..50 for evidence or 1..200 for candles; latest=1..200 (pa-candles only, without offset/limit).',
 INVALID_TIME:'from/to/as_of must be UTC ISO-8601 (2026-11-01, 2026-11-01T00:00:00Z or 2026-11-01T00:00:00.000Z); from <= to; as_of not in the future.',
 INVALID_PRICE_RANGE:'min_price/max_price must be positive numbers with min_price <= max_price.',
 INVALID_KIND:'kind must be one of '+KINDS.join(', ')+'.',
 SNAPSHOT_REQUIRED:'offset > 0 requires snapshot_sha256 from the first page; follow links.next instead of building the URL.',
 INVALID_VIEW:'view must be structure, interactions or thesis (pa-evidence) or market-context (desk-report).',
 INVALID_LIFECYCLE:'lifecycle must be one of '+LIFECYCLES.join(', ')+'.',
 INVALID_RANGE_SELECTION:'high_id and low_id (or <tf>_high_id/<tf>_low_id) must be given together and name confirmed fractal IDs of that timeframe.',
 SNAPSHOT_CHANGED:'Closed candles changed since this snapshot. Refetch /api/brief or the first page and follow the new links.',
 EVIDENCE_NOT_IN_SNAPSHOT:'This id is not in the snapshot. Take ids from /api/brief or /api/pa-evidence.',
 NO_CLOSED_BARS:'No closed candles are available for this request.',
 PAGE_TOO_LARGE_REDUCE_LIMIT:'Response exceeds 1 MB; lower limit.',
 RATE_LIMIT:'Too many requests; wait Retry-After seconds.',
 UPSTREAM_OR_EVIDENCE_UNAVAILABLE:'Capital.com data or evidence validation is unavailable; retry later. No older snapshot is substituted.',
};
/** Accept common UTC ISO-8601 spellings and normalize to the canonical millisecond form; undefined = invalid. */
export function canonicalTime(value:string|null):string|null|undefined{
 if(value===null)return null;
 if(!/^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d(\.\d{1,3})?)?Z)?$/.test(value))return undefined;
 const ms=Date.parse(value.length===10?value+'T00:00:00.000Z':value);
 if(!Number.isFinite(ms))return undefined;
 const iso=new Date(ms).toISOString();
 return iso.slice(0,10)===value.slice(0,10)?iso:undefined;
}

type Dependencies={getCandles:typeof getCandles;getAnalysisQuote:typeof getAnalysisQuote};
const defaultDeps = {getCandles, getAnalysisQuote};
type Frames = Record<Timeframe,CandleResponse>;
type Snapshot = {core:PaEngine; data:Frames; hash:string};
function snapshotCache(){
 return {frames:new HistoryCache<Frames>(60_000,6), recent:new Map<string,Snapshot>()};
}
const stores=new WeakMap<Dependencies,ReturnType<typeof snapshotCache>>();
export async function paHttp(request:Request,view:'report'|'brief'|'evidence'|'candles'='report',deps:Dependencies=defaultDeps,batch=false):Promise<Response>{
 if(view==='brief'&&!batch&&new URL(request.url).searchParams.has('symbols'))return paBatch(request,deps);
 const requestUrl=new URL(request.url),origin=requestUrl.origin,p=requestUrl.searchParams,symbol=canonicalSymbol(p.get("symbol") ?? "EURUSD"),side=(p.get('side')??'bid').toLowerCase();
 const desk=view==='report'||view==='brief';
 const includeH1=p.get('include_h1')==='1';
 const json=(body:unknown,status=200,retry=0)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store','X-Desk-Contract':PA_CONTRACT,'X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'*',...(retry?{'Retry-After':String(retry)}:{})}});
 const docs=`${origin}/llms.txt`;
 const fail=(code:string,status=400,message=HINTS[code]??code,retry=0)=>json({...paError(symbol,code),diagnostic:{message,docs}},status,retry);
 if(p.has('include_h1')&&(view!=='brief'||!['0','1'].includes(p.get('include_h1')!)))return fail('INVALID_REQUEST',400,'include_h1 is 0 or 1 on /api/brief.');
 if(!ACTIVE_RESEARCH_SYMBOLS.includes(symbol as typeof ACTIVE_RESEARCH_SYMBOLS[number]))return fail('INVALID_REQUEST',400,'symbol must be one of '+ACTIVE_RESEARCH_SYMBOLS.join(', ')+'.');
 if(!['bid','ask'].includes(side))return fail('INVALID_REQUEST',400,'side must be bid or ask.');
 if(request.method!=='GET'&&request.method!=='POST')return fail('METHOD_NOT_ALLOWED',405);
 if(['anchor_id','target_id'].some(k=>p.has(k)))return fail('INTERPRETATION_DISABLED');
 const refresh=p.get('refresh')==='1';if(refresh&&request.method!=='POST')return fail('REFRESH_REQUIRES_POST',405);
 if(request.method==='POST'&&request.headers.get('origin')&&request.headers.get('origin')!==new URL(request.url).origin)return fail('ORIGIN_REJECTED',403);
 if(request.method==='POST'&&request.body){const reader=request.body.getReader();try{const first=await reader.read();if(!first.done&&first.value.length)return fail('INTERPRETATION_DISABLED');}catch{return fail('INVALID_REQUEST');}finally{await reader.cancel().catch(()=>{});}}
 const grid=(p.get('grid')??'ny').toLowerCase() as Grid;if(!GRIDS.includes(grid))return fail('INVALID_GRID');
 const tf=canonicalFrame(p.get('timeframe')??p.get('tf')??'H4');
 if(p.has('tf')&&canonicalFrame(p.get('tf')!)!==tf)return fail('INVALID_TIMEFRAME');
 if(p.has('tf')||p.has('timeframe'))p.set('timeframe',tf);const hourly=tf==='H1'&&!desk;
 const requestedFrames=hourly?DETAIL_TFS:PA_TFS;
 if(!requestedFrames.some(t=>t===tf))return fail('INVALID_TIMEFRAME');
 const offset=Number(p.get('offset')??0),limit=Number(p.get('limit')??(view==='candles'?50:8));if(!Number.isInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>(view==='candles'?200:50))return fail('INVALID_PAGE');
 // latest=N: the last N closed candles (after from/to); a tail window, so it never combines with offset/limit.
 const latest=p.has('latest')?Number(p.get('latest')):null,latestMax=view==='candles'?200:BRIEF_MAX_CANDLES;if(latest!==null&&(!['candles','brief'].includes(view)||!/^\d+$/.test(p.get('latest')!)||latest<1||latest>latestMax||p.has('offset')||p.has('limit')))return fail('INVALID_PAGE');
 const from=canonicalTime(p.get('from')),to=canonicalTime(p.get('to')),asof=canonicalTime(p.get('as_of'));if(from===undefined||to===undefined||asof===undefined)return fail('INVALID_TIME');if(from&&to&&from>to||asof&&Date.parse(asof)>Date.now())return fail('INVALID_TIME');
 const min=p.get('min_price'),max=p.get('max_price');if([min,max].some(x=>x!==null&&(!Number.isFinite(Number(x))||Number(x)<=0))||min&&max&&Number(min)>Number(max))return fail('INVALID_PRICE_RANGE');
 const id=p.get('id')??p.get('level_id'),pin=p.get('snapshot_sha256');if(id&&id.length>1500)return fail('INVALID_REQUEST',400,'id is too long.');if(pin&&!/^[a-f0-9]{64}$/.test(pin))return fail('INVALID_REQUEST',400,'snapshot_sha256 must be 64 lowercase hex characters.');
 if(p.has('kind')&&!KINDS.includes(p.get('kind')!))return fail('INVALID_KIND');
 if(offset>0&&!pin)return fail('SNAPSHOT_REQUIRED');
 if(p.has('view')&&!['structure','interactions','thesis'].includes(p.get('view')!))return fail('INVALID_VIEW');
 const section=p.get('section')??'kl_events';
 if(p.get('view')==='thesis'&&(view!=='evidence'||(section!=='idm'&&(!eventSections.some(s=>s===section)||!['D1','W1'].includes(tf)))))return fail('INVALID_REQUEST',400,'Use section=idm on any timeframe, or a D1/W1 event section.');
 if(p.has('lifecycle')&&!LIFECYCLES.includes(p.get('lifecycle')!))return fail('INVALID_LIFECYCLE');
 try{
  const market=symbol as typeof ACTIVE_RESEARCH_SYMBOLS[number];
  const ranges:Partial<Record<Timeframe,{high_id:string;low_id:string}>>={};
  for(const t of requestedFrames){const hi=p.get(t==='H4'?'high_id':t.toLowerCase()+'_high_id'),lo=p.get(t==='H4'?'low_id':t.toLowerCase()+'_low_id');if(hi||lo){if(!hi||!lo)return fail('INVALID_RANGE_SELECTION');ranges[t]={high_id:hi,low_id:lo};}}
  const seeds:typeof ranges={};
  for(const t of requestedFrames){
   const prefix=t==='H4'?'':t.toLowerCase()+'_';
   const high=p.get(prefix+'seed_high_id'),low=p.get(prefix+'seed_low_id');
   if(high!==null || low!==null){
    if(t==='H1'||!high||!low||ranges[t])return fail('INVALID_RANGE_SELECTION');
    seeds[t]={high_id:high,low_id:low};
   }
  }
  let store=stores.get(deps);if(!store){store=snapshotCache();stores.set(deps,store);}
  const scope=JSON.stringify([market,side,ranges,seeds,asof,grid,hourly]);
  let saved=store.recent.get(scope);
  const policy=freshnessPolicy(process.env);
  // A pinned detail page can continue reading its immutable closed bars.
  const pinned=pin && !desk && !refresh && saved?.hash===pin;
  const currentMs=Date.now(), captured=saved?Date.parse(saved.core.as_of):NaN;
  const bucket=(ms:number)=>hourly?Math.floor(ms/3600000):bucketStart(ms,'H4',grid);
  const reusableHistory=!desk && !refresh && !pin && !asof &&
    currentMs>=captured && currentMs-captured<300_000 && bucket(currentMs)===bucket(captured);
  checkHistoryRequest(request,Boolean(pinned || reusableHistory));
  if(!pinned && !reusableHistory){
   const now=Date.now(), window=Math.min(60,policy.delivery_seconds)*1000;
   const key=market+':'+grid+':'+Math.floor(now/window)+':'+bucket(now)+':'+hourly;
   // A desk refresh always requests a quote. Closed bars can share the current
   // bounded window across Bid/Ask, including concurrent desk refreshes.
   const forceFrames=refresh && !desk;
   const {value:data}=await store.frames.get(key,async()=>{
    const frames={} as Frames;
    for(const t of requestedFrames)frames[t]=await deps.getCandles(market,t,HISTORY[t].limit,refresh,grid);
    return frames;
   },now,forceFrames);
   if(forceFrames || !saved || saved.data!==data){
    const core=buildPaEngine(data,side as PriceSide,{...(asof?{as_of:asof}:{}),ranges,seeds});
    if(requestedFrames.some(t=>(ranges[t]||seeds[t])&&core.frames[t].range_selection_error))return fail('INVALID_RANGE_SELECTION');
    saved={core,data,hash:snapshotHash(core)};
    if(store.recent.size>=12&&!store.recent.has(scope))store.recent.delete(store.recent.keys().next().value!);
    store.recent.set(scope,saved);
   }
  }
  const {core,data,hash}=saved!;
  if(pin&&pin!==hash)return fail('SNAPSHOT_CHANGED',409);
  const page=(o:number)=>{const u=new URL(requestUrl);u.searchParams.delete('refresh');u.searchParams.set('snapshot_sha256',hash);if(o)u.searchParams.set('offset',String(o));else u.searchParams.delete('offset');return u.toString();};
  const commit=engineCommit();
  if(desk){
   const quote=await deps.getAnalysisQuote(market,undefined,refresh);
   const report=buildPaReport(core,data,quote,new Date().toISOString(),commit,grid,asof??undefined);
   validatePaReport(report,symbol);
   if(view==='brief'){
    let hourly;
    if(includeH1){
     hourly=null;
     if(report.coverage.observations_available){
      const hours=await deps.getCandles(market,'H1',HISTORY.H1.limit,refresh,grid);
      if(hours.environment!==data.H4.environment||hours.epic!==data.H4.epic)throw Error('INVALID_HOURLY_SOURCE');
      hourly=hourlyExecution(hours,core);
     }
    }
    const maxBytes=batch?BATCH_BRIEF_MAX_BYTES:undefined,brief=buildPaBrief(report,core,origin,grid,{hourly,...(latest!==null?{candles:latest}:{}),maxBytes,selection:Object.fromEntries([...p].filter(([key])=>key==='as_of'||/^(?:(?:mn1|w1|d1)_)?(?:seed_)?(?:high|low)_id$/.test(key)))});validatePaBrief(brief,symbol,[],maxBytes);return json(brief,report.status==='ERROR'?503:200);}
   return json(report,report.status==='ERROR'?503:200);
  }
  if(!core.frames[tf as Timeframe].closed_candles && (view==='candles'||p.has('timeframe')))return fail('NO_CLOSED_BARS',503);
  if(!requestedFrames.some(t=>core.frames[t].closed_candles))return fail('NO_CLOSED_BARS',503);
  const base={mode:'PA_ONLY',symbol,price_side:side,grid:{requested:grid,by_tf:Object.fromEntries(requestedFrames.map(t=>[t,core.frames[t].grid]))},engine:engineInfo(commit),last_closed_at_by_tf:Object.fromEntries(requestedFrames.map(t=>[t,core.frames[t].last_closed_at])),as_of:core.as_of,snapshot_sha256:hash,generated_at:new Date().toISOString(),expires_at:new Date(Date.parse(core.as_of)+policy.delivery_seconds*1000).toISOString(),
   source:{provider:'Capital.com',environment:data.H4.environment,analysis_schema:'pa-engine-v6',price_side:side,engine_commit:commit,evidence_sha256:hash,demo_live_equivalence:'NOT_ESTABLISHED',full_ohlc_published:false},
   quote_required:false,last_closed_at:core.frames[tf as Timeframe].last_closed_at,data_quality:core.data_quality,warnings:core.warnings,history_scope:'AVAILABLE_PROVIDER_WINDOW_NOT_FULL_MARKET_HISTORY',source_type:asof?'ARCHIVE_AS_OF':pinned?'PINNED_CLOSED_HISTORY':reusableHistory?'RECENT_CLOSED_HISTORY':'CURRENT_CLOSED_HISTORY',coverage:core.coverage};
  let result:Record<string,unknown>;
  if(view==='candles'){
   const f=core.frames[tf as Timeframe],all=f.ohlc.filter(b=>(!from||b.time>=from)&&(!to||b.time<to));const start=latest!==null?Math.max(0,all.length-latest):offset,rows=all.slice(start,latest!==null?all.length:offset+limit).map(b=>({...b,is_closed:true}));
   result={...base,schema_version:'pa-candles-page-v6',timeframe:tf,...(latest!==null?{latest}:{}),candles:rows,total:all.length,offset:start,next_offset:latest===null&&offset+rows.length<all.length?offset+rows.length:null,omitted:all.length-rows.length,complete:rows.length===all.length,diagnostics:f.diagnostics,ohlc_validation:f.ohlc_validation,calendar:f.calendar,aggregation_check:reconcileOhlc(data,tf as Timeframe,side as PriceSide,core.as_of),provider_validation:{discarded_rows:data[tf as Timeframe].metadata.discarded_rows,discarded_sides:data[tf as Timeframe].metadata.discarded_sides,reasons:data[tf as Timeframe].metadata.discarded_reasons,validation_gaps:data[tf as Timeframe].metadata.validation_gaps,reconstructions:data[tf as Timeframe].metadata.aggregation?.reconstructions}};
  }else if(p.get('view')==='thesis'){
   const all=section==='idm'?idmItems(core,tf as Timeframe):eventItems(core,tf as 'D1'|'W1',section as typeof eventSections[number]);
   const items=all.slice(offset,offset+limit);
   result={...base,schema_version:'pa-thesis-page-v1',timeframe:tf,section,items,total:all.length,offset,next_offset:offset+items.length<all.length?offset+items.length:null,complete:items.length===all.length};
  }else if(p.get('view')==='structure'){
   const ranges=thesisRanges(core);
   result={...base,schema_version:'pa-structure-v6',timeframe:tf,market_structure:core.market_structure[tf as Timeframe],dealing_ranges:core.dealing_ranges.filter(r=>r.timeframe===tf).map(({balance,...r})=>({...r,...balanceFields(balance),
    ...(balance && core.frames.H4.ohlc.length?{comparison_q9:comparisonQ9Range(core,r.timeframe,core.evaluated_through,core.frames.H4.ohlc.at(-1)!.close)}:{}),
    active_dr:hourly && r.reference.price!==null?activeThesisRange(core,r.timeframe,core.evaluated_through,r.reference.price):ranges.active_dr[r.timeframe],htf_priority:ranges.priority_tf===r.timeframe})),definitions:core.definitions,omitted:0};
  }else if(p.get('view')==='interactions'){
   if(id&&!core.evidence.some(e=>e.id===id))return fail('EVIDENCE_NOT_IN_SNAPSHOT',404);
   const all=id?interactionsForEvidence(core,id):hourly?core.cross_timeframe_interactions.filter(i=>i.timeframe===tf):core.cross_timeframe_interactions,items=all.slice(offset,offset+limit);
   result={...base,schema_version:'pa-interactions-page-v6',interactions:items,total:all.length,offset,next_offset:offset+items.length<all.length?offset+items.length:null,omitted:all.length-items.length,complete:items.length===all.length};
  }else{
   
   const all=core.evidence.filter(e=>(!id||e.id===id)&&(!p.has('timeframe')||e.timeframe===tf)&&(!p.has('kind')||e.kind===p.get('kind'))&&(!p.has('lifecycle')||e.lifecycle?.state===p.get('lifecycle')||(p.get('lifecycle')==='FILLED'&&e.lifecycle?.fill?.max_observed_fraction===1)||(p.get('lifecycle')==='PARTIALLY_FILLED'&&!!e.lifecycle?.fill&&e.lifecycle.fill.max_observed_fraction>0&&e.lifecycle.fill.max_observed_fraction<1))&&(!from||e.confirmed_at>=from)&&(!to||e.confirmed_at<to)&&(min===null||e.bounds!==null&&e.bounds.upper>=Number(min))&&(max===null||e.bounds!==null&&e.bounds.lower<=Number(max)));
   if(id&&!all.length)return fail('EVIDENCE_NOT_IN_SNAPSHOT',404);
   const items=all.slice(offset,offset+(id?1:limit));result={...base,schema_version:'pa-evidence-page-v6',evidence:items,total:all.length,offset,next_offset:offset+items.length<all.length?offset+items.length:null,omitted:all.length-items.length,complete:items.length===all.length,definitions:core.definitions,...(id?{interaction_history:interactionsForEvidence(core,id),cross_timeframe_interactions:core.cross_timeframe_interactions.filter(x=>x.evidence_id===id||x.related_id===id)}:{})};
  }
  const next=typeof result.next_offset==='number'?result.next_offset:null;
  result.links={self:page(offset),first:page(0),next:next===null?null:page(next),brief:`${origin}/api/brief?${new URLSearchParams({symbol,side,grid})}`,docs};
  if(Buffer.byteLength(JSON.stringify(result))>1_000_000)return fail('PAGE_TOO_LARGE_REDUCE_LIMIT',413);
  return json(result);
 }catch(e){const code=e&&typeof e==='object'&&'code'in e?String(e.code):'';const limited=['RATE_LIMIT','CAPITAL_RATE_LIMIT','HISTORY_RATE_LIMIT','HISTORY_BUSY'].includes(code);console.warn(JSON.stringify({event:'pa_engine_failure',symbol,stage:limited?'http':'provider_or_validation',...(limited?{cause:code}:{}),code:limited?'RATE_LIMIT':'UPSTREAM_OR_EVIDENCE_UNAVAILABLE'}));return fail(limited?'RATE_LIMIT':'UPSTREAM_OR_EVIDENCE_UNAVAILABLE',limited?429:503,undefined,limited?(e && typeof e==='object' && 'retryAfter' in e && typeof e.retryAfter==='number' && e.retryAfter>0?e.retryAfter:60):0);}
}

export const BATCH_SCHEMA='pa-brief-batch-v1';
const STATUS_ORDER=['ERROR','STALE','UNVERIFIED','PARTIAL'];
/** /api/brief?symbols=A,B,C: one response with the brief of each symbol, loaded one after another on the
 * server (no client-side parallel requests). Each brief keeps its own snapshot_sha256 (closed candles are
 * per symbol); batch_sha256 identifies the set. A failed symbol is reported as its error, never replaced
 * by an older snapshot. */
async function paBatch(request:Request,deps:Dependencies):Promise<Response>{
 const url=new URL(request.url),p=url.searchParams,docs=`${url.origin}/llms.txt`;
 const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store','X-Desk-Contract':PA_CONTRACT,'X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'*'}});
 const list=(p.get('symbols')??'').split(',').map(canonicalSymbol).filter(Boolean);
 if(p.has('symbol')||!list.length||new Set(list).size!==list.length||list.some(s=>!ACTIVE_RESEARCH_SYMBOLS.includes(s as typeof ACTIVE_RESEARCH_SYMBOLS[number])))
  return json({...paError(list.join(',')||'NONE','INVALID_REQUEST'),diagnostic:{message:'symbols must be a comma-separated list of distinct '+ACTIVE_RESEARCH_SYMBOLS.join(', ')+' (without symbol=).',docs}},400);
 const briefs:Record<string,unknown>={},results:Record<string,{http_status:number;status:string;snapshot_sha256:string|null;error:string|null}>={};
 // Leave time for the final broker read within the 240-second brief route budget.
 const retryDeadline=Date.now()+180_000;
 let retry=0;
 for(const symbol of list){
  const u=new URL(url);u.searchParams.delete('symbols');u.searchParams.set('symbol',symbol);
  const read=()=>paHttp(new Request(u,{method:request.method,headers:request.headers,signal:request.signal}),'brief',deps,true);
  let res=await read();
  const delayMs=Number(res.headers.get('Retry-After'))*1000;
  if(res.status===429 && delayMs>0 && Date.now()+delayMs<=retryDeadline && !request.signal.aborted){
   await res.body?.cancel();
   await new Promise(resolve=>setTimeout(resolve,delayMs));
   if(request.signal.aborted)throw request.signal.reason;
   res=await read();
  }
  const body=await res.json() as Record<string,unknown>;
  if(res.status===400||res.status===405||res.status===403)return json(body,res.status);// request error: same for every symbol
  retry=Math.max(retry,Number(res.headers.get('Retry-After')??0));
  briefs[symbol]=body;results[symbol]={http_status:res.status,status:String(body.status),snapshot_sha256:typeof body.snapshot_sha256==='string'?body.snapshot_sha256:null,error:typeof body.error==='string'?body.error:null};
 }
 const statuses=Object.values(results).map(r=>r.status),status=STATUS_ORDER.find(s=>statuses.includes(s))??'ERROR';
 const ok=Object.values(results).filter(r=>r.snapshot_sha256);
 const first=Object.values(briefs)[0] as Record<string,unknown>;
 const body={schema_version:BATCH_SCHEMA,contract_revision:PA_CONTRACT,mode:'PA_ONLY',technical_only:true,symbols:list,
  grid:(first.grid as {requested?:string}|undefined)?.requested??p.get('grid')??'ny',engine:engineInfo(engineCommit()),status,
  generated_at:new Date().toISOString(),
  batch_sha256:ok.length===list.length?createHash('sha256').update(JSON.stringify(list.map(s=>p.get('include_h1')==='1'?[s,results[s].snapshot_sha256,(briefs[s] as {h1_execution?:{snapshot_sha256?:string}|null}).h1_execution?.snapshot_sha256??null]:[s,results[s].snapshot_sha256]))).digest('hex'):null,
  results,briefs,omitted:{symbols_failed:list.filter(s=>!results[s].snapshot_sha256)},
  limits:{per_asset_max_bytes:BATCH_BRIEF_MAX_BYTES,last_closed_candles_per_tf:Number(p.get('latest')??5)},
  links:{self:url.toString(),docs},trading_enabled:false as const};
 const all=ok.length===0;
 return Response.json(body,{status:all?(retry?429:503):200,headers:{'Cache-Control':'private, no-store','X-Desk-Contract':PA_CONTRACT,'X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'*',...(all&&retry?{'Retry-After':String(retry)}:{})}});
}
