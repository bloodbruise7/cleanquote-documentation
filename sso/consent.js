/* global supabase */
(() => {
  'use strict';
  const config = document.getElementById('config').dataset;
  const status = document.getElementById('status');
  const actions = document.getElementById('actions');
  const callback = 'https://app.thecleanquote.com/__docs-sso/callback';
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
  function appLogin() {
    show('Sign in with your existing CleanQuote account to continue.');
    const link = document.createElement('a');
    link.textContent = 'Sign in to CleanQuote';
    link.href =
      '/Login?' +
      new URLSearchParams({
        next:
          '/__docs-sso/consent?' +
          new URLSearchParams({ authorization_id: config.id }),
      });
    actions.append(link);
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
    const { data, error } = await client.auth.oauth.getAuthorizationDetails(
      config.id,
    );
    if (error) {
      if (error.status === 401 || error.name === 'AuthSessionMissingError')
        return appLogin();
      return show(
        'This request is no longer available. Start again from CleanQuote support.',
      );
    }
    if (data.redirect_url) return safeRedirect(data.redirect_url);
    if (
      data.authorization_id !== config.id ||
      data.client?.id !== config.client ||
      data.redirect_uri !== callback ||
      data.scope.split(/\s+/).filter(Boolean).sort().join(' ') !==
        'email openid'
    )
      return show('This authorization request is unavailable.');
    const aal = await client.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal.error || !aal.data)
      return show('Could not verify your CleanQuote sign-in.');
    if (aal.data.nextLevel === 'aal2' && aal.data.currentLevel !== 'aal2') {
      const factors = await client.auth.mfa.listFactors();
      const totp = (factors.data?.totp || []).filter(
        (f) => f.status === 'verified',
      );
      if (!totp.length)
        return show(
          'Complete your configured second factor in CleanQuote, then restart support sign-in.',
        );
      show('Enter the code from your CleanQuote authenticator.');
      const label = document.createElement('label');
      label.textContent = 'Authenticator ';
      const select = document.createElement('select');
      for (const [i, f] of totp.entries()) {
        const opt = document.createElement('option');
        opt.value = f.id;
        opt.textContent = f.friendly_name || 'Authenticator ' + (i + 1);
        select.append(opt);
      }
      label.append(select);
      actions.append(label);
      const codeLabel = document.createElement('label');
      codeLabel.textContent = ' Code ';
      const code = document.createElement('input');
      code.inputMode = 'numeric';
      code.autocomplete = 'one-time-code';
      code.maxLength = 6;
      codeLabel.append(code);
      actions.append(codeLabel);
      button('Verify code', async () => {
        const value = code.value.trim();
        code.value = '';
        if (!/^\d{6}$/.test(value)) {
          await consent();
          return;
        }
        const checked = await client.auth.mfa.challengeAndVerify({
          factorId: select.value,
          code: value,
        });
        if (checked.error) {
          await consent();
          status.textContent = 'That code could not be verified. Try again.';
          return;
        }
        await consent();
      });
      return;
    }
    show(
      'Continue as ' +
        data.user.email +
        ' and let CleanQuote support verify your email and active business membership?',
    );
    const decide = async (approve) => {
      const result = approve
        ? await client.auth.oauth.approveAuthorization(config.id, {
            skipBrowserRedirect: true,
          })
        : await client.auth.oauth.denyAuthorization(config.id, {
            skipBrowserRedirect: true,
          });
      if (result.error || !result.data?.redirect_url)
        throw Error('Authorization unavailable');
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
