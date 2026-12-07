import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { renderToStaticMarkup } = require('react-dom/server');
const lib = new URL('../lib/', import.meta.url);
const reactUrl = pathToFileURL(require.resolve('react')).href;

// The registerHooks pattern of tests/auth-session.test.mjs: next/headers reads
// a test cookie jar and header map, notFound throws, .tsx goes through esbuild,
// and every database call is answered by the mocked fetch below.
const jar = new Map();
globalThis.__opsTest = { jar, headers: new Headers(), cloudflare: {} };
const stub = (source) => 'data:text/javascript,' + encodeURIComponent(source);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'server-only')
      return { url: stub('export default {}'), shortCircuit: true };
    if (specifier === 'next/headers')
      return {
        url: stub(
          'export async function cookies(){const jar=globalThis.__opsTest.jar;' +
            'return {get:(name)=>jar.has(name)?{name,value:jar.get(name)}:undefined};}' +
            'export async function headers(){return globalThis.__opsTest.headers;}',
        ),
        shortCircuit: true,
      };
    if (specifier === 'next/navigation')
      return {
        url: stub(
          'export function notFound(){throw Object.assign(new Error("NEXT_NOT_FOUND"),{notFound:true})}',
        ),
        shortCircuit: true,
      };
    if (specifier === 'next/link')
      return {
        url: stub(
          `import { createElement } from '${reactUrl}';` +
            'export default function Link({href,children,...rest}){return createElement("a",{href,...rest},children)}',
        ),
        shortCircuit: true,
      };
    if (specifier === '@opennextjs/cloudflare')
      return {
        url: stub(
          'export function getCloudflareContext(){const c=globalThis.__opsTest.cloudflare;' +
            'if(!c)throw new Error("no context");return c;}',
        ),
        shortCircuit: true,
      };
    if (specifier.startsWith('@/lib/'))
      return { url: new URL(specifier.slice(6) + '.ts', lib).href, shortCircuit: true };
    if (/^\.\/[\w-]+$/.test(specifier) && context.parentURL?.startsWith(lib.href))
      return { url: new URL(specifier + '.ts', lib).href, shortCircuit: true };
    if (specifier === './status-view' && context.parentURL?.endsWith('/page.tsx'))
      return { url: new URL('status-view.tsx', context.parentURL).href, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.endsWith('.tsx')) return next(url, context);
    const { code } = esbuild.transformSync(readFileSync(fileURLToPath(url), 'utf8'), {
      loader: 'tsx',
      jsx: 'automatic',
      format: 'esm',
      sourcefile: url,
    });
    return { format: 'module', source: code, shortCircuit: true };
  },
});
after(() => hooks.deregister());

// Every setting holds a sentinel that must never be rendered.
const docs = 'https://dipqlymqsddvswjvmypk.supabase.co';
const env = {
  DOCS_ORIGIN: 'https://docs.example',
  DOCS_SUPABASE_URL: docs,
  PORTAL_LIVE: 'false',
  GEMINI_EMBEDDING_MODEL: 'sentinel-embedding-model',
  GEMINI_CHAT_MODEL: 'sentinel-chat-model',
  SUPPORT_FROM_EMAIL: 'sentinel-from@example.invalid',
  SUPPORT_REPLY_TO_EMAIL: 'sentinel-reply@example.invalid',
  DOCS_SUPABASE_SERVICE_ROLE_KEY: 'sentinel-service-role-key',
  CLEANQUOTE_PUBLISHABLE_KEY: 'sentinel-publishable-key',
  GEMINI_API_KEY: 'sentinel-gemini-key',
  TURNSTILE_SITE_KEY: 'sentinel-turnstile-site',
  TURNSTILE_SECRET_KEY: 'sentinel-turnstile-secret',
  SENDGRID_API_KEY: 'sentinel-sendgrid-key',
  CRON_SECRET: 'sentinel-cron-secret',
  DOCS_PREVIEW_SECRET: 'sentinel-preview-secret-0123456789',
  DOCS_GAP_AGENT_TOKEN: 'sentinel-gap-agent-token-0123456789',
};
Object.assign(process.env, env);
for (const name of ['CLEANQUOTE_EMAIL_OTP_ENABLED', 'DOCS_SSO_ENABLED', 'DOCS_SSO_PUBLIC_JWK'])
  delete process.env[name];

const { statusModel, SETTINGS } = await import('../lib/ops-status.ts');
const { default: Page } = await import('../app/admin/status/page.tsx');

const deployed = 'a'.repeat(64);
const commit = 'c'.repeat(40);
const versionId = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';
const revision = '11111111-2222-4333-8444-555555555555';
const now = Date.parse('2026-12-08T12:00:00Z');
function snapshot(overrides = {}) {
  return {
    generated_at: '2026-12-08T12:00:00Z',
    index: {
      job: {
        last_tick: now - 3 * 60_000,
        manifest_hash: deployed,
        model: 'gemini-embedding-2',
        input_format: 'docs-input-v2',
        published_revision: revision,
        lease_active: false,
        target_chunks: 23,
        cached_chunks: 23,
        ...overrides.job,
      },
      state: {
        revision,
        model: 'gemini-embedding-2',
        manifest_hash: deployed,
        input_format: 'docs-input-v2',
        searchable_chunks: 23,
        ...overrides.state,
      },
      vector_cache_rows: 30,
      vector_cache_unused: 7,
      ...overrides.index,
    },
    outbox: {
      by_state: { unknown: 1, accepted: 4, pending: 3, failed: 2 },
      pending_due: 2,
      oldest_due_pending_at: '2026-12-08T11:15:00Z',
      next_retry_at: '2026-12-08T12:30:00Z',
      ...overrides.outbox,
    },
    gaps: {
      by_status: { published: 1, open: 5, claimed: 2 },
      approved_unclaimed: 3,
      awaiting_review: 2,
      ...overrides.gaps,
    },
    retention:
      overrides.retention === undefined
        ? { ran_at: '2026-12-08T09:20:01Z', result: { sessions: 2, vectors_checked: true, vectors_deleted: 5, sneaky: 'customer@example.invalid' } }
        : overrides.retention,
  };
}
const stamped = { manifest: deployed, build: commit, version: versionId };
const bindings = {
  CF_VERSION_METADATA: { id: versionId },
  SEMANTIC_RATE_LIMITER: { limit: async () => ({ success: true }) },
  PREVIEW_RATE_LIMITER: undefined,
};
const model = (snap, extra = {}) =>
  statusModel({
    result: snap ? { snapshot: snap, error: null } : { snapshot: null, error: 'not-applied' },
    env,
    bindings,
    stamped,
    now,
    ...extra,
  });

test('status model: published for the deployed manifest is current', () => {
  const m = model(snapshot());
  assert.equal(m.deployment.mode, 'staged');
  assert.equal(m.deployment.version, versionId);
  assert.equal(m.deployment.commit, commit);
  assert.equal(m.deployment.manifest, deployed);
  assert.equal(m.index.phase, 'current');
  assert.equal(m.index.targetMatchesDeployment, true);
  assert.equal(m.index.revisionMatches, true);
  assert.equal(m.index.configuredModelMatches, false, 'sentinel model differs from the index model');
  assert.equal(m.index.lastTick, '2026-12-08T11:57:00.000Z');
  assert.equal(m.index.lastTickMinutes, 3);
  assert.equal(m.index.cronStale, false);
  assert.deepEqual(
    [m.index.targetChunks, m.index.cachedChunks, m.index.searchableChunks],
    [23, 23, 23],
  );
  assert.deepEqual([m.index.vectorRows, m.index.vectorUnused], [30, 7]);
  assert.equal(m.index.servingNote, null);
  assert.equal(
    model(snapshot(), { env: { ...env, GEMINI_EMBEDDING_MODEL: 'gemini-embedding-2' } }).index
      .configuredModelMatches,
    true,
  );
});

test('status model: index phases follow the docs-index log vocabulary', () => {
  const other = 'b'.repeat(64);
  const awaiting = model(snapshot({ job: { manifest_hash: other, published_revision: null } }));
  assert.equal(awaiting.index.phase, 'awaiting-tick');
  assert.equal(awaiting.index.targetMatchesDeployment, false);
  assert.match(awaiting.index.servingNote, /previously published revision/);

  const pending = model(
    snapshot({ job: { published_revision: null, cached_chunks: 11 }, state: { manifest_hash: other } }),
  );
  assert.equal(pending.index.phase, 'pending');
  assert.match(pending.index.meaning, /"pending"/);
  assert.equal(pending.index.cachedChunks, 11);
  assert.match(pending.index.servingNote, /previously published revision/);

  const busy = model(snapshot({ job: { published_revision: null, lease_active: true } }));
  assert.equal(busy.index.phase, 'busy');

  const newModel = model(
    snapshot({ job: { published_revision: null, model: 'next-model' } }),
  );
  assert.match(newModel.index.servingNote, /unavailable until this publishes/);

  const mismatch = model(snapshot({ state: { searchable_chunks: 20 } }));
  assert.equal(mismatch.index.phase, 'inconsistent');

  const never = model(snapshot({ index: { job: null, state: null } }));
  assert.equal(never.index.phase, 'never-ran');
  assert.match(never.index.meaning, /"unconfigured"/);
  assert.equal(never.index.targetChunks, null);

  const direct = model(snapshot(), { stamped: { manifest: null, build: null, version: null } });
  assert.equal(direct.index.phase, 'unknown-deployment');
  assert.deepEqual(direct.deployment, { mode: 'staged', version: null, commit: null, manifest: null });

  const stale = model(snapshot({ job: { last_tick: now - 20 * 60_000 } }));
  assert.equal(stale.index.cronStale, true);

  const missing = model(null);
  assert.equal(missing.index.phase, 'unavailable');
  assert.match(missing.index.meaning, /20261208070000_ops\.sql/);
  assert.equal(missing.outbox, null);
  assert.equal(missing.gaps, null);
  assert.equal(missing.snapshotError, 'not-applied');
});

test('status model: outbox, gaps and retention are counts in a stable order', () => {
  const m = model(snapshot());
  assert.deepEqual(m.outbox.byState, [
    ['pending', 3],
    ['accepted', 4],
    ['failed', 2],
    ['unknown', 1],
  ]);
  assert.equal(m.outbox.pendingDue, 2);
  assert.equal(m.outbox.oldestDueMinutes, 45);
  assert.equal(m.outbox.nextRetryAt, '2026-12-08T12:30:00.000Z');
  assert.equal(m.outbox.needsReview, 3);
  assert.match(m.outbox.note, /first live tick/);
  assert.match(model(snapshot(), { env: { ...env, PORTAL_LIVE: 'true' } }).outbox.note, /drains/);
  assert.deepEqual(m.gaps.byStatus, [
    ['open', 5],
    ['claimed', 2],
    ['published', 1],
  ]);
  assert.equal(m.gaps.approvedUnclaimed, 3);
  assert.equal(m.gaps.awaitingReview, 2);
  assert.deepEqual(m.retention, {
    ranAt: '2026-12-08T09:20:01.000Z',
    result: [
      ['sessions', '2'],
      ['vectors_checked', 'true'],
      ['vectors_deleted', '5'],
    ],
  });
});

test('status model: settings are names with present/missing flags only', () => {
  const m = model(snapshot());
  assert.equal(m.settings.length, SETTINGS.length);
  for (const s of m.settings) {
    assert.deepEqual(Object.keys(s).sort(), ['kind', 'name', 'need', 'present']);
    assert.equal(typeof s.present, 'boolean');
  }
  const flag = (name) => m.settings.find((s) => s.name === name).present;
  assert.equal(flag('GEMINI_API_KEY'), true);
  assert.equal(flag('DOCS_SSO_ENABLED'), false);
  assert.equal(flag('CF_VERSION_METADATA'), true);
  assert.equal(flag('PREVIEW_RATE_LIMITER'), false);
  assert.deepEqual(m.missingRequired, ['PREVIEW_RATE_LIMITER']);
  const live = model(snapshot(), {
    env: { ...env, PORTAL_LIVE: 'true', DOCS_PREVIEW_SECRET: undefined, CRON_SECRET: '' },
  });
  assert.deepEqual(live.missingRequired, ['CRON_SECRET', 'PREVIEW_RATE_LIMITER']);
  const serialized = JSON.stringify(m);
  for (const [name, value] of Object.entries(env))
    if (name !== 'PORTAL_LIVE')
      assert.equal(serialized.includes(value), false, name + ' value leaked into the model');
});

test('status model: malformed database values are dropped', () => {
  const m = model(
    snapshot({
      job: { manifest_hash: 'not-a-hash', model: '<script>', target_chunks: -1, cached_chunks: 1.5, last_tick: 'soon' },
      outbox: { by_state: { pending: 'many', 'bad key': 3 }, oldest_due_pending_at: 'never', pending_due: null },
      gaps: { by_status: { open: 2, ['<b>']: 1 } },
      retention: { ran_at: 'yesterday', result: {} },
    }),
  );
  assert.equal(m.index.targetManifest, null);
  assert.equal(m.index.model, null);
  assert.equal(m.index.targetChunks, 0);
  assert.equal(m.index.cachedChunks, 0);
  assert.equal(m.index.lastTick, null);
  assert.deepEqual(m.outbox.byState, [['pending', 0]]);
  assert.equal(m.outbox.oldestDueMinutes, null);
  assert.equal(m.outbox.pendingDue, 0);
  assert.deepEqual(m.gaps.byStatus, [['open', 2]]);
  assert.equal(m.retention, null);
});

// ---- The page, end to end against a mocked documentation database --------

const owner = { id: crypto.randomUUID(), email: 'owner@example.invalid' };
const agent = { id: crypto.randomUUID(), email: 'agent@example.invalid' };
let world, calls;
beforeEach(() => {
  jar.clear();
  calls = [];
  globalThis.__opsTest.headers = new Headers({
    'x-docs-manifest': deployed,
    'x-docs-build': commit,
    'x-docs-version': versionId,
  });
  globalThis.__opsTest.cloudflare = { env: bindings };
  world = {
    session: null,
    staff: [],
    binding: [{ user_id: owner.id }],
    bindingStatus: 200,
    status: () => Response.json(snapshot()),
  };
});
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(input);
  assert.equal(u.origin, docs, 'unexpected request to ' + u.origin);
  assert.equal(init.redirect, 'error');
  calls.push(u.pathname);
  switch (u.pathname) {
    case '/rest/v1/rpc/portal_session_resume':
      return Response.json(
        world.session
          ? [{ user_id: world.session.id, tenant_id: null, email: world.session.email }]
          : [],
      );
    case '/rest/v1/support_staff':
      return Response.json(
        world.staff.filter((s) => 'eq.' + s.user_id === u.searchParams.get('user_id')),
      );
    case '/rest/v1/support_owner_binding':
      return world.bindingStatus === 200
        ? Response.json(world.binding)
        : new Response('{}', { status: world.bindingStatus });
    case '/rest/v1/rpc/docs_ops_status':
      return world.status();
    default:
      throw new Error('unexpected documentation request ' + u.pathname);
  }
};
const signIn = (who) => {
  world.session = who;
  jar.set('__Host-cq-support', Buffer.alloc(32, 7).toString('base64url'));
};
const staffRow = (who, role) => ({
  user_id: who.id,
  email: who.email,
  role,
  receive_ticket_emails: true,
});
async function render() {
  try {
    return { html: renderToStaticMarkup(await Page()) };
  } catch (error) {
    if (error.notFound) return { notFound: true };
    throw error;
  }
}

test('everyone but the bound owner gets 404, before any status read', async () => {
  // Signed out: no session lookup is even possible without a cookie.
  assert.deepEqual(await render(), { notFound: true });
  assert.deepEqual(calls, []);

  for (const [who, staff, binding] of [
    [agent, [staffRow(agent, 'agent')], [{ user_id: owner.id }]],
    // A customer or platform account outside the staff directory.
    [agent, [], [{ user_id: agent.id }]],
    // Owner role in the directory, but someone else holds the owner binding.
    [agent, [staffRow(agent, 'owner')], [{ user_id: owner.id }]],
    // No owner has bound yet.
    [owner, [staffRow(owner, 'owner')], []],
    // The directory email no longer matches the session.
    [owner, [{ ...staffRow(owner, 'owner'), email: 'changed@example.invalid' }], [{ user_id: owner.id }]],
  ]) {
    calls = [];
    signIn(who);
    world.staff = staff;
    world.binding = binding;
    assert.deepEqual(await render(), { notFound: true }, JSON.stringify({ who: who.email, staff, binding }));
    assert.equal(calls.includes('/rest/v1/rpc/docs_ops_status'), false);
  }

  calls = [];
  signIn(owner);
  world.staff = [staffRow(owner, 'owner')];
  world.bindingStatus = 500;
  assert.deepEqual(await render(), { notFound: true }, 'a failed binding read fails closed');
  assert.equal(calls.includes('/rest/v1/rpc/docs_ops_status'), false);
});

test('the bound owner sees release health and never a setting value', async () => {
  signIn(owner);
  world.staff = [staffRow(owner, 'owner')];
  // The page reads the real clock.
  const real = Date.now();
  world.status = () =>
    Response.json(
      snapshot({
        job: { last_tick: real - 3 * 60_000 },
        outbox: { oldest_due_pending_at: new Date(real - 45 * 60_000).toISOString() },
      }),
    );
  const { html } = await render();
  assert.deepEqual(calls, [
    '/rest/v1/rpc/portal_session_resume',
    '/rest/v1/support_staff',
    '/rest/v1/support_owner_binding',
    '/rest/v1/rpc/docs_ops_status',
  ]);
  for (const text of [
    'Release status',
    'Staged (launch gate closed)',
    versionId,
    commit,
    deployed.slice(0, 12),
    '<strong>current</strong>',
    'gemini-embedding-2',
    '<td>23 / 23 / 23</td>',
    'Missing required settings: PREVIEW_RATE_LIMITER',
    'Every pending notification is sent on the first live tick',
    '<td>45 min</td>',
    'Approved, waiting for the agent',
    'sessions 2, vectors_checked true, vectors_deleted 5',
    '<code>GEMINI_API_KEY</code>',
  ])
    assert.ok(html.includes(text), 'missing ' + text);
  for (const [name, value] of Object.entries(env))
    if (name !== 'PORTAL_LIVE')
      assert.equal(html.includes(value), false, name + ' value rendered');
  assert.equal(html.includes('customer@example.invalid'), false);
  assert.equal(html.includes('@example.invalid'), false);
});

test('the page still renders, without values, when the ops migration is not applied', async () => {
  signIn(owner);
  world.staff = [staffRow(owner, 'owner')];
  world.status = () => Response.json({ code: 'PGRST202' }, { status: 404 });
  globalThis.__opsTest.cloudflare = null;
  globalThis.__opsTest.headers = new Headers({ 'x-docs-manifest': 'spoofed<b>' });
  const { html } = await render();
  assert.match(html, /20261208070000_ops\.sql/);
  assert.match(html, /Worker version<\/th><td>unknown/);
  assert.equal(html.includes('spoofed'), false);
  assert.match(html, /Missing required settings: CF_VERSION_METADATA, SEMANTIC_RATE_LIMITER, PREVIEW_RATE_LIMITER/);
  for (const [name, value] of Object.entries(env))
    if (name !== 'PORTAL_LIVE') assert.equal(html.includes(value), false, name);
});
