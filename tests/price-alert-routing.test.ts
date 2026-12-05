import assert from 'node:assert/strict';
import test from 'node:test';
import {ensureAlertMonitor} from '../lib/price-alerts/schedule';

test('on production the managed queue receives the deployment id of its push consumer', async t => {
  const saved = {...process.env};
  t.after(() => {process.env = saved;});
  Object.assign(process.env, {NODE_ENV:'production', VERCEL:'1', VERCEL_ENV:'production',
    VERCEL_REGION:'iad1', VERCEL_DEPLOYMENT_ID:'dpl_price_alert_fixture', VERCEL_OIDC_TOKEN:'test.' + Buffer.from(JSON.stringify({exp:Date.now()/1000+3600})).toString('base64url') + '.fixture',
    CAPITALIVE_MCP_TOKEN:'x'.repeat(45)});
  const requests: Headers[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    requests.push(new Headers(options.headers));
    return Response.json({messageId:'test'});
  });
  await ensureAlertMonitor();
  assert.equal(requests.length,1);
  assert.equal(requests[0].get('Vqs-Deployment-Id'), process.env.VERCEL_DEPLOYMENT_ID);
});
