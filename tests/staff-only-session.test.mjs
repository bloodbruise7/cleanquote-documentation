import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, beforeEach, test } from 'node:test';
const lib = new URL('../lib/', import.meta.url);

// A staff-only session belongs to a CleanQuote platform account with no
// business. Customer surfaces must treat it as signed out; staff surfaces
// accept it only while the support directory lists it.
const jar = new Map();
globalThis.__docsTestCookies = jar;
const headersStub =
  'data:text/javascript,' +
  encodeURIComponent(
    'export async function cookies(){const jar=globalThis.__docsTestCookies;' +
      'return {get:(name)=>jar.has(name)?{name,value:jar.get(name)}:undefined};}' +
      'export async function headers(){return new Headers();}',
  );
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'server-only')
      return {
        url: 'data:text/javascript,export default {}',
        shortCircuit: true,
      };
    if (specifier === 'next/headers')
      return { url: headersStub, shortCircuit: true };
    if (specifier.startsWith('@/lib/'))
      return {
        url: new URL(specifier.slice(6) + '.ts', lib).href,
        shortCircuit: true,
      };
    if (
      /^\.\/[\w-]+$/.test(specifier) &&
      context.parentURL?.startsWith(lib.href)
    )
      return {
        url: new URL(specifier + '.ts', lib).href,
        shortCircuit: true,
      };
    if (specifier === 'next/server') return next('next/server.js', context);
    return next(specifier, context);
  },
});
after(() => hooks.deregister());

const origin = 'https://docs.example';
const docs = 'https://dipqlymqsddvswjvmypk.supabase.co';
Object.assign(process.env, {
  DOCS_ORIGIN: origin,
  DOCS_SUPABASE_URL: docs,
  DOCS_SUPABASE_SERVICE_ROLE_KEY: 'fixture-server-only',
  TURNSTILE_SECRET_KEY: 'fixture-turnstile',
});
const tickets = await import('../lib/tickets.ts');
const { POST: ticketsPost } = await import('../app/api/tickets/route.ts');
const { POST: aiPost } = await import('../app/api/ai/route.ts');

const platformUser = crypto.randomUUID();
const platformEmail = 'platform@example.invalid';
let calls, staffRows;
beforeEach(() => {
  calls = [];
  staffRows = [];
  jar.clear();
  jar.set('__Host-cq-support', Buffer.alloc(32, 3).toString('base64url'));
});
// Only the documentation database answers. Any other host (CleanQuote,
// Turnstile, Gemini) would mean a staff-only session got further than it may.
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(input);
  assert.equal(u.origin, docs, 'unexpected outbound request to ' + u.origin);
  calls.push({ path: u.pathname, body: init.body ? JSON.parse(init.body) : null });
  if (u.pathname === '/rest/v1/rpc/portal_session_resume')
    return Response.json([
      { user_id: platformUser, tenant_id: null, email: platformEmail },
    ]);
  if (u.pathname === '/rest/v1/support_staff') {
    assert.equal(u.searchParams.get('user_id'), 'eq.' + platformUser);
    return Response.json(staffRows);
  }
  if (u.pathname === '/rest/v1/rpc/support_update')
    return new Response(null, { status: 204 });
  throw new Error('unexpected documentation request ' + u.pathname);
};
const form = (fields) =>
  new Request(origin + '/api/tickets', {
    method: 'POST',
    headers: {
      origin,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(fields).toString(),
  });
const paths = () => calls.map((c) => c.path);

test('the assistant treats a staff-only session as signed out', async () => {
  const response = await aiPost(
    new Request(origin + '/api/ai', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'How do I add a cleaner?' }),
    }),
  );
  assert.equal(response.status, 401);
  assert.deepEqual(paths(), ['/rest/v1/rpc/portal_session_resume']);
});

test('a staff-only session has no customer tickets and cannot create or reply as a customer', async () => {
  const session = { userId: platformUser, email: platformEmail, staffOnly: true };
  assert.deepEqual(await tickets.ticketList(session, false, 0, ''), []);
  assert.equal(
    await tickets.thread(session, false, crypto.randomUUID()),
    null,
  );
  assert.deepEqual(calls, []);

  const conversation = crypto.randomUUID();
  for (const fields of [
    {
      action: 'create',
      request: crypto.randomUUID(),
      subject: 'Synthetic subject',
      body: 'Synthetic body',
      conversation,
      'cf-turnstile-response': 'fixture',
    },
    {
      action: 'reply',
      ticket: crypto.randomUUID(),
      body: 'Synthetic reply',
      request: crypto.randomUUID(),
    },
  ]) {
    calls = [];
    const response = await ticketsPost(form(fields));
    assert.equal(response.status, 303);
    const location = new URL(response.headers.get('location'));
    assert.equal(location.pathname, '/support');
    assert.equal(location.searchParams.get('error'), 'forbidden');
    assert.deepEqual(paths(), ['/rest/v1/rpc/portal_session_resume']);
  }
});

test('a staff-only session works the staff queue only while the directory lists it', async () => {
  const ticket = crypto.randomUUID();
  const reply = () =>
    ticketsPost(
      form({
        view: 'staff',
        action: 'reply',
        ticket,
        body: 'Synthetic staff reply',
        request: crypto.randomUUID(),
      }),
    );

  // Not in support_staff: refused before any ticket operation.
  let response = await reply();
  assert.equal(new URL(response.headers.get('location')).searchParams.get('error'), 'forbidden');
  assert.deepEqual(paths(), [
    '/rest/v1/rpc/portal_session_resume',
    '/rest/v1/support_staff',
  ]);

  // Listed under another email: still refused.
  calls = [];
  staffRows = [
    { user_id: platformUser, email: 'someone-else@example.invalid', role: 'agent', receive_ticket_emails: true },
  ];
  response = await reply();
  assert.equal(new URL(response.headers.get('location')).searchParams.get('error'), 'forbidden');
  assert.equal(paths().includes('/rest/v1/rpc/support_update'), false);

  // Listed: acts as staff, with no tenant at all.
  calls = [];
  staffRows = [
    { user_id: platformUser, email: platformEmail, role: 'owner', receive_ticket_emails: true },
  ];
  response = await reply();
  const location = new URL(response.headers.get('location'));
  assert.equal(location.pathname, '/admin');
  assert.equal(location.searchParams.get('ticket'), ticket);
  assert.equal(location.searchParams.get('error'), null);
  const update = calls.find((c) => c.path === '/rest/v1/rpc/support_update');
  assert.equal(update.body.p_staff, true);
  assert.equal(update.body.p_tenant, null);
  assert.equal(update.body.p_user, platformUser);
});
