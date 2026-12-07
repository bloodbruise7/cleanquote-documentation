# Portal sign-in

The help center uses the existing CleanQuote Auth project for sign-in. The browser sends the password directly to CleanQuote Auth over HTTPS. It keeps the returned session in memory just long enough to send the access token to the same-origin documentation callback. It does not persist a refresh token. A verified account receives a separate 15-minute support session.

That password grant makes CleanQuote Auth create a session. As soon as the membership check finishes, whether it accepts or rejects, the callback ends that one session with `POST /auth/v1/logout?scope=local` (`revokeCoreSession` in `lib/auth-membership.ts`). The SSO issuer does the same for the session its code exchange creates. **The scope must stay `local`.** GoTrue's default logout scope is global and would sign the user out of CleanQuote on every device. Tests pin the exact URL. Revocation is best effort and never blocks sign-in.

## One membership lookup per login

The callback checks the supplied token against the pinned CleanQuote Auth user endpoint, checks verified email and any required second factor, then makes one GET against the production Data API. It uses the publishable key and the caller's verified token:

    /rest/v1/profiles?select=id,business_id,account_type&id=eq.<verified-auth-uuid>&limit=1

CleanQuote's profiles_self_read policy calls app.current_rls_actor. The source migration checks the current Auth session, confirmed and unbanned account, mapped application user, matching email, and enabled status. The application synchronizes the business and role projection when the mapped application user changes. The portal accepts business-scoped customer_admin, office_assistant and child_user roles. A missing business, missing row, unrecognized role, or failed membership check prevents a portal session. Identity comes from the Auth subject UUID. Business IDs are opaque strings.

The support service keeps an opaque session cookie and stores its hash in the dedicated portal database. Every subsequent support request reads that database. Sign-out revokes the portal session. Revocation of a core membership takes effect at the next sign-in, within 15 minutes for an existing portal session. Support staff authorization is a separate, explicit directory in the documentation project.

## Worker configuration

Configure DOCS_ORIGIN, DOCS_SUPABASE_URL, DOCS_SUPABASE_SERVICE_ROLE_KEY, and CLEANQUOTE_PUBLISHABLE_KEY. The last value must be the core project's public publishable key or legacy anon key. The core origin and outbound endpoints are pinned. The portal never needs a production service-role key.

Email/password works with existing confirmed CleanQuote accounts. The portal denies a first-factor-only credential for a user with verified MFA factors. The current login UI cannot complete a second-factor challenge; it tells the user their account uses two-step verification instead of showing the membership message.

## Sign-in failures and recovery

`lib/auth-login.ts` turns each failure into one message and one next step (unit tests in `tests/auth-login.test.mjs`):

| Failure | What the user sees |
| --- | --- |
| Auth 400 bad credentials | The email and password don't match. Google-only users have no password yet: set one in CleanQuote, or use Forgot password? |
| Auth 400 `email_not_confirmed` | Confirm the email first; CleanQuote's login page can resend the confirmation. |
| Auth 429 | Wait a minute, then try again. |
| Callback 403 membership refusal | The account is not linked to an active CleanQuote business; ask the business owner to add you. If the password grant showed a verified factor, the two-step message instead. |
| Callback 403 `Start sign-in again.` or 409 | The form restarts on its own (below). |
| Anything else | Sign-in is temporarily unavailable. |

The membership check denies a sign-in only on a definitive identity answer: 401, or 403 `session_not_found`/`user_not_found`. Any other refusal from CleanQuote Auth (403 `no_authorization` or `bad_jwt`, a rate limit, another 4xx, a 5xx) is reported as temporarily unavailable (503), not as "not eligible".

**Expired sign-in state.** The state cookie lives 10 minutes. If it expires while the page is open, or was already used, the callback first ends the session the password grant just created (`POST /auth/v1/logout?scope=local`, exactly once) and then returns 403 `Start sign-in again.` The form then calls `window.location.replace('/auth/start?returnTo=…#restarted=1&email=…')`. The typed email rides in the URL fragment, which browsers carry across the redirect but never send to a server, so it stays out of request logs and out of browser storage. The login page reads it, removes the fragment, and asks for the password again. The password is never kept.

**Blocked cookies.** `/auth/start` adds `started=<unix seconds>` to its redirect. If `/auth/login` has no state cookie but a marker less than two minutes old, the browser refused the cookie, so the page shows "Enable cookies for documentation.thecleanquote.com and try again" with a Try again link instead of redirecting back. An old or missing marker just starts sign-in again, so a bookmarked URL never gets stuck.

Nothing in `app/auth/login` writes localStorage, sessionStorage or document.cookie (a test checks the source).

## Existing Google accounts

CleanQuote offers "Continue with Google", so some accounts have no password. The login page tells them how to get one, using the app's own labels (checked against the app source):

- Settings → My Profile → Sign-in & security → Set password (`https://app.thecleanquote.com/BusinessSettings?tab=account_profile`). Team members without Settings use Account → Sign-in & security (`/AccountManagement`).
- Or the app's reset email: Forgot password? (`/ForgotPassword`) → Send Reset Link → "Set a new password". This works for a Google-only account too and needs no production change.

When the app-host bridge below is enabled, the page also offers **Continue with your CleanQuote account**, which needs no password.

**Email codes are off for launch.** The optional email-code flow (CLEANQUOTE_EMAIL_OTP_ENABLED, shown only when the value is exactly `true`) would call `/auth/v1/otp`, and Supabase Auth would send that code through its own default mailer. CleanQuote deliberately does not use that mailer: the app sends signup, resend and recovery email through its `sendAuthEmail` edge function and SendGrid "instead of Supabase Auth's mailer (noreply@…supabase.io, no template)" (`app/src/api/supabaseClient.js`, `auth` section, in the CleanQuote app repository). Turning codes on would need production SMTP and template changes, which are out of scope. If that is ever approved: the flow requests a code only on the user's explicit submission, sets create_user to false, and verifies the code directly against the Auth service; confirm the production Magic Link template includes the numeric Token variable and that SMTP delivers to customer addresses, then set the flag. A link-only template cannot complete the documentation sign-in.

Native Google sign-in is not enabled. Supabase Google OAuth and Google ID-token exchange can create new Auth users or link unmatched identities, and CleanQuote's Auth user creation trigger can create application records. Using a separate documentation Google client proves control of a Google address but does not produce a CleanQuote access token accepted by the caller-scoped membership policy. An existing-account-only Google federation flow would require a trusted identity integration which enforces that restriction before account provisioning. No production application or Auth configuration changes are part of this release.

## First support owner

After the membership check succeeds for brandon@thecleanquote.com, the support database pins the verified CleanQuote Auth UUID and grants the initial owner membership. The binding survives staff removal and subsequent email reuse. Receiving mail gives no staff permissions. Eligible tickets submitted before the first owner sign-in are queued to the default support address. Later the directory's notification preferences control recipients.

## App-host single sign-on

The documentation login page can offer **Continue with your CleanQuote account**. The app-host issuer uses its approved identity flow, verifies the account and membership, and posts a signed assertion to the documentation callback. The portal checks its signature, issuer, exact audience, sign-in purpose, browser nonce, verified email, eligible account type, active membership, Auth user UUID, opaque business ID and one-minute validity period. The callback reads no CleanQuote tables. An atomic redemption in the dedicated documentation database exchanges the assertion for a 15-minute support session. The issuer receives the challenge only. The intended support destination remains in a host-only documentation cookie.

### How the issuer checks the account

After the PKCE code exchange the issuer (`sso/worker.mjs`) holds an OAuth-server access token for its own client. It verifies that token with `verifiedOAuthMembership` in `lib/auth-membership.ts`:

1. From the token's claims: `client_id` is the registered client, `role` is `authenticated`, `is_anonymous` is not true, `sub` is a UUID.
2. `GET /auth/v1/oauth/userinfo` with that token (the standard OIDC endpoint, which verifies it). The answer's `sub` must equal the token's `sub` and `email_verified` must be `true`. The issuer does not call `/auth/v1/user` with OAuth-client tokens: Supabase serves that endpoint to them only as a temporary exception.
3. The same caller-scoped `/rest/v1/profiles` read and role rules as password sign-in.

Then, whatever the outcome (accepted, refused or unavailable), it ends the session the code exchange created with `POST /auth/v1/logout?scope=local`. A refusal is 403; an identity service that cannot answer is 503 (same classification as above).

### Two-step verification and SSO

OAuth-server tokens are always `aal1`, so the bridge can never prove a second factor. **SSO is for accounts without two-step verification** (for example Google-only users). Before approving, and before following a remembered consent, the consent page (`sso/consent.js`) lists the account's factors; if any factor is verified it does not approve and shows "Your CleanQuote account uses two-step verification. Use password sign-in on the help center instead." The consent page has no code-entry step. Password sign-in keeps its own rule: an `aal1` token on an account with a verified factor is refused. Note the limits: this check runs in the user's browser, and the issuer cannot see factors in an OAuth token, so it is a policy for honest clients rather than a server-enforced second factor. Until the help center login can complete a TOTP challenge itself, an account with two-step verification has no help center sign-in.

### Stale app sessions on the consent page

The consent page shares the app's stored session (`sb-jdkwdtpcodpycloktvyy-auth-token` in localStorage; the app uses the same project URL and default storage key). If that session is dead (no session, a failed refresh other than a network error, 401, or `session_not_found`, `user_not_found`, `bad_jwt`), the page calls `signOut({ scope: 'local' })` and shows **Sign in to CleanQuote**, which returns to the consent page through `/Login?next=…`. It never uses the SDK default scope, which is global and would sign the user out of CleanQuote on every device. A network error keeps the session and offers Try again. `tests/sso-consent.test.mjs` runs the real script against these cases.

### Enabling it

The portal uses fixed production endpoints at `https://app.thecleanquote.com/__docs-sso/start` and `https://documentation.thecleanquote.com/auth/sso/callback`. Apply the dedicated database SSO redemption migration before enabling the option. Set the public verify-only P-256 JWK in `DOCS_SSO_PUBLIC_JWK` and enable `DOCS_SSO_ENABLED=true` only after the matching app-host issuer and provider flow have passed a real account test. Keep the signing private key on the issuer. The issuer's HTML form posts with a strict-origin referrer policy so the browser supplies its exact origin. The form must post from the app hostname itself. The portal rejects missing or opaque origins.

The existing email/password entry remains available. Disabling `DOCS_SSO_ENABLED` removes the SSO choice and stops redemption. Key changes require coordinated issuer and portal releases. Existing portal sessions expire independently.
