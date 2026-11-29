import type {Bar} from '../knowledge/data';

type Fractal = {id:string; polarity:'high'|'low'; price:number; confirmed_at:string; segment:number};
type Leg = {start:Fractal; end:Fractal; eq:number; balanced_at:string|null};
type History = ReturnType<typeof bounds> & {balance_status:'BALANCED'|'UNBALANCED'; balanced_at:string|null; reason:'BALANCED'|'EXTENDED'; closed_at:string};
export const BALANCE_SELECTION = 'BALANCE_GATED_DR' as const;
const round = (n:number) => Number(n.toFixed(10));

function leg(start:Fractal,end:Fractal):Leg {
  return {start,end,eq:round((start.price+end.price)/2),balanced_at:null};
}

function bounds(r:Leg) {
  const high = r.end.polarity==='high' ? r.end : r.start;
  const low = r.end.polarity==='low' ? r.end : r.start;
  return {low:low.price,high:high.price,eq:r.eq,low_id:low.id,high_id:high.id,confirmed_at:r.end.confirmed_at};
}

function status(r:Leg) { return r.balanced_at ? 'BALANCED' as const : 'UNBALANCED' as const; }
function moreExtreme(p:Fractal,previous:Fractal) {
  return p.polarity==='low' ? p.price<previous.price : p.price>previous.price;
}

/** Replay confirmations, grouped by their right-hand candle. No high/low ordering
 * is inferred on a dual-fractal candle. A coverage gap starts a new observation window. */
function replay(bars:Bar[],fractals:Fractal[],at:string,initial:Seed|null) {
  const segment=bars.findLast(b=>b.end<=at)?.segment;
  const closed=bars.filter(b=>b.segment===segment && b.end<=at);
  const eligible=fractals.filter(p=>p.segment===segment && p.confirmed_at<=at);
  const groups=new Map<string,Fractal[]>();
  for(const p of eligible) {
    const group=groups.get(p.confirmed_at)??[];
    group.push(p);
    groups.set(p.confirmed_at,group);
  }
  let current:Leg|null=null, seed:Fractal|null=null;
  const history:History[]=[];
  for(const b of closed) {
    const pivots=groups.get(b.end)??[];
    let next:Leg|null=null;
    if(!current) {
      if(!initial) continue;
      const endpoints=pivots.filter(p=>p.polarity==='low'?p.id===initial.low_id:p.id===initial.high_id);
      if(endpoints.length!==1) continue;
      const p=endpoints[0];
      if(seed && seed.polarity!==p.polarity && (p.polarity==='high'?p.price>seed.price:p.price<seed.price)) next=leg(seed,p);
      else seed=p;
    } else if(!current.balanced_at) {
      const extension=pivots.find(p=>p.polarity===current!.end.polarity && moreExtreme(p,current!.end));
      if(extension) next=leg(current.start,extension);
    } else {
      // The balance candle can become the origin only once its right neighbour closes.
      const candidates=pivots.filter(p=>p.confirmed_at>current!.balanced_at! &&
        p.polarity===current!.start.polarity && (p.polarity==='low'?p.price<=current!.eq:p.price>=current!.eq));
      const end=seed && pivots.find(p=>p.polarity!==seed!.polarity &&
        (p.polarity==='high'?p.price>seed!.price:p.price<seed!.price));
      if(seed && end) next=leg(seed,end);
      else if(candidates.length===1 && (!seed || moreExtreme(candidates[0],seed))) seed=candidates[0];
    }
    if(next) {
      if(current) history.push({...bounds(current),balance_status:status(current),balanced_at:current.balanced_at,
        reason:current.balanced_at?'BALANCED':'EXTENDED',closed_at:b.end});
      current=next;
      seed=null;
    }
    if(current && !current.balanced_at && (current.end.polarity==='high'?b.low<=current.eq:b.high>=current.eq))
      current.balanced_at=b.end;
  }
  const active=current ? bounds(current) : null;
  const idm=!current || current.balanced_at ? [] : eligible.filter(p=>p.confirmed_at>current!.start.confirmed_at &&
    (current!.end.polarity==='high' ? current!.eq<p.price && p.price<current!.end.price :
      current!.end.price<p.price && p.price<current!.eq)).map(p=>({id:p.id,price:p.price,side:p.polarity,confirmed_at:p.confirmed_at,
        swept:closed.some(b=>b.time>=p.confirmed_at && (p.polarity==='low'?b.low<p.price:b.high>p.price))}));
  return {selection:BALANCE_SELECTION,active,balance_status:current?status(current):null,balanced_at:current?.balanced_at??null,
    review_flag:current && !current.balanced_at?'FAR_FROM_BALANCE_NEEDS_REVIEW' as const:null,
    review_basis:current && !current.balanced_at?'ANALYST_ONLY_DISTANCE_NOT_ASSESSED' as const:null,idm,dr_history:history};
}

type Seed = {low_id:string;high_id:string};
function ids(a:Fractal,b:Fractal):Seed {
  return a.polarity==='low'?{low_id:a.id,high_id:b.id}:{low_id:b.id,high_id:a.id};
}

// Two opposite starting directions can both be supported by the finite window.
// Offer observed origins and keep the analyst's seed separate from a fixed manual pair.
export function selectBalancedRange(bars:Bar[],fractals:Fractal[],at:string,seed?:Seed) {
  const run=(s:Seed|null)=>replay(bars,fractals,at,s);
  const candidates:{seed:Seed;dr_if_selected:NonNullable<ReturnType<typeof run>['active']>;balance_status:'BALANCED'|'UNBALANCED';balanced_at:string|null}[]=[];
  if(seed) {
    const result=run(seed);
    return {...result,seed,selection_status:result.active?'ANALYST_SEED' as const:'SEED_NOT_IN_OBSERVED_WINDOW' as const,candidates};
  }
  const segment=bars.findLast(b=>b.end<=at)?.segment;
  const ps=fractals.filter(p=>p.segment===segment && p.confirmed_at<=at)
    .sort((a,b)=>a.confirmed_at.localeCompare(b.confirmed_at));
  let first:ReturnType<typeof run>|undefined;
  function consider(a:Fractal,b:Fractal) {
    if(a.confirmed_at>=b.confirmed_at || (a.polarity==='low'?a.price>=b.price:a.price<=b.price)) return;
    const seed=ids(a,b);
    if(candidates.some(c=>c.seed.low_id===seed.low_id && c.seed.high_id===seed.high_id)) return;
    const result=run(seed);
    if(!result.active || !result.balance_status) return;
    first??=result;
    candidates.push({seed,dr_if_selected:result.active,balance_status:result.balance_status,balanced_at:result.balanced_at});
  }
  for(const side of ['low','high'] as const) {
    const start=ps.find(p=>p.polarity===side);
    const end=start && ps.find(p=>p.polarity!==side && p.confirmed_at>start.confirmed_at);
    if(start && end) consider(start,end);
  }
  if(candidates.length>1) {
    // Also expose the widest observed ordered leg from each outer extreme as an
    // alternative starting pair. Its geometry does not establish analyst intent.
    for(const side of ['low','high'] as const) {
      const outer=(xs:Fractal[])=>xs.reduce<Fractal|undefined>((a,p)=>!a||moreExtreme(p,a)?p:a,undefined);
      const start=outer(ps.filter(p=>p.polarity===side));
      const end=start && outer(ps.filter(p=>p.polarity!==side && p.confirmed_at>start.confirmed_at));
      if(start && end) consider(start,end);
    }
    return {selection:BALANCE_SELECTION,active:null,balance_status:null,balanced_at:null,review_flag:null,review_basis:null,idm:[],dr_history:[],
      seed:null,selection_status:'AMBIGUOUS' as const,candidates};
  }
  return {...(first??run(null)),seed:candidates[0]?.seed??null,selection_status:first?'UNIQUE_OBSERVED_LEG' as const:'AWAITING_CONFIRMED_PAIR' as const,candidates:[]};
}
