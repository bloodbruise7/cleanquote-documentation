# Portal sign-in

The help center uses the existing CleanQuote Auth project for sign-in. The browser sends the password directly to CleanQuote Auth over HTTPS. It keeps the returned session in memory just long enough to send the access token to the same-origin documentation callback. It does not persist a refresh token. A verified account receives a separate support session (see Session lifetime).

That password grant makes CleanQuote Auth create a session. The callback ends that one session with `POST /auth/v1/logout?scope=local` (`revokeCoreSession` in `lib/auth-membership.ts`) on every exit after the origin check: right after the membership check on success, and on a rejected body or nonce, a refused membership, or an error. A cross-origin request is refused first and causes no outbound call; browsers cannot send one with a bearer token. The SSO issuer does the same for the session its code exchange creates. **The scope must stay `local`.** GoTrue's default logout scope is global and would sign the user out of CleanQuote on every device. Tests pin the exact URL. Revocation is best effort and never blocks sign-in.

## One membership lookup per login

The callback checks the supplied token against the pinned CleanQuote Auth user endpoint, checks verified email and any required second factor, then makes one GET against the production Data API. It uses the publishable key and the caller's verified token:

    /rest/v1/profiles?select=id,business_id,account_type&id=eq.<verified-auth-uuid>&limit=1

CleanQuote's profiles_self_read policy calls app.current_rls_actor. The source migration checks the current Auth session, confirmed and unbanned account, mapped application user, matching email, and enabled status. The application synchronizes the business and role projection when the mapped application user changes. Identity comes from the Auth subject UUID. Business IDs are opaque strings.

## Accepted account types

The portal accepts these CleanQuote account types, each for its own business: customer_admin, office_assistant, child_user, platform_admin and ultimate_super_admin. The list lives once in `tenantRoles` (`lib/auth-membership.ts`). The SSO receiver (`lib/auth-sso.ts`) keeps an import-free copy, and a test fails if the two ever accept different types. Any other type (customer, cleaner, unknown), a missing row, a mismatched ID, a malformed business, or a failed check prevents a portal session.

Platform accounts are on the list because the platform owner's account has to be able to sign in so the support owner can be bound. Before this change, sign-in refused him at the membership step, so support_bootstrap never ran and nobody could reach /admin. Being a platform account grants nothing extra here. A platform account with a business is an ordinary member of that business. It sees only its own tickets, exactly like the business's other users, and /admin access still comes only from the support staff directory and owner binding.

What the CleanQuote app (read-only clone) shows about platform accounts:

- `profiles.business_id` is a nullable text column. The Auth sign-up trigger copies the mapped `app_user.business_id`, which may be null, and a sync trigger keeps it current.
- The app shell sends every account without a business to business setup except child_user, platform_admin and ultimate_super_admin (`app/src/Layout.jsx`). A platform account can therefore legitimately have no business.
- A platform account's cross-business access in the app comes from `app.is_platform()`, not from its business_id. No app feature rewrites a platform account's business_id to act as another business. Where a platform account has a business_id, the app treats it as that account's own business (for example the profile settings card and the owner's free Comms add-on are gated on it).
- profiles_self_read lets platform accounts read every profile. The portal's lookup still filters on `id=eq.<verified Auth UUID>`, so it returns only the caller's own row.
- The repository can't show whether the owner's own profile has a business_id. Both cases now work.

A platform account with no business (null or empty business_id) gets a **staff-only session**: no tenant, password sign-in only. The documentation database writes it only if the support directory already lists that Auth UUID under the same email. The owner's first sign-in qualifies because the support_bootstrap step runs just before the session is written (trigger `portal_session_tenant_guard`). Anyone else is refused exactly as before. Customer surfaces never see a staff-only session: `getIdentity()` returns null for it, so /ask, /support, /api/ai and customer ticket actions behave as signed out or forbidden. Only staff surfaces use `getSupportSession()`, and they still require `staffFor()` on every request. SSO always carries a business and never creates a staff-only session.

## Session lifetime

A support session ends after 60 minutes without a request (idle) and never later than 8 hours after sign-in (cap). The same rule applies to customers and staff, and to password and SSO sign-in. Each duration is defined once in SQL (`portal_session_idle()` and `portal_session_max()`, migration `20261208020000_portal_session_sliding.sql`) and mirrored as `SESSION_IDLE_SECONDS` and `SESSION_MAX_SECONDS` in `lib/auth.ts`. A test fails if the two drift.

The support service keeps an opaque session cookie and stores only its hash in the dedicated portal database. The database is authoritative. The cookie's Max-Age equals the cap because server components can't refresh cookies. Every support request makes one call, `rpc/portal_session_resume`, and none to CleanQuote. That call returns the session only while it is live and moves its expiry to the earlier of now + idle and sign-in + cap. To keep write cost low, it moves only when the expiry shifts by at least 5 minutes, so an active session costs at most one UPDATE every 5 minutes. A signed-out or expired row is never revived. Each call also deletes up to 100 rows, with their emails, that expired more than a day ago.

**Revocation latency.** Removing, disabling or banning someone in CleanQuote takes effect at their next sign-in, up to 8 hours later for an existing portal session (previously 15 minutes). Until then their exposure is limited to their own tickets and the public-docs assistant. Documentation sign-out is immediate: it writes a fixed past expiry, so the result never depends on the Worker's clock. Removal from the support staff directory is also immediate, because `staffFor()` runs on every staff request. Support staff authorization is a separate, explicit directory in the documentation project.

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

In code, after the membership check succeeds for the bootstrap address brandon@thecleanquote.com, the support database pins the verified CleanQuote Auth UUID and grants the initial owner membership. In practice the owner has no account at that address, so on December 7, 2026 the binding was made by hand to their CleanQuote admin account, and the bootstrap is now inert ([decision](decisions.md#2026-12-07-the-owner-was-bound-by-hand-to-their-cleanquote-admin-account)). The binding survives staff removal and subsequent email reuse. Receiving mail gives no staff permissions. Eligible tickets submitted before the first owner sign-in are queued to the default support address. Later the directory's notification preferences control recipients.

## App-host single sign-on

The documentation login page can offer **Continue with your CleanQuote account**. The app-host issuer uses its approved identity flow, verifies the account and membership, and posts a signed assertion to the documentation callback. The portal checks its signature, issuer, exact audience, sign-in purpose, browser nonce, verified email, eligible account type, active membership, Auth user UUID, opaque business ID and one-minute validity period. The callback reads no CleanQuote tables. An atomic redemption in the dedicated documentation database exchanges the assertion for a support session with the same idle window and cap as password sign-in. The issuer receives the challenge only. The intended support destination remains in a host-only documentation cookie.

### How the issuer checks the account

After the PKCE code exchange the issuer (`sso/worker.mjs`) holds an OAuth-server access token for its own client. It verifies that token with `verifiedOAuthMembership` in `lib/auth-membership.ts`:

1. From the token's claims: `client_id` is the registered client, `role` is `authenticated`, `is_anonymous` is not true, `sub` is a UUID.
2. `GET /auth/v1/oauth/userinfo` with that token (the standard OIDC endpoint, which verifies it). The answer's `sub` must equal the token's `sub` and `email_verified` must be `true`. Membership never depends on `/auth/v1/user`: Supabase serves that endpoint to OAuth-client tokens only as a temporary exception.
3. The same caller-scoped `/rest/v1/profiles` read and role rules as password sign-in.
4. Only for an account steps 1–3 accepted: the deny-only second-factor check (`secondFactorVerified` in `sso/worker.mjs`, see the next section).

Then, whatever the outcome (accepted, refused or unavailable), it ends the session the code exchange created with `POST /auth/v1/logout?scope=local`. A refusal is 403; an identity service that cannot answer is 503 (same classification as above).

### Two-step verification and SSO

OAuth-server tokens are always `aal1`, so the bridge can never prove a second factor. **SSO is for accounts without two-step verification** (for example Google-only users). Two checks enforce that:

- **Server (authoritative).** After the membership check accepts the account, the issuer calls `GET /auth/v1/user` with the OAuth access token (pinned CleanQuote origin, the same `apikey` and `Authorization` headers as the other calls, `redirect: 'error'`, 8-second timeout). If the answer is a 200 for the same user and any factor has status `verified`, the issuer refuses with 403 and signs no assertion. Anything else fails **closed** with 503 and no assertion: a refusal of the token (for example once Supabase ends the temporary exception for OAuth-client tokens), a rate limit, an outage, a timeout, a redirect, a malformed body, or another user's record. The check can only refuse; it never admits an account the membership check refused. The `scope=local` revoke still runs afterwards on every outcome. `tests/sso-issuer.test.mjs` covers each case.
- **Browser (explanation only).** Before approving, and before following a remembered consent, the consent page (`sso/consent.js`) lists the account's factors. If any factor is verified it does not approve and shows "Your CleanQuote account uses two-step verification. Use password sign-in on the help center instead." This gives honest users a clear message early. Someone holding just the password could approve the authorization request directly, which is why the server check exists.

The consent page has no code-entry step. Password sign-in keeps its own rule: an `aal1` token on an account with a verified factor is refused. Until the help center login can complete a TOTP challenge itself, an account with two-step verification has no help center sign-in.

**Before enabling SSO, confirm in the real account test that `GET /auth/v1/user` still accepts the bridge's OAuth token.** If Supabase has withdrawn that exception, every SSO sign-in fails closed with "temporarily unavailable" until the factor check moves to another server-side source. Password sign-in is unaffected.

### Stale app sessions on the consent page

The consent page shares the app's stored session (`sb-jdkwdtpcodpycloktvyy-auth-token` in localStorage; the app uses the same project URL and default storage key). If that session is dead (no session, a failed refresh other than a network error, 401, or `session_not_found`, `user_not_found`, `bad_jwt`), the page calls `signOut({ scope: 'local' })` and shows **Sign in to CleanQuote**, which returns to the consent page through `/Login?next=…`. It never uses the SDK default scope, which is global and would sign the user out of CleanQuote on every device. A network error keeps the session and offers Try again. `tests/sso-consent.test.mjs` runs the real script against these cases.

### Enabling it

The portal uses fixed production endpoints at `https://app.thecleanquote.com/__docs-sso/start` and `https://documentation.thecleanquote.com/auth/sso/callback`. Apply the dedicated database SSO redemption migration before enabling the option. Set the public verify-only P-256 JWK in `DOCS_SSO_PUBLIC_JWK` and enable `DOCS_SSO_ENABLED=true` only after the matching app-host issuer and provider flow have passed a real account test. Keep the signing private key on the issuer. The issuer's HTML form posts with a strict-origin referrer policy so the browser supplies its exact origin. The form must post from the app hostname itself. The portal rejects missing or opaque origins.

The existing email/password entry remains available. Disabling `DOCS_SSO_ENABLED` removes the SSO choice and stops redemption. Key changes require coordinated issuer and portal releases. Existing portal sessions expire independently.
