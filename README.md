# CleanQuote Help Center

This repository owns the public CleanQuote guides, documentation assistant, customer support tickets, and staff support portal. The portal runs on a dedicated Cloudflare Worker and stores its private records in a dedicated Supabase project. The CleanQuote application has a separate repository and deployment.

**Taking over an in-progress release?** Start with [release status and outstanding verification](docs/operator-release.md), then compare that dated snapshot with the current PR, Worker deployment, committed launch setting and applied database migrations. A public 503 is expected while the launch gate is closed. The portal is at [documentation.thecleanquote.com](https://documentation.thecleanquote.com).

## Start locally

Use Node 24, as specified in [.node-version](.node-version), and npm from the same installation.

```sh
npm ci
npm run dev
```

Open [localhost:3000](http://localhost:3000). Browse the five articles at `/docs`, search for “Stripe”, and open a heading in the results. Public guides and keyword search work without cloud credentials. A signed-out visit to `/support`, `/ask`, or `/admin` should show the sign-in entry. Bare Next.js dev does not exercise the outer Cloudflare launch gate, cron, or deployed-manifest binding.

## Release handoff at a glance

On December 7, 2026 the documentation Worker and dedicated database had been provisioned. The public domain was gated, the native Cloudflare build trigger was registered, and the first hosted portal/database checks had passed on the initial PR. Production sign-in, complete assistant retrieval, sender acceptance and the final public launch each require their own receipt. The [dated handoff table](docs/operator-release.md) identifies which checks remain open and where to verify them.

**Going live:** follow the ordered [go-live checklist](docs/operator-release.md#go-live-checklist): documentation-project migrations, secrets, Workers Builds, deploy, index publication, one SendGrid acceptance, a staged walkthrough using the [browser preview](docs/operator-release.md#private-preview), the owner's first sign-in, then `PORTAL_LIVE=true` through a reviewed PR. The owner-only [release status page](docs/operator-release.md#release-status-page) at `/admin/status` shows the serving version, index publication, outbox and gap health, and which settings are missing (names only).

## Where to work

| Task | Implementation | Handoff |
| --- | --- | --- |
| Change an article, navigation, or homepage | [MDX content](content/docs), [home](app/page.tsx), [navigation metadata](content/docs/meta.json), [guide search](components/guide-search.tsx) | [Article inventory, proposed coverage and review](docs/content-program.md) |
| Change search, citations or index publication | [Brain](lib/brain.ts), [index Worker](lib/brain-index-worker.mjs), [manifest builder](scripts/brain-sync.mjs), [AI routes](app/api/ai) | [Retrieval and indexing](docs/operator-workflows.md#search-and-indexing) |
| Diagnose sign-in or tenant membership | [App-origin SSO Worker](sso), [portal auth routes](app/auth), [membership verifier](lib/auth-membership.ts), [documentation sessions](lib/auth.ts) | [Identity integration](docs/portal-sign-in.md) and [release status](docs/operator-release.md) |
| Change tickets, staff settings or escalation | [Customer workspace](app/support), [staff pages](app/admin), [write endpoints](app/api/tickets), [ticket accessors](lib/tickets.ts) | [Customer and staff workflows](docs/operator-workflows.md#customer-and-staff-workflows) |
| Process an approved documentation gap | [Staff review](app/admin/doc-gaps), [agent endpoint](app/api/ai/gaps), [queue client](scripts/brain-gaps.mjs) | [Review through publication](docs/operator-workflows.md#documentation-gap-to-published-guide) |
| Investigate an email | [Drain](app/api/tickets/drain/route.ts), [scheduler](worker.mjs), [staff settings](app/admin/settings) | [Sender, retries and receipts](docs/support-email.md) |
| Change schema or release the Worker | [Versioned migrations](supabase/migrations), [CI](.github/workflows), [Worker entry](worker.mjs), [Wrangler settings](wrangler.jsonc) | [Environment, deployment and verification](docs/operator-release.md) |

## System boundaries

| Component | Owns | Integration boundary |
| --- | --- | --- |
| Public GitHub repository | Reviewed articles, application source, migrations, synthetic fixtures and runbooks | Source code, screenshots and example data must be safe to publish. Use fictional records for demonstrations. |
| Documentation Worker | Guides, search, portal forms, identity callback, request authorization, indexing and queued notification dispatch | Server handlers call the dedicated storage API. Worker entry enforces the staged/public gate before routes and assets. |
| Dedicated documentation Supabase | Support sessions and staff directory, tickets and replies, conversation and search snapshots, reviewed gaps, vectors, index leases, budgets and email receipts | Private tables and privileged RPCs are restricted to server access. Customer access is checked against verified subject **and** business. |
| Core CleanQuote identity | Existing verified user identity and current business membership at sign-in | The permitted membership operation is a caller-scoped, read-only lookup using the signed-in user's token and a publishable key. Core application records are outside the support system. The approved app-origin SSO bridge has its own release status. |
| Gemini | Embeddings for the public corpus and search queries, plus grounded answer selection for the authenticated assistant | The assistant submits the current question, limited prior conversation context and retrieved public excerpts. Ticket records, outbox rows and staff reviews stay in documentation storage. |
| Turnstile and SendGrid | Verification at ticket creation and transactional ticket notifications | Turnstile verification happens on the server. SendGrid receives a recipient, ticket reference, limited context and a sign-in link. Full ticket and conversation text stay in the portal. |

## Check a change

```sh
npm run verify
npm run test:db
npm run build:worker
npx wrangler deploy --dry-run --outdir .worker-check
```

The first command generates route types, runs TypeScript and Node regressions, validates the public MDX index, and runs the [public-repository safety scan](scripts/safety-scan.mjs). `npm run test:db` applies every migration and SQL fixture locally in an in-memory PGlite (with pgvector), with no Docker. The second packages the OpenNext Worker, assets and manifest. The dry run checks packaging without uploading a Worker; `node scripts/check-bundle-size.mjs .worker-check/worker.js` checks the gzipped Worker bundle budget.

A single path-aware [CI workflow](.github/workflows/ci.yml) (check name `ci`) runs on non-draft pull requests targeting `main` and on manual dispatch. It always runs the safety scan, skips app builds for `README.md` / `docs/*.md`-only PRs (except `docs/operator-release.md`, which [tests/env-matrix.test.mjs](tests/env-matrix.test.mjs) checks against the code), runs the SSO build and dry-run when SSO or shared auth paths change, and runs the disposable PostgreSQL 17 + pgvector migration and SQL fixture regression (`node scripts/ci-db.mjs`) when `supabase/**`, SQL fixtures or SQL tests change. Force a full run on any branch with `gh workflow run ci.yml --ref <branch>`. GitHub Actions does not run a duplicate suite on `push` to `main`; Cloudflare Workers Builds runs the same `npm run verify` gate before every production deploy from `main`.

For a release, record the commit that passed CI, the actual Worker version serving the hostname, the applied migration set, the indexed manifest and what was verified at the customer and staff entry points. Keep provider secrets, personal data, session cookies and raw transcripts out of public issues, pull requests and build logs.
