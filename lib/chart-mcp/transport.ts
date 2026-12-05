import 'server-only';
import {createHash, timingSafeEqual} from 'node:crypto';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { chartMcpServer } from './server';

const headers = {'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow'};
const tokenPattern = /^[A-Za-z0-9_-]{43,128}$/;
const hash = (value:string) => createHash('sha256').update(value).digest();

export async function dispatch(request:Request, token:string|undefined, configured:string|undefined) {
  if (!configured || !tokenPattern.test(configured) || !token || !tokenPattern.test(token) ||
      !timingSafeEqual(hash(token),hash(configured))) return new Response(null,{status:404,headers});
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin && origin !== 'https://claude.ai')
    return new Response(null,{status:403,headers});
  if (request.method !== 'POST') return new Response(null,{status:405,headers:{...headers,Allow:'POST'}});
  const server = chartMcpServer();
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
