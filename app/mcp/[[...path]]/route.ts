import { dispatch } from '@/lib/chart-mcp/transport';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

async function handler(request:Request, context:{params:Promise<{path?:string[]}>}) {
  const {path} = await context.params;
  return dispatch(request,path?.length === 1 ? path[0] : undefined,process.env.CAPITALIVE_MCP_TOKEN);
}

export {handler as POST,handler as GET,handler as DELETE};
