import test from 'node:test';
import assert from 'node:assert/strict';
import {withRosterCache} from '../lib/price-alerts/cache';

test('concurrent snapshots never restore an older roster over a newer mutation', async () => {
  const values = new Map<string, unknown>();
  const cache = withRosterCache({get: async k => values.get(k) ?? null, set: async (k,v) => {values.set(k,v);}});
  const empty = {devices:[],levels:[]};
  const fresh = {devices:[{id:'current', armedMs:10}],levels:[]};
  let release!: () => void;
  let entered!: () => void;
  const pending = new Promise<void>(r=>{entered=r;});
  const old = cache.refresh(async()=>{entered();await new Promise<void>(r=>{release=r;});return empty;});
  await pending;
  await cache.refresh(async()=>fresh);
  release();
  await old;
  assert.deepEqual(await cache.read(),fresh);
  values.clear();
  assert.equal(await cache.read(),null);
});
