import 'server-only';
import {createHash, timingSafeEqual} from 'node:crypto';

const tokenPattern = /^[A-Za-z0-9_-]{43,128}$/;
const hash = (value:string) => createHash('sha256').update(value).digest();
const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

export function validChartToken(token:string|undefined, configured:string|undefined) {
  return Boolean(configured && token && tokenPattern.test(configured) && tokenPattern.test(token) &&
    timingSafeEqual(hash(token),hash(configured)));
}

export function requestOrigin(request:Request) {
  const url = new URL(request.url);
  const host = request.headers.get('host');
  // Next normalizes loopback IPs to localhost. Preserve the address the local client opened.
  if (loopback.test(url.host) && host && loopback.test(host)) url.host = host;
  return url.origin;
}

export function authorizeChartOwner(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  const bearer = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!validChartToken(bearer, process.env.CAPITALIVE_MCP_TOKEN))
    return Response.json({ error: 'A valid connector token is required.' }, { status: 401, headers });
  const origin = request.headers.get('origin');
  if (origin && origin !== requestOrigin(request))
    return Response.json({ error: 'Unexpected origin.' }, { status: 403, headers });
}
