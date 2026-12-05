// Exercise the official Inspector CLI against a dedicated, empty local SQLite chart.
// Refuse remote clearing: a production chart can receive concurrent user drawings.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { chromium } from '@playwright/test';

const base = new URL(process.env.MCP_TEST_ORIGIN ?? 'http://127.0.0.1:3137');
assert.ok(['127.0.0.1','localhost','[::1]'].includes(base.hostname), 'Use an isolated local server');
assert.ok(process.env.CAPITALIVE_MCP_TOKEN, 'Set CAPITALIVE_MCP_TOKEN for the test server');
const url = new URL('/mcp/'+process.env.CAPITALIVE_MCP_TOKEN,base);
const npx = process.env.npm_execpath
  ? join(dirname(process.env.npm_execpath),'npx-cli.js')
  : join(dirname(process.execPath),'node_modules','npm','bin','npx-cli.js');
function inspect(args) {
  const command = process.env.MCP_INSPECTOR_CLI
    ? [process.env.MCP_INSPECTOR_CLI]
    : [npx,'--yes','@modelcontextprotocol/inspector@2.18.0'];
  const p = [...command,'--cli',url.href,'--transport','http','--format','json',...args];
  let raw;
  try {raw = execFileSync(process.execPath,p,{encoding:'utf8',timeout:180000,windowsHide:true,stdio:['ignore','pipe','pipe'],maxBuffer:8_000_000});}
  catch (error) {
    const detail = String(error.stderr ?? '').replaceAll(process.env.CAPITALIVE_MCP_TOKEN,'[redacted]');
    throw Error('Inspector failed at '+args[1]+' '+(args[3]??'')+'. '+detail.slice(-600));
  }
  const message = JSON.parse(raw);
  return message.result ?? message;
}
function call(name, args) {
  const result = inspect(['--method','tools/call','--tool-name',name,...Object.entries(args).flatMap(([k,v])=>['--tool-arg',k+'='+v])]);
  assert.ok(!result.isError,name+': '+(result.isError?result.content?.[0]?.text:''));
  console.log(name,'OK');
  return JSON.parse(result.content[0].text);
}
const scope = {symbol:'NAS100',timeframe:'H4'};
assert.equal(inspect(['--method','tools/list']).tools.length,10);
assert.equal(call('list_drawings',scope).drawings.length,0,'Use a new isolated test database');
const candles=call('get_candles',{...scope,limit:12}).candles;
assert.ok(candles.length>=2);
const last=candles.at(-1),open=candles.at(-2).time,entry=last.close,step=entry*0.002;
const pa=call('get_elements',{...scope,limit:10});
assert.ok(pa.total>0 && pa.elements.every(e=>e.id && e.time && e.status));
const browser=await chromium.launch();
try {
  const page=await browser.newPage();
  await page.goto(base.href);
  const name='Inspector chart level';
  const common={...scope,start_time:open+1,label:name};
  const level=call('draw_level',{...common,price:entry,color:'#FF00A8',style:'dashed'});
  assert.equal(level.start_time,open);
  const zone=call('draw_zone',{...common,label:'Inspector zone',kind:'custom',top:entry+step,bottom:entry});
  const dr=call('draw_dr',{...common,label:'Inspector DR',high:entry+step,low:entry-step});
  assert.ok(Math.abs(dr.eq-entry)<1e-8);
  const point=call('mark_point',{...scope,time:open,price:entry,kind:'A',label:'Inspector A'});
  const trade=call('draw_trade_plan',{...scope,time:open,entry,stop:entry-step,target:entry+2*step,thesis:'Inspector chart verification'});
  assert.ok(Math.abs(trade.rr-2)<1e-8);
  // Poll happens in the open page; no reload between writes, toggle and deletes.
  const summary=page.locator('summary').filter({hasText:'Claude'});
  await summary.waitFor({timeout:25000});await summary.click();
  await page.getByText(name,{exact:false}).last().waitFor({timeout:20000});
  await page.getByText('Inspector chart verification',{exact:false}).last().waitFor({timeout:20000});
  const toggle=page.getByRole('checkbox',{name:'Claude',exact:true});
  await toggle.uncheck();await toggle.check();
  assert.equal(call('list_drawings',scope).drawings.length,5);
  assert.equal(call('delete_drawing',{id:level.id}).deleted.id,level.id);
  const cleared=call('clear_drawings',scope);
  assert.deepEqual(cleared.deleted_ids.sort(),[zone.id,dr.id,point.id,trade.id].sort());
  await summary.waitFor({state:'hidden',timeout:20000});
  assert.equal(call('list_drawings',scope).drawings.length,0);
  console.log('Inspector + open chart: ten tools, five shapes, toggle and cleanup OK.');
} finally {await browser.close();}
