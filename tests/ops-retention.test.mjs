import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, test } from 'node:test';
import {
  RETENTION_SLOT_MINUTE,
  isRetentionSlot,
  runScheduledRetention,
} from '../lib/ops-retention.mjs';

const docs = 'https://dipqlymqsddvswjvmypk.supabase.co';
const env = {
  DOCS_SUPABASE_URL: docs,
  DOCS_SUPABASE_SERVICE_ROLE_KEY: 'fixture-retention-role-key',
};
const day = Date.UTC(2026, 11, 8);
const at = (hours, minutes, seconds = 0) =>
  day + ((hours * 60 + minutes) * 60 + seconds) * 1000;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('exactly one five-minute cron tick per UTC day is the retention slot', () => {
  assert.equal(RETENTION_SLOT_MINUTE, 9 * 60 + 20);
  assert.equal(isRetentionSlot(at(9, 20)), true);
  assert.equal(isRetentionSlot(at(9, 24, 59)), true);
  assert.equal(isRetentionSlot(at(9, 25)), false);
  assert.equal(isRetentionSlot(at(9, 15)), false);
  assert.equal(isRetentionSlot(at(21, 20)), false);
  let ticks = 0;
  for (let minute = 0; minute < 1440; minute += 5)
    if (isRetentionSlot(day + minute * 60_000)) ticks++;
  assert.equal(ticks, 1);
  for (const bad of [0, -1, 123, NaN, 1.5, '1765185600000', undefined, null])
    assert.equal(isRetentionSlot(bad), false, String(bad));
});

test('an unconfigured Worker logs setting names only and makes no request', async () => {
  globalThis.fetch = async () => {
    throw new Error('no request expected');
  };
  for (const [partial, missing] of [
    [{}, ['DOCS_SUPABASE_URL', 'DOCS_SUPABASE_SERVICE_ROLE_KEY']],
    [{ DOCS_SUPABASE_URL: docs }, ['DOCS_SUPABASE_SERVICE_ROLE_KEY']],
    [
      { DOCS_SUPABASE_URL: 'https://jdkwdtpcodpycloktvyy.supabase.co', DOCS_SUPABASE_SERVICE_ROLE_KEY: 'k' },
      ['DOCS_SUPABASE_URL'],
    ],
  ]) {
    const lines = [];
    const entry = await runScheduledRetention(partial, {}, (e) => lines.push(e));
    assert.deepEqual(entry, { event: 'docs-retention', status: 'unconfigured', missing });
    assert.deepEqual(lines, [entry]);
  }
});

test('the sweep calls the pinned documentation project with the service key and logs counts only', async () => {
  const calls = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return Response.json({
      sessions: 1,
      vectors_checked: true,
      vectors_marked: 2,
      vectors_restored: 0,
      vectors_deleted: 3,
      notifications: 4,
      assistant_quota: 5,
      note: 'customer@example.invalid',
    });
  };
  const lines = [];
  const entry = await runScheduledRetention(env, {}, (e) => lines.push(e));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, docs + '/rest/v1/rpc/docs_retention_sweep');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer ' + env.DOCS_SUPABASE_SERVICE_ROLE_KEY);
  assert.deepEqual(entry, {
    event: 'docs-retention',
    status: 'ok',
    sessions: 1,
    vectors_marked: 2,
    vectors_restored: 0,
    vectors_deleted: 3,
    notifications: 4,
    assistant_quota: 5,
  });
  assert.deepEqual(lines, [entry]);
});

test('a failed sweep is logged without secrets and never throws', async () => {
  for (const failure of [
    async () => new Response('permission denied for key fixture-retention-role-key', { status: 401 }),
    async () => {
      throw Object.assign(new Error('fixture-retention-role-key leaked?'), { name: 'TimeoutError' });
    },
  ]) {
    globalThis.fetch = failure;
    const lines = [];
    const entry = await runScheduledRetention(env, {}, (e) => lines.push(e));
    assert.equal(entry.status, 'error');
    assert.deepEqual(lines, [entry]);
    assert.equal(JSON.stringify(lines).includes(env.DOCS_SUPABASE_SERVICE_ROLE_KEY), false);
  }
  globalThis.fetch = async () => new Response('', { status: 503 });
  assert.deepEqual(await runScheduledRetention(env, {}, () => {}), {
    event: 'docs-retention',
    status: 'error',
    httpStatus: 503,
    errorName: 'Error',
  });
});

test('worker.mjs scheduled() adds the retention sweep only on the daily slot', async () => {
  const manifest = { hash: 'a'.repeat(64), format: 'docs-input-v2', chunks: [] };
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === './.open-next/worker.js')
        return {
          url: 'data:text/javascript,export default { fetch: async () => new Response("ok") }',
          shortCircuit: true,
        };
      if (specifier === './.open-next/docs-index-meta.json')
        return {
          url:
            'data:text/javascript;base64,' +
            Buffer.from('export default ' + JSON.stringify(manifest)).toString('base64'),
          shortCircuit: true,
        };
      return next(specifier, context);
    },
  });
  const requests = [];
  globalThis.fetch = async (input) => {
    requests.push(String(input));
    return Response.json({ sessions: 0 });
  };
  const lines = [];
  const originalLog = console.log;
  console.log = (...args) => lines.push(JSON.parse(args.join(' ')));
  try {
    const { default: worker } = await import('../worker.mjs?ops-retention');
    for (const [time, expected] of [
      [at(9, 15), 1],
      [at(9, 20), 2],
    ]) {
      const pending = [];
      lines.length = 0;
      requests.length = 0;
      // Index settings are missing, so only the retention call may reach the network.
      await worker.scheduled({ scheduledTime: time }, env, {
        waitUntil: (promise) => pending.push(promise),
      });
      await Promise.all(pending);
      assert.equal(pending.length, expected);
      assert.deepEqual(
        lines.map((l) => l.event).sort(),
        expected === 2 ? ['docs-index', 'docs-retention'] : ['docs-index'],
      );
      assert.deepEqual(
        requests,
        expected === 2 ? [docs + '/rest/v1/rpc/docs_retention_sweep'] : [],
      );
    }
  } finally {
    console.log = originalLog;
    hooks.deregister();
  }
});
