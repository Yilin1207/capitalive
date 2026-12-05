import { ACTIVE_RESEARCH_SYMBOLS } from '@/lib/active-research-markets';
import { TIMEFRAMES } from '@/lib/candle-data';
import { clearDrawings, deleteDrawing, listDrawings } from '@/lib/chart-mcp/drawings';
import { DrawingInputError } from '@/lib/chart-mcp/model';
import { requestOrigin, validChartToken } from '@/lib/chart-mcp/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = {'Cache-Control':'no-store'};

function chartScope(request:Request) {
  const query = new URL(request.url).searchParams;
  const symbol = ACTIVE_RESEARCH_SYMBOLS.find(s=>s===query.get('symbol'));
  const timeframe = TIMEFRAMES.find(t=>t===query.get('timeframe'));
  const valid = !!symbol && query.getAll('symbol').length === 1 &&
    (!query.has('timeframe') || (!!timeframe && query.getAll('timeframe').length === 1));
  return {symbol,timeframe,query,valid};
}

export async function GET(request:Request) {
  const {symbol,timeframe,query,valid} = chartScope(request);
  if (query.get('owner') === '1') return authorize(request) ?? Response.json({owner:true},{headers});
  if (!symbol || !valid) return Response.json({error:'Unsupported symbol or timeframe.'},{status:400,headers});
  try {
    return Response.json({symbol,timeframe,layer:'claude',drawings:await listDrawings(symbol,timeframe)},{headers});
  } catch {
    return Response.json({error:'Drawing storage unavailable.'},{status:503,headers});
  }
}

function authorize(request:Request) {
  const bearer = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!validChartToken(bearer,process.env.CAPITALIVE_MCP_TOKEN))
    return Response.json({error:'A valid connector token is required.'},{status:401,headers});
  const origin = request.headers.get('origin');
  if (origin && origin !== requestOrigin(request))
    return Response.json({error:'Unexpected origin.'},{status:403,headers});
}

export async function DELETE(request:Request) {
  const denied = authorize(request);
  if (denied) return denied;
  const {symbol,timeframe,query,valid} = chartScope(request);
  if (!symbol || !valid) return Response.json({error:'Unsupported symbol or timeframe.'},{status:400,headers});
  const id = query.get('id');
  const scope = query.get('scope');
  // Exactly one selector is required. A malformed ID or timeframe must never broaden a clear.
  const byId = id !== null && query.getAll('id').length === 1 && !timeframe && scope === null;
  const byAsset = scope === 'asset' && query.getAll('scope').length === 1 && id === null && !timeframe;
  const byAnchor = !!timeframe && id === null && scope === null;
  if (!byId && !byAsset && !byAnchor) return Response.json({error:'Specify a drawing id, an anchor timeframe, or scope=asset.'},{status:400,headers});
  try {
    if (byId) {
      const deleted = await deleteDrawing(id,symbol);
      return Response.json({symbol,layer:'claude',deleted_ids:deleted ? [deleted.id] : []},{headers});
    }
    const ids = await clearDrawings(symbol,timeframe);
    return Response.json({symbol,timeframe,layer:'claude',deleted_ids:ids},{headers});
  } catch (error) {
    if (error instanceof DrawingInputError) return Response.json({error:error.message},{status:400,headers});
    return Response.json({error:'Drawing storage unavailable.'},{status:503,headers});
  }
}
