import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeArchive } from '../lib/archive';
import { dispatch } from '../lib/chart-mcp/transport';

test('MCP path is fail-closed and the stateless HTTP server lists exactly the chart tools', async () => {
  const secret = randomBytes(32).toString('base64url');
  const post = (origin?: string) => new Request('https://chart.invalid/mcp/redacted', {
    method: 'POST',
    headers: {'Content-Type':'application/json', Accept:'application/json, text/event-stream', ...(origin ? {Origin:origin} : {})},
    body: JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}}),
  });
  for (const [actual, configured] of [[undefined,undefined],['wrong',secret],['short','short']]) {
    assert.equal((await dispatch(post(), actual, configured)).status, 404);
  }
  assert.equal((await dispatch(post('https://untrusted.invalid'),secret,secret)).status,403);
  const response = await dispatch(post(),secret,secret);
  assert.equal(response.status,200);
  assert.match(response.headers.get('cache-control') ?? '',/no-store/);
  const {result} = await response.json();
  assert.deepEqual(result.tools.map((t:{name:string}) => t.name).sort(),[
    'clear_drawings','delete_drawing','draw_dr','draw_level','draw_note','draw_trade_plan','draw_zone',
    'get_candles','get_chart_snapshot','get_elements','list_drawings','mark_point',
  ]);
  assert.ok(result.tools.every((t:{description:string})=>t.description.length>40));
  const schema = (name:string) => result.tools.find((t:{name:string})=>t.name===name).inputSchema;
  assert.equal(schema('get_chart_snapshot').properties.layers.default,'claude');
  assert.equal(schema('get_chart_snapshot').properties.show_inactive.default,false);
  assert.equal(schema('get_chart_snapshot').properties.grid.default,false);
  for (const name of ['draw_level','mark_point','draw_dr','draw_note','draw_zone','draw_trade_plan'])
    assert.ok(schema(name).properties.visible_on);
  for (const name of ['list_drawings','clear_drawings'])
    assert.deepEqual(schema(name).required,['symbol']);
});

test('list_drawings builds a public link on the connector origin and never includes the credential', async () => {
  const tmp = await mkdtemp(join(tmpdir(),'capitalive-chart-url-'));
  const original = {...process.env};
  delete process.env.VERCEL;
  delete process.env.DATABASE_URL;
  process.env.ARCHIVE_SQLITE_PATH = join(tmp,'chart.sqlite');
  try {
    const secret = randomBytes(32).toString('base64url');
    const request = new Request('https://preview.example/mcp/'+secret+'?private=1', {
      method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{
        name:'list_drawings',arguments:{symbol:'GER40',timeframe:'W1'},
      }}),
    });
    const response = await dispatch(request,secret,secret);
    const {result} = await response.json();
    assert.deepEqual(JSON.parse(result.content[0].text),{
      symbol:'GER40',timeframe:'W1',layer:'claude',drawings:[],
      chart_url:'https://preview.example/chart?symbol=GER40&tf=W1&layer=claude',
    });
  } finally {
    await closeArchive();
    for (const key of ['DATABASE_URL','ARCHIVE_SQLITE_PATH','VERCEL']) {
      if (original[key] === undefined) delete process.env[key]; else process.env[key] = original[key];
    }
    await rm(tmp,{recursive:true,force:true});
  }
});
