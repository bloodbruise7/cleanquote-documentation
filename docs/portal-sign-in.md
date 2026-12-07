# Portal sign-in

The support service runs independently from the CleanQuote application. Public documentation works before an identity provider is configured. The private ticket and assistant routes receive identity from the support session.

## Deployment dependency

Production sign-in needs a trusted issuer that can verify a CleanQuote account, its verified email, and current membership in the selected business. The implementation includes the receiving side only. Keep sign-in disabled until an issuer is available.

At the December 7, 2026 source review, CleanQuote's application login used Supabase Auth. Its public OpenID discovery endpoint advertised subject and verified email but no business membership claim. The application's MCP OAuth grants target its MCP server and grant business-data permissions. Its customer portal authenticates residential customers. Neither integration provides a documentation identity assertion. A documentation-owned broker using an authorized OIDC client would also need an authoritative support entitlement source, a revocation process, and issuer control of its private signing key.

## Configuration

Set DOCS_ORIGIN to the exact HTTPS support origin. Set DOCS_AUTH_ISSUER to the exact HTTPS issuer origin and DOCS_AUTH_START_URL to its sign-in endpoint. Supply DOCS_AUTH_PUBLIC_JWK as a JSON P-256 public key. Use separate keys for each environment. Configure the private DOCS_SUPABASE_URL and DOCS_SUPABASE_SERVICE_ROLE_KEY for the isolated documentation database.

## Handoff

1. The browser opens GET /auth/start. The portal sends a random nonce, its origin as audience, and its callback URL to the configured issuer. A five-minute secure HttpOnly host cookie binds the nonce to that browser.
2. The issuer authenticates the user, resolves their active business membership, checks email verification, and checks the audience and callback against its own registration. The issuer signs a compact ES256 JWS with protected type cq-docs+jwt. The payload contains iss, aud, iat, exp, nonce, sub, tenant_id, email, email_verified and active_member. Use immutable UUIDs for sub and tenant_id, Unix seconds for the timestamps, and booleans for the two attestations. Derive all identity and membership claims from trusted records. Maximum assertion lifetime is 120 seconds.
3. An issuer-origin browser form POSTs assertion to /auth/callback using application/x-www-form-urlencoded. The portal checks the origin, signature, audience, validity period, active membership, email verification, and browser nonce. The isolated database enforces one-time consumption. The portal issues a random secure HttpOnly host cookie with a 15-minute lifetime and stores its hash in the database.
4. A same-origin POST to /auth/logout revokes that session. The next sign-in requires a new assertion. A membership change takes effect at the next assertion, with an existing session remaining valid for at most 15 minutes unless explicitly revoked.

For key rotation, install the new public key in the portal and update the issuer's signing key together. A compromised issuer key requires revoking existing portal sessions in the isolated database. Expired session records may be removed after their creation timestamp is at least five minutes old; retaining the nonce through the handoff window prevents replay after logout.
