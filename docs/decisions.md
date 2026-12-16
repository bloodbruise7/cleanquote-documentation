# Decision log

These decisions are settled. Each entry gives the context, the decision, its consequences and how to reverse it. Agents must not reopen a decision in code without the owner ([AGENTS.md](../AGENTS.md#hard-rules)). Add a new dated entry when the owner decides something, and mark the entry it replaces as superseded rather than deleting it. Items still waiting on the owner are under [Open items](#open-items). How the build differs from the original blueprint is in [blueprint-delta.md](blueprint-delta.md).

All entries below date from the launch build on 2026-12-07, when an orchestrator merged about 25 reviewed agent branches into `build/support-portal`.

## Platform and boundaries

### 2026-12-07: A standalone help center with its own database; production CleanQuote is hands-off

- **Context.** The help center needs private storage (sessions, tickets, vectors, gaps). A mistake must never reach the production CleanQuote application, which the business runs on.
- **Decision.**
  - The help center is a separate repository and Worker with a dedicated Supabase project, `dipqlymqsddvswjvmypk`.
  - The production project `jdkwdtpcodpycloktvyy`, app.thecleanquote.com and the app repository are read-only to this project.
  - The owner approved these production touches, and only these:
    - the sign-in calls (password grant, `GET /auth/v1/user`, the caller-scoped `profiles` read, `POST /auth/v1/logout?scope=local`);
    - the OAuth 2.1 server toggle with Authorization Path `/__docs-sso/consent` (done, inert, zero clients);
    - registering one documentation OAuth client (pending);
    - deploying the SSO Worker route `app.thecleanquote.com/__docs-sso/*` (pending);
    - one labeled SendGrid acceptance test.
- **Consequences.**
  - Storage code ([lib/db.ts](../lib/db.ts), [lib/brain-index-worker.mjs](../lib/brain-index-worker.mjs), [lib/ops-retention.mjs](../lib/ops-retention.mjs)) refuses any project URL but the documentation project.
  - Production endpoints are pinned in [lib/auth-membership.ts](../lib/auth-membership.ts).
  - Product facts for guides come from a read-only clone of the app.
- **How to reverse.** Not reversible by an agent. Any new production touch needs a fresh, explicit owner approval, recorded here.

### 2026-12-07: One Cloudflare Worker running OpenNext, not Pages plus Workers

- **Context.** The blueprint named Cloudflare Pages + Workers. The app needs server routes, a launch gate in front of every request including static assets, a cron, rate-limit bindings and version metadata.
- **Decision.**
  - One Worker, `cleanquote-documentation`, serves everything. [worker.mjs](../worker.mjs) wraps the OpenNext build, and assets run Worker-first.
  - The custom domain is `documentation.thecleanquote.com`.
  - `workers_dev` and `preview_urls` are off. `keep_vars` is `true`.
- **Consequences.**
  - The account must be on Workers Paid; see [Open items](#open-items).
  - The gzipped bundle is checked against a 2.9 MiB budget.
  - Deploys come from Workers Builds on `main`.
- **How to reverse.** A different host means rewriting the gate, cron and bindings. Not planned.

### 2026-12-16: Guide content and index chunks live in Workers static assets, not the Worker bundle

- **Context.** With the default `"dummy"` incremental cache and a static `import` of `.open-next/docs-index.json`, the Worker bundle scaled by roughly 10–11 KiB gzip per guide (compiled MDX bundled twice into `handler.mjs` across SSR and route graphs, duplicated frontmatter/source chunks, and the full chunk manifest). At ~141 guides the bundle reached 2.85 MiB gzip against the settled 2.9 MiB budget.
- **Decision.** Keep the 2.9 MiB gzip budget unchanged and keep `run_worker_first: true` so the launch gate still runs before every request and asset:
  - Configure [open-next.config.ts](../open-next.config.ts) with `@opennextjs/cloudflare`'s `staticAssetsIncrementalCache` and `enableCacheInterception: true`, and mark `app/docs/[[...slug]]/page.tsx` `dynamic = 'force-static'` with `dynamicParams = false`.
  - In [scripts/build-worker.mjs](../scripts/build-worker.mjs), run `next build`, verify `/`, `/docs/[[...slug]]`, `/api/search` and `/sitemap.xml` are prerendered, temporarily stub those four routes' server trace/entry files while `opennextjs-cloudflare build --skipNextBuild` runs (restoring `.next/` afterward), populate `.open-next/assets/cdn-cgi/_next_cache` via `opennextjs-cloudflare populateCache local`, and assert zero `_mdx_` chunks enter the server bundle.
  - Split `scripts/brain-sync.mjs --manifest` output into chunkless `.open-next/docs-index-meta.json` (imported by [worker.mjs](../worker.mjs) for `X-Docs-Manifest` and `X-Docs-Build`) plus Worker-only `.open-next/assets/cdn-cgi/docs-index.json` (loaded lazily from `env.ASSETS` by [lib/brain-index-worker.mjs](../lib/brain-index-worker.mjs) only when `need_manifest` or `work`, verified by SHA-256) and `.open-next/assets/cdn-cgi/docs-pages.json` (read by [lib/doc-pages.ts](../lib/doc-pages.ts) for `/api/tickets/gaps` article-existence validation instead of importing `@/lib/source`).
  - In [worker.mjs](../worker.mjs) and [lib/worker-static.mjs](../lib/worker-static.mjs), reject external requests to those internal `cdn-cgi` artifacts—including via the unused Pages Router `/_next/data/*` rewrite path or `/_next/image` / `/cdn-cgi/image` source parameters—with 404 (after the launch gate), block `cdn-cgi/docs-index.json` on the `ASSETS` binding passed to `app.fetch` (only `scheduled()` may read it), restrict the four static-only routes to `GET`/`HEAD` (405 otherwise), strip unused Next.js cache-bypass headers and all cookies on static-only routes (so OpenNext's substring preview-cookie check cannot bypass static assets), and return 503 ("temporarily unavailable", `Cache-Control: no-store`) if a prerendered asset is missing or errors.
- **Consequences.**
  - Guide prose, compiled MDX, and index chunk bodies add zero bytes to the Worker script; only tiny route-list metadata in Next.js's `prerender-manifest.json` grows with guide count.
  - Prerendered guide pages and `/api/search` are served from `ASSETS` via OpenNext's cache interceptor instead of re-rendering per isolate. Workers Builds still runs `npm run build:worker` and `npx wrangler deploy` with no dashboard changes.
  - Because `staticAssetsIncrementalCache` is read-only and the four routes are stripped from the Worker bundle, they cannot use runtime ISR revalidation or Server Actions; if a new route imports `@/lib/source`, it must be either prerendered and added to `STATIC_ONLY_ROUTES` or switched to read from `ASSETS`.
- **How to reverse.** Restore the default `defineCloudflareConfig()`, remove `scripts/build-worker.mjs` and the `ASSETS` manifest split, and import the full manifest and `@/lib/source` directly (subject to the Worker bundle budget).

### 2026-12-07: `fetch_redirect_error` is a required compatibility flag

- **Context.** All outbound calls use `fetch(..., { redirect: 'error' })`, so an unexpected redirect fails closed. Without the flag, workerd throws on that option, and every database, auth and email call returned 503. That bug is why the index never published before it was found.
- **Decision.** `wrangler.jsonc` and `sso/wrangler.jsonc` both list `fetch_redirect_error`. The main `wrangler.jsonc` has a comment explaining why.
- **Consequences.** If someone removes the flag, everything that talks to the network returns 503 or "temporarily unavailable".
- **How to reverse.** Don't. Removing it would also mean removing `redirect: 'error'` everywhere, which weakens a security check.

### 2026-12-07: Keep GitHub Actions usage low

- **Context.** The owner wants few Actions runs.
- **Decision.**
  - There is one path-aware workflow, [ci.yml](../.github/workflows/ci.yml), with a single check named `ci`. It skips draft PRs and has no run on push to `main`.
  - [scripts/ci-scope.mjs](../scripts/ci-scope.mjs) runs only the suites that the changed paths need.
  - Workers Builds runs `npm run verify` before every deploy from `main`.
  - Local `npm run verify` and `npm run test:db` are the main gate.
- **Consequences.** README/docs-only and SQL-only PRs do not run `npm run verify` in CI. Agents must run it locally.
- **How to reverse.** Add paths to the app scope in `ci-scope.mjs`, or add triggers, only with the owner's approval.

## Search and the assistant

### 2026-12-07: Fumadocs static keyword search instead of Pagefind

- **Context.** The blueprint named Pagefind. Fumadocs ships a static search index for its own source, which works inside the OpenNext Worker without a post-build crawl of exported HTML.
- **Decision.**
  - `/api/search` exports the Fumadocs index once (`staticGET`, `revalidate = false`), and both search UIs search it in the browser.
  - Semantic results are added after a 600 ms pause when a query has no keyword page hits or has 3 or more words.
- **Consequences.**
  - Typing costs no Worker requests.
  - On the server, the index is rebuilt once per isolate (the OpenNext default cache) rather than served from static assets.
- **How to reverse.** Swap the route and the search components. No data migration is involved.

### 2026-12-07: Gemini models `gemini-embedding-2` and `gemini-3.5-flash-lite`

- **Context.** The blueprint named `text-embedding-004` and `gemini-2.5-flash`. The provider's model list on 2026-12-07 included both newer models.
- **Decision.**
  - Embeddings use `gemini-embedding-2` at 768 dimensions, with task-prefixed inputs (input format `docs-input-v2`): documents as `title: … | text: …`, searches as `task: search result | query: …`, assistant questions as `task: question answering | query: …`.
  - Answers use `gemini-3.5-flash-lite` with a strict JSON schema and temperature 0.
  - Both names are committed `wrangler.jsonc` vars.
- **Consequences.** Changing the embedding model or input format builds a separate index; the two are never mixed.
- **How to reverse.** Change the var in a PR. The cron re-embeds into a new index and switches when complete.

### 2026-12-07: The index is published by the deployed Worker's cron, blue/green

- **Context.** The blueprint had a build-time sync script writing to the database. A build should not hold database or Gemini secrets, and readers should never see a half-built index.
- **Decision.**
  - `npm run build:worker` writes a manifest (`.open-next/docs-index.json`) from the MDX. The deployed Worker stamps its hash on every request.
  - The 5-minute cron embeds missing chunks into `docs_vector_cache` and switches the published revision atomically once every chunk is ready.
  - Each tick logs one `docs-index` JSON line.
- **Consequences.**
  - A guide reaches keyword search at deploy time and semantic search one or two ticks later.
  - Rollbacks within 14 days reuse cached vectors.
- **How to reverse.** Not recommended. The publication functions are in `20261208040000_index_publication.sql`.

### 2026-12-07: The assistant answers only with verified quotes; the cutoff is 0.55

- **Context.** The blueprint used a 0.72 similarity threshold and free-form streamed answers with links. Free-form answers can invent steps, and the blueprint's threshold was set for a different embedding model.
- **Decision.**
  - Up to six passages scoring at least `SIMILARITY_CUTOFF = 0.55` ([lib/brain-answer.ts](../lib/brain-answer.ts)) go to the model.
  - It must return at most 3 sentences and 1 to 3 verbatim quotes. A quote needs at least 8 characters and at least 4 letters or digits ([lib/brain-grounding.ts](../lib/brain-grounding.ts)).
  - The answer is shown only when at least one quote verifies against the passages, and every citation points to a guide heading.
  - Otherwise the assistant declines (`no_match` or `model_declined`), records a gap and offers a ticket.
- **Consequences.**
  - Some answerable questions are declined rather than risk a wrong answer.
  - The cutoff is provisional until a live evaluation runs (see [Open items](#open-items)).
- **How to reverse.** Change the constant after `node scripts/brain-eval.mjs` runs with a real key, with the owner's approval.

### 2026-12-07: Assistant and search spend limits are enforced in SQL

- **Context.** The blueprint suggested 30 messages per user per hour in KV or Upstash. Spend also has to be bounded globally, including anonymous semantic search.
- **Decision.**
  - Assistant: 30 per user per UTC hour, 150 per business per UTC day, and globally 45 per minute and 1,500 per UTC day.
  - Semantic search: globally 90 per minute and 5,000 per UTC day, plus 20 per minute per client network through the `SEMANTIC_RATE_LIMITER` binding (keyed by a hash of the network).
  - The per-user and per-business quota is taken before the global budget. A turn the global budget refuses has still spent the user's quota. This is deliberate: it bounds retries.
- **Consequences.** No KV or Upstash dependency. The counters live in the documentation database and are swept after 7 idle days.
- **How to reverse.** Change the constants in a new migration (they are in `20261208030000_assistant_limits.sql`).

## Sign-in and access

### 2026-12-07: Password sign-in against CleanQuote Auth plus a caller-scoped membership read, instead of a shared-secret JWT

- **Context.** The blueprint proposed a `DOCS_SSO_SECRET` shared between the app and the docs, with a JWT minted by the app. That needs a production app change and a long-lived shared secret.
- **Decision.**
  - The browser sends the password straight to CleanQuote Auth.
  - The documentation callback verifies the token, then makes one caller-scoped `profiles` read with the publishable key and the user's own token.
  - It then revokes that CleanQuote session with `POST /auth/v1/logout?scope=local` on every exit, and issues its own session cookie.
- **Consequences.**
  - No production code or secret changes are needed for launch.
  - **The logout scope must stay `local`**: global would sign the user out of CleanQuote on every device.
  - Users type their password once on the help center.
- **How to reverse.** The SSO bridge (below) is the planned password-free option.

### 2026-12-07: Documentation sessions last 60 minutes idle and 8 hours at most

- **Context.** The blueprint had a 7-day cookie. Removing someone in CleanQuote takes effect here only at their next sign-in.
- **Decision.**
  - A session ends after 60 minutes without a request and never later than 8 hours after sign-in. This applies to customers and staff alike.
  - The values live once in SQL (`20261208020000_portal_session_sliding.sql`) and are mirrored in `lib/auth.ts`; a test fails on drift.
  - The cookie is `__Host-cq-support`, and the database stores only its hash.
- **Consequences.** Revocation latency is at most 8 hours. Signing out of the help center is immediate.
- **How to reverse.** Change both constants together in a new migration.

### 2026-12-07: Only CleanQuote business members get support; no help for anyone else

- **Context.** Support and the assistant cost money and expose a business's own tickets.
- **Decision.**
  - Accepted account types are `customer_admin`, `office_assistant`, `child_user`, `platform_admin` and `ultimate_super_admin`, each for its own business.
  - Customers, cleaners, unknown types, missing rows and accounts without an active business get no session. A person who cannot sign in gets no help from the site, by design.
  - Customer access always checks the verified user **and** the business.
- **Consequences.** There is no public contact form.
- **How to reverse.** An owner decision; it would need a new unauthenticated intake path with its own abuse controls.

### 2026-12-07: Platform accounts: member with a business, staff-only without one

- **Context.** The owner's own account is a platform account, and platform accounts may legitimately have no business. Before this change the owner could not sign in, so nobody could reach `/admin`.
- **Decision.**
  - A platform account with a business is an ordinary member of that business.
  - Without a business it gets a **staff-only session**: password sign-in only, accepted only if `support_staff` already lists that Auth user under the same email (trigger `portal_session_tenant_guard`). Customer pages treat it as signed out.
  - The owner address `brandon@thecleanquote.com` bootstraps on first sign-in (`support_bootstrap`) and is pinned in `support_owner_binding`. A later account that reuses the email cannot take ownership. *In practice the owner was bound by hand instead: see [2026-12-07: The owner was bound by hand to their CleanQuote admin account](#2026-12-07-the-owner-was-bound-by-hand-to-their-cleanquote-admin-account).*
- **Consequences.** `platform_admin` is admitted exactly like `ultimate_super_admin`. See [Open items](#open-items).
- **How to reverse.** Edit the role lists named in Open items.

### 2026-12-07: Accounts with a verified second factor cannot sign in yet

- **Context.** The password grant yields an `aal1` token. The login page cannot run a TOTP challenge.
- **Decision.** Sign-in refuses an account with a verified factor and says it uses two-step verification. The "TOTP in docs login" spec is deferred.
- **Consequences.** The app has no enrollment UI, so this likely affects nobody.
- **How to reverse.** Implement the deferred spec (an `aal2` challenge in the login page).

### 2026-12-07: Single sign-on bridge built and off at launch

- **Context.** "Continue with your CleanQuote account" avoids the password step. It needs an OAuth client in production Auth and a Worker on the app's hostname.
- **Decision.**
  - The code is complete: [sso/](../sso), `/auth/sso/*` and `20261207205000_sso_redemption.sql`.
  - It stays off at launch (`DOCS_SSO_ENABLED` unset). Before enabling it, all of these must happen:
    1. apply the SSO migration (it is in go-live step 2);
    2. register the one OAuth client;
    3. confirm the Pages versus Worker route precedence on the zone, then deploy `sso/` to its route;
    4. set `DOCS_SSO_PUBLIC_JWK`;
    5. run a real-account test that confirms `GET /auth/v1/user` still accepts the bridge's OAuth token. The server-side second-factor check depends on that, and it fails **closed**.
- **Consequences.** Password sign-in is the only path at launch. SSO never creates a staff-only session.
- **How to reverse.** Unset `DOCS_SSO_ENABLED` to turn it off again at any time.

### 2026-12-07: Email-code sign-in is off

- **Context.** Supabase's default mailer would send the codes, but CleanQuote sends its auth mail through its own SendGrid function. Turning codes on needs production SMTP and template changes.
- **Decision.** `CLEANQUOTE_EMAIL_OTP_ENABLED` stays unset.
- **Consequences.** Google-only users are told how to set a password in CleanQuote.
- **How to reverse.** Only after approved production mail changes; see [portal-sign-in.md](portal-sign-in.md).

## Tickets and email

### 2026-12-07: Tickets start from the assistant

- **Context.** The blueprint makes ticketing the step after the assistant fails. The owner's handoff notes describe tickets as also openable directly, but the code does not allow it.
- **Decision (as built).**
  - A ticket is created only from the user's own saved conversation whose `escalation_allowed` is true. That flag is set when the assistant declines or the user gives a thumbs-down.
  - `/api/tickets` returns `ask_first` without a conversation, and `support_tickets.conversation_id` is `not null`.
  - The server verifies Turnstile (action `support_ticket`, the docs hostname) and caps each business at 5 active tickets.
- **Consequences.**
  - Every ticket carries its transcript and search history.
  - A customer whose question the assistant answered (even wrongly) must give a thumbs-down to escalate.
  - Whether direct tickets are wanted is in [Open items](#open-items).
- **How to reverse.** Allow a null conversation in the route and in a new migration (relax `conversation_id`), and add a direct-ticket entry in the UI.

### 2026-12-07: Ticket statuses, priority and customer actions

- **Context.** The blueprint had `open`, `waiting_on_user`, `resolved` and `closed`.
- **Decision.**
  - Statuses are `open`, `waiting` and `resolved`. "Closed by the customer" is `resolved` with `closed_by = 'customer'`.
  - Priority (`low`, `normal`, `high`, `urgent`) is staff-only.
  - Customers can close their own ticket and reopen it within 30 days. A reopen counts toward the 5-active cap and the 20-messages-per-hour customer throttle.
  - Ticket creation itself is not counted in that throttle; Turnstile, the active cap and the assistant limits bound it.
- **Consequences.** There is one terminal state. The staff queue orders by priority, then by most recent update.
- **How to reverse.** New migration plus UI changes.

### 2026-12-07: Email From the sending subdomain, Reply-To the owner

- **Context.** SendGrid authenticates `sending.thecleanquote.com` and `app.thecleanquote.com`, not the root domain, so a root-domain From address would be rejected. The SendGrid account is shared with the app's tenant mail.
- **Decision.**
  - From is "CleanQuote Support" `<support@sending.thecleanquote.com>`. Reply-To is `brandon@thecleanquote.com`. Both are committed vars.
  - Staff alerts include the ticket number, subject, an escaped excerpt of the latest message truncated to 1,000 characters, and the business ID.
  - Customer emails never include ticket text. They state the event, link to sign in, and say that replying by email does not add to the ticket. *Superseded for the ticket-received email by [2026-12-07: The ticket receipt email shows customers their own ticket](#2026-12-07-the-ticket-receipt-email-shows-customers-their-own-ticket).*
- **Consequences.** Email replies reach the owner's inbox, not the ticket. Help-center tests must stay rare and controlled.
- **How to reverse.** Authenticate another domain in SendGrid, then change the vars in a PR.

### 2026-12-07: The ticket receipt email shows customers their own ticket

- **Context.** After launch, the owner asked that a customer who opens a ticket receive a summary of it by email, in a polished HTML format, and that every email from the help center use the HTML template.
- **Decision.**
  - Every email the help center sends, staff alerts and customer emails alike, uses one branded HTML template (navy header, orange accent, summary table, button to the ticket), alongside the plain-text part.
  - The customer "received" email is a branded receipt with the ticket number, subject, status, submission date and the customer's first message (escaped, at most 2,000 characters). The subject line carries the ticket subject.
  - The receipt shows the submission **date only**, as the US Eastern calendar day. The owner chose this after review: a UTC time meant little to customers, and a UTC date reads as the next day for a ticket opened on a US evening.
  - Every "received" email, the receipt and the content-free fallback, promises a reply time: "We usually reply within 1 business day." The owner set this on 2026-12-07; change `CUSTOMER_REPLY_EXPECTATION` in [lib/ticket-email.ts](../lib/ticket-email.ts) if the commitment changes.
  - The template wraps its 600px card in an Outlook-only fixed-width table, because desktop Outlook for Windows ignores `max-width`.
  - It is filled in only when the ticket's `customer_email`, the signed-in address that opened it, equals the recipient. Otherwise it falls back to the content-free email.
  - All other customer events stay content-free.
  - No customer email ever carries the business ID, the assistant transcript or taxonomy, or staff reply text.
- **Consequences.** The customer's own words now pass through SendGrid to their own inbox, as staff alerts already do for the owner.
- **How to reverse.** Make `loadContext` in [app/api/tickets/drain/route.ts](../app/api/tickets/drain/route.ts) return `{}` for `received`; the renderer then sends the content-free version.

### 2026-12-07: Outbox, coalescing and retries

- **Context.** Bursts of ticket activity should not flood inboxes, and a lost provider response must not cause a blind resend.
- **Decision.**
  - Email is queued in `support_notifications` in the same transaction as the ticket action.
  - At most one pending email exists per recipient per ticket. Later events fold into it, and `assigned` is never downgraded, including on retry paths.
  - HTTP 429 and 5xx retry with backoff, up to 8 attempts. A lost response becomes `unknown` and is never resent automatically.
  - The drain runs only when live.
- **Consequences.** The owner reconciles `failed` and `unknown` rows in `/admin/settings`. **Retry delivery** on an `unknown` row can double-send.
- **How to reverse.** New migration.

## Documentation gaps (Tier 4)

### 2026-12-07: Owner-approved, sanitized gaps; agents never touch the database

- **Context.** The blueprint gave agents service-role database tools. Gap evidence comes from private conversations and tickets.
- **Decision.**
  - Staff triage gaps. Only the **bound owner** approves one for agents, by writing a generalized question, optional sanitized notes and commit-pinned evidence references. The owner can also revoke an approval or reopen a closed PR.
  - A blocking privacy guard ([lib/gap-sanitize.ts](../lib/gap-sanitize.ts)) runs at approval and again before a claimed gap leaves the server. Staff triage notes never leave the system.
  - Agents use the zero-dependency stdio MCP server [scripts/doc-gaps-mcp.mjs](../scripts/doc-gaps-mcp.mjs), which calls only `/api/ai/gaps` with `DOCS_GAP_AGENT_TOKEN`. A claim is a 2-hour lease.
- **Consequences.**
  - No database credentials leave the Worker.
  - Agents see only what the owner wrote.
  - Every PR URL must be in `bloodbruise7/cleanquote-documentation`.
- **How to reverse.** Not recommended. Widening what agents receive means changing the guard and the endpoint.

## Launch, operations and defaults

### 2026-12-07: Launch scope: full ticketing and a handful of guides

- **Context.** The blueprint listed 30 starter articles. Each guide must be verified against the app source.
- **Decision.**
  - Launch with all four tiers working and 8 verified guides plus a getting-started index.
  - The rest of the 30-article map is a backlog in [content-program.md](content-program.md), to be filled through the gap queue and reviewed PRs.
- **Consequences.** Early assistant declines become the content backlog.
- **How to reverse.** Add guides at any time; no code change is needed.

### 2026-12-07: Launch gate, preview and security headers

- **Context.** The site must be testable on its real domain before launch without being public or indexed.
- **Decision.**
  - While `PORTAL_LIVE` is anything but `true`, every route, asset and API returns 503 with `noindex` and the email drain is off.
  - A request is admitted with the `X-Docs-Preview` header, or with the `__Host-docs-preview` cookie from `POST /__preview`. The cookie form needs a secret of at least 32 characters; the cookie is an HMAC over an expiry, valid 8 hours.
  - Security headers go on every response.
  - `PORTAL_LIVE` is a committed var, so it changes only through a reviewed PR (`keep_vars: true` keeps other dashboard variables).
- **Consequences.** The go-live flip is a PR. Rollback is a revert or a Worker version rollback.
- **How to reverse.** Revert the `PORTAL_LIVE` commit.

### 2026-12-07: Site opened (PORTAL_LIVE=true)

- **Context.** After the build deployed gated, the owner asked to make documentation.thecleanquote.com live and sign in there.
- **Decision.** `PORTAL_LIVE` is committed as `"true"`. The staged walkthrough (go-live step 8) happens on the live site instead of behind the preview cookie.
- **Consequences.**
  - The public sees the guides; sign-in, the assistant and tickets are open to CleanQuote business members.
  - The scheduler sends ticket email. No ticket or notification existed at the flip.
  - The owner binding was planned for the owner's first `/admin` sign-in. It was made by hand instead (next entry).
- **How to reverse.** Revert the change in a pull request, or roll back under **Deployments** in an emergency ([go-live step 12](operator-release.md#go-live-checklist)).

### 2026-12-07: The owner was bound by hand to their CleanQuote admin account

- **Context.** The code bootstraps the support owner from `brandon@thecleanquote.com` at first sign-in. The owner has no CleanQuote account at that address. Their only CleanQuote admin account uses a different address, which stays out of this public repository.
- **Decision.** At the owner's request, after that account had signed in once, an operator inserted two rows by hand in the documentation project `dipqlymqsddvswjvmypk`: its `support_owner_binding` row, and a `support_staff` row with role `owner`.
- **Consequences.**
  - Because a binding exists, `support_bootstrap` is inert, and `support_recipient_emails` no longer falls back to `brandon@thecleanquote.com`.
  - Staff ticket alerts go to the bound owner's address and to any staff who opt in under **Support settings**.
  - `brandon@thecleanquote.com` is only the email Reply-To.
  - The owner sign-in check in [go-live step 8](operator-release.md#go-live-checklist) was met this way.
  - On the owner's machine, the bound address and other private details are in the gitignored `CLAUDE.local.md` ([project map](../AGENTS.md#project-map-which-repository-account-and-project-to-use)).
- **How to reverse.** Only with the owner's approval: replace the binding and the owner's `support_staff` row in the documentation project.

### 2026-12-07: Admin surfaces

- **Context.** The blueprint had `/admin`, `/admin/tickets`, `/admin/settings` and `/admin/doc-gaps`, protected by checking the session email.
- **Decision.**
  - Staff are identified by CleanQuote Auth user ID, and the session email must match the directory row.
  - `/admin` (staff) holds the queue, with ticket detail at `?ticket=`; `/admin/tickets/<id>` redirects there.
  - `/admin/settings` (owner role) holds the staff directory, alert recipients, recent sign-ins and delivery reconciliation.
  - `/admin/doc-gaps` is for staff, with owner-only approval.
  - `/admin/status` is for the bound owner only.
- **Consequences.** To enroll a person, they sign in once and the owner adds them from **Recent portal sign-ins** or by their user ID.
- **How to reverse.** UI-level changes.

### 2026-12-07: Data retention

- **Context.** The documentation project should not grow without bound, but support history matters.
- **Decision.** A daily sweep at 09:20 UTC deletes:
  - vectors unused for 14 days;
  - `accepted` and `cancelled` notifications after 90 days;
  - assistant quota counters idle for 7 days;
  - sessions expired more than a day earlier.

  It deletes at most 500 rows per category per run. Conversations, tickets, replies and gaps are **kept**.
- **Consequences.** "Recent portal sign-ins" covers only about one day.
- **How to reverse.** Change `docs_retention_sweep()` in a new migration.

### 2026-12-07: Presentation defaults

- **Context.** The site should look like part of CleanQuote.
- **Decision.**
  - The header has the help-center items plus "Back to CleanQuote", and switches to the mobile menu below 1040 px.
  - The footer has the marketing site's legal links.
  - OG tags are text-only, and the favicon was recreated.
- **Consequences.** There are no OG images.
- **How to reverse.** Edit [components/site-header.tsx](../components/site-header.tsx), [lib/site-links.ts](../lib/site-links.ts) and the layout metadata.

## Open items

Each needs the owner or an operator. None blocks the code from being merged.

| Item | Why it is open | Next action |
| --- | --- | --- |
| Direct tickets | The handoff notes say tickets can be opened directly; the code requires an assistant conversation (see [Tickets start from the assistant](#2026-12-07-tickets-start-from-the-assistant)). An unavailable assistant still saves a declined turn that can escalate, so outages do not block support. The one dead end: once a business reaches its 150 assistant messages for the UTC day, a member with no escalatable conversation that day cannot open a ticket until the next day. | Owner confirms which is wanted. If direct tickets are wanted, file a spec. |
| `platform_admin` admission | It is admitted like `ultimate_super_admin`; the owner may want only `ultimate_super_admin`. | If so, remove `platform_admin` from `tenantRoles` and `platformRoles` in [lib/auth-membership.ts](../lib/auth-membership.ts) and from `roles` in [lib/auth-sso.ts](../lib/auth-sso.ts), and update the tests. |
| Similarity cutoff | 0.55 is provisional. | Operator runs `node scripts/brain-eval.mjs` with a real key (owner approval), then decides. |
| Credential rotation | Done on December 7, 2026: a new Workers Builds token, and a new mail-send-only SendGrid key on the Worker. Still open: delete the old SendGrid key "CleanQuote Documentation", and rotate the CleanQuote app's MCP operator token (prefix `cq_op_`). That token belongs to the production app's MCP endpoint, not to this Worker, so the owner rotates it in CleanQuote. | Owner. |
| Workers plan and build settings | The Free plan's 10 ms CPU limit won't run OpenNext; the Workers Builds settings are "pending operator check". | Confirm Workers Paid and the [Workers Builds settings](operator-release.md#workers-builds-configuration). |
| npm install scripts | npm 11 warns that `esbuild` and `workerd` scripts are not covered by `allowScripts`. | If a Workers Builds install fails, approve them in a PR. |
| Rate-limit namespaces | `41001` and `41002` are account-wide. | Confirm no other Worker in the account uses them. |
| SSO prerequisites | See [Single sign-on bridge](#2026-12-07-single-sign-on-bridge-built-and-off-at-launch). | Owner schedules them. |
| App wording | The app's MCP approval page (`MCPAuthorize.jsx`) says texts go only to "customers who have opted in", but the server texts any saved number unless opted out or on Do Not Disturb. | Fix in the app repository, not here. The help-center guide is already correct. |
| Known edge cases | A browser back/forward-cache restore of a submitted ticket form can reuse its request ID, so the second send is dropped as a duplicate. **Retry delivery** on `unknown` can double-send. The keyword index is rebuilt per isolate. | Accepted for launch. |
| Deferred specs | Data-driven home and categories, TOTP in docs login, auto-resolving stale tickets, a local stack/dev harness, the live sign-in receipt (the owner does it at go-live), staged end-to-end tests. | Pick up as separate specs. |
