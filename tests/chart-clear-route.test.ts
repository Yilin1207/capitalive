import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {GET,DELETE} from '../app/api/drawings/route';
import {createDrawing, listDrawings} from '../lib/chart-mcp/drawings';
import {closeArchive} from '../lib/archive';

test('browser clear authenticates the owner and isolates the selected chart', async t=>{
  const dir = await mkdtemp(join(tmpdir(),'capitalive-clear-'));
  const secret = randomBytes(32).toString('base64url');
  const env = {...process.env};
  process.env.ARCHIVE_SQLITE_PATH = join(dir,'chart.sqlite');
  process.env.CAPITALIVE_MCP_TOKEN = secret;
  delete process.env.DATABASE_URL;
  delete process.env.VERCEL;
  t.after(async()=>{
    await closeArchive();
    for(const key of ['DATABASE_URL','ARCHIVE_SQLITE_PATH','CAPITALIVE_MCP_TOKEN','VERCEL']) {
      if(env[key] === undefined) delete process.env[key]; else process.env[key] = env[key];
    }
    await rm(dir,{recursive:true,force:true});
  });
  const when = 1765152000;
  const market = {getLatestPrice:async()=>100,getCandleOpen:async()=>when};
  const input = {symbol:'NAS100',timeframe:'D1',label:'Saved',start_time:when,price:100,style:'solid'};
  const mine = await createDrawing('level',input,market);
  const other = await createDrawing('level',{...input,timeframe:'H4'},market);
  const clear = (token:string,origin='https://chart.example',query='symbol=NAS100&timeframe=D1') =>
    DELETE(new Request('https://chart.example/api/drawings?'+query,{
      method:'DELETE',headers:{Origin:origin,Authorization:'Bearer '+token},
    }));
  assert.equal((await clear('')).status,401);
  assert.equal((await clear('unrecognized')).status,401);
  assert.equal((await clear(secret,'https://elsewhere.example')).status,403);
  assert.equal((await clear(secret,undefined,'symbol=NAS100')).status,400);
  const owner = (token:string) => GET(new Request('https://chart.example/api/drawings?owner=1', {headers:{Authorization:'Bearer '+token}}));
  assert.equal((await owner('wrong')).status,401);
  assert.deepEqual(await (await owner(secret)).json(),{owner:true});
  const get = (query:string) => GET(new Request('https://chart.example/api/drawings?'+query));
  const symbolList = await get('symbol=NAS100');
  assert.equal(symbolList.status,200);
  assert.deepEqual(new Set((await symbolList.json()).drawings.map((d:{id:string})=>d.id)),new Set([mine.id,other.id]));
  assert.equal((await get('symbol=NAS100&timeframe=bad')).status,400);
  assert.equal((await clear(secret,undefined,'symbol=NAS100&timeframe=bad&scope=asset')).status,400);
  assert.equal((await clear(secret,undefined,'symbol=NAS100&id=bad')).status,400);
  assert.deepEqual((await (await clear(secret,undefined,'symbol=EURUSD&id='+other.id)).json()).deleted_ids,[]);
  assert.equal((await listDrawings('NAS100','D1')).length,2);
  const response = await clear(secret);
  assert.equal(response.status,200);
  assert.deepEqual((await response.json()).deleted_ids,[mine.id]);
  assert.deepEqual((await listDrawings('NAS100','D1')).map(d=>d.id),[other.id]);
  const anotherSymbol=await createDrawing('level',{...input,symbol:'EURUSD'},market);
  const pointDelete=await clear(secret,undefined,'symbol=NAS100&id='+other.id);
  assert.deepEqual((await pointDelete.json()).deleted_ids,[other.id]);
  assert.deepEqual(await listDrawings('NAS100','H4'),[]);
  const d1=await createDrawing('level',input,market);
  const w1=await createDrawing('level',{...input,timeframe:'W1'},market);
  const assetDelete=await clear(secret,undefined,'symbol=NAS100&scope=asset');
  assert.deepEqual(new Set((await assetDelete.json()).deleted_ids),new Set([d1.id,w1.id]));
  assert.deepEqual(await listDrawings('NAS100'),[]);
  assert.deepEqual((await listDrawings('EURUSD')).map(d=>d.id),[anotherSymbol.id]);
});
