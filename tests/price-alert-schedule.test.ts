import assert from 'node:assert/strict';
import test from 'node:test';
import { signSlot, validSlot, nextSlot, runAlertCycle, marketClosed } from '../lib/price-alerts/cycle';

test('a queue wakeup belongs to one scope and one specific two-minute slot', () => {
  const now = 1_800_000_025_000;
  const slot = nextSlot(now);
  assert.equal(slot, 1_800_000_120_000);
  const job = signSlot(slot, 'prod', 'owner-token');
  assert.equal(validSlot(job, 'prod', 'owner-token', slot + 2000), true);
  assert.equal(validSlot({...job, refresh: true}, 'prod', 'owner-token', slot), false);
  assert.equal(validSlot({...job, slot: slot + 60000}, 'prod', 'owner-token', slot), false);
  assert.equal(validSlot(job, 'preview', 'owner-token', slot), false);
  assert.equal(validSlot(job, 'prod', undefined, slot), false);
  assert.equal(validSlot(job, 'prod', 'owner-token', slot + 3_600_000), false);
  assert.equal(validSlot(null, 'prod', 'owner-token', slot), false);
});

test('an active device schedules exactly the following two-minute slot and idleness ends the chain', async () => {
  const next: number[] = [];
  const queue = async (slot: number) => {next.push(slot);};
  const current = 1_800_000_000_000;
  const clock = () => current + 7000;
  assert.deepEqual(await runAlertCycle(current, async () => ({devices:0}), queue, clock), {devices:0});
  await runAlertCycle(current, async () => ({devices:1,levels:0}), queue, clock);
  assert.deepEqual(next, []);
  assert.deepEqual(await runAlertCycle(current, async () => ({devices:1}), queue, clock), {devices:1});
  assert.deepEqual(next, [current + 120000]);
  await assert.rejects(runAlertCycle(current, async () => {throw Error('temporary provider failure');}, queue, clock));
  assert.deepEqual(next, [current + 120000, current + 120000]);
});

test('the monitor rests from Friday 17:00 to Sunday 17:00 New York time, in winter and in summer', () => {
  const at = (iso: string) => marketClosed(Date.parse(iso));
  assert.equal(at('2026-12-11T21:59:00Z'), false); // Fri 16:59 EST
  assert.equal(at('2026-12-11T22:00:00Z'), true);  // Fri 17:00 EST
  assert.equal(at('2026-12-12T12:00:00Z'), true);  // Saturday
  assert.equal(at('2026-12-13T21:59:00Z'), true);  // Sun 16:59 EST
  assert.equal(at('2026-12-13T22:00:00Z'), false); // Sun 17:00 EST open
  assert.equal(at('2026-12-14T08:00:00Z'), false); // Monday
  assert.equal(at('2026-07-12T20:59:00Z'), true);  // Sun 16:59 EDT
  assert.equal(at('2026-07-12T21:00:00Z'), false); // Sun 17:00 EDT open
  assert.equal(at('2026-07-10T21:00:00Z'), true);  // Fri 17:00 EDT
});
