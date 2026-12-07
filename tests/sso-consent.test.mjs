import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

// Runs the real sso/consent.js against a minimal DOM and a scripted
// supabase-js client, the way the app-origin consent page loads it.
const source = await readFile(
  new URL('../sso/consent.js', import.meta.url),
  'utf8',
);
const core = 'https://jdkwdtpcodpycloktvyy.supabase.co';
const callback = 'https://app.thecleanquote.com/__docs-sso/callback';
const authorizationId = 'aB'.repeat(16);
const clientId = '6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';
const mfaMessage =
  'Your CleanQuote account uses two-step verification. Use password sign-in on the help center instead.';

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.textContent = '';
    this.dataset = {};
    this.listeners = {};
    this.disabled = false;
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes) {
    this.children = nodes;
  }
  addEventListener(type, listener) {
    this.listeners[type] = listener;
  }
  querySelectorAll(tag) {
    return this.children.filter((node) => node.tag === tag);
  }
}

// Arguments from the script's realm, copied so deepStrictEqual compares data.
const plain = (value) => JSON.parse(JSON.stringify(value ?? null));
const ok = (data) => ({ data, error: null });
const fail = (error) => ({ data: null, error });
const details = {
  authorization_id: authorizationId,
  client: { id: clientId },
  redirect_uri: callback,
  scope: 'openid email',
  user: { email: 'member@example.invalid' },
};

async function run(script = {}) {
  const calls = [];
  const replaced = [];
  const status = new Element('p');
  const actions = new Element('div');
  const config = new Element('div');
  config.dataset = {
    key: 'sb_publishable_fixture',
    client: clientId,
    id: authorizationId,
  };
  const answer = (name, fallback) => {
    const value = script[name] ?? fallback;
    return typeof value === 'function' ? value() : value;
  };
  const auth = {
    async getSession() {
      calls.push('getSession');
      return answer('session', ok({ session: { access_token: 'header.payload.sig' } }));
    },
    async signOut(options) {
      calls.push(['signOut', plain(options)]);
      return { error: null };
    },
    mfa: {
      async listFactors() {
        calls.push('listFactors');
        return answer('factors', ok({ all: [], totp: [], phone: [] }));
      },
    },
    oauth: {
      async getAuthorizationDetails(id) {
        calls.push(['details', id]);
        return answer('details', ok(details));
      },
      async approveAuthorization(id, options) {
        calls.push(['approve', id, plain(options)]);
        return answer(
          'approve',
          ok({ redirect_url: callback + '?code=fixture&state=fixture' }),
        );
      },
      async denyAuthorization(id, options) {
        calls.push(['deny', id, plain(options)]);
        return ok({ redirect_url: callback + '?error=access_denied&state=x' });
      },
    },
  };
  const context = {
    document: {
      getElementById: (id) => ({ config, status, actions })[id],
      createElement: (tag) => new Element(tag),
    },
    supabase: {
      createClient(url, key, options) {
        assert.equal(url, core);
        assert.equal(key, 'sb_publishable_fixture');
        assert.equal(options.auth.detectSessionInUrl, false);
        return { auth };
      },
    },
    location: { replace: (href) => replaced.push(href) },
    URL,
    URLSearchParams,
  };
  vm.runInNewContext(source, context);
  await settle();
  const page = {
    calls,
    replaced,
    status,
    actions,
    text: () => status.textContent,
    labels: () => actions.children.map((node) => node.textContent),
    async click(label) {
      const target = actions.children.find(
        (node) => node.tag === 'button' && node.textContent === label,
      );
      assert.ok(target, 'missing button ' + label);
      await target.listeners.click();
      await settle();
    },
  };
  return page;
}
async function settle() {
  for (let i = 0; i < 25; i++) await new Promise((r) => setImmediate(r));
}
// signOut must only ever run with scope 'local'; the SDK default is global.
function assertLocalSignOuts(calls, expected) {
  const signOuts = calls.filter((c) => Array.isArray(c) && c[0] === 'signOut');
  assert.equal(signOuts.length, expected);
  for (const [, options] of signOuts)
    assert.deepEqual(options, { scope: 'local' });
}

test('an eligible account without a second factor approves after a fresh factor check', async () => {
  const page = await run();
  assert.match(page.text(), /^Continue as member@example\.invalid/);
  assert.deepEqual(page.labels(), ['Continue to support', 'Cancel']);
  assert.equal(page.actions.querySelectorAll('input').length, 0);
  await page.click('Continue to support');
  assert.deepEqual(page.replaced, [callback + '?code=fixture&state=fixture']);
  assert.deepEqual(page.calls, [
    'getSession',
    ['details', authorizationId],
    'listFactors',
    'listFactors',
    ['approve', authorizationId, { skipBrowserRedirect: true }],
  ]);
  assertLocalSignOuts(page.calls, 0);
});

test('an unverified factor does not block, a verified factor of any type does', async () => {
  const unverified = await run({
    factors: ok({ all: [{ factor_type: 'totp', status: 'unverified' }], totp: [] }),
  });
  assert.match(unverified.text(), /^Continue as/);
  for (const factor_type of ['totp', 'phone', 'webauthn']) {
    const page = await run({
      factors: ok({ all: [{ factor_type, status: 'verified' }], totp: [] }),
    });
    assert.equal(page.text(), mfaMessage);
    assert.deepEqual(page.labels(), ['Go to help center sign-in']);
    assert.equal(
      page.actions.children[0].href,
      'https://documentation.thecleanquote.com/auth/login',
    );
    assert.equal(
      page.calls.some((c) => Array.isArray(c) && c[0] === 'approve'),
      false,
    );
    assert.deepEqual(page.replaced, []);
  }
});

test('a remembered consent is not followed for an account with a second factor', async () => {
  const remembered = { redirect_url: callback + '?code=remembered&state=x' };
  const blocked = await run({
    details: ok(remembered),
    factors: ok({ all: [{ factor_type: 'totp', status: 'verified' }] }),
  });
  assert.equal(blocked.text(), mfaMessage);
  assert.deepEqual(blocked.replaced, []);
  const allowed = await run({ details: ok(remembered) });
  assert.deepEqual(allowed.replaced, [remembered.redirect_url]);
});

test('a factor enrolled after the page loaded still stops the approval', async () => {
  let checks = 0;
  const page = await run({
    factors: () =>
      ++checks === 1
        ? ok({ all: [] })
        : ok({ all: [{ factor_type: 'totp', status: 'verified' }] }),
  });
  await page.click('Continue to support');
  assert.equal(page.text(), mfaMessage);
  assert.equal(
    page.calls.some((c) => Array.isArray(c) && c[0] === 'approve'),
    false,
  );
});

test('a stale or dead session signs out locally and offers the app login', async () => {
  const stale = [
    ['session', fail({ name: 'AuthApiError', status: 400, code: 'refresh_token_not_found' })],
    ['session', fail({ name: 'AuthApiError', status: 400, code: 'something_new' })],
    ['session', ok({ session: null })],
    ['details', fail({ name: 'AuthSessionMissingError', status: 400 })],
    ['details', fail({ name: 'AuthApiError', status: 403, code: 'user_not_found' })],
    ['details', fail({ name: 'AuthApiError', status: 403, code: 'bad_jwt' })],
    ['details', fail({ name: 'AuthApiError', status: 401, code: 'no_authorization' })],
    ['factors', fail({ name: 'AuthApiError', status: 403, code: 'bad_jwt' })],
  ];
  for (const [step, answer] of stale) {
    const page = await run({ [step]: answer });
    assert.equal(page.text(), 'Sign in to CleanQuote again to continue.', step);
    const login = page.actions.children[0];
    assert.equal(login.tag, 'a');
    const href = new URL(login.href, 'https://app.thecleanquote.com');
    assert.equal(href.pathname, '/Login');
    assert.equal(
      href.searchParams.get('next'),
      '/__docs-sso/consent?authorization_id=' + authorizationId,
    );
    assertLocalSignOuts(page.calls, 1);
    assert.deepEqual(page.replaced, []);
  }
  const approval = await run({
    approve: fail({ name: 'AuthSessionMissingError', status: 400 }),
  });
  await approval.click('Continue to support');
  assert.equal(approval.text(), 'Sign in to CleanQuote again to continue.');
  assertLocalSignOuts(approval.calls, 1);
});

test('a network failure keeps the session and offers a retry', async () => {
  let attempts = 0;
  const page = await run({
    session: () =>
      ++attempts === 1
        ? fail({ name: 'AuthRetryableFetchError', status: 0 })
        : ok({ session: { access_token: 'header.payload.sig' } }),
  });
  assert.match(page.text(), /could not be reached/);
  assertLocalSignOuts(page.calls, 0);
  await page.click('Try again');
  assert.match(page.text(), /^Continue as/);
  assertLocalSignOuts(page.calls, 0);
});

test('a request that is gone or mismatched never approves', async () => {
  const gone = await run({
    details: fail({ name: 'AuthApiError', status: 404, code: 'oauth_authorization_not_found' }),
  });
  assert.match(gone.text(), /no longer available/);
  assertLocalSignOuts(gone.calls, 0);
  for (const patch of [
    { client: { id: crypto.randomUUID() } },
    { redirect_uri: 'https://other.example/callback' },
    { scope: 'openid email profile' },
    { authorization_id: 'cD'.repeat(16) },
  ]) {
    const page = await run({ details: ok({ ...details, ...patch }) });
    assert.equal(page.text(), 'This authorization request is unavailable.');
    assert.deepEqual(page.labels(), []);
  }
  const elsewhere = await run({
    approve: ok({ redirect_url: 'https://other.example/__docs-sso/callback?code=x' }),
  });
  await elsewhere.click('Continue to support');
  assert.deepEqual(elsewhere.replaced, []);
  assert.match(elsewhere.text(), /could not complete/);
});

test('the consent script has no second-factor challenge or global sign-out', () => {
  assert.doesNotMatch(source, /challengeAndVerify|getAuthenticatorAssuranceLevel|mfa\.(challenge|verify)/);
  assert.doesNotMatch(source, /localStorage|sessionStorage/);
  for (const call of source.match(/signOut\([^)]*\)/g)) assert.equal(call, "signOut({ scope: 'local' })");
});
