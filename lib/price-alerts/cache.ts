import 'server-only';
import {randomUUID} from 'node:crypto';
import {getCache} from '@vercel/functions';
import {drawingNamespace} from '../chart-mcp/drawings';
import type {AlertRoster} from './monitor';

type Cache = Pick<ReturnType<typeof getCache>, 'get' | 'set'>;
const ttl = 2 * 3600;

export const alertCache = () => getCache({namespace:`capitalive-alerts-v1-${drawingNamespace()}-${process.env.VERCEL_DEPLOYMENT_ID ?? 'local'}`});

export function withRosterCache(cache: Cache) {
  return {
    async read(): Promise<AlertRoster | null> {
      const revision = await cache.get('revision');
      if (typeof revision !== 'string') return null;
      return await cache.get(revision) as AlertRoster | null;
    },
    async refresh(load: () => Promise<AlertRoster>) {
      const revision = randomUUID();
      // Publish a revision before reading SQL. A slower refresh can only write to its own revision.
      await cache.set('revision', revision, {ttl, name:'Bid alert roster revision'});
      const current = await load();
      await cache.set(revision, current, {ttl, name:'Armed bid levels'});
      return current;
    },
  };
}
