import test from 'node:test';import assert from 'node:assert/strict';
import {ACTIVE_RESEARCH_SYMBOLS} from '../lib/active-research-markets';import {VERIFIED_MARKETS} from '../lib/capital';import {analysisParams} from '../lib/analysis-http';
import {buildIntelligence} from '../lib/knowledge/intelligence';import {buildDeskReport} from '../lib/research-bridge/report';import {validateReport} from '../lib/research-bridge/contract';import {deskReportHttp} from '../lib/research-bridge/http';
import {closedFrame} from '../lib/knowledge/data';import {detectFractals,detectFvg} from '../lib/knowledge/detectors';import {regularSession,calendarDiagnostics} from '../lib/research/calendars';
import {jp225Synthetic} from './fixtures/jp225-synthetic';
import {marketAudit} from '../lib/market-audit';import type {Timeframe} from '../lib/candle-data';
test('seven active research markets use verified Capital.com epics',async()=>{
 assert.deepEqual(ACTIVE_RESEARCH_SYMBOLS,['EURUSD','NAS100','EU50','JP225','UK100','GER40','USOIL']);assert.deepEqual(ACTIVE_RESEARCH_SYMBOLS.map(s=>VERIFIED_MARKETS[s].epic),['EURUSD','US100','EU50','J225','UK100','DE40','OIL_CRUDE']);assert.equal(analysisParams(new URLSearchParams({symbol:'JP225'})).symbol,'JP225');
 assert.equal(analysisParams(new URLSearchParams({symbol:'EU50'})).symbol,'EU50');
 let calls=0;const r=await deskReportHttp(new Request('https://local/api/desk-report?symbol=BRENT'),{getCandles:async()=>{calls++;throw Error('must not fetch');},getAnalysisQuote:async()=>{throw Error('must not fetch');}} as never);assert.equal(r.status,400);assert.equal(calls,0);
});
for(const side of ['bid','ask'] as const)test(`JP225 synthetic ${side}: four-frame V4 pipeline and compact contract without future evidence`,()=>{
 const {data,quote,asOf}=jp225Synthetic(),r=buildIntelligence(data,side,quote),report=buildDeskReport(r,data,quote,asOf);
 validateReport(report,'JP225');assert.equal(r.frames.length,4);assert.equal(report.scenario.confirmed_narrative,null);assert.equal(report.scenario.action,'NOT_EVALUATED');assert.ok(Buffer.byteLength(JSON.stringify(report)+'\n')<=65536);
 assert.ok(Object.values(report.evidence).length>0);
 for(const f of r.frames){assert.ok(f.findings.every(x=>x.id.startsWith(`JP225:${f.timeframe}:${side}:`)&&x.confirmed_at<=r.as_of));
  const full=closedFrame(data[f.timeframe],side),events=[...detectFractals(full),...detectFvg(full).findings];
  for(let n=1;n<=full.bars.length;n++){const prefix={...full,bars:full.bars.slice(0,n),as_of:full.bars[n-1].end};assert.deepEqual([...detectFractals(prefix),...detectFvg(prefix).findings],events.filter(e=>e.confirmed_at<=prefix.as_of));}
 }
 const invalid=structuredClone(report);const e=Object.values(invalid.evidence)[0] as {id:string};e.id=e.id.replace('JP225:','EU50:');assert.throws(()=>validateReport(invalid,'JP225'),/INVALID_EVIDENCE_ID/);
});
test('extended index CFD sessions use the documented 2025 change and leave earlier gaps unknown',()=>{
 for(const symbol of ['JP225','UK100','GER40']){
  assert.equal(regularSession(symbol,Date.parse('2025-05-30T21:03:00Z')),'UNKNOWN');
  assert.equal(regularSession(symbol,Date.parse('2026-12-02T22:03:00Z')),'SCHEDULED_CLOSED');
  assert.equal(regularSession(symbol,Date.parse('2026-06-02T21:05:00Z')),'OPEN_OR_HOLIDAY');
 }
 assert.equal(regularSession('JP225',Date.parse('2026-11-15T23:00:00Z')),'OPEN_OR_HOLIDAY');const c=calendarDiagnostics(jp225Synthetic().data.H4);assert.equal(c.timezone,'America/New_York');assert.equal(c.holiday_calendar,'NOT_VERIFIED');
});

test('JP225 Market Audit retains 2.1 geometry and exposes V6 PA-only knowledge',async()=>{
 const f=jp225Synthetic(),deps={getCandles:async(_symbol:string,tf:Timeframe)=>f.data[tf],getAnalysisQuote:async()=>({...f.quote,cache_hit:false,evaluated_at:f.asOf})};
 const response=await marketAudit(new Request('https://local/api/market-audit?symbol=JP225&side=ask&view=priority&knowledge=1'),deps),r=await response.json();
 assert.equal(response.status,200);assert.equal(r.schema_version,'2.1');assert.equal(r.symbol,'JP225');assert.equal(r.knowledge_intelligence.price_side,'ask');assert.equal(Object.keys(r.knowledge_intelligence.frames).length,4);assert.equal(r.knowledge_intelligence.schema_version,'pa-engine-v6');assert.equal(r.knowledge_intelligence.mode,'PA_ONLY');assert.equal(r.knowledge_intelligence.narrative,undefined);assert.equal(r.knowledge_intelligence.narrative_method,undefined);assert.equal(r.knowledge_intelligence.target_selection,undefined);assert.equal(r.htf.risk.hypothetical_entry,null);
});
