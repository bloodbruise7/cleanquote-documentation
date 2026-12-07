/* global supabase */
(() => {
  'use strict';
  const config = document.getElementById('config').dataset;
  const status = document.getElementById('status');
  const actions = document.getElementById('actions');
  const callback = 'https://app.thecleanquote.com/__docs-sso/callback';
  const helpCenterLogin = 'https://documentation.thecleanquote.com/auth/login';
  // Answers that mean the stored CleanQuote session is gone or unusable. The
  // SDK reports session_not_found as AuthSessionMissingError.
  const staleSession = new Set([
    'session_not_found',
    'user_not_found',
    'bad_jwt',
    'refresh_token_not_found',
    'refresh_token_already_used',
    'session_expired',
  ]);
  // The SDK sends the user's primary credential only to the core Auth service.
  // Never inspect storage, return a session, or interpolate user/provider HTML.
  const client = supabase.createClient(
    'https://jdkwdtpcodpycloktvyy.supabase.co',
    config.key,
    {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    },
  );
  function show(text) {
    status.textContent = text;
    actions.replaceChildren();
  }
  function link(label, href) {
    const el = document.createElement('a');
    el.textContent = label;
    el.href = href;
    actions.append(el);
  }
  function button(label, act) {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = label;
    el.addEventListener('click', async () => {
      for (const b of actions.querySelectorAll('button')) b.disabled = true;
      try {
        await act();
      } catch {
        show(
          'Sign-in could not complete. Start again from CleanQuote support.',
        );
      }
    });
    actions.append(el);
  }
  function needsSignIn(error) {
    return (
      error.name === 'AuthSessionMissingError' ||
      error.status === 401 ||
      staleSession.has(error.code)
    );
  }
  function retryable(error) {
    return error.name === 'AuthRetryableFetchError';
  }
  async function signInAgain() {
    // The stored session is dead. scope 'local' ends only this browser's
    // session; the SDK default (global) would sign the user out of CleanQuote
    // on every device.
    try {
      await client.auth.signOut({ scope: 'local' });
    } catch {}
    show('Sign in to CleanQuote again to continue.');
    link(
      'Sign in to CleanQuote',
      '/Login?' +
        new URLSearchParams({
          next:
            '/__docs-sso/consent?' +
            new URLSearchParams({ authorization_id: config.id }),
        }),
    );
  }
  function unreachable() {
    show('CleanQuote could not be reached. Check your connection, then try again.');
    button('Try again', consent);
  }
  function failed(error) {
    if (needsSignIn(error)) return signInAgain();
    if (retryable(error)) return unreachable();
    return show(
      'This request is no longer available. Start again from CleanQuote support.',
    );
  }
  // OAuth-server tokens are always aal1, so the help center can never verify
  // a second factor through this flow. Accounts with a verified factor use the
  // help center's own sign-in instead. Returns true when consent must stop.
  async function blockedBySecondFactor() {
    const { data, error } = await client.auth.mfa.listFactors();
    if (error) {
      await failed(error);
      return true;
    }
    if (!Array.isArray(data?.all)) {
      show('Could not verify your CleanQuote sign-in. Start again from CleanQuote support.');
      return true;
    }
    if (data.all.some((f) => f.status === 'verified')) {
      show(
        'Your CleanQuote account uses two-step verification. Use password sign-in on the help center instead.',
      );
      link('Go to help center sign-in', helpCenterLogin);
      return true;
    }
    return false;
  }
  function safeRedirect(value) {
    const url = new URL(value);
    if (
      url.origin + url.pathname !== callback ||
      url.username ||
      url.password ||
      url.hash
    )
      throw Error('Invalid destination');
    location.replace(url.href);
  }
  async function consent() {
    show('Checking your CleanQuote sign-in...');
    // A failed refresh here (other than a network error) means the stored
    // session can no longer be used.
    const session = await client.auth.getSession();
    if (session.error)
      return retryable(session.error) ? unreachable() : signInAgain();
    if (!session.data.session) return signInAgain();
    const { data, error } = await client.auth.oauth.getAuthorizationDetails(
      config.id,
    );
    if (error) return failed(error);
    // Checked before following a remembered consent as well as before asking.
    if (await blockedBySecondFactor()) return;
    if (data.redirect_url) return safeRedirect(data.redirect_url);
    if (
      data.authorization_id !== config.id ||
      data.client?.id !== config.client ||
      data.redirect_uri !== callback ||
      data.scope.split(/\s+/).filter(Boolean).sort().join(' ') !==
        'email openid'
    )
      return show('This authorization request is unavailable.');
    show(
      'Continue as ' +
        data.user.email +
        ' and let CleanQuote support verify your email and active business membership?',
    );
    const decide = async (approve) => {
      if (approve && (await blockedBySecondFactor())) return;
      const result = approve
        ? await client.auth.oauth.approveAuthorization(config.id, {
            skipBrowserRedirect: true,
          })
        : await client.auth.oauth.denyAuthorization(config.id, {
            skipBrowserRedirect: true,
          });
      if (result.error) return failed(result.error);
      if (!result.data?.redirect_url) throw Error('Authorization unavailable');
      safeRedirect(result.data.redirect_url);
    };
    button('Continue to support', () => decide(true));
    button('Cancel', () => decide(false));
  }
  consent().catch(() =>
    show(
      'Could not complete this sign-in. Start again from CleanQuote support.',
    ),
  );
})();
