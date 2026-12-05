import 'server-only';
import {QueueClient} from '@vercel/queue';
import {drawingNamespace} from '../chart-mcp/drawings';
import {alertCache, withRosterCache} from './cache';
import {jobLifetimeSeconds, nextSlot, runAlertCycle, signSlot, validSlot} from './cycle';
import {loadAlertRoster, scanPriceAlerts} from './monitor';

export const alertTopic = 'capitalive-bid-alerts';

async function enqueue(slot: number, refresh = false) {
  const key = process.env.CAPITALIVE_MCP_TOKEN;
  if (!key) throw new Error('Price alert owner configuration is missing.');
  const scope = drawingNamespace();
  // An unpinned production message follows the public deployment across releases.
  const client = new QueueClient({region:'iad1', deploymentId:process.env.VERCEL_ENV === 'production' ? null : undefined});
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

export async function readAlertMonitorStatus() {
  return alertCache().get('last-run');
}

export async function handleAlertJob(message: unknown, topic: string) {
  if (topic !== alertTopic || !validSlot(message, drawingNamespace(), process.env.CAPITALIVE_MCP_TOKEN, Date.now())) return;
  const started = Date.now();
  const cache = alertCache();
  const snapshots = withRosterCache(cache);
  const roster = message.refresh ? await snapshots.refresh(loadAlertRoster) : await snapshots.read();
  if (!roster) {
    // Cache eviction must not turn minute checks into a continuous SQL workload.
    const interval = 15 * 60_000;
    await enqueue((Math.floor(started / interval) + 1) * interval, true);
    return;
  }
  const recentlyArmed = roster.levels.some(l => started - l.createdMs < 120_000)
    || roster.devices.some(d => started - d.armedMs < 120_000);
  const result = await runAlertCycle(message.slot, () => scanPriceAlerts({roster, useArchivedTicks:recentlyArmed}), enqueue);
  if (result.matched > 0) await snapshots.refresh(loadAlertRoster);
  await cache.set('last-run', {
    slot:message.slot, started_at:new Date(started).toISOString(), finished_at:new Date().toISOString(),
    deployment:process.env.VERCEL_GIT_COMMIT_SHA ?? null, ...result,
  }, {ttl:3*3600, name:'Last bid alert scan'});
}
