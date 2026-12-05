import 'server-only';
import { requestOrigin, validChartToken } from './auth';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { chartMcpServer } from './server';

const headers = {'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow'};

export async function dispatch(request:Request, token:string|undefined, configured:string|undefined) {
  if (!validChartToken(token,configured)) return new Response(null,{status:404,headers});
  const origin = request.headers.get('origin');
  const publicOrigin = requestOrigin(request);
  if (origin && origin !== publicOrigin && origin !== 'https://claude.ai')
    return new Response(null,{status:403,headers});
  if (request.method !== 'POST') return new Response(null,{status:405,headers:{...headers,Allow:'POST'}});
  const server = chartMcpServer(publicOrigin);
  const transport = new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
  try {
    await server.connect(transport);
    const reply = await transport.handleRequest(request);
    const responseHeaders = new Headers(reply.headers);
    for (const [key,value] of Object.entries(headers)) responseHeaders.set(key,value);
    return new Response(reply.body,{status:reply.status,headers:responseHeaders});
  } finally {
    await server.close();
  }
}
