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

Email/password works with existing confirmed CleanQuote accounts. The portal denies a first-factor-only credential for a user with verified MFA factors. The current login UI cannot complete a second-factor challenge.

## Existing Google accounts

The optional email-code flow uses the same CleanQuote account. It requests a code only on the user's explicit submission and sets create_user to false. It verifies the code directly against the Auth service. To enable the option, confirm the existing production Magic Link email template includes the numeric Token variable and SMTP delivers to customer addresses, then set CLEANQUOTE_EMAIL_OTP_ENABLED=true on the documentation Worker. Code entry needs no new redirect allowlist entry. A link-only template sends the user to CleanQuote and cannot complete the documentation sign-in from that link.

Native Google sign-in is not enabled. Supabase Google OAuth and Google ID-token exchange can create new Auth users or link unmatched identities, and CleanQuote's Auth user creation trigger can create application records. Using a separate documentation Google client proves control of a Google address but does not produce a CleanQuote access token accepted by the caller-scoped membership policy. An existing-account-only Google federation flow would require a trusted identity integration which enforces that restriction before account provisioning. No production application or Auth configuration changes are part of this release.

## First support owner

After the membership check succeeds for brandon@thecleanquote.com, the support database pins the verified CleanQuote Auth UUID and grants the initial owner membership. The binding survives staff removal and subsequent email reuse. Receiving mail gives no staff permissions. Eligible tickets submitted before the first owner sign-in are queued to the default support address. Later the directory's notification preferences control recipients.

## App-host single sign-on

The documentation login page can offer **Continue with your CleanQuote account**. The app-host issuer uses its approved identity flow, verifies the account and membership, and posts a signed assertion to the documentation callback. The portal checks its signature, issuer, exact audience, sign-in purpose, browser nonce, verified email, eligible account type, active membership, Auth user UUID, opaque business ID and one-minute validity period. The callback reads no CleanQuote tables. An atomic redemption in the dedicated documentation database exchanges the assertion for a 15-minute support session. The issuer receives the challenge only. The intended support destination remains in a host-only documentation cookie.

The portal uses fixed production endpoints at `https://app.thecleanquote.com/__docs-sso/start` and `https://documentation.thecleanquote.com/auth/sso/callback`. Apply the dedicated database SSO redemption migration before enabling the option. Set the public verify-only P-256 JWK in `DOCS_SSO_PUBLIC_JWK` and enable `DOCS_SSO_ENABLED=true` only after the matching app-host issuer and provider flow have passed a real account test. Keep the signing private key on the issuer. The issuer's HTML form posts with a strict-origin referrer policy so the browser supplies its exact origin. The form must post from the app hostname itself. The portal rejects missing or opaque origins.

The existing email/password entry remains available. Disabling `DOCS_SSO_ENABLED` removes the SSO choice and stops redemption. Key changes require coordinated issuer and portal releases. Existing portal sessions expire independently.
