import 'server-only';
import {createHash, timingSafeEqual} from 'node:crypto';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { chartMcpServer } from './server';

const headers = {'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow'};
const tokenPattern = /^[A-Za-z0-9_-]{43,128}$/;
const hash = (value:string) => createHash('sha256').update(value).digest();
const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

function requestOrigin(request:Request) {
  const url = new URL(request.url);
  const host = request.headers.get('host');
  // Next normalizes loopback IPs to localhost. Preserve the address the local client opened.
  if (loopback.test(url.host) && host && loopback.test(host)) url.host = host;
  return url.origin;
}

export async function dispatch(request:Request, token:string|undefined, configured:string|undefined) {
  if (!configured || !tokenPattern.test(configured) || !token || !tokenPattern.test(token) ||
      !timingSafeEqual(hash(token),hash(configured))) return new Response(null,{status:404,headers});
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
