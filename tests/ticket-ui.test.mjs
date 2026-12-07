import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  registerTicketHooks,
  TEST_DOCS_SUPABASE_URL,
  withTestEnv,
} from './fixtures/ticket-hooks.mjs';

// Ticket UI server components are built for real (.tsx compiled by esbuild, as
// in auth-login.test.mjs) against mocked support storage, so these tests check
// what the pages actually hand to the browser.
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { renderToStaticMarkup } = require('react-dom/server');
const { createElement } = require('react');

const root = new URL('../', import.meta.url);
const stubs = new URL('./fixtures/next-ui-stubs.mjs', import.meta.url).href;
const reexport = (names) =>
  'data:text/javascript,' +
  encodeURIComponent(`export { ${names} } from ${JSON.stringify(stubs)};`);

const staffA = {
  userId: '44444444-4444-4444-8444-444444444444',
  email: 'agent-a@support.example.invalid',
  staffOnly: true,
};
const staffB = {
  userId: '55555555-5555-4555-8555-555555555555',
  email: 'agent-b@support.example.invalid',
  staffOnly: true,
};
const customer = {
  userId: '11111111-1111-4111-8111-111111111111',
  tenantId: 'biz_alpha',
  email: 'customer@alpha.example.invalid',
};
const ticketId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const ticket = {
  id: ticketId,
  ticket_number: 101,
  subject: 'Invoice PDF is blank',
  status: 'open',
  priority: 'normal',
  tenant_id: customer.tenantId,
  user_id: customer.userId,
  customer_email: customer.email,
  assigned_to: null,
  docs_flagged: false,
  closed_by: null,
  resolved_at: null,
  created_at: '2026-01-03T00:00:00.000Z',
  updated_at: '2026-01-03T00:00:00.000Z',
  transcript: [
    { role: 'user', content: 'Synthetic question about invoices' },
    { role: 'assistant', content: 'Synthetic answer' },
  ],
  search_history: [],
};

let ticketHooks;
let uiHooks;
let restoreEnv;
let priorFetch;
let DraftField;
let Workspace;
let StaffWorkspace;
let SignOut;
let Verification;

before(async () => {
  ticketHooks = registerTicketHooks();
  uiHooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier.endsWith('.css'))
        return { url: 'data:text/javascript,export default {}', shortCircuit: true };
      if (specifier === 'next/link')
        return { url: reexport('Link as default'), shortCircuit: true };
      if (specifier === 'next/script')
        return { url: reexport('Script as default'), shortCircuit: true };
      if (specifier === 'next/navigation')
        return { url: reexport('notFound, redirect'), shortCircuit: true };
      if (specifier.startsWith('@/components/'))
        return {
          url: new URL('components/' + specifier.slice(13) + '.tsx', root).href,
          shortCircuit: true,
        };
      if (
        specifier.startsWith('.') &&
        !/\.[cm]?[jt]sx?$/.test(specifier) &&
        context.parentURL?.endsWith('.tsx')
      ) {
        for (const ext of ['.tsx', '.ts']) {
          const candidate = new URL(specifier + ext, context.parentURL);
          if (existsSync(fileURLToPath(candidate)))
            return { url: candidate.href, shortCircuit: true };
        }
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (!url.endsWith('.tsx')) return next(url, context);
      const { code } = esbuild.transformSync(
        readFileSync(fileURLToPath(url), 'utf8'),
        { loader: 'tsx', jsx: 'automatic', format: 'esm', sourcefile: url },
      );
      return { format: 'module', source: code, shortCircuit: true };
    },
  });
  ({ DraftField } = await import('../components/draft-field.tsx'));
  ({ SignOut } = await import('../components/sign-out.tsx'));
  ({ Workspace } = await import('../app/support/workspace.tsx'));
  ({ StaffWorkspace } = await import('../app/admin/staff-workspace.tsx'));
  ({ Verification } = await import('../app/support/verification.tsx'));
});

after(() => {
  uiHooks?.deregister();
  ticketHooks?.deregister();
});

beforeEach(() => {
  priorFetch = globalThis.fetch;
  restoreEnv = withTestEnv();
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    const table = url.pathname.replace('/rest/v1/', '');
    if (table === 'support_staff')
      return Response.json(
        [staffA, staffB].map((s) => ({ user_id: s.userId, email: s.email, role: 'agent' })),
      );
    if (table === 'support_tickets') {
      const owner = url.searchParams.get('user_id');
      if (owner && owner !== 'eq.' + ticket.user_id) return Response.json([]);
      return Response.json([ticket]);
    }
    if (table === 'support_replies') return Response.json([]);
    throw new Error('unexpected storage request ' + url.pathname);
  };
});

afterEach(() => {
  globalThis.fetch = priorFetch;
  restoreEnv?.();
});

function draftKeys(node, found = []) {
  if (Array.isArray(node)) {
    for (const child of node) draftKeys(child, found);
  } else if (node && typeof node === 'object' && node.props) {
    if (node.type === DraftField) found.push(node.props.storageKey);
    draftKeys(node.props.children, found);
  }
  return found;
}

async function staffTicketPage(user) {
  return StaffWorkspace({
    user,
    member: { user_id: user.userId, email: user.email, role: 'agent', receive_ticket_emails: true },
    query: { ticket: ticketId },
  });
}

test('staff ticket drafts are scoped to the signed-in staff user, so a colleague on the same tab never inherits them', async () => {
  const keysA = draftKeys(await staffTicketPage(staffA));
  const keysB = draftKeys(await staffTicketPage(staffB));
  assert.deepEqual(keysA, [
    `cq-draft:staff:${staffA.userId}:ticket:${ticketId}:resolution`,
    `cq-draft:staff:${staffA.userId}:ticket:${ticketId}:reply`,
  ]);
  assert.equal(keysB.length, 2);
  for (const key of keysB) {
    assert.ok(key.startsWith('cq-draft:'), key);
    assert.ok(key.includes(staffB.userId) && key.includes(ticketId), key);
    assert.ok(!keysA.includes(key), 'staff draft key shared across users: ' + key);
  }
});

test('customer ticket drafts stay keyed to a ticket only its owner can open', async () => {
  const keys = draftKeys(await Workspace({ user: customer, query: { ticket: ticketId } }));
  assert.deepEqual(keys, [`cq-draft:customer:ticket:${ticketId}:reply`]);
});

test('ticket pages label the assistant transcript for people, not with raw roles', async () => {
  const strongs = (html) =>
    [...html.matchAll(/<strong>([^<]*)<\/strong>/g)].map((m) => m[1]);
  const customerHtml = renderToStaticMarkup(
    await Workspace({ user: customer, query: { ticket: ticketId } }),
  );
  assert.ok(strongs(customerHtml).includes('You'));
  assert.ok(strongs(customerHtml).includes('Documentation assistant'));
  const staffHtml = renderToStaticMarkup(await staffTicketPage(staffA));
  assert.ok(strongs(staffHtml).includes('Customer'));
  assert.ok(strongs(staffHtml).includes('Documentation assistant'));
  for (const html of [customerHtml, staffHtml]) {
    assert.ok(!strongs(html).includes('user'), 'raw "user" role label rendered');
    assert.ok(!strongs(html).includes('assistant'), 'raw "assistant" role label rendered');
  }
});

test('signing out clears every unsent ticket draft from the tab, and never blocks sign-out when storage fails', () => {
  const form = SignOut();
  assert.equal(form.type, 'form');
  assert.equal(form.props.action, '/auth/logout');
  assert.equal(form.props.method, 'post');
  assert.equal(typeof form.props.onSubmit, 'function');

  const data = new Map([
    [`cq-draft:customer:ticket:${ticketId}:reply`, 'unsent customer text'],
    [`cq-draft:staff:${staffA.userId}:ticket:${ticketId}:reply`, 'unsent staff text'],
    ['unrelated', 'kept'],
  ]);
  const storage = {
    get length() {
      return data.size;
    },
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => data.delete(k),
  };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  try {
    Object.defineProperty(globalThis, 'sessionStorage', { value: storage, configurable: true });
    form.props.onSubmit({});
    assert.deepEqual([...data.keys()], ['unrelated']);

    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError');
      },
    });
    form.props.onSubmit({});
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'sessionStorage', descriptor);
    else delete globalThis.sessionStorage;
  }
});

test('Turnstile: a script that fails to load reports the problem instead of leaving a silently disabled button', () => {
  globalThis.__ticketUiScripts = [];
  const html = renderToStaticMarkup(createElement(Verification, { siteKey: 'fixture-site-key' }));
  assert.match(html, /<button type="submit" disabled="">Submit ticket<\/button>/);
  const [script] = globalThis.__ticketUiScripts;
  assert.match(script.src, /^https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/);
  assert.equal(typeof script.onReady, 'function');
  assert.equal(typeof script.onError, 'function', 'next/script onError is not handled');
  const source = readFileSync(new URL('app/support/verification.tsx', root), 'utf8');
  assert.match(source, /onError=\{\(\) => setWidgetError\(true\)\}/);
  assert.match(source, /'unsupported-callback': \(\) => \{\s*setVerified\(false\);\s*setWidgetError\(true\);/);
  assert.match(source, /'expired-callback': \(\) => \{\s*setVerified\(false\);/);
  delete globalThis.__ticketUiScripts;
});
