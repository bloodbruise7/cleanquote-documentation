# Release and operator handoff

**Launching?** Follow the [go-live checklist](#go-live-checklist) in order. The owner-only [release status page](#release-status-page) at `/admin/status` shows most of what each step asks you to confirm.

## Release snapshot · December 7, 2026

This table records the implementation and provider observations available during the launch build. Recheck the branch, applied migrations, Worker versions, domain behavior and provider receipts before advancing the release. A passing test, provider registration, staged deployment and successful customer journey are separate milestones.

| Surface | Evidence at handoff | Outstanding verification |
| --- | --- | --- |
| GitHub | [Initial portal PR #1](https://github.com/bloodbruise7/cleanquote-documentation/pull/1) targets `main` from `build/support-portal`. Earlier split checks passed on `d1a9b1c9ac90fd7ec9e036317cf51b1a169d1783`; CI is now consolidated into the single path-aware `ci` check in [.github/workflows/ci.yml](../.github/workflows/ci.yml) (non-draft PRs and `workflow_dispatch`, no duplicate `push` to `main`). | Verify the single `ci` check on the final commit (force a full run with `gh workflow run ci.yml --ref <branch>` if needed), then check merge and deployment separately. |
| Cloudflare portal | Worker `cleanquote-documentation` and the custom domain `documentation.thecleanquote.com` provisioned. The staged Worker serves a prelaunch response. Native Workers Builds repository connection, `main` trigger and Worker-scoped deploy credential were registered. | Confirm the first intended `main` build reaches the domain, inspect the deployed version and repeat the protected preview tests. |
| Supabase | Dedicated documentation project `dipqlymqsddvswjvmypk` in `us-east-1`. The first six schema migrations (through `20261207201444_support_owner_binding.sql`) applied and RLS checks passed. | Apply every later migration listed in [go-live step 2](#go-live-checklist) and confirm the applied list matches [the migrations directory](../supabase/migrations) at the release commit. |
| Gemini | The provider's model list included `gemini-embedding-2` and `gemini-3.5-flash-lite`. | Verify scheduled publication of the entire target manifest, semantic retrieval and a citation in the staged UI. A model-list response establishes availability only. |
| Sign-in | The sign-in-only core membership lookup is authorized. The portal source implements the caller-scoped membership check, the sliding documentation session (60 minutes idle, 8 hours at most) and verified owner binding. The repository contains an approved separate app-origin SSO Worker; it stays disabled at launch. | Verify a real controlled sign-in, denial after sign-out, deep-link return and correct customer/staff access. SSO has its own steps in [identity integration](portal-sign-in.md). |
| Ticket email | The SendGrid key was checked for `mail.send` scope. The account authenticates `sending.thecleanquote.com` and `app.thecleanquote.com`. The committed sender `support@sending.thecleanquote.com` is on the authenticated sending subdomain, with Reply-To `brandon@thecleanquote.com`. | Done on December 7, 2026: the one controlled acceptance ([go-live step 7](#go-live-checklist)) returned HTTP 202 with a message ID, and the owner's mailbox received it. The approved test is used up; any further send needs a fresh ask. |
| Turnstile | Ticket creation validates token success, action and hostname. | Confirm deployed widget configuration for the docs hostname with a controlled submission. |
| Publication | The owner opened the site on December 7, 2026 (`PORTAL_LIVE=true`), before the staged walkthrough: the walkthrough checks in step 8 now happen on the live site. No ticket or notification existed at the flip, so nothing queued was sent. | The owner was bound by hand ([decision](decisions.md#2026-12-07-the-owner-was-bound-by-hand-to-their-cleanquote-admin-account)). Run step 11. |

## Locations and access

- Source, branch history, pull requests and Actions are in [bloodbruise7/cleanquote-documentation](https://github.com/bloodbruise7/cleanquote-documentation). The core CleanQuote checkout is used for read-only product evidence.
- Open **Workers & Pages → cleanquote-documentation** in [Cloudflare](https://dash.cloudflare.com/). **Deployments** shows versions. **Settings** shows domains, bindings, variables and triggers. **Builds** shows repository build receipts. The [Wrangler configuration](../wrangler.jsonc) declares the portal hostname, assets, public variables, bindings and cron.
- The [dedicated documentation Supabase project](https://supabase.com/dashboard/project/dipqlymqsddvswjvmypk) owns the portal database. Confirm the project reference before using SQL Editor, project credentials or migration tooling. Core production credentials are unnecessary for documentation schema work, and nothing in this runbook writes to the production CleanQuote project `jdkwdtpcodpycloktvyy`.
- The documentation Worker and [app-origin SSO Worker](../sso/wrangler.jsonc), named `cleanquote-documentation-sso`, have separate routes and deployment lifecycles. A deploy of the documentation Worker does not deploy the bridge or the core application. Consult the [sign-in runbook](portal-sign-in.md) and the current identity implementation before changing either.

## Portal environment matrix

Each runtime setting has one storage type:

- **`wrangler.jsonc` var**: a public, reviewed value committed in [wrangler.jsonc](../wrangler.jsonc). Change it with a pull request. A deploy always applies these values, so a dashboard edit of one of them lasts only until the next deploy.
- **Secret**: an encrypted Worker secret (`npx wrangler secret put NAME --name cleanquote-documentation`, or **Settings → Variables and Secrets → Add → Secret**). Deploys never remove or change secrets. Public values that are not committed (the Turnstile site key, the CleanQuote publishable key) and optional flags are stored as secrets too, so they survive every deploy and never sit in the repository.
- **Binding**: declared in `wrangler.jsonc`, provided by Cloudflare, never a string.

`wrangler.jsonc` sets `"keep_vars": true`, so a deploy (including Workers Builds) also keeps any plaintext variable set in the dashboard that the file does not list. Prefer secrets for anything not committed: a plaintext dashboard variable is easy to forget and, with `keep_vars`, outlives its removal from the file.

Values for credentials, preview secrets, test identities, CI deploy credentials and queue tokens do not belong in this public repository. For local development use ignored local environment files and development-specific values.

| Setting | Storage | Use |
| --- | --- | --- |
| `DOCS_ORIGIN` | `wrangler.jsonc` var | Exact HTTPS portal origin used for callback origin checks, redirects and authenticated links. |
| `DOCS_SUPABASE_URL` | `wrangler.jsonc` var | Dedicated project API URL. Server accessors, the index worker and the retention sweep refuse any other project. |
| `PORTAL_LIVE` | `wrangler.jsonc` var | The exact value `true` admits public traffic and allows scheduled mail draining. Any other value keeps the launch gate closed. |
| `GEMINI_EMBEDDING_MODEL` | `wrangler.jsonc` var | Embedding model. A changed model requires its own published vector index. |
| `GEMINI_CHAT_MODEL` | `wrangler.jsonc` var | Model used by the signed-in assistant. |
| `SUPPORT_FROM_EMAIL` | `wrangler.jsonc` var | Sender on the authenticated `sending.thecleanquote.com` subdomain. [Delivery runbook](support-email.md) |
| `SUPPORT_REPLY_TO_EMAIL` | `wrangler.jsonc` var | Reply-To inbox, `brandon@thecleanquote.com`. |
| `DOCS_SUPABASE_SERVICE_ROLE_KEY` | Secret | Dedicated documentation project service key. Confers private table/RPC access. Keep it off clients and documentation agents. |
| `CLEANQUOTE_PUBLISHABLE_KEY` | Secret | Core Auth public/publishable key for the existing-account flow. Public by nature; stored as a secret so it is not committed. Membership reads use the verified caller's access token. A core service-role key is outside this integration. |
| `TURNSTILE_SITE_KEY` | Secret | Public widget key, read at runtime. Public by nature; stored as a secret so it is not committed. |
| `TURNSTILE_SECRET_KEY` | Secret | Private Siteverify secret. Configure the actual docs hostname in Turnstile. |
| `GEMINI_API_KEY` | Secret | Embedding public content, semantic query retrieval and the authenticated assistant. |
| `SENDGRID_API_KEY` | Secret | Restricted mail-send key for ticket notifications. |
| `CRON_SECRET` | Secret | Bearer secret between the Worker's own scheduler and the notification drain. Invoking the drain can send queued customer and staff mail. |
| `DOCS_PREVIEW_SECRET` | Secret | Opens the staged site ([private preview](#private-preview)). Use at least 32 random characters; the browser preview form is disabled for shorter values. |
| `DOCS_GAP_AGENT_TOKEN` | Secret | Optional. Scoped documentation-agent credential, minimum 32 characters. Enables sanitized queue claim/release/PR receipts. |
| `CLEANQUOTE_EMAIL_OTP_ENABLED` | Secret | Optional flag, unset at launch. Enable only when the existing-account email-code flow and delivery template have been verified. See the [sign-in runbook](portal-sign-in.md). |
| `DOCS_SSO_ENABLED` | Secret | Optional flag, unset at launch. See [app-origin single sign-on configuration](#app-origin-single-sign-on-configuration). |
| `DOCS_SSO_PUBLIC_JWK` | Secret | Optional. The issuer's verify-only P-256 public key, needed only when SSO is enabled. |
| `CF_VERSION_METADATA` | Binding | Version metadata. The Worker stamps the serving version id for `/admin/status`. |
| `SEMANTIC_RATE_LIMITER` | Binding | Workers Rate Limiting, 20 anonymous semantic searches per minute per client network (keyed by a SHA-256 of the address, never the address). The global database budget still applies. |
| `PREVIEW_RATE_LIMITER` | Binding | Workers Rate Limiting, 5 preview-form attempts per minute per client network. |
| `ASSETS` | Binding | Static assets served by the OpenNext Worker, including the prerendered route cache (`cdn-cgi/_next_cache`) and internal Worker-only index/page-list artifacts (`cdn-cgi/docs-index.json`, `cdn-cgi/docs-pages.json`). |
| Cloudflare build/deploy credential | Provider | Scoped build credential for this Worker, managed in Workers Builds. Keep its lifecycle separate from runtime secrets. |

The rate-limit `namespace_id` values (`41001`, `41002`) are account-wide. If another Worker in the Cloudflare account already uses one, change it here in a pull request. [tests/env-matrix.test.mjs](../tests/env-matrix.test.mjs) fails when code reads a setting this table does not list, or when a `wrangler.jsonc` variable or binding is undocumented.

### App-origin single sign-on configuration

The bridge has its own [Worker config](../sso/wrangler.jsonc), [consent client](../sso/consent.js) and [issuer](../sso/worker.mjs). Its route is limited to `app.thecleanquote.com/__docs-sso/*`. The portal receives the signed, nonce-bound one-minute assertion at `/auth/sso/callback` and exchanges it for a dedicated session. SSO stays disabled at launch; enabling it follows the [sign-in runbook](portal-sign-in.md#enabling-it).

| Setting | Storage | Owner and use |
| --- | --- | --- |
| `DOCS_SSO_ENABLED`, `DOCS_SSO_PUBLIC_JWK` | Secret | Documentation Worker. The exact flag `true` and verify-only P-256 public JWK enable the option for the configured production docs origin. |
| `CLEANQUOTE_PUBLISHABLE_KEY`, `CLEANQUOTE_OAUTH_CLIENT_ID` | Secret | App-origin Worker. Public core Auth key and the explicitly registered OAuth client identity. Confirm redirect and consent destinations before enabling the portal option. |
| `CLEANQUOTE_OAUTH_CLIENT_SECRET` | Secret | App-origin Worker, only if the registered client requires client authentication. |
| `DOCS_SSO_PRIVATE_JWK` | Secret | App-origin Worker. The matching public key goes to the docs receiver. Keep the signing private key solely on the issuer. |
| `SSO_ASSETS` | Binding | App-origin Worker's consent page assets. |

For an authorized bridge deployment, build its local consent assets with `node sso/build.mjs`, verify the bundle with `npx wrangler deploy --config sso/wrangler.jsonc --dry-run`, and deploy with `npx wrangler deploy --config sso/wrangler.jsonc`. Check this Worker's own deployment and exact path binding. The app's other routes remain owned by their existing deployment. See [identity integration](portal-sign-in.md).

## Workers Builds configuration

Verify these settings in **Cloudflare Dashboard → Workers & Pages → cleanquote-documentation → Settings → Build** before relying on automatic production deploys from `main`. Change build or deploy pipeline logic through `package.json` in a pull request rather than editing ad-hoc commands in the Cloudflare dashboard.

| Setting | Expected value | Notes | Last verified |
| --- | --- | --- | --- |
| Build command | `npm run build:worker` | Runs [scripts/build-worker.mjs](../scripts/build-worker.mjs): `next build`, `opennextjs-cloudflare build --skipNextBuild` (excluding the 4 prerendered-only routes so compiled MDX stays out of the Worker script), `opennextjs-cloudflare populateCache local` (copying prerendered `.cache` files into `.open-next/assets/cdn-cgi/_next_cache`), and `scripts/brain-sync.mjs --manifest` (writing chunkless `.open-next/docs-index-meta.json` for `worker.mjs` plus `.open-next/assets/cdn-cgi/docs-index.json` and `docs-pages.json`). The metadata also records the build commit from `WORKERS_CI_COMMIT_SHA` for `/admin/status`. | Observed 2026-12-07: the dashboard runs `npm run verify && npm run build:worker` (the `build:cloudflare` script). That also gates every deploy on `verify`, so either placement is fine. |
| Deploy command | `npm run verify && npx wrangler deploy` | Must run `npm run verify` before `wrangler deploy` (equivalent to `npm run deploy:cloudflare`) so every production deploy from `main` is gated on type checks, tests, MDX index validation, and the public safety scan. `keep_vars` in `wrangler.jsonc` keeps dashboard-only plaintext variables; secrets are never changed by a deploy. | Observed 2026-12-07: `npx wrangler deploy` (with `verify` in the build command instead). |
| Production branch | `main` | Only merged commits on `main` deploy to `documentation.thecleanquote.com`. | Verified 2026-12-07: `main`, repository `bloodbruise7/cleanquote-documentation`. |
| Non-production branch builds | `OFF` (Disabled) | Keeps branch/PR preview builds off; PR verification runs in GitHub Actions (`ci`). | Pending operator check (2026-12-07) |
| Root directory | `/` | Repository root. | Verified 2026-12-07. |
| Node.js version | `24` | Confirm `.node-version` is honored or set `NODE_VERSION=24`. | Pending operator check (2026-12-07) |

## Go-live checklist

Work top to bottom and record what you observed at each step (date, commit, version id, counts). Every SQL statement below runs against the documentation project `dipqlymqsddvswjvmypk` only. Nothing here touches production CleanQuote; the approved production items for single sign-on stay disabled at launch and are covered separately in [identity integration](portal-sign-in.md).

1. **Release commit and CI.** Pick the release SHA on `main` (or the PR head about to merge). `gh run list --repo bloodbruise7/cleanquote-documentation --workflow ci.yml --limit 5` shows a green `ci` run for exactly that SHA; force one with `gh workflow run ci.yml --ref <branch>` if path filtering skipped suites. Run `node scripts/brain-sync.mjs --check` at that SHA and note the manifest hash.
2. **Database migrations, documentation project only.** Confirm the target first: the project ref must read `dipqlymqsddvswjvmypk`. The initial six migrations (`20261207195526_brain.sql` through `20261207201444_support_owner_binding.sql`) were applied on December 7, 2026. Apply, in filename order, every migration that is not yet applied. At this release that is every later file in `supabase/migrations`:
   1. `20261207205000_sso_redemption.sql`
   2. `20261208010000_support_v2.sql`
   3. `20261208020000_portal_session_sliding.sql`
   4. `20261208030000_assistant_limits.sql`
   5. `20261208040000_index_publication.sql`
   6. `20261208050000_assistant_feedback.sql`
   7. `20261208060000_gap_lifecycle.sql`
   8. `20261208070000_ops.sql`
   9. `20261208080000_staff_settings.sql`
   10. `20261208090200_review_tickets.sql`
   11. `20261208090300_notification_coalesce.sql`
   12. `20261208090400_review_assistant_email.sql`
   13. `20261208090500_review_gaps.sql`
   14. `20261208100000_ticket_actions.sql`

   **Applied on December 7, 2026:** all 14 files above, in this order, through the Supabase `apply_migration` tool with each recorded version renamed to its filename timestamp. The project's migration history lists all 20 repository files, and every `public` function body matches the repository byte for byte (`md5(prosrc)` compared against the last definition in these files).

   Several of these replace a function an earlier one defined (`support_update`, `support_create`, `support_enqueue_recipient`, the notification retry trigger, `support_review_delivery`); the later file holds the current body, so skipping or reordering one leaves an older body live. [tests/docs-links.test.mjs](../tests/docs-links.test.mjs) fails when a migration newer than the initial six is missing from this list or out of order, so add every new migration here in the same commit. The SSO redemption migration (item 1) only creates the redemption table and function; applying it does not enable single sign-on. If `supabase/migrations` at the release SHA holds any other file the project has not applied, apply it in its filename position too. With the Supabase CLI: `supabase link --project-ref dipqlymqsddvswjvmypk`, then `supabase migration list --linked` (compare), `supabase db push --linked --dry-run` (must list exactly the files above), then `supabase db push --linked`. Never edit an applied migration; fix forward. Done when `supabase migration list --linked` (or the dashboard's migration history, or the `list_migrations` tool) shows every repository file as applied.
3. **Secrets and variables.** `npx wrangler secret list --name cleanquote-documentation` shows names only. Add a missing secret with `npx wrangler secret put NAME --name cleanquote-documentation` (the value is prompted, never typed into the command line). Every name below is in the [environment matrix](#portal-environment-matrix), and `/admin/status` shows each one as set or missing after the deploy.
   - **Required secrets:** `DOCS_SUPABASE_SERVICE_ROLE_KEY`, `CLEANQUOTE_PUBLISHABLE_KEY`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `GEMINI_API_KEY`, `SENDGRID_API_KEY` and `CRON_SECRET`.
   - **Needed while staged:** `DOCS_PREVIEW_SECRET`, at least 32 characters (the browser preview form is disabled for shorter values). Step 8 depends on it.
   - **Optional, unset at launch:** `DOCS_SSO_ENABLED` and `DOCS_SSO_PUBLIC_JWK` (single sign-on, see [identity integration](portal-sign-in.md#enabling-it)) and `CLEANQUOTE_EMAIL_OTP_ENABLED` (email codes) stay unset. Set `DOCS_GAP_AGENT_TOKEN` (at least 32 characters) only when the owner wants documentation agents to claim approved gaps.
   - **Committed `wrangler.jsonc` vars, no action:** `DOCS_ORIGIN`, `DOCS_SUPABASE_URL`, `GEMINI_EMBEDDING_MODEL`, `GEMINI_CHAT_MODEL`, `SUPPORT_FROM_EMAIL`, `SUPPORT_REPLY_TO_EMAIL` and `PORTAL_LIVE`. A dashboard edit of one of these lasts only until the next deploy. `PORTAL_LIVE` stays `false` until step 10.
   - **Bindings from `wrangler.jsonc`, no action:** `ASSETS`, `CF_VERSION_METADATA`, `SEMANTIC_RATE_LIMITER` and `PREVIEW_RATE_LIMITER`. The rate-limit namespace ids `41001` and `41002` are account-wide; change them in a pull request if another Worker in the account already uses one.
4. **Workers Builds and plan.** The [Workers Builds settings](#workers-builds-configuration) match the table above (build `npm run build:worker`, deploy `npm run verify && npx wrangler deploy`, branch `main`, non-production builds off, Node 24, root `/`). The dashboard may instead run `verify` in the build command (`npm run verify && npm run build:worker`) with deploy `npx wrangler deploy`, as observed on December 7, 2026; either way no deploy skips `verify`. Confirm the Cloudflare account is on Workers Paid (verified December 7, 2026): the Free plan's 10 ms CPU limit per request is too small for the OpenNext Worker. Recent npm 11 releases print `npm warn install-scripts 2 packages have install scripts not yet covered by allowScripts` for `esbuild` and `workerd` during `npm ci`. On December 7, 2026 a local `npm ci` (npm 11.20) printed that warning and `npm run build:worker` still succeeded. If the build log shows that warning and the build then fails, review with `npm install-scripts ls` and approve the two packages in a pull request.
5. **Deploy.** Merge the reviewed PR to `main`. In **Builds**, the build for the release SHA succeeds; `npx wrangler deployments list --name cleanquote-documentation` shows the new version. A fresh browser without preview credentials still gets HTTP 503 with `X-Robots-Tag: noindex` on `https://documentation.thecleanquote.com/`.
6. **Index publication.** Within ten minutes, `npx wrangler tail cleanquote-documentation --format json` shows `{"event":"docs-index","status":"published","manifest":"<first 12 of step 1's hash>",...}` and then `"current"` on later ticks. Confirm with the read-only query in [operator workflows](operator-workflows.md#search-and-indexing): `manifest_hash` equals step 1, `revision_matches` is true and `searchable_chunks` equals `target_chunks`. A `"status":"unconfigured"` line names the missing setting; fix it in step 3.
7. **One SendGrid acceptance.** Send exactly one message to a controlled inbox, from a private shell where the key is already in `$env:SENDGRID_API_KEY` (never typed into the command or a recording):

   ```powershell
   $body = @{
     personalizations = @(@{ to = @(@{ email = $env:TEST_INBOX }) })
     from = @{ email = 'support@sending.thecleanquote.com'; name = 'CleanQuote Support' }
     reply_to = @{ email = 'brandon@thecleanquote.com' }
     subject = 'CleanQuote Help Center sender check'
     content = @(@{ type = 'text/plain'; value = 'Launch acceptance check. No action needed.' })
   } | ConvertTo-Json -Depth 5
   $r = Invoke-WebRequest -Method Post -Uri 'https://api.sendgrid.com/v3/mail/send' `
     -Headers @{ Authorization = "Bearer $env:SENDGRID_API_KEY" } `
     -ContentType 'application/json' -Body $body
   $r.StatusCode; $r.Headers['X-Message-Id']
   ```

   Record `202` and the message id, then confirm arrival in the inbox separately. This checks the key and sender without touching the outbox. Do not call `/api/tickets/drain` to test mail: it sends every due notification.
8. **Staged walkthrough.** In a normal browser, open `https://documentation.thecleanquote.com/__preview`, enter the preview secret and start the preview ([private preview](#private-preview)). Then, with a controlled customer test account and fictional content only:
   - `/docs` and an article render; the header search and the home search find "Stripe" (static keyword index) and a longer question gets semantic results.
   - Sign in at `/ask` as the test customer; an assistant answer shows a citation that opens the right heading.
   - Open a ticket from the assistant (Turnstile passes on the docs hostname); the ticket appears under `/support`. A ticket needs an assistant conversation that may be escalated: the link appears only after the assistant declines (or is unavailable) or after **This didn't help** on an answer. `/support` alone has no new-ticket form.
   - **Owner first sign-in:** the owner signs in at `/admin` with `brandon@thecleanquote.com`. The first owner sign-in binds the owner (`select count(*) from public.support_owner_binding;` returns 1). *Met differently on December 7, 2026: the owner has no account at that address, so the binding was made by hand to their CleanQuote admin account ([decision](decisions.md#2026-12-07-the-owner-was-bound-by-hand-to-their-cleanquote-admin-account)).* Check `/admin/settings` recipients, reply to and resolve the test ticket, and open `/admin/status`: deployment shows the release commit and version, the index is `current`, and no required setting is missing.
   - Sign out, then leave the preview at `/__preview` (**Leave preview**). A private window without the cookie still gets the 503.
9. **Pending notifications.** Everything queued while staged sends on the first live tick. Review counts only, then cancel the rows tied to the walkthrough's test tickets (there is no `created_at`, so select by ticket number):

   ```sql
   select state, count(*) from public.support_notifications group by state order by state;
   select ticket_number, audience, count(*) as pending
   from public.support_notifications where state = 'pending'
   group by ticket_number, audience order by ticket_number;
   -- Replace with the walkthrough's ticket numbers only.
   update public.support_notifications
   set state = 'cancelled', last_error = 'cancelled before launch: staged test ticket'
   where state = 'pending' and ticket_number in (1, 2);
   ```

   Re-run the first query; only notifications for real tickets may stay pending. `/admin/status` shows the same counts.
10. **Open the site.** Change `"PORTAL_LIVE": "false"` to `"true"` in `wrangler.jsonc` in a pull request, get it reviewed, merge it, and wait for the Workers Builds deploy. Record the version id.
11. **After the flip.**
    - A fresh browser with no cookie gets HTTP 200 on `/` and `/docs/quickstart`, with `Strict-Transport-Security`, `X-Frame-Options: DENY` and no `X-Robots-Tag`. `/__preview` returns 404.
    - `/robots.txt` disallows `/support`, `/admin`, `/ask`, `/api/` and `/auth/` and points at `/sitemap.xml`; the sitemap lists the guide URLs.
    - Submit `https://documentation.thecleanquote.com/sitemap.xml` in Google Search Console for the property.
    - `npx wrangler tail cleanquote-documentation` over one or two ticks shows `docs-index` `current` and no `Ticket email dispatch failed` errors; `/admin/status` shows **Live**, the outbox draining (no pending due for more than a few minutes) and no new `failed` or `unknown` rows.
12. **Rollback.** To close the site again, revert the `PORTAL_LIVE` change in a pull request (or, in an emergency, roll back to the previous version under **Deployments**, which also restores its `PORTAL_LIVE=false`). The gate stops public access and scheduled mail immediately. A Worker rollback leaves migrations and accepted sends in place; repair schema with a forward migration, keep pending, failed and unknown delivery rows, and recheck the manifest, cron and preview afterwards.

## Release status page

`/admin/status` is visible only to the bound owner (the `support_owner_binding` account, also listed as `owner` in the staff directory); everyone else gets 404. It shows:

- the serving Worker version id and build commit, the deployed manifest hash, and whether the site is live or staged;
- the index target manifest and model, whether they match the deployment and the configured model, the last cron tick, whether the published revision matches, target/cached/searchable chunk counts, and what the matching `docs-index` log status means;
- notification counts by state, pending notifications due now and the age of the oldest, the next retry, and failed/unknown rows needing review;
- documentation gaps by status, approved-but-unclaimed and awaiting review;
- the last retention sweep;
- every runtime setting by name with set/missing. Values are never shown.

It reads one service-role RPC, `public.docs_ops_status()` (from `20261208070000_ops.sql`), which returns counts, hashes and timestamps only. Before that migration is applied the page says so and still shows the deployment and settings sections.

## Data retention

The five-minute cron runs `public.docs_retention_sweep()` once a day (the 09:20 UTC tick) and logs one line, `{"event":"docs-retention","status":"ok",...counts}`. Each run deletes at most 500 rows per category:

| Data | Rule |
| --- | --- |
| Vectors in `docs_vector_cache` | Marked when the current index target (model, input format and manifest) stops using them, deleted 14 days later. A marked vector that is needed again (a rollback within the window) is unmarked and kept. Published revisions in `docs_chunks` are unaffected. |
| `support_notifications` | `accepted` and `cancelled` rows whose last activity is more than 90 days old. `failed` and `unknown` rows stay for reconciliation. |
| `docs_assistant_quota` | Counters idle for more than 7 days. |
| `portal_sessions` | Rows expired for more than a day (a backstop for the same purge on every session lookup). |

Conversations, tickets, replies and documentation gaps are kept. Superseded index revisions are pruned at publication and SSO redemptions prune themselves.

## Deployment sequence

1. Confirm the workspace, repository and branch with `git remote -v`, `git status --short --branch` and `git rev-parse HEAD`. Compare changes with the intended PR. Verify the release includes any app-origin bridge work if that flow is required.
2. Run the README verification commands. Review the single **`ci`** check ([.github/workflows/ci.yml](../.github/workflows/ci.yml)) on the exact candidate commit. The workflow skips draft PRs and runs only the suites needed for changed paths (always running `scripts/safety-scan.mjs`, adding app verify/build/dry-run/bundle-budget, SSO build/dry-run, and the disposable PostgreSQL 17 + pgvector migration and SQL fixture regression via `node scripts/ci-db.mjs` when relevant paths change). To force every suite to run on a branch, trigger `gh workflow run ci.yml --ref <branch>`.
3. Compare local migration filenames with the dedicated project's migration history. Apply **only new** schema changes through the authorized database release mechanism. Keep the version history and repository filenames aligned. Never modify an already-applied migration to roll out a follow-up fix.
4. Confirm the [Wrangler route, launch state, variables and bindings](../wrangler.jsonc). Review required secret **names** in the provider dashboard. An operator can run `npx wrangler secret list --name cleanquote-documentation` without displaying values.
5. Normal release uses the reviewed merge to `main` and the configured Cloudflare Workers Builds trigger. Check the provider build log and deployment version. For a separately authorized manual portal deployment, run the following in the verified documentation checkout after confirming the gate setting and target.

   ```sh
   npm ci
   npm run verify
   npm run build:worker
   npx wrangler deploy --dry-run --outdir .worker-check
   npx wrangler deploy
   npx wrangler deployments list --name cleanquote-documentation
   ```

6. Verify the domain's unauthenticated prelaunch response, protected preview, served articles, active manifest and the sign-in/ticket flow. Verify the app-origin Worker independently. Confirm the exact From identity, Turnstile host and staff routing before opening the site.
7. On approval, follow the [go-live checklist](#go-live-checklist) from step 9.

### Read back a release without changing it

Run these in the documentation checkout. The GitHub checks report the state of a commit. Cloudflare Deployments reports provider versions. Correlate them with the Workers Builds commit receipt, the actual domain response and `/admin/status`.

```sh
git remote get-url origin
git rev-parse HEAD
gh pr view 1 --repo bloodbruise7/cleanquote-documentation --json state,headRefOid,mergeCommit,statusCheckRollup
gh run list --repo bloodbruise7/cleanquote-documentation --workflow ci.yml --limit 5
npx wrangler deployments list --name cleanquote-documentation
```

To force a full CI run (app, SSO, and Postgres/pgvector SQL suites) on any branch:

```sh
gh workflow run ci.yml --repo bloodbruise7/cleanquote-documentation --ref <branch>
```

To compare applied schema versions, use the dedicated project's migration history in the [Supabase dashboard](https://supabase.com/dashboard/project/dipqlymqsddvswjvmypk). If the CLI is already linked, verify its project reference before running `supabase migration list --linked`. The target project should match the reference in the environment matrix. Do not infer a migration was applied from the presence of its file on a branch.

### Private preview

While staged, every route, asset and API returns HTTP 503 with `Cache-Control: no-store`, a retry interval and `X-Robots-Tag: noindex`, unless the request proves it knows `DOCS_PREVIEW_SECRET`. Admitted requests are forwarded without the credential, and their responses are stamped `private, no-store` and no-index. The preview opens the staged website only; private routes still require normal sign-in and staff checks. The gate lives in [lib/launch-gate.mjs](../lib/launch-gate.mjs) and is tested in [tests/launch-gate.test.mjs](../tests/launch-gate.test.mjs).

**Browser (preview cookie).** Open `https://documentation.thecleanquote.com/__preview` and enter the secret in the form. The Worker checks it in constant time and sets `__Host-docs-preview`: host-only, `Secure`, `HttpOnly`, `SameSite=Lax`, valid for 8 hours. The cookie holds an expiry and an HMAC over it keyed by the secret, never the secret itself, so rotating the secret ends every preview at once. To end yours, return to `/__preview` and choose **Leave preview**. The form only accepts a POST body from the same origin; it refuses query strings, answers wrong secrets after a one-second delay and allows 5 attempts per minute per client network. `/__preview` returns 404 when the secret is unset or shorter than 32 characters, and once the site is live.

**Scripts (header).** Send the secret as the `X-Docs-Preview` header to the docs hostname only. With the origin and preview secret already in a private process environment, this PowerShell check reads status and headers without printing the secret:

```powershell
$previewHeaders = @{ 'X-Docs-Preview' = $env:DOCS_PREVIEW_SECRET }
$response = Invoke-WebRequest -Uri "$env:DOCS_ORIGIN/docs/quickstart" -Headers $previewHeaders
$response.StatusCode
$response.Headers['Cache-Control']
$response.Headers['X-Robots-Tag']
```

Never put the preview secret in a URL or query string, a browser recording or screenshot, a chat or ticket, or a cross-origin request. Verify the unauthenticated public boundary from a separate private window without the cookie.

Every response, staged or live, carries `Strict-Transport-Security: max-age=31536000`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'` and `Referrer-Policy: strict-origin-when-cross-origin`, unless a route sets its own value on purpose (private routes use `no-referrer`). There is deliberately no full content security policy: Turnstile, Fumadocs and Next.js inline scripts must keep working.

### Rotate a secret

Generate new values with at least 32 random bytes (for example `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`) and enter them only at the `wrangler secret put` prompt or in the dashboard. `npx wrangler secret put NAME --name cleanquote-documentation` deploys the change at once; there is no window in which a deploy restores the old value.

- **`CRON_SECRET`.** Only the Worker uses it, on both ends: the scheduler sends it and the drain checks it. Put the new value; nothing else needs updating. Confirm the next live tick logs no `Ticket email dispatch failed: 403`.
- **`DOCS_PREVIEW_SECRET`.** Put the new value (at least 32 characters). Every preview cookie stops working immediately and header users get the 503. Give the new value to each preview user privately; they re-enter it at `/__preview` or update their header tool or private environment.
- **`DOCS_GAP_AGENT_TOKEN`.** Put the new value on the Worker, then update every agent environment that runs `scripts/brain-gaps.mjs` (for a T3 agent, its MCP server or task environment; never a committed file). Between the two steps the agent gets 401 and claims nothing; claimed gaps return to the queue after their two-hour lease, so nothing is lost.
- **`SENDGRID_API_KEY`.** In SendGrid, create a new restricted key with Mail Send only. Put it on the Worker, confirm one acceptance (go-live step 7, or the next live drain with no new `failed` rows), then delete the old help-center key in SendGrid. The account is shared with the CleanQuote application: never rotate or delete the application's own keys.

### Recovery

If a release breaks public access, compare the active Worker version, gate and hostname with the last known-good receipt and `/admin/status`. Closing the launch gate restores the prelaunch page and stops future scheduled mail drains. For a Worker code rollback, use the reviewed previous version in Cloudflare Deployments, then recheck its manifest, schema compatibility, cron and private preview. A Worker rollback leaves database migrations and accepted provider sends intact. Repair applied schema through a compatible forward migration. Preserve pending, failed and uncertain delivery records during recovery.
