import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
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
    'clear_drawings','delete_drawing','draw_dr','draw_level','draw_trade_plan','draw_zone',
    'get_candles','get_elements','list_drawings','mark_point',
  ]);
  assert.ok(result.tools.every((t:{description:string})=>t.description.length>40));
});
