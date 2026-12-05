import { ACTIVE_RESEARCH_SYMBOLS } from '@/lib/active-research-markets';
import { TIMEFRAMES } from '@/lib/candle-data';
import { clearDrawings, listDrawings } from '@/lib/chart-mcp/drawings';
import { requestOrigin, validChartToken } from '@/lib/chart-mcp/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = {'Cache-Control':'no-store'};

function chartScope(request:Request) {
  const query = new URL(request.url).searchParams;
  const symbol = ACTIVE_RESEARCH_SYMBOLS.find(s=>s===query.get('symbol'));
  const timeframe = TIMEFRAMES.find(t=>t===query.get('timeframe'));
  return {symbol,timeframe};
}

export async function GET(request:Request) {
  const {symbol,timeframe} = chartScope(request);
  if (!symbol || !timeframe) return Response.json({error:'Unsupported symbol or timeframe.'},{status:400,headers});
  try {
    return Response.json({symbol,timeframe,layer:'claude',drawings:await listDrawings(symbol,timeframe)},{headers});
  } catch {
    return Response.json({error:'Drawing storage unavailable.'},{status:503,headers});
  }
}

export async function DELETE(request:Request) {
  const bearer = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!validChartToken(bearer,process.env.CAPITALIVE_MCP_TOKEN))
    return Response.json({error:'A valid connector token is required.'},{status:401,headers});
  const origin = request.headers.get('origin');
  if (origin && origin !== requestOrigin(request))
    return Response.json({error:'Unexpected origin.'},{status:403,headers});
  const {symbol,timeframe} = chartScope(request);
  if (!symbol || !timeframe) return Response.json({error:'Unsupported symbol or timeframe.'},{status:400,headers});
  try {
    const ids = await clearDrawings(symbol,timeframe);
    return Response.json({symbol,timeframe,layer:'claude',deleted_ids:ids},{headers});
  } catch {
    return Response.json({error:'Drawing storage unavailable.'},{status:503,headers});
  }
}
