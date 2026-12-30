import 'server-only';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { ACTIVE_RESEARCH_SYMBOLS } from '../active-research-markets';
import { TIMEFRAMES } from '../candle-data';
import { CHART_LAYERS } from './chart-view';
import { getCandles, getElements, MarketDataError } from './market';
import { createDrawing, listDrawings, clearDrawings, deleteDrawing } from './drawings';
import { DrawingInputError, LEVEL_ROLES, LEVEL_STYLES, POINT_KINDS, TRADE_DIRECTIONS, ZONE_KINDS } from './model';

const scope = { symbol: z.enum([...ACTIVE_RESEARCH_SYMBOLS,"WTI","XTIUSD"]).transform(v=>v==="WTI"||v==="XTIUSD"?"USOIL":v), timeframe: z.enum([...TIMEFRAMES,"MN"]).transform(v=>v==="MN"?"MN1":v) };
const assetScope = { symbol:scope.symbol, timeframe:scope.timeframe.optional() };
const drawingScope = { ...scope, visible_on:z.array(scope.timeframe).min(1).max(TIMEFRAMES.length).optional()
  .describe('Optional display timeframes. Omit to show this drawing on every timeframe of the symbol. timeframe is its original UTC candle grid.') };
const time = z.number().int().nonnegative().max(253402300799).describe('UTC Unix seconds. Drawings retain the input instant for cross-timeframe display and return the containing candle opening on their original timeframe.');
const span = { start_time: time, end_time: time.optional().describe('Optional last candle, otherwise extend right on the chart.') };
const price = z.number().finite().positive();
const label = z.string().trim().min(1).max(160);
const publicText = z.string().trim().min(1).max(2000);
const color = z.string().max(32).optional().describe('Optional #RGB, #RRGGBB or basic color name. Overrides the role color.');
const direction = z.enum(TRADE_DIRECTIONS).optional().describe('Explicit direction for an entry: long is green, short is red.');
const read = { readOnlyHint:true, openWorldHint:false };
const write = { readOnlyHint:false, destructiveHint:false, idempotentHint:false, openWorldHint:false };
const remove = { ...write, destructiveHint:true, idempotentHint:true };

async function result(action: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return {content:[{type:'text', text:JSON.stringify(await action())}]};
  } catch (error) {
    return toolError(error);
  }
}

function toolError(error:unknown): CallToolResult {
  const message = error instanceof MarketDataError ? `${error.code}: ${error.message}`
    : error instanceof DrawingInputError ? error.message : 'The data source or drawing store is unavailable. Please retry.';
  return {isError:true, content:[{type:'text', text:message}]};
}

export function chartMcpServer(origin:string) {
  function chartUrl(scope:{symbol:string; timeframe?:string; visible_on?:string[]}) {
    const url = new URL('/chart',origin);
    const tf = scope.timeframe ?? 'H4';
    const visibleTf = scope.visible_on && !scope.visible_on.includes(tf) ? scope.visible_on[0] : tf;
    url.search = new URLSearchParams({symbol:scope.symbol,tf:visibleTf,layer:'claude'}).toString();
    return url.href;
  }
  function withChart<T extends {symbol:string; timeframe?:string}>(value:T) {
    return {...value,chart_url:chartUrl(value)};
  }
  const server = new McpServer({name:'capitalive-chart', version:'1.3.0'}, {
    instructions:'Read chart candles and existing Capitalive PA facts. Drawings are public annotations on the Claude layer. Share the returned chart_url to open that chart, or use get_chart_snapshot for a PNG. Use list_drawings before deleting. Trade plans only draw on the chart.',
  });
  server.registerTool('get_candles',{
    description:'Read Capital.com Bid OHLC on the public chart grid, in chronological order. Candle times are UTC Unix seconds. Check is_closed and data warnings. With to, return bars up to and including that opening time.',
    inputSchema:{...scope,limit:z.number().int().min(1).max(1000).default(200),to:time.optional()}, annotations:read,
  },a=>result(()=>getCandles(a.symbol,a.timeframe,a.limit,a.to)));
  server.registerTool('get_chart_snapshot',{
    description:'Render a PNG of Bid candles and their chart layers. Choose claude (default) for annotations, engine for detected PA, or all for both. Inactive engine elements are hidden unless show_inactive is true.',
    inputSchema:{...scope,limit:z.number().int().min(1).max(1000).default(150),
      layers:z.enum(CHART_LAYERS).default('claude'),show_inactive:z.boolean().default(false),
      grid:z.boolean().default(false).describe('Show horizontal and vertical chart grid lines.')},annotations:read,
  },async a=>{
    try {
      const {getChartSnapshot} = await import('./snapshot');
      const png = await getChartSnapshot(a.symbol,a.timeframe,a.limit,a.layers,a.show_inactive,a.grid);
      return {content:[{type:'image',mimeType:'image/png',data:png.toString('base64')}]};
    } catch (error) {
      return toolError(error);
    }
  });
  server.registerTool('get_elements',{
    description:'Read existing PA results: SNR, FVG, RB, fractals and dealing ranges. Inspect native lifecycle, swept liquidity and range provenance. Follow next_offset until null to read every element.',
    inputSchema:{...scope,offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(100).default(40)},annotations:read,
  },a=>result(async()=>{
    const {elements,...context} = await getElements(a.symbol,a.timeframe);
    const next = a.offset + a.limit;
    return {...context,total:elements.length,offset:a.offset,next_offset:next < elements.length ? next : null,elements:elements.slice(a.offset,next)};
  }));
  server.registerTool('list_drawings',{
    description:'List all saved Claude annotations for a symbol. Optional timeframe filters by visibility, including drawings anchored on other timeframes. Each drawing includes its UUID, anchor_timeframe and UTC candle anchors.',
    inputSchema:assetScope,annotations:read,
  },a=>result(async()=>withChart({...a,layer:'claude',drawings:await listDrawings(a.symbol,a.timeframe)})));
  server.registerTool('draw_level',{
    description:'Draw a horizontal level labeled with its price at the right edge. Use role A for an entry with direction, B for a target, C for a stop. Omit role for an ordinary level. Color and line style can be overridden.',
    inputSchema:{...drawingScope,...span,price,label,color,role:z.enum(LEVEL_ROLES).optional(),direction,style:z.enum(LEVEL_STYLES).default('solid')},annotations:write,
  },a=>result(async()=>withChart(await createDrawing('level',a))));
  server.registerTool('draw_zone',{
    description:'Draw a labeled price zone between top and bottom for the specified candles. Choose SNR, FVG, RB or custom. This is a Claude annotation, separate from engine-detected elements.',
    inputSchema:{...drawingScope,...span,top:price,bottom:price,kind:z.enum(ZONE_KINDS),label,color},annotations:write,
  },a=>result(async()=>withChart(await createDrawing('zone',a))));
  server.registerTool('draw_dr',{
    description:'Draw a dealing range with high, low and its 0.5 equilibrium line for this symbol. Returns its UUID, computed equilibrium and anchor timeframe.',
    inputSchema:{...drawingScope,...span,high:price,low:price,label,color},annotations:write,
  },a=>result(async()=>withChart(await createDrawing('dr',a))));
  server.registerTool('mark_point',{
    description:'Mark a price on one candle as fractal_high, fractal_low, A, B, C or note, with a visible label. Returns its saved ID, price and actual candle time.',
    inputSchema:{...drawingScope,time,price,kind:z.enum(POINT_KINDS),label,direction,color},annotations:write,
  },a=>result(async()=>withChart(await createDrawing('point',a))));
  server.registerTool('draw_note',{
    description:'Attach a public, word-wrapped thesis card to the specified candle and price. The time snaps to an actual candle open. The returned chart_url opens the note on the chart.',
    inputSchema:{...drawingScope,time,price,text:publicText,color},annotations:write,
  },a=>result(async()=>withChart(await createDrawing('note',a))));
  server.registerTool('draw_trade_plan',{
    description:'Annotate entry, stop and target with risk and reward zones, computed reward-to-risk ratio and a public thesis. The stop and target must be on opposite sides of entry. This tool cannot place an order.',
    inputSchema:{...drawingScope,time,entry:price,stop:price,target:price,thesis:publicText,
      colors:z.object({entry:color,target:color,stop:color}).strict().optional().describe('Custom colors for the entry (A), target (B) and stop (C) lines.')},annotations:write,
  },a=>result(async()=>withChart(await createDrawing('trade_plan',a))));
  server.registerTool('delete_drawing',{
    description:'Delete one saved Claude drawing by its UUID from list_drawings. Returns the deleted drawing or an indication that it was already absent.',
    inputSchema:{id:z.uuid()},annotations:remove,
  },a=>result(async()=>{
    const deleted = await deleteDrawing(a.id);
    return {id:a.id,deleted,chart_url:deleted ? chartUrl(deleted) : null};
  }));
  server.registerTool('clear_drawings',{
    description:'Remove Claude annotations for one symbol and return the removed IDs. With timeframe, delete only drawings originally anchored on that timeframe. Omit timeframe to clear the entire symbol. Use only when expressly asked.',
    inputSchema:assetScope,annotations:remove,
  },a=>result(async()=>withChart({...a,layer:'claude',deleted_ids:await clearDrawings(a.symbol,a.timeframe)})));
  return server;
}
