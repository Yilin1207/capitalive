import { authorizeChartOwner } from "@/lib/chart-mcp/auth";
import {
  alertPublicKey, isSubscribed, parseSubscription, registerDevice, sendTestAlert,
  SubscriptionInputError, unregisterDevice,
} from "@/lib/price-alerts/store";
import { ensureAlertMonitor } from "@/lib/price-alerts/schedule";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };
const unavailable = () => Response.json({ error: "Price alerts temporarily unavailable." },
  { status: 503, headers: { ...headers, "Retry-After": "15" } });

export async function GET(request: Request) {
  const denied = authorizeChartOwner(request);
  if (denied) return denied;
  try { return Response.json({ publicKey: await alertPublicKey() }, { headers }); }
  catch { return unavailable(); }
}

export async function POST(request: Request) {
  const denied = authorizeChartOwner(request);
  if (denied) return denied;
  let input;
  try { input = await request.json(); }
  catch { return Response.json({ error: "Invalid JSON." }, { status: 400, headers }); }
  try {
    const sub = parseSubscription(input?.subscription);
    switch (input?.action) {
      case "subscribe":
        await registerDevice(sub);
        await ensureAlertMonitor();
        return Response.json({ ok: true, subscribed: true }, { headers });
      case "unsubscribe":
        await unregisterDevice(sub);
        // The committed deletion already blocks sends, even if the refresh is delayed.
        await ensureAlertMonitor().catch(() => {});
        return Response.json({ ok: true, subscribed: false }, { headers });
      case "status": {
        const subscribed = await isSubscribed(sub);
        if (subscribed) await ensureAlertMonitor();
        return Response.json({ ok: true, subscribed }, { headers });
      }
      case "test":
        if (await sendTestAlert(sub)) return Response.json({ ok: true }, { headers });
        return Response.json({ error: "No active subscription on this device." }, { status: 404, headers });
      default:
        return Response.json({ error: "Unknown action." }, { status: 400, headers });
    }
  } catch (error) {
    if (error instanceof SubscriptionInputError)
      return Response.json({ error: error.message }, { status: 400, headers });
    return unavailable();
  }
}
