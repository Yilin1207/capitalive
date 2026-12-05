import 'server-only';
import {QueueClient} from '@vercel/queue';
import {drawingNamespace} from '../chart-mcp/drawings';
import {readWorkerStatus, saveWorkerStatus} from '../archive';
import {jobLifetimeSeconds, nextSlot, runAlertCycle, signSlot, validSlot} from './cycle';
import {scanPriceAlerts} from './monitor';

export const alertTopic = 'capitalive-bid-alerts';
const scope = () => drawingNamespace();
const statusKey = () => `bid-alerts:${scope()}`;

async function enqueue(slot: number) {
  const key = process.env.CAPITALIVE_MCP_TOKEN;
  if (!key) throw new Error('Price alert owner configuration is missing.');
  // Unpinned production messages follow the public deployment across releases.
  // Preview consumers stay pinned and sign messages under their own drawing namespace.
  const client = new QueueClient({region:'iad1', deploymentId:process.env.VERCEL_ENV === 'production' ? null : undefined});
  await client.send(alertTopic, signSlot(slot, scope(), key), {
    idempotencyKey:`${scope()}.${slot}`, retentionSeconds:jobLifetimeSeconds,
    delaySeconds: Math.max(0, Math.ceil((slot - Date.now()) / 1000)),
  });
}

export async function ensureAlertMonitor() {
  const slot = nextSlot(Date.now());
  await enqueue(slot);
  return slot;
}

export function readAlertMonitorStatus() {
  return readWorkerStatus(statusKey());
}

export async function handleAlertJob(message: unknown, topic: string) {
  if (topic !== alertTopic || !validSlot(message, scope(), process.env.CAPITALIVE_MCP_TOKEN, Date.now())) return;
  const started = Date.now();
  const result = await runAlertCycle(message.slot, scanPriceAlerts, enqueue);
  await saveWorkerStatus(statusKey(), {
    slot:message.slot, started_at:new Date(started).toISOString(), finished_at:new Date().toISOString(),
    deployment:process.env.VERCEL_GIT_COMMIT_SHA ?? null, ...result,
  });
}
