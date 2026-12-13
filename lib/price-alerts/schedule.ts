import 'server-only';
import {QueueClient} from '@vercel/queue';
import {archiveConfigured} from '../archive';
import {drawingNamespace} from '../chart-mcp/drawings';
import {alertCache, withRosterCache} from './cache';
import {jobLifetimeSeconds, marketClosed, nextSlot, runAlertCycle, signSlot, validSlot} from './cycle';
import {loadAlertRoster, scanPriceAlerts} from './monitor';

export const alertTopic = 'capitalive-bid-alerts';

async function enqueue(slot: number, refresh = false) {
  const key = process.env.CAPITALIVE_MCP_TOKEN;
  if (!key) throw new Error('Price alert owner configuration is missing.');
  const scope = drawingNamespace();
  // Vercel routes push consumer messages in the publisher deployment's partition.
  const client = new QueueClient({region:'iad1'});
  const delaySeconds = Math.max(0, Math.ceil((slot - Date.now()) / 1000));
  await client.send(alertTopic, signSlot(slot, scope, key, refresh), {
    idempotencyKey:`${scope}.${slot}.${refresh}`, retentionSeconds:delaySeconds + jobLifetimeSeconds, delaySeconds,
  });
}

export async function ensureAlertMonitor() {
  const slot = nextSlot(Date.now());
  await enqueue(slot, true);
  return slot;
}

export async function readAlertMonitorWake() {
  return alertCache().get('last-wake');
}

export async function readAlertMonitorStatus() {
  return alertCache().get('last-run');
}

export async function handleAlertJob(message: unknown, topic: string) {
  if (topic !== alertTopic || !validSlot(message, drawingNamespace(), process.env.CAPITALIVE_MCP_TOKEN, Date.now())) return;
  const started = Date.now();
  const cache = alertCache();
  const snapshots = withRosterCache(cache);
  // Only the current release receives scheduled renewals. Old pinned chains stop after rollover.
  if (message.refresh) {
    const configured = archiveConfigured();
    await cache.set('last-wake', {slot:message.slot, received_at:new Date(started).toISOString(),
      deployment:process.env.VERCEL_DEPLOYMENT_ID, storage_configured:configured}, {ttl:10800, name:'Last queue wakeup'});
    if (!configured) return;
    await cache.set('active-until', started + 90 * 60_000, {ttl:5400, name:'Alert monitor lease'});
  } else {
    const activeUntil = await cache.get('active-until');
    if (typeof activeUntil !== 'number' || activeUntil <= started) return;
  }
  // No prices move over the weekend: end the chain without SQL or Capital.com calls.
  if (marketClosed(started)) return;
  const roster = message.refresh ? await snapshots.refresh(loadAlertRoster) : await snapshots.read();
  // A cache eviction pauses this chain until the next independent refresh, without waking SQL every minute.
  if (!roster) return;
  const recentlyArmed = roster.levels.some(l => started - l.createdMs < 120_000)
    || roster.devices.some(d => started - d.armedMs < 120_000);
  const result = await runAlertCycle(message.slot, () => scanPriceAlerts({roster, useArchivedTicks:recentlyArmed}), enqueue);
  if (result.matched > 0) await snapshots.refresh(loadAlertRoster);
  await cache.set('last-run', {
    slot:message.slot, started_at:new Date(started).toISOString(), finished_at:new Date().toISOString(),
    deployment:process.env.VERCEL_GIT_COMMIT_SHA ?? null, ...result,
  }, {ttl:3*3600, name:'Last bid alert scan'});
}
