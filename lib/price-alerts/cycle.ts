import {createHmac, timingSafeEqual} from 'node:crypto';

const minute = 60_000;
export const jobLifetimeSeconds = 10 * 60;

export function nextSlot(now: number) {
  return (Math.floor(now / minute) + 1) * minute;
}

export function signSlot(slot: number, scope: string, key: string) {
  const proof = createHmac('sha256', key).update(`capitalive-bid-alerts:v1:${scope}:${slot}`).digest('base64url');
  return {slot, proof};
}

export function validSlot(job: unknown, scope: string, key: string | undefined, now: number):
  job is ReturnType<typeof signSlot> {
  if (!key || typeof job !== 'object' || job === null || !('slot' in job) || !('proof' in job)) return false;
  const {slot, proof} = job;
  if (typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot % minute !== 0 ||
      slot > now + 5000 || now - slot > jobLifetimeSeconds * 1000 ||
      typeof proof !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(proof)) return false;
  return timingSafeEqual(Buffer.from(proof), Buffer.from(signSlot(slot, scope, key).proof));
}

export async function runAlertCycle<T extends {devices:number}>(slot: number, scan: () => Promise<T>,
  enqueue: (next: number) => Promise<void>, clock = Date.now) {
  let reschedule = true;
  try {
    const result = await scan();
    reschedule = result.devices > 0;
    return result;
  } finally {
    if (reschedule) await enqueue(nextSlot(Math.max(clock(), slot)));
  }
}
