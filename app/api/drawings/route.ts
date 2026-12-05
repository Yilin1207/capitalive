import { ACTIVE_RESEARCH_SYMBOLS } from '@/lib/active-research-markets';
import { TIMEFRAMES } from '@/lib/candle-data';
import { listDrawings } from '@/lib/chart-mcp/drawings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request:Request) {
  const query = new URL(request.url).searchParams;
  const symbol = ACTIVE_RESEARCH_SYMBOLS.find(s=>s===query.get('symbol'));
  const timeframe = TIMEFRAMES.find(t=>t===query.get('timeframe'));
  const headers = {'Cache-Control':'no-store'};
  if (!symbol || !timeframe) return Response.json({error:'Unsupported symbol or timeframe.'},{status:400,headers});
  try {
    return Response.json({symbol,timeframe,layer:'claude',drawings:await listDrawings(symbol,timeframe)},{headers});
  } catch {
    return Response.json({error:'Drawing storage unavailable.'},{status:503,headers});
  }
}
