import {authorizeChartOwner} from '@/lib/chart-mcp/auth';
import {ensureAlertMonitor, readAlertMonitorStatus, readAlertMonitorWake} from '@/lib/price-alerts/schedule';

export const runtime = 'nodejs';
export const preferredRegion = 'iad1';
export const dynamic = 'force-dynamic';
const headers = {'Cache-Control':'no-store'};

export async function GET(request: Request) {
  const denied = authorizeChartOwner(request);
  if (denied) return denied;
  try {
    const [last_run, last_wake] = await Promise.all([readAlertMonitorStatus(), readAlertMonitorWake()]);
    return Response.json({last_run, last_wake}, {headers});
  } catch {
    return Response.json({error:'Monitor status unavailable.'}, {status:503, headers});
  }
}

export async function POST(request: Request) {
  const denied = authorizeChartOwner(request);
  if (denied) return denied;
  try {
    return Response.json({scheduled_for: new Date(await ensureAlertMonitor()).toISOString()}, {status:202, headers});
  } catch {
    return Response.json({error:'Monitor scheduling unavailable.'}, {status:503, headers});
  }
}
