import {canonicalSymbol} from '@/lib/active-research-markets';
import 'server-only';
import {getCandles} from '../candles';
import {getAnalysisQuote} from '../analysis-quote';
import {buildIntelligence,type IntelligenceOptions} from '../knowledge/intelligence';
import {HISTORY,type CandleResponse,type Timeframe} from '../candle-data';
import {checkHistoryRequest} from '../history-http';
import {engineCommit} from '../pa-engine/report';
import {buildDeskReport,errorReport,SYMBOLS,type BridgeSymbol} from './report';
import {CONTRACT_REVISION,classifyFailure,diagnostic,type FailureStage} from './contract';
import {closedAnalysisCache} from './analysis-cache';

export async function deskReportHttp(request:Request,deps={getCandles,getAnalysisQuote}){
  const params=new URL(request.url).searchParams,symbol=canonicalSymbol(params.get("symbol") ?? "EURUSD");
  const json=(body:unknown,status=200,retryAfter=0)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Desk-Contract':CONTRACT_REVISION,...(retryAfter?{'Retry-After':String(retryAfter)}:{})}});
  if(!SYMBOLS.some(s=>s===symbol))return json({error:'INVALID_SYMBOL'},400);
  const safeSymbol=symbol as BridgeSymbol,side=params.get('side')??'bid';
  if(!['bid','ask'].includes(side))return json(errorReport(safeSymbol,'INVALID_REQUEST'),400);
  const refresh=params.get('refresh')==='1';
  if(refresh && request.method!=='POST')return json({error:'REFRESH_REQUIRES_POST'},405);
  // Same-origin browser refresh or the existing protected automation channel.
  // Deployment SSO remains the authentication boundary; never accept credentials in URLs.
  if(refresh&&request.headers.get('origin')&&request.headers.get('origin')!==new URL(request.url).origin)return json({error:'ORIGIN_REJECTED'},403);
  let stage:FailureStage='http';
  try{
    checkHistoryRequest(request);
    const ranges:NonNullable<IntelligenceOptions['ranges']>={};
    for(const tf of ['MN1','W1','D1','H4'] as const){const h=params.get(tf==='H4'?'high_id':`${tf.toLowerCase()}_high_id`),l=params.get(tf==='H4'?'low_id':`${tf.toLowerCase()}_low_id`);if(h!==null||l!==null){if(!h||!l||h.length>500||l.length>500)return json(errorReport(safeSymbol,'INVALID_REQUEST'),400);ranges[tf]={high_id:h,low_id:l};}}
    const data={} as Record<Timeframe,CandleResponse>;
    stage='provider';
    for(const tf of ['MN1','W1','D1','H4'] as const)data[tf]=await deps.getCandles(safeSymbol,tf,HISTORY[tf].limit,refresh);
    const quote=await deps.getAnalysisQuote(safeSymbol,undefined,refresh);stage='schema';
    const {result:r}=closedAnalysisCache.get(data,side as 'bid'|'ask',quote,{ranges});
    if(r.frames.some(f=>ranges[f.timeframe]&&f.range_blocker))return json(errorReport(safeSymbol,'INVALID_REQUEST'),400);
    return json(buildDeskReport(r,data,quote,new Date().toISOString(),engineCommit()));
  }catch(e){
    const errorCode=e&&typeof e==='object'&&'code'in e?String(e.code):'';
    const d=errorCode==='RATE_LIMIT'?diagnostic('http','REQUEST_RATE_LIMIT'):stage==='provider'?diagnostic('provider',errorCode.startsWith('CAPITAL_')||['HISTORY_RATE_LIMIT','HISTORY_BUSY','CANDLES_UNAVAILABLE'].includes(errorCode)?errorCode:'UPSTREAM_UNAVAILABLE'):classifyFailure(e,stage);
    const code=d.stage==='size'?'REPORT_TOO_LARGE':d.stage==='schema'?'INVALID_EVIDENCE':'UPSTREAM_UNAVAILABLE';
    // No upstream message, stack, request URL or credentials leave this boundary.
    console.warn(JSON.stringify({event:'desk_report_failure',symbol:safeSymbol,...d}));
    const limited=['REQUEST_RATE_LIMIT','CAPITAL_RATE_LIMIT','HISTORY_RATE_LIMIT','HISTORY_BUSY'].includes(d.code);
    const retry=e&&typeof e==='object'&&'retryAfter'in e?Number(e.retryAfter):60;
    return json({...errorReport(safeSymbol,code),diagnostic:d},limited?429:503,limited?Math.min(60,Math.max(1,Number.isFinite(retry)?retry:60)):0);
  }
}
