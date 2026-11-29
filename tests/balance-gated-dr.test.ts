import assert from 'node:assert/strict';
import test from 'node:test';
import type {Frame} from '../lib/knowledge/data';
import {detectFractals} from '../lib/knowledge/detectors';
import {selectBalancedRange} from '../lib/pa-engine/balanced-range';
import archive from './fixtures/dr-h4-bid-20261127.json';

function frame(symbol:keyof typeof archive.markets):Frame {
  return {symbol,timeframe:'H4',side:'bid',warnings:[],status:'PARTIAL',as_of:archive.as_of,
    bars:archive.markets[symbol].map(([t,o,h,l,c],index)=>({index,segment:0,time:String(t),
      end:new Date(Date.parse(String(t))+4*3600000).toISOString(),open:Number(o),high:Number(h),low:Number(l),close:Number(c)}))};
}

function replay(f:Frame,low:number,high:number,at=f.as_of) {
  const pivots=detectFractals(f);
  const find=(polarity:'high'|'low',price:number)=>{
    const p=pivots.find(p=>p.polarity===polarity && p.price===price);
    assert.ok(p,`missing confirmed ${polarity} ${price}`); return p.id;
  };
  return selectBalancedRange(f.bars,pivots,at,{low_id:find('low',low),high_id:find('high',high)});
}

test('NAS100 bid: the confirmed higher high extends the original low; internal lows do not replace it',()=>{
  const f=frame('NAS100'),r=replay(f,24972.2,26381.6);
  assert.deepEqual([r.active?.low,r.active?.high,r.active?.eq,r.balance_status],[24972.2,26821.9,25897.05,'UNBALANCED']);
  assert.equal(Math.round(100*(26705.3-r.active!.low)/(r.active!.high-r.active!.low)),94);
  assert.deepEqual(r.idm.filter(p=>[26161.1,26077.3].includes(p.price)).map(p=>[p.price,p.side,p.swept]),[[26077.3,'low',false],[26161.1,'low',false]]);
  assert.equal(r.dr_history.at(-1)?.reason,'EXTENDED');
  assert.equal(r.balanced_at,null);
});

test('EU50 bid: outside candle extends the high and confirms an internal low; re-evaluate IDM against new EQ',()=>{
  const f=frame('EU50'),r=replay(f,5888.7,6045.7);
  assert.deepEqual([r.active?.low,r.active?.high,r.active?.eq,r.balance_status],[5888.7,6115,6001.85,'UNBALANCED']);
  assert.ok(r.idm.some(p=>p.price===6056.3 && !p.swept));
  assert.ok(!r.idm.some(p=>p.price===5994.3));
  const before=replay(f,5888.7,6045.7,'2026-11-27T18:00:00.000Z');
  assert.ok(before.idm.some(p=>p.price===5994.3));
  assert.equal(before.active?.high,6045.7);
});

test('EURUSD bid: the first retracement misses original EQ; new EQ balances on a subsequent wick',()=>{
  const f=frame('EURUSD');
  const first=replay(f,1.08806,1.098,'2026-11-25T14:00:00.000Z');
  assert.deepEqual([first.active?.eq,first.balance_status],[1.09303,'UNBALANCED']);
  assert.ok(first.idm.some(p=>p.price===1.0931));
  const r=replay(f,1.08806,1.098);
  assert.deepEqual([r.active?.low,r.active?.high,r.active?.eq,r.balance_status],[1.08806,1.09925,1.093655,'BALANCED']);
  assert.equal(r.balanced_at,'2026-11-27T18:00:00.000Z');
  assert.deepEqual(r.idm,[]);
});

test('a one-tick miss on the closed right neighbour stays unbalanced, an exact wick then balances either direction',()=>{
  for(const bearish of [false,true]){
    const f=frame('EU50');
    const rows=[[12,8],[11,5],[12,9],[15,8],[14,10.1],[13,10],[12,9],[13,10],[14,11],[13,11]];
    f.bars=f.bars.slice(0,rows.length).map((b,i)=>{
      const [h,l]=rows[i];const high=bearish?30-l:h,low=bearish?30-h:l;
      return {...b,high,low,open:(low+high)/2,close:(low+high)/2};
    });
    const run=(i:number)=>replay(f,bearish?15:5,bearish?25:15,f.bars[i].end);
    assert.equal(run(3).active,null);
    assert.equal(run(4).balance_status,'UNBALANCED');
    assert.equal(run(5).balanced_at,f.bars[5].end);
    assert.equal(run(8).balance_status,'BALANCED');
    const next=run(9);
    assert.equal(next.dr_history.at(-1)?.reason,'BALANCED');
    assert.equal(bearish?next.active?.high:next.active?.low,bearish?21:9);
  }
});

test('overlapping starting legs remain alternatives until the analyst selects confirmed boundaries',()=>{
  const f=frame('EURUSD'),r=selectBalancedRange(f.bars,detectFractals(f),f.as_of);
  assert.equal(r.selection_status,'AMBIGUOUS');
  assert.equal(r.active,null);
  assert.ok(r.candidates.some(c=>c.dr_if_selected.low===1.08806 && c.dr_if_selected.high===1.09925));
});

test('an equal wick leaves IDM untouched; a later strict sweep updates it without replacing the DR',()=>{
  const f=frame('NAS100');
  const last=f.bars.at(-1)!;
  const b={...last,index:last.index+1,time:last.end,end:'2026-11-28T02:00:00.000Z',low:26161.1};
  f.bars.push(b);
  const test=()=>replay(f,24972.2,26381.6,b.end);
  assert.equal(test().idm.find(p=>p.price===26161.1)?.swept,false);
  b.low=26161.0;
  const r=test();
  assert.equal(r.idm.find(p=>p.price===26161.1)?.swept,true);
  assert.equal(r.active?.low,24972.2);
  assert.equal(r.review_flag,'FAR_FROM_BALANCE_NEEDS_REVIEW');
  assert.ok(r.dr_history.every(h=>h.reason==='EXTENDED'));
});
