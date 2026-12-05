// Exercise the official Inspector CLI against a dedicated, empty local SQLite chart.
// Refuse remote clearing: a production chart can receive concurrent user drawings.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { chromium, expect } from '@playwright/test';
import sharp from 'sharp';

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
function callTool(name, args) {
  const result = inspect(['--method','tools/call','--tool-name',name,...Object.entries(args).flatMap(([k,v])=>['--tool-arg',k+'='+v])]);
  if (result.isError) {
    const message=result.content?.find(block=>block.type==='text')?.text ?? 'Tool error';
    throw Error(name+' failed. '+message.replaceAll(process.env.CAPITALIVE_MCP_TOKEN,'[redacted]').slice(0,300));
  }
  console.log(name,'OK');
  return result.content;
}
function call(name,args) {
  const content=callTool(name,args);
  return JSON.parse(content.find(block=>block.type==='text').text);
}
function drawingCall(name,args,expectedScope=scope) {
  const result=call(name,args);
  // Check before parsing or navigating. Assertion diagnostics must never print a secret URL.
  const href=result.chart_url;
  assert.ok(typeof href==='string' && !href.includes(process.env.CAPITALIVE_MCP_TOKEN),name+' needs a public chart_url');
  assert.ok(URL.canParse(href),name+' needs an absolute chart_url');
  const link=new URL(href);
  assert.ok(link.origin===base.origin && link.pathname==='/chart' && !link.username && !link.password && !link.hash,
    name+' must link to the local public chart');
  const params=link.searchParams;
  assert.ok(params.size===3 && params.get('symbol')===expectedScope.symbol &&
    params.get('tf')===expectedScope.timeframe && (params.get('layers')??params.get('layer'))==='claude',name+' must link to the requested Claude layer');
  return result;
}
async function snapshot(options={}) {
  const content=callTool('get_chart_snapshot',{...scope,limit:96,...options});
  const images=content.filter(block=>block.type==='image');
  assert.equal(images.length,1,'Snapshot must return one MCP image');
  const [{mimeType,data}]=images;
  assert.equal(mimeType,'image/png');
  assert.ok(typeof data==='string' && data.length>0,'Snapshot needs a base64 image payload');
  const bytes=Buffer.from(data,'base64');
  assert.ok(bytes.toString('base64')===data,'Invalid base64 image payload');
  const image=sharp(bytes);
  const {format,width,height}=await image.metadata();
  assert.equal(format,'png');
  assert.ok(width>0 && width<=1200 && height>0,'Snapshot width must be at most 1200 px');
  // Inspect only the candle plot so a title, legend or changed drawing count cannot pass.
  const plot=await image.extract({left:Math.ceil(width*0.03),top:Math.ceil(height*0.15),
    width:Math.floor(width*0.88),height:Math.floor(height*0.70)}).removeAlpha().toColourspace('srgb').raw().toBuffer();
  return plot;
}
function countInk(plot,colors,tolerance=0) {
  let count=0;
  for (let i=0;i<plot.length;i+=3) {
    if (colors.some(([r,g,b])=>Math.abs(plot[i]-r)<=tolerance && Math.abs(plot[i+1]-g)<=tolerance && Math.abs(plot[i+2]-b)<=tolerance)) count++;
  }
  return count;
}
const scope = {symbol:'NAS100',timeframe:'H4'};
const toolNames=inspect(['--method','tools/list']).tools.map(tool=>tool.name);
assert.equal(toolNames.length,12);
assert.ok(toolNames.includes('draw_note'));
assert.ok(toolNames.includes('get_chart_snapshot'));
const initial=drawingCall('list_drawings',scope);
assert.equal(initial.drawings.length,0,'Use a new isolated test database');
const candles=call('get_candles',{...scope,limit:32}).candles;
assert.ok(candles.length>=2);
const fixture=JSON.parse(readFileSync(new URL('../tests/fixtures/htf-NAS100.json',import.meta.url),'utf8'));
const recorded=new Map(fixture.data.H4.candles.map(candle=>[Date.parse(candle.time)/1000,candle]));
assert.ok(candles.every(candle=>['open','high','low','close'].every(field=>
  recorded.get(candle.time)?.[field]?.bid===candle[field])),'Use the recorded NAS100 fixture transport');
const last=candles.at(-1),open=candles[0].time,entry=last.close,step=entry*0.002;
const pa=call('get_elements',{...scope,limit:10});
assert.ok(pa.total>0 && pa.elements.every(e=>e.id && e.time && e.status));
const baseline=await snapshot();
assert.ok(countInk(baseline,[[38,166,154]])>10,'Missing upward candle bodies');
assert.ok(countInk(baseline,[[242,54,69]])>10,'Missing downward candle bodies');
const gridded=await snapshot({grid:true});
assert.ok((await snapshot({grid:false})).equals(baseline),'Default plot must match the grid-disabled plot');
let gridPixels=0;
for (let i=0;i<baseline.length;i+=3) {
  if (baseline[i]!==gridded[i] || baseline[i+1]!==gridded[i+1] || baseline[i+2]!==gridded[i+2]) gridPixels++;
}
assert.ok(gridPixels>2000,'grid=true must add visible grid lines across the plot');
assert.ok(!(await snapshot({layers:'engine',show_inactive:true})).equals(baseline),'Engine layer must change a clean candle plot');
const browser=await chromium.launch();
try {
  const page=await browser.newPage();
  page.setDefaultTimeout(20000);
  // A non-default symbol and timeframe ensure /chart actually applies the link parameters.
  const alternate={symbol:'EURUSD',timeframe:'D1'};
  const alternateLink=drawingCall('list_drawings',alternate,alternate).chart_url;
  await page.goto(alternateLink);
  const controls=page.locator('.chart-panel > .controls');
  await controls.getByRole('button',{name:'D1',exact:true,pressed:true}).waitFor();
  assert.equal(await controls.getByRole('combobox').inputValue(),'EURUSD');
  await controls.getByRole('button',{name:'Claude',exact:true,pressed:true}).waitFor();
  await page.goto(initial.chart_url);
  const name='Inspector chart level';
  const common={...scope,start_time:open+1,label:name};
  const level=drawingCall('draw_level',{...common,price:entry+step/2,role:'A',direction:'short',color:'#FF00A8',style:'dashed'});
  assert.equal(level.start_time,open);
  assert.equal(level.role,'A');
  assert.equal(level.direction,'short');
  const withLevel=await snapshot();
  const marker=[[255,0,168]];
  assert.ok(countInk(withLevel,marker,35)>countInk(baseline,marker,35)+10,'The saved level must add magenta pixels in the plot');
  const zone=drawingCall('draw_zone',{...common,label:'Inspector zone',kind:'custom',top:entry+step,bottom:entry});
  const dr=drawingCall('draw_dr',{...common,label:'Inspector DR',high:entry+step,low:entry-step});
  assert.ok(Math.abs(dr.eq-entry)<1e-8);
  const point=drawingCall('mark_point',{...scope,time:open,price:entry,kind:'A',label:'Inspector A'});
  const trade=drawingCall('draw_trade_plan',{...scope,time:open,entry,stop:entry-step,target:entry+2*step,thesis:'Inspector chart verification',colors:JSON.stringify({target:'#efc652'})});
  assert.ok(Math.abs(trade.rr-2)<1e-8);
  const noteText='Inspector thesis card with enough text to wrap on the chart and in the exported PNG.';
  const withPlan=await snapshot();
  const note=drawingCall('draw_note',{...scope,time:open+1,price:entry,text:noteText});
  assert.equal(note.time,open);
  assert.equal(note.text,noteText);
  assert.ok(!(await snapshot()).equals(withPlan),'Anchored note must change the rendered plot');
  // Poll happens in the open page; no reload between writes, toggle and deletes.
  const summary=page.locator('summary').filter({hasText:'Claude'});
  await summary.waitFor({timeout:25000});await summary.click();
  await page.getByText(name,{exact:false}).last().waitFor({timeout:20000});
  await page.getByText('Inspector chart verification',{exact:false}).last().waitFor({timeout:20000});
  await page.getByRole('button',{name:'Движок',exact:true}).click();
  await expect(summary).toBeHidden();
  await page.getByRole('button',{name:'Claude',exact:true}).click();
  await summary.waitFor();
  assert.equal(drawingCall('list_drawings',scope).drawings.length,6);
  const annotated=await snapshot();
  assert.ok(!annotated.equals(withLevel),'Adding the other four drawings must change the plot');
  assert.equal(drawingCall('delete_drawing',{id:level.id}).deleted.id,level.id);
  const cleared=drawingCall('clear_drawings',scope);
  assert.deepEqual(cleared.deleted_ids.sort(),[zone.id,dr.id,point.id,trade.id,note.id].sort());
  await summary.waitFor({state:'hidden',timeout:20000});
  assert.equal(drawingCall('list_drawings',scope).drawings.length,0);
  drawingCall('draw_note',{...scope,time:open,price:entry,text:'Inspector toolbar cleanup'});
  await summary.waitFor({timeout:20000});
  console.log('New note visible before toolbar clear.');
  await page.getByRole('button',{name:'Режим владельца',exact:true}).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('Токен или URL коннектора MCP').fill(url.href);
  await dialog.getByRole('button',{name:'Войти',exact:true}).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button',{name:'Удалить рисунки Claude',exact:true}).click();
  const deleting=page.waitForResponse(response=>response.request().method()==='DELETE' && new URL(response.url()).pathname==='/api/drawings');
  await dialog.getByRole('button',{name:'Удалить',exact:true}).click();
  const response=await deleting;
  assert.equal(response.status(),200);
  console.log('Scoped browser DELETE returned HTTP 200.');
  await expect(dialog).toBeHidden();
  assert.equal(drawingCall('list_drawings',scope).drawings.length,0);
  assert.ok((await snapshot()).equals(baseline),'Clearing drawings must restore the recorded candle and PA plot');
  console.log('Inspector and Chromium verified 12 tools, chart links, pixels, notes and scoped cleanup.');
} finally {await browser.close();}
