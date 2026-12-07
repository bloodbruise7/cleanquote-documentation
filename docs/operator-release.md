# Release and operator handoff

## Release snapshot · December 7, 2026

This table records the implementation and provider observations available during the launch build. Recheck the branch, applied migrations, Worker versions, domain behavior and provider receipts before advancing the release. A passing test, provider registration, staged deployment and successful customer journey are separate milestones.

| Surface | Evidence at handoff | Outstanding verification |
| --- | --- | --- |
| GitHub | [Initial portal PR #1](https://github.com/bloodbruise7/cleanquote-documentation/pull/1) targets `main` from `build/support-portal`. Earlier split checks passed on `d1a9b1c9ac90fd7ec9e036317cf51b1a169d1783`; CI is now consolidated into the single path-aware `ci` check in [.github/workflows/ci.yml](../.github/workflows/ci.yml) (non-draft PRs and `workflow_dispatch`, no duplicate `push` to `main`). | Verify the single `ci` check on the final commit (force a full run with `gh workflow run ci.yml --ref <branch>` if needed), then check merge and deployment separately. |
| Cloudflare portal | Worker `cleanquote-documentation` and the custom domain `documentation.thecleanquote.com` provisioned. The staged Worker serves a prelaunch response. Native Workers Builds repository connection, `main` trigger and Worker-scoped deploy credential were registered. | Confirm the first intended `main` build reaches the domain, inspect the deployed version and repeat the protected preview tests. |
| Supabase | Dedicated documentation project `dipqlymqsddvswjvmypk` in `us-east-1`. The first six schema migrations applied and RLS checks passed. A subsequent SSO redemption migration is in source; verify its applied receipt before enabling that flow. | Compare the applied version list with [the migrations directory](../supabase/migrations) at the handoff commit. Exercise the deployed private portal using a controlled eligible identity. |
| Gemini | The provider's model list included `gemini-embedding-2` and `gemini-3.5-flash-lite`. The launch corpus generated 23 manifest chunks. | Verify scheduled publication of the entire target manifest, semantic retrieval and a citation in the staged UI. A model-list response establishes availability only. |
| Sign-in | The sign-in-only core membership lookup is authorized. The portal source implements the caller-scoped membership check, 15-minute documentation session and verified owner binding. The repository now contains an approved separate app-origin Worker at `/__docs-sso/*` and the portal assertion receiver. | Check the separate Worker implementation, deployed route and exact redirect flow before relying on single sign-on. Verify a real controlled sign-in, denial after sign-out, deep-link return and correct customer/staff access. |
| Ticket email | The SendGrid key was checked for `mail.send` scope. The account listed authenticated sending domains `app.thecleanquote.com` and `sending.thecleanquote.com`. | Confirm the configured From address is authorized for this account. Domain authentication for a subdomain alone does not establish acceptance of the configured root-domain sender. Keep acceptance and mailbox delivery evidence separate. |
| Turnstile | Ticket creation validates token success, action and hostname. | Confirm deployed widget configuration for the docs hostname with a controlled submission. |
| Publication | The committed Worker configuration uses `PORTAL_LIVE=false`. The staged gate also prevents scheduled email delivery. | Record final staged evidence, address remaining blockers and obtain release direction before opening public access. |

## Locations and access

- Source, branch history, pull requests and Actions are in [bloodbruise7/cleanquote-documentation](https://github.com/bloodbruise7/cleanquote-documentation). The core CleanQuote checkout is used for read-only product evidence.
- Open **Workers & Pages → cleanquote-documentation** in [Cloudflare](https://dash.cloudflare.com/). **Deployments** shows versions. **Settings** shows domains, bindings, variables and triggers. **Builds** shows repository build receipts. The [Wrangler configuration](../wrangler.jsonc) declares the portal hostname, assets, model variables and cron.
- The [dedicated documentation Supabase project](https://supabase.com/dashboard/project/dipqlymqsddvswjvmypk) owns the portal database. Confirm the project reference before using SQL Editor, project credentials or migration tooling. Core production credentials are unnecessary for documentation schema work.
- The documentation Worker and [app-origin SSO Worker](../sso/wrangler.jsonc), named `cleanquote-documentation-sso`, have separate routes and deployment lifecycles. A deploy of the documentation Worker does not deploy the bridge or the core application. Consult the [sign-in runbook](portal-sign-in.md) and the current identity implementation before changing either.

## Portal environment matrix

Set secrets through the authorized Worker secret store. For local development use ignored local environment files and development-specific values. Values for credentials, preview headers, test identities, CI deploy credentials and queue tokens do not belong in this public repository.

| Setting | Location and use |
| --- | --- |
| `DOCS_ORIGIN` | Worker variable. Exact HTTPS portal origin used for callback origin checks, redirects and authenticated links. |
| `DOCS_SUPABASE_URL` | Worker variable. Dedicated project API URL. Server accessors and index worker check the intended storage destination. |
| `DOCS_SUPABASE_SERVICE_ROLE_KEY` | Server secret for the dedicated documentation project. Confers private table/RPC access. Keep it off clients and documentation agents. |
| `CLEANQUOTE_PUBLISHABLE_KEY` | Core Auth public/publishable key for the existing-account flow. Membership reads use the verified caller's access token. A core service-role key is outside this integration. |
| `CLEANQUOTE_EMAIL_OTP_ENABLED` | Optional portal feature switch. Enable only when the existing-account email-code flow and delivery template have been verified. See the [sign-in runbook](portal-sign-in.md). |
| `PORTAL_LIVE` | Worker variable. The exact value `true` admits public traffic and allows scheduled mail draining. Other values keep the staged gate active. |
| `DOCS_PREVIEW_SECRET` | Server secret. Supply as an HTTPS request header exclusively to the docs hostname during private preview. |
| `GEMINI_API_KEY` | Server secret for embedding public content, semantic query retrieval and the authenticated assistant. |
| `GEMINI_EMBEDDING_MODEL`, `GEMINI_CHAT_MODEL` | Worker variables naming the deployed embedding and chat models. A changed embedding model requires its own compatible published vector index. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Runtime public widget key and private Siteverify secret. Configure the actual docs hostname in Turnstile. |
| `SENDGRID_API_KEY`, `SUPPORT_FROM_EMAIL`, `SUPPORT_REPLY_TO_EMAIL` | Private mail-send key (secret), authorized sender on the authenticated `sending.thecleanquote.com` subdomain (variable), and the Reply-To inbox, `brandon@thecleanquote.com` (variable). [Delivery runbook](support-email.md) |
| `CRON_SECRET` | Bearer secret for the actual notification drain endpoint. Invoking that endpoint can send queued customer and staff mail. |
| `DOCS_GAP_AGENT_TOKEN` | Scoped server secret and private documentation-agent credential, minimum 32 characters. Enables sanitized queue claim/release/PR receipts. |
| Cloudflare build/deploy credential | Provider-side scoped build credential for this Worker. Keep its lifecycle separate from runtime secrets. GitHub Actions builds and dry-runs the artifact. |

### App-origin single sign-on configuration

The bridge has its own [Worker config](../sso/wrangler.jsonc), [consent client](../sso/consent.js) and [issuer](../sso/worker.mjs). Its route is limited to `app.thecleanquote.com/__docs-sso/*`. The portal receives the signed, nonce-bound one-minute assertion at `/auth/sso/callback` and exchanges it for a dedicated session. A successful existing-app consent and real handoff still require provider and browser verification.

| Setting | Owner and use |
| --- | --- |
| `DOCS_SSO_ENABLED`, `DOCS_SSO_PUBLIC_JWK` | Documentation Worker. The exact flag `true` and verify-only P-256 public JWK enable the option for the configured production docs origin. |
| `CLEANQUOTE_PUBLISHABLE_KEY`, `CLEANQUOTE_OAUTH_CLIENT_ID` | App-origin Worker. Public core Auth key and the explicitly registered OAuth client identity. Confirm redirect and consent destinations before enabling the portal option. |
| `CLEANQUOTE_OAUTH_CLIENT_SECRET` | App-origin Worker secret if the registered client requires client authentication. |
| `DOCS_SSO_PRIVATE_JWK` | App-origin Worker secret. The matching public key goes to the docs receiver. Keep the signing private key solely on the issuer. |

For an authorized bridge deployment, build its local consent assets with `node sso/build.mjs`, verify the bundle with `npx wrangler deploy --config sso/wrangler.jsonc --dry-run`, and deploy with `npx wrangler deploy --config sso/wrangler.jsonc`. Check this Worker's own deployment and exact path binding. The app's other routes remain owned by their existing deployment. The portal can be staged while the bridge route and receiver are verified. See [identity integration](portal-sign-in.md).

## Workers Builds configuration

Verify these settings in **Cloudflare Dashboard → Workers & Pages → cleanquote-documentation → Settings → Build** before relying on automatic production deploys from `main`. Change build or deploy pipeline logic through `package.json` in a pull request rather than editing ad-hoc commands in the Cloudflare dashboard.

| Setting | Expected value | Notes | Last verified |
| --- | --- | --- | --- |
| Build command | `npm run build:worker` | Runs `opennextjs-cloudflare build` and generates `.open-next/docs-index.json` via `scripts/brain-sync.mjs --manifest` (required by `worker.mjs`). `npm run build:cloudflare` is also defined in `package.json` if verify is preferred in the build phase. | Pending operator check (2026-12-07) |
| Deploy command | `npm run verify && npx wrangler deploy` | Must run `npm run verify` before `wrangler deploy` (equivalent to `npm run deploy:cloudflare`) so every production deploy from `main` is gated on type checks, tests, MDX index validation, and the public safety scan. | Pending operator check (2026-12-07) |
| Production branch | `main` | Only merged commits on `main` deploy to `documentation.thecleanquote.com`. | Pending operator check (2026-12-07) |
| Non-production branch builds | `OFF` (Disabled) | Keeps branch/PR preview builds off; PR verification runs in GitHub Actions (`ci`). | Pending operator check (2026-12-07) |
| Root directory | `/` | Repository root. | Pending operator check (2026-12-07) |
| Node.js version | `24` | Confirm `.node-version` is honored or set `NODE_VERSION=24`. | Pending operator check (2026-12-07) |

## Deployment sequence

1. Confirm the workspace, repository and branch with `git remote -v`, `git status --short --branch` and `git rev-parse HEAD`. Compare changes with the intended PR. Verify the release includes any app-origin bridge work if that flow is required.
2. Run the README verification commands. Review the single **`ci`** check ([.github/workflows/ci.yml](../.github/workflows/ci.yml)) on the exact candidate commit. The workflow skips draft PRs and runs only the suites needed for changed paths (always running `scripts/safety-scan.mjs`, adding app verify/build/dry-run/bundle-budget, SSO build/dry-run, and the disposable PostgreSQL 17 + pgvector migration and SQL fixture regression via `node scripts/ci-db.mjs` when relevant paths change). To force every suite to run on a branch, trigger `gh workflow run ci.yml --ref <branch>`.
3. Compare local migration filenames with the dedicated project's migration history. Apply **only new** schema changes through the authorized database release mechanism. Keep the version history and repository filenames aligned. Never modify an already-applied migration to roll out a follow-up fix.
4. Confirm the [Wrangler route, launch state and variables](../wrangler.jsonc). Review required secret **names** in the provider dashboard. An operator can run `npx wrangler secret list --name cleanquote-documentation` without displaying values.
5. Normal release uses the reviewed merge to `main` and the configured Cloudflare Workers Builds trigger. Check the provider build log and deployment version. For a separately authorized manual portal deployment, run the following in the verified documentation checkout after confirming the gate setting and target.

   ```sh
   npm ci
   npm run verify
   npm run build:worker
   npx wrangler deploy --dry-run --outdir .worker-check
   npx wrangler deploy
   npx wrangler deployments list --name cleanquote-documentation
   ```

6. Verify the domain's unauthenticated prelaunch response, protected preview, served articles, active manifest and the sign-in/ticket flow below. Verify the app-origin Worker independently. Confirm the exact From identity, Turnstile host and staff routing before opening the site.
7. On approval, review the change to `PORTAL_LIVE`, deploy it, and read the public domain from a fresh browser without preview credentials. Verify the scheduled index and notification receipts for the intended version. Record what was observed and which actions were deliberately left unexercised.

### Read back a release without changing it

Run these in the documentation checkout. The GitHub checks report the state of a commit. Cloudflare Deployments reports provider versions. Correlate them with the Workers Builds commit receipt and the actual domain response.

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

Without a header, the staged Worker returns HTTP 503, `Cache-Control: no-store`, a retry interval and a no-index header. With the correct header it removes that header before forwarding, stamps responses private/no-store and adds no-index. It applies the gate to assets and APIs too. This header opens the staged website; private routes still require normal sign-in and staff checks.

With the origin and preview secret already in a private process environment, this PowerShell check reads status and headers without printing the secret:

```powershell
$previewHeaders = @{ 'X-Docs-Preview' = $env:DOCS_PREVIEW_SECRET }
$response = Invoke-WebRequest -Uri "$env:DOCS_ORIGIN/docs/quickstart" -Headers $previewHeaders
$response.StatusCode
$response.Headers['Cache-Control']
$response.Headers['X-Robots-Tag']
```

For a browser walkthrough, scope any header injection to the exact docs origin. Verify the unauthenticated public boundary from a separate session. Keep the preview secret out of query strings, browser recordings and cross-origin requests.

### Recovery

If a release breaks public access, compare the active Worker version, gate and hostname with the last known-good receipt. Closing the launch gate restores the prelaunch page and stops future scheduled mail drains. For a Worker code rollback, use the reviewed previous version in Cloudflare Deployments, then recheck its manifest, schema compatibility, cron and private preview. A Worker rollback leaves database migrations and accepted provider sends intact. Repair applied schema through a compatible forward migration. Preserve pending, failed and uncertain delivery records during recovery.
