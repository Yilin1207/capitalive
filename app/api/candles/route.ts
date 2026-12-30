import { getCandles, HistoryError } from "@/lib/candles";
import { HISTORY, TIMEFRAMES, parseLimit, type Timeframe } from "@/lib/candle-data";
import { checkHistoryRequest, historyFailure, historyJson, historyOptions, historySymbol, historyFrame } from "@/lib/history-http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request) {
  try {
    checkHistoryRequest(request);
    const params = new URL(request.url).searchParams;
    const symbol = historySymbol(params);
    const timeframe = historyFrame(params) as Timeframe;
    if (!TIMEFRAMES.includes(timeframe)) throw new HistoryError("INVALID_TIMEFRAME", "Supported timeframes: MN1, W1, D1, H4, H1", 400);
    let limit: number;
    try { limit = parseLimit(params.get("limit"), HISTORY[timeframe].limit); }
    catch { throw new HistoryError("INVALID_LIMIT", "limit must be an integer from 1 to 1000", 400); }
    const grid=params.get('grid')??'utc';
    if(grid!=='utc'&&grid!=='ny')throw new HistoryError('INVALID_GRID','grid must be utc or ny',400);
    const to=params.get("to");
    if(to!==null&&!/^\d{1,10}$/.test(to))throw new HistoryError("INVALID_TIME","to must be UTC unix seconds",400);
    const data=await getCandles(symbol,timeframe,limit,false,grid,to===null?undefined:Number(to));
    const first=data.candles.at(0);
    return historyJson({...data,layer:'RAW',next_to:grid==='utc'&&first?Date.parse(first.time)/1000-1:null});
  } catch (error) { return historyFailure(error); }
}

export const OPTIONS = historyOptions;
