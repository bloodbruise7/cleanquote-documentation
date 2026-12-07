# Portal sign-in

The help center uses the existing CleanQuote Auth project for sign-in. The browser sends the password directly to CleanQuote Auth over HTTPS. It keeps the returned session in memory just long enough to send the access token to the same-origin documentation callback. It does not persist a refresh token. A verified account receives a separate support session (see Session lifetime).

That password grant makes CleanQuote Auth create a session. The callback ends that one session with `POST /auth/v1/logout?scope=local` (`revokeCoreSession` in `lib/auth-membership.ts`) on every exit after the origin check: right after the membership check on success, and on a rejected body or nonce, a refused membership, or an error. A cross-origin request is refused first and causes no outbound call; browsers cannot send one with a bearer token. The SSO issuer does the same for the session its code exchange creates. **The scope must stay `local`.** GoTrue's default logout scope is global and would sign the user out of CleanQuote on every device. Tests pin the exact URL. Revocation is best effort and never blocks sign-in.

## One membership lookup per login

The callback checks the supplied token against the pinned CleanQuote Auth user endpoint, checks verified email and any required second factor, then makes one GET against the production Data API. It uses the publishable key and the caller's verified token:

    /rest/v1/profiles?select=id,business_id,account_type&id=eq.<verified-auth-uuid>&limit=1

CleanQuote's profiles_self_read policy calls app.current_rls_actor. The source migration checks the current Auth session, confirmed and unbanned account, mapped application user, matching email, and enabled status. The application synchronizes the business and role projection when the mapped application user changes. Identity comes from the Auth subject UUID. Business IDs are opaque strings.

## Accepted account types

The portal accepts these CleanQuote account types, each for its own business: customer_admin, office_assistant, child_user, platform_admin and ultimate_super_admin. The list lives once in `tenantRoles` (`lib/auth-membership.ts`). The SSO receiver (`lib/auth-sso.ts`) keeps an import-free copy, and a test fails if the two ever accept different types. Any other type (customer, cleaner, unknown), a missing row, a mismatched ID, a malformed business, or a failed check prevents a portal session.

Platform accounts are on the list because the platform owner (`brandon@thecleanquote.com`, the one ultimate_super_admin) has to be able to sign in so the support owner can be bound. Before this change, sign-in refused him at the membership step, so support_bootstrap never ran and nobody could reach /admin. Being a platform account grants nothing extra here. A platform account with a business is an ordinary member of that business. It sees only its own tickets, exactly like the business's other users, and /admin access still comes only from the support staff directory and owner binding.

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

Email/password works with existing confirmed CleanQuote accounts. The portal denies a first-factor-only credential for a user with verified MFA factors. The current login UI cannot complete a second-factor challenge.

## Existing Google accounts

The optional email-code flow uses the same CleanQuote account. It requests a code only on the user's explicit submission and sets create_user to false. It verifies the code directly against the Auth service. To enable the option, confirm the existing production Magic Link email template includes the numeric Token variable and SMTP delivers to customer addresses, then set CLEANQUOTE_EMAIL_OTP_ENABLED=true on the documentation Worker. Code entry needs no new redirect allowlist entry. A link-only template sends the user to CleanQuote and cannot complete the documentation sign-in from that link.

Native Google sign-in is not enabled. Supabase Google OAuth and Google ID-token exchange can create new Auth users or link unmatched identities, and CleanQuote's Auth user creation trigger can create application records. Using a separate documentation Google client proves control of a Google address but does not produce a CleanQuote access token accepted by the caller-scoped membership policy. An existing-account-only Google federation flow would require a trusted identity integration which enforces that restriction before account provisioning. No production application or Auth configuration changes are part of this release.

## First support owner

After the membership check succeeds for brandon@thecleanquote.com, the support database pins the verified CleanQuote Auth UUID and grants the initial owner membership. The binding survives staff removal and subsequent email reuse. Receiving mail gives no staff permissions. Eligible tickets submitted before the first owner sign-in are queued to the default support address. Later the directory's notification preferences control recipients.

## App-host single sign-on

The documentation login page can offer **Continue with your CleanQuote account**. The app-host issuer uses its approved identity flow, verifies the account and membership, and posts a signed assertion to the documentation callback. The portal checks its signature, issuer, exact audience, sign-in purpose, browser nonce, verified email, eligible account type, active membership, Auth user UUID, opaque business ID and one-minute validity period. The callback reads no CleanQuote tables. An atomic redemption in the dedicated documentation database exchanges the assertion for a support session with the same idle window and cap as password sign-in. The issuer receives the challenge only. The intended support destination remains in a host-only documentation cookie.

The portal uses fixed production endpoints at `https://app.thecleanquote.com/__docs-sso/start` and `https://documentation.thecleanquote.com/auth/sso/callback`. Apply the dedicated database SSO redemption migration before enabling the option. Set the public verify-only P-256 JWK in `DOCS_SSO_PUBLIC_JWK` and enable `DOCS_SSO_ENABLED=true` only after the matching app-host issuer and provider flow have passed a real account test. Keep the signing private key on the issuer. The issuer's HTML form posts with a strict-origin referrer policy so the browser supplies its exact origin. The form must post from the app hostname itself. The portal rejects missing or opaque origins.

The existing email/password entry remains available. Disabling `DOCS_SSO_ENABLED` removes the SSO choice and stops redemption. Key changes require coordinated issuer and portal releases. Existing portal sessions expire independently.
