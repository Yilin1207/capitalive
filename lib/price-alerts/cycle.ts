import {createHmac, timingSafeEqual} from 'node:crypto';
import {nyOffset} from '../ny-grid';

const minute = 60_000;
const hour = 60 * minute;
/** One scan every two minutes. The monitor's 5-minute retry window still covers every closed minute. */
export const cycleMs = 2 * minute;
export const jobLifetimeSeconds = 10 * 60;

export function nextSlot(now: number) {
  return (Math.floor(now / cycleMs) + 1) * cycleMs;
}

/** All monitored CFDs (EURUSD and the indices) are shut from Friday 17:00 to Sunday 17:00 America/New_York.
 * The chain stops in that window; the hourly watchdog restarts it at the Sunday open. */
export function marketClosed(ms: number) {
  const local = new Date(ms + nyOffset(ms));
  const day = local.getUTCDay();
  const clock = local.getUTCHours() * hour + local.getUTCMinutes() * minute;
  return day === 6 || (day === 5 && clock >= 17 * hour) || (day === 0 && clock < 17 * hour);
}

export function signSlot(slot: number, scope: string, key: string, refresh = false) {
  const proof = createHmac('sha256', key).update(`capitalive-bid-alerts:v1:${scope}:${slot}:${refresh}`).digest('base64url');
  return {slot, proof, refresh};
}

export function validSlot(job: unknown, scope: string, key: string | undefined, now: number):
  job is ReturnType<typeof signSlot> {
  if (!key || typeof job !== 'object' || job === null || !('slot' in job) || !('refresh' in job) || typeof job.refresh !== 'boolean' || !('proof' in job)) return false;
  const {slot, proof} = job;
  if (typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot % minute !== 0 ||
      slot > now + 5000 || now - slot > jobLifetimeSeconds * 1000 ||
      typeof proof !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(proof)) return false;
  return timingSafeEqual(Buffer.from(proof), Buffer.from(signSlot(slot, scope, key, job.refresh).proof));
}

export async function runAlertCycle<T extends {devices:number; levels?:number}>(slot: number, scan: () => Promise<T>,
  enqueue: (next: number) => Promise<void>, clock = Date.now) {
  let reschedule = true;
  try {
    const result = await scan();
    reschedule = result.devices > 0 && result.levels !== 0;
    return result;
  } finally {
    if (reschedule) await enqueue(nextSlot(Math.max(clock(), slot)));
  }
}
