import assert from 'node:assert/strict';
import test from 'node:test';
import { signSlot, validSlot, nextSlot, runAlertCycle } from '../lib/price-alerts/cycle';

test('a queue wakeup belongs to one scope and one specific minute', () => {
  const now = 1_800_000_025_000;
  const slot = nextSlot(now);
  assert.equal(slot, 1_800_000_060_000);
  const job = signSlot(slot, 'prod', 'owner-token');
  assert.equal(validSlot(job, 'prod', 'owner-token', slot + 2000), true);
  assert.equal(validSlot({...job, refresh: true}, 'prod', 'owner-token', slot), false);
  assert.equal(validSlot({...job, slot: slot + 60000}, 'prod', 'owner-token', slot), false);
  assert.equal(validSlot(job, 'preview', 'owner-token', slot), false);
  assert.equal(validSlot(job, 'prod', undefined, slot), false);
  assert.equal(validSlot(job, 'prod', 'owner-token', slot + 3_600_000), false);
  assert.equal(validSlot(null, 'prod', 'owner-token', slot), false);
});

test('an active device schedules exactly the following minute and idleness ends the chain', async () => {
  const next: number[] = [];
  const queue = async (slot: number) => {next.push(slot);};
  const current = 1_800_000_000_000;
  const clock = () => current + 7000;
  assert.deepEqual(await runAlertCycle(current, async () => ({devices:0}), queue, clock), {devices:0});
  await runAlertCycle(current, async () => ({devices:1,levels:0}), queue, clock);
  assert.deepEqual(next, []);
  assert.deepEqual(await runAlertCycle(current, async () => ({devices:1}), queue, clock), {devices:1});
  assert.deepEqual(next, [current + 60000]);
  await assert.rejects(runAlertCycle(current, async () => {throw Error('temporary provider failure');}, queue, clock));
  assert.deepEqual(next, [current + 60000, current + 60000]);
});
