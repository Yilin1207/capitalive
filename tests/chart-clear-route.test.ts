import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DELETE} from '../app/api/drawings/route';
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
  assert.equal((await listDrawings('NAS100','D1')).length,1);
  const response = await clear(secret);
  assert.equal(response.status,200);
  assert.deepEqual((await response.json()).deleted_ids,[mine.id]);
  assert.deepEqual(await listDrawings('NAS100','D1'),[]);
  assert.equal((await listDrawings('NAS100','H4'))[0].id,other.id);
});
