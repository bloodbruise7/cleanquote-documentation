import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, beforeEach, test } from 'node:test';

const lib = new URL('../lib/', import.meta.url);
const jar = new Map();
globalThis.__docsTicketAuthCookies = jar;

const headersStub =
  'data:text/javascript,' +
  encodeURIComponent(
    'export async function cookies(){const jar=globalThis.__docsTicketAuthCookies;' +
      'return {get:(name)=>jar.has(name)?{name,value:jar.get(name)}:undefined};}' +
      'export async function headers(){return new Headers();}',
  );

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'server-only') {
      return {
        url: 'data:text/javascript,export default {}',
        shortCircuit: true,
      };
    }
    if (specifier === 'next/headers') {
      return { url: headersStub, shortCircuit: true };
    }
    if (specifier.startsWith('@/lib/')) {
      return {
        url: new URL(specifier.slice(6) + '.ts', lib).href,
        shortCircuit: true,
      };
    }
    if (
      /^\.\/[\w-]+$/.test(specifier) &&
      context.parentURL?.startsWith(lib.href)
    ) {
      return {
        url: new URL(specifier + '.ts', lib).href,
        shortCircuit: true,
      };
    }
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
});

const { POST } = await import('../app/api/tickets/route.ts');

const ticketId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const conversationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';

let docsStatus = 200;
let docsBody = [];
let fetchCount = 0;

beforeEach(() => {
  jar.clear();
  docsStatus = 200;
  docsBody = [];
  fetchCount = 0;
});

globalThis.fetch = async (input) => {
  const u = new URL(input);
  assert.equal(u.origin, docs);
  assert.equal(u.pathname, '/rest/v1/rpc/portal_session_resume');
  fetchCount++;
  return Response.json(docsBody, { status: docsStatus });
};

function postForm(fields) {
  return POST(
    new Request(origin + '/api/tickets', {
      method: 'POST',
      headers: {
        origin,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(fields).toString(),
    }),
  );
}

test('POST /api/tickets with no cookie or expired session redirects 303 to /auth/start preserving safe returnTo and session_expired marker', async () => {
  // No cookie at all -> no DB call, redirects to /auth/start with returnTo=/support?ticket=<id>
  const noCookie = await postForm({
    action: 'reply',
    ticket: ticketId,
    body: 'Unsent reply draft',
    request: crypto.randomUUID(),
  });
  assert.equal(noCookie.status, 303);
  assert.equal(noCookie.headers.get('cache-control'), 'private, no-store');
  assert.equal(noCookie.headers.get('referrer-policy'), 'no-referrer');
  const loc1 = new URL(noCookie.headers.get('location'));
  assert.equal(loc1.origin, origin);
  assert.equal(loc1.pathname, '/auth/start');
  assert.equal(loc1.searchParams.get('returnTo'), `/support?ticket=${ticketId}`);
  assert.equal(loc1.searchParams.get('session_expired'), '1');
  assert.equal(fetchCount, 0);

  // Expired session cookie (DB returns empty array) -> redirects preserving conversation or staff ticket
  jar.set('__Host-cq-support', Buffer.alloc(32, 9).toString('base64url'));
  docsBody = [];

  const createExpired = await postForm({
    action: 'create',
    conversation: conversationId,
    subject: 'Draft subject',
    body: 'Draft body',
    request: crypto.randomUUID(),
  });
  assert.equal(createExpired.status, 303);
  const locCreate = new URL(createExpired.headers.get('location'));
  assert.equal(locCreate.pathname, '/auth/start');
  assert.equal(
    locCreate.searchParams.get('returnTo'),
    `/support?conversation=${conversationId}`,
  );
  assert.equal(locCreate.searchParams.get('session_expired'), '1');

  const staffExpired = await postForm({
    view: 'staff',
    action: 'reply',
    ticket: ticketId,
    body: 'Staff reply draft',
    request: crypto.randomUUID(),
  });
  assert.equal(staffExpired.status, 303);
  const locStaff = new URL(staffExpired.headers.get('location'));
  assert.equal(locStaff.pathname, '/auth/start');
  assert.equal(
    locStaff.searchParams.get('returnTo'),
    `/admin?ticket=${ticketId}`,
  );
  assert.equal(locStaff.searchParams.get('session_expired'), '1');

  const settingsExpired = await postForm({
    view: 'staff',
    action: 'notify',
    user: crypto.randomUUID(),
    enabled: 'on',
  });
  assert.equal(settingsExpired.status, 303);
  const locSettings = new URL(settingsExpired.headers.get('location'));
  assert.equal(locSettings.pathname, '/auth/start');
  assert.equal(locSettings.searchParams.get('returnTo'), '/admin/settings');
  assert.equal(locSettings.searchParams.get('session_expired'), '1');

  // Invalid / hostile ticket id is sanitized by returnPath to /support
  const badId = await postForm({
    action: 'reply',
    ticket: 'not-a-uuid&evil=1',
    body: 'Draft',
  });
  assert.equal(badId.status, 303);
  const locBad = new URL(badId.headers.get('location'));
  assert.equal(locBad.pathname, '/auth/start');
  assert.equal(locBad.searchParams.get('returnTo'), '/support');
  assert.equal(locBad.searchParams.get('session_expired'), '1');
});

test('POST /api/tickets redirects with error=unavailable when session lookup fails', async () => {
  jar.set('__Host-cq-support', Buffer.alloc(32, 5).toString('base64url'));
  docsStatus = 500;
  const res = await postForm({
    action: 'reply',
    ticket: ticketId,
    body: 'Keep my draft',
    request: crypto.randomUUID(),
  });
  assert.equal(res.status, 303);
  assert.equal(
    res.headers.get('location'),
    `${origin}/support?ticket=${ticketId}&error=unavailable`,
  );
});
