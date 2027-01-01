# CleanQuote Help Center

This repository is the CleanQuote Help Center at [documentation.thecleanquote.com](https://documentation.thecleanquote.com). It holds the public guides and search, a documentation assistant for signed-in customers, customer support tickets with a staff admin and email alerts, and a reviewed queue of documentation gaps that coding agents turn into new guides.

It is a standalone Next.js application on one Cloudflare Worker with its own Supabase project. The CleanQuote application at app.thecleanquote.com is a separate repository and deployment. This help center only reads from it, and only at sign-in.

**Agents and new engineers:** read [AGENTS.md](AGENTS.md) before you change anything. Production CleanQuote is hands-off.

## Contents

- [Orientation in 60 seconds](#orientation-in-60-seconds)
- [Hard rules](#hard-rules)
- [Architecture](#architecture)
- [How each tier works](#how-each-tier-works)
- [Routes and who can use them](#routes-and-who-can-use-them)
- [Repository map](#repository-map)
- [Run it locally](#run-it-locally)
- [Check a change](#check-a-change)
- [Configuration](#configuration)
- [Scheduled work](#scheduled-work)
- [Data model](#data-model)
- [Release and go-live](#release-and-go-live)
- [Read the current state without changing anything](#read-the-current-state-without-changing-anything)
- [Troubleshooting](#troubleshooting)
- [Known issues and open items](#known-issues-and-open-items)
- [Where to start](#where-to-start)
- [Glossary](#glossary)
- [Documentation index](#documentation-index)

## Orientation in 60 seconds

**What it does.** Four tiers, from the owner's original blueprint ([what changed and why](docs/blueprint-delta.md)):

| Tier | Who | What it does | Main code |
| --- | --- | --- | --- |
| 1. Public guides and search | Everyone, including search engines | MDX guides rendered by Fumadocs. A static keyword index, plus semantic (vector) results for longer or unmatched queries. | [content/docs](content/docs), [app/docs](app/docs), [components/guide-search.tsx](components/guide-search.tsx), [app/api/semantic](app/api/semantic/route.ts) |
| 2. Documentation assistant | Signed-in CleanQuote business members | Answers only from the public guides. An answer is shown only when at least one verbatim quote checks out against the retrieved passages, and it cites the heading it came from. Otherwise it declines and offers a ticket. | [app/ask](app/ask), [lib/ai-handler.ts](lib/ai-handler.ts), [lib/brain-answer.ts](lib/brain-answer.ts), [lib/brain-grounding.ts](lib/brain-grounding.ts) |
| 3. Support tickets | Signed-in members (their own tickets), support staff (`/admin`) | A ticket starts from an assistant conversation that declined or got a thumbs-down. Staff reply, assign, prioritize and resolve. Email goes out through SendGrid. | [app/support](app/support), [app/admin](app/admin), [app/api/tickets](app/api/tickets/route.ts), [lib/tickets.ts](lib/tickets.ts) |
| 4. Documentation gaps | Staff triage, the bound owner approves, coding agents claim | Declined answers, thumbs-down, escalations and flagged resolutions become gaps. After owner approval and a privacy guard, an agent claims one and opens a guide PR. | [app/admin/doc-gaps](app/admin/doc-gaps/page.tsx), [app/api/ai/gaps](app/api/ai/gaps/route.ts), [scripts/doc-gaps-mcp.mjs](scripts/doc-gaps-mcp.mjs) |

**How it runs.**

- One Cloudflare Worker, `cleanquote-documentation`. [worker.mjs](worker.mjs) puts a launch gate and security headers in front of the OpenNext build of Next.js 16 App Router + Fumadocs.
- A cron runs every 5 minutes. It indexes the guides, runs a daily retention sweep and, once live, sends queued email.
- A dedicated Supabase project, `dipqlymqsddvswjvmypk`, holds sessions, tickets, staff, the vector index and the gap queue.
- Gemini (`gemini-embedding-2`, `gemini-3.5-flash-lite`) does embeddings and answers. Turnstile guards ticket creation. SendGrid sends ticket email.
- Sign-in is a password sign-in against **production CleanQuote Auth** from the browser, then one caller-scoped, read-only membership check, then a session owned by this help center.

**State on December 7, 2026** (a snapshot; [read the current state](#read-the-current-state-without-changing-anything) before you rely on it):

- The build is merged to `main` ([PR #1](https://github.com/bloodbruise7/cleanquote-documentation/pull/1)) and Workers Builds deploys it.
- The owner opened the site on December 7, 2026: the committed `PORTAL_LIVE` is `"true"`. To close it again, see [rollback](docs/operator-release.md#go-live-checklist) (step 12).
- All 20 migrations are applied to the documentation project ([go-live step 2](docs/operator-release.md#go-live-checklist)).
- 130 guides plus an index are in source (December 10, 2026): 8 root setup guides and 12 category folders, listed in [docs/content-program.md](docs/content-program.md).
- The single sign-on bridge is built and switched off.
- Going live follows the [go-live checklist](docs/operator-release.md#go-live-checklist), with the owner's approval at each outward step.

**Decisions already made** are in [docs/decisions.md](docs/decisions.md). Don't reopen one without the owner.

## Hard rules

[AGENTS.md](AGENTS.md#hard-rules) has the full list. The short version:

1. **Production CleanQuote is hands-off.** That means the Supabase project `jdkwdtpcodpycloktvyy`, app.thecleanquote.com and the app repository. No SQL, no dashboard or Auth changes, no writes. Code reaches it only through the pinned public endpoints in [lib/auth-membership.ts](lib/auth-membership.ts) and the browser password grant in [app/auth/login/login-form.tsx](app/auth/login/login-form.tsx). Sign-in revokes its own CleanQuote session with `POST /auth/v1/logout?scope=local`. **The scope must stay `local`**: global would sign the user out of CleanQuote on every device.
2. **Only the documentation project, `dipqlymqsddvswjvmypk`.** Never edit an applied migration. Add a later one with a SQL fixture.
3. **Nothing outward without the owner.** That means deploys, `wrangler secret put`, pushes, PRs, remote migrations, GitHub Actions runs, email sends, real Gemini calls and `PORTAL_LIVE` changes.
4. **This repository is public.** No secrets, tokens, customer names, emails or business data. Fixtures use `example.invalid` and fictional businesses. [scripts/safety-scan.mjs](scripts/safety-scan.mjs) enforces part of this.
5. **Run `npm run verify` and `npm run test:db` before every commit.** Keep GitHub Actions usage low.

## Architecture

```mermaid
flowchart LR
  browser["Browser"]
  gate["worker.mjs fetch<br/>launch gate + security headers<br/>lib/launch-gate.mjs"]
  staged["HTTP 503 prelaunch<br/>noindex"]
  app["OpenNext: Next.js 16 + Fumadocs<br/>pages, /api, /auth"]
  docsdb[("Docs Supabase<br/>dipqlymqsddvswjvmypk<br/>Postgres + pgvector")]
  gemini["Gemini<br/>embeddings + answers"]
  turnstile["Cloudflare Turnstile"]
  sendgrid["SendGrid"]
  cqauth["CleanQuote Auth + profiles<br/>jdkwdtpcodpycloktvyy<br/>read-only, sign-in only"]
  cron["Cron every 5 min<br/>worker.mjs scheduled"]
  sso["SSO Worker (off at launch)<br/>app.thecleanquote.com/__docs-sso/*"]
  agent["Coding agent<br/>scripts/doc-gaps-mcp.mjs"]

  browser --> gate
  gate -- "staged, no preview" --> staged
  gate -- "admitted + X-Docs-Manifest" --> app
  browser -- "password grant" --> cqauth
  app -- "token check, profiles read,<br/>logout scope=local" --> cqauth
  app -- "service-role RPC" --> docsdb
  app -- "embed + answer" --> gemini
  app -- "siteverify on ticket create" --> turnstile
  cron -- "index batches" --> gemini
  cron -- "index, daily retention" --> docsdb
  cron -- "PORTAL_LIVE=true: POST /api/tickets/drain" --> app
  app -- "drain only" --> sendgrid
  sso -. "signed assertion to /auth/sso/callback" .-> app
  agent -- "Bearer DOCS_GAP_AGENT_TOKEN to /api/ai/gaps" --> gate
```

The same picture in words:

- **A browser request** reaches `worker.mjs`. While `PORTAL_LIVE` is anything but `true`, the gate answers 503 unless the request carries the preview header or the preview cookie. An admitted request is forwarded without the preview credential, stamped with the deployed manifest hash, build commit and version, and answered by OpenNext. Every response gets the security headers. Staged responses are also marked `private, no-store` and `noindex`.
- **Server code** talks to the documentation database only through [lib/db.ts](lib/db.ts), [lib/brain-index-worker.mjs](lib/brain-index-worker.mjs) and [lib/ops-retention.mjs](lib/ops-retention.mjs). All three refuse any project other than `dipqlymqsddvswjvmypk`. Every outbound `fetch` uses `redirect: 'error'`, so `wrangler.jsonc` must keep the `fetch_redirect_error` compatibility flag.
- **The scheduled handler** runs the index worker on every tick, the retention sweep on the 09:20 UTC tick, and, only when live and configured, the email drain.
- **The SSO bridge** is a second Worker on the app's hostname. It is built but not deployed, and the portal keeps it off until `DOCS_SSO_ENABLED` and `DOCS_SSO_PUBLIC_JWK` are set ([identity integration](docs/portal-sign-in.md#app-host-single-sign-on)).

| Component | Owns | Integration boundary |
| --- | --- | --- |
| Public GitHub repository | Reviewed articles, application source, migrations, synthetic fixtures and runbooks | Source code, screenshots and example data must be safe to publish. Use fictional records for demonstrations. |
| Documentation Worker | Guides, search, portal forms, identity callback, request authorization, indexing and queued notification dispatch | Server handlers call the dedicated storage API. The Worker entry enforces the staged/public gate before routes and assets. |
| Dedicated documentation Supabase | Support sessions and staff directory, tickets and replies, conversation and search snapshots, reviewed gaps, vectors, index leases, budgets and email receipts | Private tables and RPCs are restricted to the service role. Customer access is checked against verified subject **and** business. |
| Core CleanQuote identity | Existing verified user identity and current business membership at sign-in | The permitted membership operation is a caller-scoped, read-only lookup using the signed-in user's token and a publishable key. Core application records are outside the support system. The approved app-origin SSO bridge has its own release status. |
| Gemini | Embeddings for the public corpus and search queries, plus grounded answer selection for the authenticated assistant | The assistant submits the current question, limited prior conversation context and retrieved public excerpts. Ticket records, outbox rows and staff reviews stay in documentation storage. |
| Turnstile and SendGrid | Verification at ticket creation and transactional ticket notifications | Turnstile verification happens on the server. Staff alerts carry the ticket number, subject, a truncated escaped excerpt of the latest message and the business ID. Every email uses one branded HTML template. The customer's ticket-received email is a receipt of the customer's own subject and first message; other customer emails carry only the event and a sign-in link. |

## How each tier works

**Tier 1: guides and search.**

- Guides are MDX in [content/docs](content/docs), with the order in [meta.json](content/docs/meta.json).
- `/api/search` exports the Fumadocs keyword index once (`revalidate = false`). It is prerendered at build time and served from Workers static assets (`cdn-cgi/_next_cache`) behind the Worker's launch gate. The browser then searches it, so typing costs no Worker requests.
- Semantic results are added after a 600 ms pause when a query has no keyword page hits or has 3 or more words (`shouldFetchSemantic` in [lib/search-results.ts](lib/search-results.ts)).
- `/api/semantic` is anonymous. A request of the CleanQuote app with a signed-in person's own `Authorization: Bearer` counts for that person instead of the network, after the same check as `/api/app-support` ([lib/app-caller.ts](lib/app-caller.ts)). It is limited to 20 requests per minute per client network (`SEMANTIC_RATE_LIMITER`, keyed by a hash of the network, never the address) and to a global budget of 90 per minute and 5,000 per UTC day in SQL.
- The vector index is built by the deployed Worker's cron, not at build time: `npm run build:worker` writes chunkless metadata (`.open-next/docs-index-meta.json`, bundled into `worker.mjs`) plus the full chunk manifest (`.open-next/assets/cdn-cgi/docs-index.json`) and published page list (`.open-next/assets/cdn-cgi/docs-pages.json`) for the `ASSETS` binding. The cron loads the full manifest lazily from `ASSETS`, verifies its SHA-256 hash against the bundled metadata, and embeds and publishes it blue/green ([search and indexing](docs/operator-workflows.md#search-and-indexing)).

**Tier 2: assistant.**

- `/ask` and the panel at the foot of every guide use `POST /api/ai`.
- The question is embedded. Up to six passages scoring at least `SIMILARITY_CUTOFF = 0.55` ([lib/brain-answer.ts](lib/brain-answer.ts)) go to Gemini with a strict JSON schema.
- The reply must hold at most 3 sentences and 1 to 3 verbatim quotes. A quote needs at least 8 characters and 4 letters or digits, and is checked against the passages ([lib/brain-grounding.ts](lib/brain-grounding.ts)).
- With no verified quote, the assistant declines, records a `doc_gaps` row, and unlocks "Open a support ticket with this conversation". A thumbs-down does the same.
- Limits are enforced in SQL ([assistant limits](supabase/migrations/20261208030000_assistant_limits.sql)): 30 messages per user per UTC hour, 150 per business per UTC day, and globally 45 per minute and 1,500 per UTC day.

**Tier 3: tickets.**

- `/support?conversation=<id>` opens the composer only for the user's own conversation, and only when `escalation_allowed` is true (set by a decline or a thumbs-down).
- The server checks the form's origin and Turnstile (action `support_ticket`, the docs hostname) and enforces 5 active tickets per business. It snapshots the transcript and searches into the ticket.
- There is no way to open a ticket without an assistant conversation: the route returns `ask_first` and `support_tickets.conversation_id` is `not null`.
- Customers reply (20 customer messages per author per rolling hour). They can close their own ticket and reopen it within 30 days; a reopen counts toward the 5-active cap and the 20-per-hour throttle.
- Staff at `/admin` reply, assign, set a staff-only priority (`low`, `normal`, `high`, `urgent`), change status (`open`, `waiting`, `resolved`) and flag a resolution for documentation.
- Each action queues email in the same transaction. Pending email is coalesced to one per recipient per ticket, and an `assigned` notice is never downgraded. The cron sends it once live ([support email](docs/support-email.md)).

**Tier 4: documentation gaps.**

- Staff triage at `/admin/doc-gaps`.
- Only the **bound owner** can approve a gap for agents. Approving means writing a generalized question, optional sanitized notes and commit-pinned evidence references. The bound owner can also revoke an approval or reopen a closed PR.
- A blocking privacy guard ([lib/gap-sanitize.ts](lib/gap-sanitize.ts)) runs at approval and again before a claimed gap leaves the server. Staff triage notes never leave the system.
- Agents use the zero-dependency stdio MCP server [scripts/doc-gaps-mcp.mjs](scripts/doc-gaps-mcp.mjs) or the CLI [scripts/brain-gaps.mjs](scripts/brain-gaps.mjs). Both call only `POST /api/ai/gaps` with `DOCS_GAP_AGENT_TOKEN`. A claim is a 2-hour lease.
- The full lifecycle is in [docs/documentation-gap-workflow.md](docs/documentation-gap-workflow.md). The ready-made agent prompt is in [docs/agent-doc-batch.md](docs/agent-doc-batch.md).

## Routes and who can use them

All routes sit behind the launch gate while staged. "Member" means a signed-in CleanQuote account of type `customer_admin`, `office_assistant`, `child_user`, `platform_admin` or `ultimate_super_admin` with a business (`tenantRoles` in [lib/auth-membership.ts](lib/auth-membership.ts)). "Staff" means a row in `support_staff`. "Owner" means a staff row with role `owner`. "Bound owner" means the account pinned in `support_owner_binding`. Form posts check `Origin` against the configured origin.

| Path | Methods | Who | What | Code |
| --- | --- | --- | --- | --- |
| `/` | GET | Everyone | Home page with guide search | [app/page.tsx](app/page.tsx) |
| `/docs`, `/docs/<slug>` | GET | Everyone | Guides; each has an assistant panel that checks the session | [app/docs](app/docs) |
| `/api/search` | GET | Everyone | Static keyword index, generated at build time | [route](app/api/search/route.ts) |
| `/api/semantic?q=` | GET | Everyone, rate limited | Semantic results: title, link and the first 180 characters of the matching guide passage | [route](app/api/semantic/route.ts) |
| `/ask` | GET | Members; a staff-only session is pointed to `/admin` | Assistant page and saved conversations | [app/ask](app/ask) |
| `/api/ai` | GET, POST | GET: anyone (session status). POST: members, same origin | Ask a question; record thumbs up or down | [route](app/api/ai/route.ts), [handler](lib/ai-handler.ts) |
| `/support` | GET | Members (own tickets for their business) | Ticket list, `?ticket=` thread, `?conversation=` new-ticket composer | [app/support](app/support) |
| `/support/new` | GET | Anyone | Redirect to `/support` (keeps `conversationId`) | [page](app/support/new/page.tsx) |
| `/api/tickets` | POST (form) | Members: `create`, `reply`, `close`, `reopen`. Staff (`view=staff`): `reply`, `status`, `assign`, `flag`, `priority`. Owners: staff settings actions | Every ticket and settings write | [route](app/api/tickets/route.ts), [settings](lib/staff-settings.ts) |
| `/api/app-support` | GET, POST (JSON) | Members via `Authorization: Bearer` (verified with `lib/auth-membership.ts`, never revoking the app session) | In-app ticket list/read/create/reply/close/reopen and sanitized documentation gap recording. One person stores at most 40 gap questions and 60 conversations (gaps and new tickets) in 24 hours. `requestId` becomes the ticket id, so the same message sent again returns the same ticket; a refusal has `made: false` when it is certain that no ticket was stored | [route](app/api/app-support/route.ts), [handler](lib/app-support.ts) |
| `/admin` | GET | Staff; others get 404, signed-out users get sign-in | Ticket queue, `?ticket=` detail | [app/admin](app/admin/page.tsx) |
| `/admin/tickets/<id>` | GET | Anyone | Redirect to `/admin?ticket=<id>` (staff email deep link) | [page](app/admin/tickets/[id]/page.tsx) |
| `/admin/settings` | GET | Owners; a signed-in non-staff user sees their CleanQuote user ID for enrollment | Staff directory, alert recipients, recent sign-ins, delivery reconcile | [page](app/admin/settings/page.tsx) |
| `/admin/doc-gaps` | GET | Staff; approve, revoke and reopen are bound owner only | Gap triage | [page](app/admin/doc-gaps/page.tsx) |
| `/api/tickets/gaps` | POST (form) | Staff, same origin; owner-only actions checked again | Gap triage writes | [route](app/api/tickets/gaps/route.ts) |
| `/admin/status` | GET | Bound owner only; everyone else 404 | Release status: version, index, outbox, gaps, retention, settings by name | [page](app/admin/status/page.tsx), [lib/ops-status.ts](lib/ops-status.ts) |
| `/api/ai/gaps` | POST (JSON) | `Authorization: Bearer DOCS_GAP_AGENT_TOKEN` (at least 32 characters, else 401) | Agent queue: `summary`, `claim`, `release`, `pr_opened` | [route](app/api/ai/gaps/route.ts) |
| `/api/tickets/drain` | GET, POST | `Authorization: Bearer CRON_SECRET` (the Worker's own scheduler) | Sends up to 10 due emails. **A manual call sends real mail.** | [route](app/api/tickets/drain/route.ts) |
| `/auth/start` | GET | Everyone | Sets the sign-in state cookie and redirects to `/auth/login` | [route](app/auth/start/route.ts) |
| `/auth/login` | GET | Everyone | Password form; the browser posts the password to CleanQuote Auth | [app/auth/login](app/auth/login/page.tsx) |
| `/auth/callback` | POST | Same origin, with the token from the password grant | Membership check, CleanQuote session revoke, documentation session cookie | [route](app/auth/callback/route.ts) |
| `/auth/logout` | POST | Same origin | Ends the documentation session | [route](app/auth/logout/route.ts) |
| `/auth/sso/start`, `/auth/sso/callback` | GET, POST | SSO bridge only; 503 unless SSO is enabled with a valid key | Single sign-on hand-off | [start](app/auth/sso/start/route.ts), [callback](app/auth/sso/callback/route.ts) |
| `/__preview`, `/__preview/exit` | GET, POST | Only while staged with a preview secret of at least 32 characters; 404 otherwise | Preview cookie form | [lib/launch-gate.mjs](lib/launch-gate.mjs) |
| `/robots.txt`, `/sitemap.xml` | GET | Everyone | Disallows `/support`, `/admin`, `/ask`, `/api/`, `/auth/` | [robots](app/robots.ts), [sitemap](app/sitemap.ts) |
| `app.thecleanquote.com/__docs-sso/start`, `/consent`, `/callback` | GET, POST | The separate SSO Worker, not deployed | Issuer for "Continue with your CleanQuote account" | [sso/worker.mjs](sso/worker.mjs) |

## Repository map

| Path | What is there |
| --- | --- |
| [app/](app) | Next.js App Router pages and route handlers (see the route table). `app/global.css` and `app/portal.css` hold the styles. |
| [components/](components) | Site header and footer, search UIs, the article ask panel, the `Screenshot` MDX component, draft fields and sign-out. |
| [content/docs/](content/docs) | The public guides (MDX) and `meta.json` navigation. |
| [content/screenshots.json](content/screenshots.json) | Registry of every guide screenshot (dimensions, bytes, app commit SHA and review sign-off). |
| [lib/](lib) | Server logic. Auth: `auth.ts`, `auth-login.ts`, `auth-membership.ts`, `auth-navigation.ts`, `auth-sso.ts`. Assistant and index: `brain*.ts`, `brain-index-worker.mjs`, `ai-handler.ts`. Tickets: `tickets.ts`, `ticket-view.ts`, `ticket-email.ts`, `staff-settings.ts`, `staff-enrollment.tsx`. Gaps: `doc-gaps.ts`, `gap-access.ts`, `gap-sanitize.ts`. Operations: `launch-gate.mjs`, `worker-static.mjs`, `ops-retention.mjs`, `ops-status.ts`. Storage: `db.ts`. Bindings: `cloudflare-env.ts`, `client-key.ts`, `doc-pages.ts`. Plus `search-results.ts`, `site-links.ts`, `source.ts`. |
| [public/](public) | Favicons, plus guide screenshots under `public/docs-images/<category>/<guide-slug>/<name>.webp`. |
| [scripts/](scripts) | Build and check tools: `build-worker.mjs` (OpenNext build, static-route stripping, cache-asset population and manifest output), `brain-sync.mjs` (manifest), `screenshot-check.mjs` (WebP, registry and MDX check), `safety-scan.mjs`, `check-bundle-size.mjs`, `ci-scope.mjs`, `db-test.mjs` (PGlite), `ci-db.mjs` (Docker Postgres). Agent and operator tools: `doc-gaps-mcp.mjs`, `brain-gaps.mjs`, `gap-client.mjs`, `brain-eval.mjs`. Their `*.test.mjs` files and SQL fixtures sit alongside. |
| [sso/](sso) | The separate app-origin SSO Worker (`cleanquote-documentation-sso`): issuer, consent page, build script and its own `wrangler.jsonc`. |
| [supabase/migrations/](supabase/migrations) | Documentation-project schema, applied in filename order. Never edit an applied file. |
| [supabase/tests/](supabase/tests) | SQL fixtures that raise on failure. They run after all migrations in `npm run test:db` and CI. |
| [tests/](tests) | `node --test` suites that import `.ts` directly; `tests/fixtures/` holds the module hooks that stub Next.js and auth. |
| [docs/](docs) | Runbooks, the decision log and the blueprint delta ([index](#documentation-index)). |
| [.github/workflows/ci.yml](.github/workflows/ci.yml) | The single path-aware CI workflow. |
| [worker.mjs](worker.mjs), [wrangler.jsonc](wrangler.jsonc) | Worker entry (gate, scheduled handler) and its configuration (vars, bindings, cron, route, compatibility flags). |
| [next.config.mjs](next.config.mjs), [open-next.config.ts](open-next.config.ts), [tsconfig.json](tsconfig.json), [postcss.config.mjs](postcss.config.mjs) | Build configuration. |
| [.node-version](.node-version), [package.json](package.json) | Node 24 and the npm scripts. |
| [AGENTS.md](AGENTS.md), [CLAUDE.md](CLAUDE.md) | Rules and workflow for coding agents. |

## Run it locally

**Setup.** Use Node 24 ([.node-version](.node-version)) and the npm that comes with it.

```sh
npm ci
```

npm 11.20 prints `npm warn install-scripts ... not yet covered by allowScripts` for `esbuild` and `workerd`. On December 7, 2026 the build still succeeded with that warning.

**Next.js dev server** (guides, keyword search, sign-in pages):

```sh
npm run dev
```

Open [localhost:3000](http://localhost:3000) and browse the guides at `/docs`. Search for "Stripe" and open a heading in the results. A signed-out visit to `/support`, `/ask` or `/admin` shows the sign-in entry. This server has no launch gate, cron, deployed manifest or Cloudflare bindings, and anything that needs the database or Gemini reports itself unavailable.

**The real Worker, with the gate and cron:**

```sh
npm run build:worker
npx wrangler dev --test-scheduled
```

- `wrangler dev` serves on `http://localhost:8787` (add `--port <n>` if that port is taken) with local bindings and the committed vars.
- `/` returns the staged 503 with `X-Robots-Tag: noindex` and the security headers, exactly as production does while gated.
- To browse past the gate locally, add `--var PORTAL_LIVE:true`. This changes only your local run.
- Trigger one scheduled tick with `curl "http://localhost:8787/__scheduled?cron=*/5+*+*+*+*"`. With no secrets the terminal logs `{"event":"docs-index","status":"unconfigured",...,"missing":["GEMINI_API_KEY","DOCS_SUPABASE_SERVICE_ROLE_KEY"]}`.
- The retention sweep runs only on the 09:20 UTC tick. The email drain runs only when `PORTAL_LIVE` is `true` **and** `CRON_SECRET` and `SENDGRID_API_KEY` are set.
- All of this was checked locally on December 7, 2026.

**Local secrets.** `wrangler dev` reads an ignored `.dev.vars` file; `.gitignore` excludes `.env*` and `.dev.vars*`. The setting names are in the [configuration table](#configuration).

- Do not put the documentation project's service-role key, the SendGrid key or a real Gemini key in a local file unless the owner asks for that specific test. `DOCS_SUPABASE_URL` is pinned to the real documentation project, so a local service key writes to it.
- Without those keys, the database, assistant and email paths fail closed and report themselves unavailable. That is the expected local behavior.
- The SQL behavior is covered offline by `npm run test:db`.

## Check a change

| Command | What it checks | Needs |
| --- | --- | --- |
| `npm run verify` | `next typegen` + TypeScript, every `node --test` suite in `tests/` and `scripts/`, the MDX manifest (`brain-sync.mjs --check`), the screenshot check (`screenshot-check.mjs`) and the public-repository safety scan. **Run before every commit.** | Nothing external |
| `npm run test:db` | Applies every migration in order, then every `supabase/tests/*.sql` fixture, in an in-memory PGlite with pgvector | Nothing external (no Docker) |
| `npm run build` | `next build` | Nothing external |
| `npm run build:worker` | Runs [scripts/build-worker.mjs](scripts/build-worker.mjs): `next build`, OpenNext bundle (with the 4 prerendered-only routes stripped from the server function), `populateCache local` into `.open-next/assets/cdn-cgi/_next_cache`, and `brain-sync.mjs --manifest` (metadata + internal `ASSETS` files) | Nothing external |
| `npx wrangler deploy --dry-run --outdir .worker-check` | Packages the Worker without uploading it | A prior `build:worker` |
| `node scripts/check-bundle-size.mjs .worker-check/worker.js` | Gzipped bundle budget (2.9 MiB by default; `WORKER_GZIP_BUDGET_MIB` overrides) | A prior dry run |
| `node sso/build.mjs && npx wrangler deploy --dry-run --config sso/wrangler.jsonc` | Builds and packages the SSO Worker | Nothing external |
| `node scripts/ci-db.mjs` | The same SQL suite on the pinned Supabase Postgres 17 image that CI uses | Docker |
| `node scripts/screenshot-check.mjs` | WebP headers (dimensions, size, no EXIF/XMP), `content/screenshots.json` registry parity and `<Screenshot>` MDX usage | Nothing external |
| `node scripts/safety-scan.mjs` | Secret, email and private-data patterns in tracked files | Nothing external |
| `node scripts/brain-eval.mjs --offline` | Retrieval evaluation harness without network calls. Without `--offline` and without `GEMINI_API_KEY` it skips; with a key it calls Gemini, which needs owner approval. | Nothing external with `--offline` |

**CI.** One path-aware workflow, [ci.yml](.github/workflows/ci.yml), reports a single check named `ci`. It runs on non-draft pull requests to `main` and on manual dispatch. [scripts/ci-scope.mjs](scripts/ci-scope.mjs) decides what runs:

- The safety scan always runs.
- `README.md` and `docs/*.md` edits skip the app suites. The exception is `docs/operator-release.md`, which [tests/env-matrix.test.mjs](tests/env-matrix.test.mjs) checks against the code.
- SSO and shared auth paths add the SSO build and dry run.
- `supabase/**` and SQL files add the Postgres + pgvector migration and fixture run (`node scripts/ci-db.mjs`). They do not add `npm run verify`.

There is no duplicate run on push to `main`. Cloudflare Workers Builds runs `npm run verify` before every deploy from `main`. Force a full run on a branch only with the owner's go-ahead: `gh workflow run ci.yml --ref <branch>`.

## Configuration

Names only. Values never go in this repository, in logs, in issues or in chat. The source of truth for storage types is the [environment matrix](docs/operator-release.md#portal-environment-matrix). [tests/env-matrix.test.mjs](tests/env-matrix.test.mjs) checks that matrix against every setting the code reads, and [tests/docs-links.test.mjs](tests/docs-links.test.mjs) checks this table against the matrix.

- **`wrangler.jsonc` var:** committed and reviewed. A deploy always reapplies it.
- **Secret:** set with `npx wrangler secret put NAME --name cleanquote-documentation` or in the dashboard. A deploy never touches it.
- **Binding:** declared in `wrangler.jsonc` and provided by Cloudflare.

`keep_vars: true` makes deploys keep any extra plaintext dashboard variables. Prefer secrets for anything that is not committed.

### Documentation Worker settings

| Setting | Storage | What breaks without it |
| --- | --- | --- |
| `DOCS_ORIGIN` | `wrangler.jsonc` var | Origin checks, redirects and email links. Sign-in and every form post fail. SSO also requires the exact production origin. |
| `DOCS_SUPABASE_URL` | `wrangler.jsonc` var | Every database call. Code refuses any value other than the documentation project URL. |
| `PORTAL_LIVE` | `wrangler.jsonc` var | Anything but exactly `true` keeps the site gated (503, noindex) and stops the email drain. This is the launch switch. Change it only by a reviewed PR. |
| `GEMINI_EMBEDDING_MODEL` | `wrangler.jsonc` var | Indexing (cron logs `unconfigured`), semantic search and the assistant. Changing it builds a separate index. |
| `GEMINI_CHAT_MODEL` | `wrangler.jsonc` var | Assistant answers. |
| `SUPPORT_FROM_EMAIL` | `wrangler.jsonc` var | The drain refuses to send (503, outbox stays pending). It must be on the SendGrid-authenticated `sending.thecleanquote.com`. |
| `SUPPORT_REPLY_TO_EMAIL` | `wrangler.jsonc` var | Emails go out without a Reply-To; replies would hit the sending subdomain, which has no mailbox. |
| `DOCS_SUPABASE_SERVICE_ROLE_KEY` | Secret | Everything stateful: sign-in, sessions, assistant, tickets, admin, indexing, retention. Pages report "temporarily unavailable". |
| `CLEANQUOTE_PUBLISHABLE_KEY` | Secret | Sign-in (`/auth/callback` 503 "Sign-in unavailable."). Must be CleanQuote's publishable or anon key; a service key is refused. |
| `TURNSTILE_SITE_KEY` | Secret | The ticket form shows "Ticket verification is temporarily unavailable." with a disabled submit button. |
| `TURNSTILE_SECRET_KEY` | Secret | Ticket creation (`unavailable`). |
| `GEMINI_API_KEY` | Secret | Indexing (cron `unconfigured`), semantic search (empty results) and the assistant (unavailable). |
| `SENDGRID_API_KEY` | Secret | Email. The scheduler skips the drain, so notifications stay pending. |
| `CRON_SECRET` | Secret | Email. The scheduler skips the drain, and a mismatch logs `Ticket email dispatch failed: 403`. |
| `DOCS_PREVIEW_SECRET` | Secret | Staged preview. With no secret nobody can see the staged site; under 32 characters only the header works and `/__preview` is 404. |
| `DOCS_GAP_AGENT_TOKEN` | Secret | Optional. Without it, or under 32 characters, `/api/ai/gaps` returns 401 and agents claim nothing. |
| `CLEANQUOTE_EMAIL_OTP_ENABLED` | Secret | Optional flag, unset at launch. Exactly `true` shows the email-code sign-in, which needs production mail changes first. |
| `DOCS_SSO_ENABLED` | Secret | Optional flag, unset at launch. Exactly `true` (with a valid key) shows "Continue with your CleanQuote account". |
| `DOCS_SSO_PUBLIC_JWK` | Secret | Optional. The issuer's P-256 public key. SSO stays off without a valid one. |
| `CF_VERSION_METADATA` | Binding | `/admin/status` cannot show the serving version. |
| `SEMANTIC_RATE_LIMITER` | Binding | Without it there is no per-client semantic limit (normally 20/min); only the global SQL budget applies. |
| `PREVIEW_RATE_LIMITER` | Binding | Without it there is no per-client preview-form limit (normally 5/min); only the one-second wrong-guess delay applies. |
| `ASSETS` | Binding | Static assets (CSS, JS, fonts, images), prerendered route cache (`cdn-cgi/_next_cache`), and internal Worker-only index metadata/chunks (`cdn-cgi/docs-index.json`, `cdn-cgi/docs-pages.json`). |

The Cloudflare build/deploy credential lives in Workers Builds, separate from runtime secrets.

### SSO Worker settings

These belong to `cleanquote-documentation-sso` ([sso/wrangler.jsonc](sso/wrangler.jsonc)), which is not deployed. They are `CLEANQUOTE_PUBLISHABLE_KEY`, `CLEANQUOTE_OAUTH_CLIENT_ID`, `CLEANQUOTE_OAUTH_CLIENT_SECRET` (only if the registered client needs one), `DOCS_SSO_PRIVATE_JWK` and the `SSO_ASSETS` binding. See [single sign-on configuration](docs/operator-release.md#app-origin-single-sign-on-configuration).

### Operator, agent and CI environment

These are read by scripts, not by the Worker:

- `DOCS_ORIGIN`, `DOCS_GAP_AGENT_TOKEN`, `DOCS_PREVIEW_SECRET` (while staged) and `CLEANQUOTE_APP_CHECKOUT` are read by the gap client ([scripts/gap-client.mjs](scripts/gap-client.mjs)), the MCP server and the CLI. They belong in the T3 Code MCP server environment, never in a file.
- `GEMINI_API_KEY` and `GEMINI_EMBEDDING_MODEL` are read by `scripts/brain-eval.mjs`.
- `WORKER_GZIP_BUDGET_MIB` is read by the bundle check.
- `WORKERS_CI_COMMIT_SHA` (Workers Builds) or `GITHUB_SHA` is read by `brain-sync.mjs --manifest` to record the build commit.
- `GITHUB_EVENT_NAME`, `BASE_SHA`, `HEAD_SHA` and `GITHUB_OUTPUT` are read by `ci-scope.mjs`.

## Scheduled work

`wrangler.jsonc` sets one cron, `*/5 * * * *`. Each tick, [worker.mjs](worker.mjs) `scheduled` does three things:

| Job | When | What it does | Log line |
| --- | --- | --- | --- |
| Index | Every tick, staged or live | Leases batches (6 inputs, 2 Gemini calls at a time, at most 10 batches or about 55 s per tick) until the deployed manifest is published, then switches the index atomically | One `{"event":"docs-index",...}` JSON line per tick |
| Retention | The tick at 09:20 UTC | `docs_retention_sweep()`: unused vectors after 14 days, `accepted`/`cancelled` notifications after 90 days, idle quota counters after 7 days, sessions expired over 1 day. At most 500 rows per category per run. Conversations, tickets, replies and gaps are kept. | `{"event":"docs-retention",...}` |
| Email drain | Every tick, only if `PORTAL_LIVE` is `true` and `CRON_SECRET` and `SENDGRID_API_KEY` are set | `POST /api/tickets/drain` claims up to 10 due notifications and sends them | Nothing on success; `Ticket email dispatch failed: <status>` on failure |

## Data model

Everything is in the documentation project. Every table has RLS enabled and **no** policies. No privileges are granted to `anon` or `authenticated`, every function is `security invoker` and executable by `service_role` only, and the Worker uses the service role through RPCs and PostgREST. "Created by" and "Changed by" name files in [supabase/migrations](supabase/migrations).

| Table | Holds | Created by | Changed by |
| --- | --- | --- | --- |
| `docs_index_state` | Singleton: the published index revision, model, manifest hash and input format | `20261207195526_brain.sql` | `20261208040000_index_publication.sql` |
| `docs_chunks` | Searchable published chunks: title, `/docs` URL, body, 768-dimension embedding, revision | `20261207195526_brain.sql` | `20261208040000_index_publication.sql` |
| `docs_index_job` | Progress for the deployed manifest: target hash, model, format, manifest, leases, published revision | `20261207200307_deployed_index.sql` | `20261208040000_index_publication.sql` |
| `docs_vector_cache` | Embeddings keyed by model, input format and input hash, reused across deploys | `20261207200307_deployed_index.sql` | `20261208040000_index_publication.sql`, `20261208070000_ops.sql` (`unused_since`) |
| `docs_conversations` | Assistant conversations per business and user: messages, search history, `escalation_allowed` | `20261207195526_brain.sql` | Functions in `20261208050000_assistant_feedback.sql` |
| `doc_gaps` | The Tier 4 queue | `20261207195526_brain.sql` | `20261208050000_assistant_feedback.sql` (`top_score`, `decline_kind`), `20261208060000_gap_lifecycle.sql` (notes, timestamps, ticket key, evidence format) |
| `docs_ai_budget` | Global per-minute and per-day budgets for the assistant and semantic search | `20261207195526_brain.sql` | `20261208030000_assistant_limits.sql` |
| `docs_assistant_quota` | Per-user hourly and per-business daily assistant counters | `20261208030000_assistant_limits.sql` | |
| `portal_sessions` | Documentation sessions: token and nonce hashes, user, business (null for a staff-only session), email, expiry | `20261207195529_identity.sql` | `20261207200824_membership_tenant_key.sql`, `20261208020000_portal_session_sliding.sql` (sliding expiry, `portal_session_tenant_guard`), `20261208080000_staff_settings.sql` |
| `docs_sso_redemptions` | One-time SSO assertion redemptions | `20261207205000_sso_redemption.sql` | `20261208020000_portal_session_sliding.sql` (function) |
| `support_staff` | Staff directory: CleanQuote Auth user ID, email, `owner` or `agent`, `receive_ticket_emails` | `20261207195627_tickets.sql` | Functions in `20261208080000_staff_settings.sql` |
| `support_owner_binding` | The bound owner's Auth user ID, pinned at the owner's first sign-in | `20261207201444_support_owner_binding.sql` | |
| `support_recipient_emails` (view) | Staff alert recipients | `20261207201444_support_owner_binding.sql` | |
| `support_tickets` | Tickets: business, user, subject, status, assignee, conversation, transcript and search snapshot, documentation flag | `20261207195627_tickets.sql` | `20261208010000_support_v2.sql` (priority, `closed_by`, `resolved_at`), `20261208100000_ticket_actions.sql` (`priority_rank`) |
| `support_replies` | Ticket thread: customer, staff and system entries | `20261207195627_tickets.sql` | `20261208010000_support_v2.sql` (system role) |
| `support_notifications` | Email outbox with states `pending`, `sending`, `accepted`, `failed`, `unknown`, `cancelled` | `20261207195627_tickets.sql` | `20261208010000_support_v2.sql` (event type, coalescing), `20261208090300_notification_coalesce.sql`, `20261208090400_review_assistant_email.sql` |
| `docs_retention_runs` | Results of the daily sweep | `20261208070000_ops.sql` | |

Later migrations that change only functions: `20261208090200_review_tickets.sql` (ticket lock order) and the files named above. The RPCs are `docs_*` (index, assistant, feedback, gaps, ops) and `support_*` (tickets, staff, outbox). Find any of them with `git grep -n "function public.<name>" supabase/migrations`. The newest definition wins.

## Release and go-live

- **How a release works:** a reviewed merge to `main` triggers Workers Builds (`npm run build:worker`, then `npm run verify && npx wrangler deploy`). Migrations are applied separately, to `dipqlymqsddvswjvmypk` only.
- **Going live:** follow the ordered [go-live checklist](docs/operator-release.md#go-live-checklist): CI on the release commit, the migrations, secrets, Workers Builds and plan, deploy, index publication, one SendGrid acceptance, a staged walkthrough through the [browser preview](docs/operator-release.md#private-preview), the owner's first sign-in, cancelling test notifications, then `PORTAL_LIVE=true` through a reviewed PR.
- **Rollback:** revert the `PORTAL_LIVE` change, or roll back the Worker version in Cloudflare. Fix schema forward ([recovery](docs/operator-release.md#recovery)).
- **Owner approval** is needed for each deploy, migration, secret, email send and the launch switch.

## Read the current state without changing anything

Every command here only reads. Run them from this checkout.

| Question | How to answer it |
| --- | --- |
| What is this checkout? | `git remote get-url origin`, `git status --short --branch`, `git log --oneline -5` |
| What is on `main` and in review? | `git fetch origin` then `git log --oneline origin/main -5`; `gh pr list --repo bloodbruise7/cleanquote-documentation`; `gh pr view 1 --repo bloodbruise7/cleanquote-documentation --json state,headRefOid,mergeCommit,statusCheckRollup` |
| Did CI pass on that commit? | `gh run list --repo bloodbruise7/cleanquote-documentation --workflow ci.yml --limit 5` |
| Which Worker version is serving, and from which commit? | `npx wrangler deployments list --name cleanquote-documentation` (needs a Cloudflare login); the dashboard's **Workers & Pages → cleanquote-documentation → Deployments** and **Builds**; `/admin/status` (bound owner) shows the version ID and build commit |
| Is the site live? | `git show origin/main:wrangler.jsonc` and look at `PORTAL_LIVE`. Then `curl -sI https://documentation.thecleanquote.com/`: 503 with `X-Robots-Tag: noindex` means staged; 200 without it means live. `/admin/status` says **Live** or **Staged**. |
| Which secrets are set? | `npx wrangler secret list --name cleanquote-documentation` (names only); `/admin/status` lists every setting as set or missing |
| Which migrations are applied? | Confirm the project ref is `dipqlymqsddvswjvmypk`, then use one of: the Supabase MCP `list_migrations` tool for that project; the dashboard's migration history; `supabase migration list --linked` after checking the link. Compare with `ls supabase/migrations`. A file on a branch proves nothing. |
| Is the index published and current? | `npx wrangler tail cleanquote-documentation --format json` for `docs-index` lines; the [read-only index query](docs/operator-workflows.md#search-and-indexing); `/admin/status` |
| Is email flowing? | The count-only query in [support email](docs/support-email.md); `/admin/status` outbox section |
| What manifest does this commit build? | `node scripts/brain-sync.mjs --check` prints the chunk count and manifest hash |

Never run SQL fixtures, `/api/tickets/drain`, `wrangler deploy`, `wrangler secret put` or `supabase db push` to "check" something.

## Troubleshooting

### Log lines

Read them with `npx wrangler tail cleanquote-documentation --format json` or in Workers Logs. None of them contain secrets, user text or document text.

| Line | Meaning | What to do |
| --- | --- | --- |
| `docs-index` `published` | Rebuilt and switched atomically; `manifest` is the first 12 hex of the hash | Nothing |
| `docs-index` `current` | Already up to date | Nothing |
| `docs-index` `pending` | Hit the per-tick cap; progress is saved | Wait for the next tick |
| `docs-index` `busy` / `superseded` | Another lease is running, or a newer deployment took over | Nothing, unless it persists |
| `docs-index` `unconfigured` with `missing` | A required setting is absent (names listed). The cron makes no database calls while unconfigured. | Set the named secret |
| `docs-index` `error` with `httpStatus` / `providerStatus` | Gemini or storage failed; vectors done before the failure are saved | Check the key, the model name and the database; it resumes next tick |
| `docs-retention` `ok` | The daily sweep ran; the fields are counts | Nothing |
| `docs-retention` `unconfigured` / `error` | Missing database setting, or the sweep RPC failed (before `20261208070000_ops.sql` is applied it does not exist) | Apply the migration or fix the setting |
| `docs-assistant` `provider_error` / `provider_finish` / `invalid_response` / `error` | One assistant turn failed: an HTTP error, a blocked or truncated reply (`MAX_TOKENS`), or unparseable JSON. The user sees "unavailable" and no gap is recorded. | Check the key and model; repeated `MAX_TOKENS` means the output limit is too low |
| `Ticket email dispatch failed: 403` | `CRON_SECRET` does not match between scheduler and drain | Re-put `CRON_SECRET` |
| `Ticket email dispatch failed: 503` | Provider configuration missing, the database is unavailable, or a send ended `failed`/`unknown` | Check `/admin/settings` delivery issues and [support email](docs/support-email.md) |

### HTTP 503: common causes

| Where | Body or sign | Cause |
| --- | --- | --- |
| Every path, with `Retry-After: 3600` and `X-Robots-Tag: noindex` | "CleanQuote Help Center is being prepared for launch." | The launch gate: `PORTAL_LIVE` is not `true` and the request has no valid preview header or cookie. Expected while staged. |
| Every database, auth or email call fails at once | Pages say "temporarily unavailable"; `/auth/callback` returns "Sign-in is temporarily unavailable." | **The `fetch_redirect_error` compatibility flag is missing from `wrangler.jsonc`.** Without it workerd throws on `fetch(..., { redirect: 'error' })`, which every outbound call uses. This bug kept the index from ever publishing before it was fixed. |
| Sign-in | "Sign-in unavailable." | `CLEANQUOTE_PUBLISHABLE_KEY` is unset or not a publishable/anon key. |
| Sign-in | "Sign-in is temporarily unavailable." | CleanQuote Auth gave a non-definitive answer (rate limit, 5xx, `no_authorization`, `bad_jwt`), or documentation storage is unavailable. |
| Database pages and APIs | "Isolated support storage is unavailable." in the error path | `DOCS_SUPABASE_SERVICE_ROLE_KEY` unset, or `DOCS_SUPABASE_URL` is not the documentation project. |
| `/auth/sso/start` | "CleanQuote single sign-on is unavailable." | SSO is off (expected at launch), the JWK is invalid, or the origin is not the production docs origin. |
| `/api/tickets/drain` | "Notification processing unavailable." or JSON with `needsReview` | Provider configuration missing, the database is unavailable, or some sends need review. |
| `/api/ai` GET | `{ "signedIn": false }` with 503 | Session storage unavailable. |

More symptoms (login loops, missing ticket form, missing alerts, agent claim errors) are in the [troubleshooting table](docs/operator-workflows.md#troubleshooting-by-symptom).

## Known issues and open items

Also tracked, with how to reverse each decision, in [docs/decisions.md](docs/decisions.md#open-items).

- **Credentials** (names only):
  - The Workers Builds API token was replaced on December 7, 2026 by "cleanquote-documentation build token (2026-12-07)"; the old one had already been deleted or rolled.
  - The Worker's `SENDGRID_API_KEY` is now a mail-send-only key, "CleanQuote Help Center (mail send only, 2026-12-07)". The old "CleanQuote Documentation" key still exists in SendGrid, unused; delete it to finish that rotation.
  - The CleanQuote app's MCP operator token (prefix `cq_op_`) still needs rotating. It belongs to the production app's MCP endpoint, not to this Worker, so the owner rotates it in CleanQuote.
- **Cloudflare plan:** confirm Workers Paid. The Free plan's 10 ms CPU limit won't run OpenNext. Also confirm the Workers Builds commands match [the expected settings](docs/operator-release.md#workers-builds-configuration).
- **Similarity cutoff:** it stays 0.55 until `node scripts/brain-eval.mjs` runs with a real key. That is an operator task needing owner approval.
- **`platform_admin`:** it is admitted like `ultimate_super_admin`. If the owner wants only `ultimate_super_admin`, remove `platform_admin` from `tenantRoles` and `platformRoles` in [lib/auth-membership.ts](lib/auth-membership.ts) and from `roles` in [lib/auth-sso.ts](lib/auth-sso.ts), then update the tests.
- **Second factor:** accounts with a verified second factor cannot sign in. The TOTP-in-docs-login spec is deferred. The app has no enrollment UI, so this likely affects nobody.
- **SSO:** off. Enabling it needs the five prerequisites in [decisions](docs/decisions.md#2026-12-07-single-sign-on-bridge-built-and-off-at-launch).
- **Rate-limit namespaces:** `41001` and `41002` are account-wide. Change them if they collide with another Worker.
- **Keyword index:** it is rebuilt once per isolate (the OpenNext default cache), not served from static assets.
- **Recent sign-ins:** "Recent portal sign-ins" on `/admin/settings` covers about one day, because expired sessions are purged a day after they end.
- **Back/forward cache:** restoring a submitted ticket form from the browser's back/forward cache can reuse its request ID, so the second send is dropped as a duplicate. This edge case is not fixed.
- **Ticket throttle:** ticket creation is not counted in the 20-per-hour customer throttle. It is bounded by Turnstile, the 5-active cap and the assistant limits.
- **Assistant quota:** it is spent even when the global budget then refuses the turn. This is deliberate.
- **Retry delivery:** "Retry delivery" on an `unknown` row can double-send if SendGrid had already accepted the first attempt. Check provider activity first.
- **App repository wording:** the app's MCP approval page (`MCPAuthorize.jsx`) says texts go only to "customers who have opted in". The server texts any saved number unless it has opted out or is on Do Not Disturb. This needs fixing in the app repository; the help-center guide is already correct.
- **Mobile header:** the header switches to the mobile menu below 1040 px.
- **CI coverage gaps:** CI skips `npm run verify` for README/docs-only and SQL-only PRs, so [tests/docs-links.test.mjs](tests/docs-links.test.mjs) first runs in CI only on a PR that also changes code, or in Workers Builds before deploy. Run `npm run verify` locally.
- **Deferred specs:** data-driven home and categories, TOTP in docs login, auto-resolving stale tickets, a local stack/dev harness, the live sign-in receipt (the owner does it at go-live) and staged end-to-end tests.

## Where to start

**New engineer or agent, first hour:**

1. [AGENTS.md](AGENTS.md): the rules.
2. This README's [orientation](#orientation-in-60-seconds) and [architecture](#architecture).
3. [docs/decisions.md](docs/decisions.md): what is settled and why.
4. [docs/operator-release.md](docs/operator-release.md): the release state and go-live checklist.
5. `npm ci && npm run verify && npm run test:db` to prove your checkout is healthy.
6. [Read the current state](#read-the-current-state-without-changing-anything) before you assume anything is deployed or applied.

**By task:**

| Task | Implementation | Handoff |
| --- | --- | --- |
| Change an article, navigation, or homepage | [MDX content](content/docs), [home](app/page.tsx), [navigation metadata](content/docs/meta.json), [guide search](components/guide-search.tsx) | [Article inventory, proposed coverage and review](docs/content-program.md) |
| Change search, citations or index publication | [Brain](lib/brain.ts), [index Worker](lib/brain-index-worker.mjs), [manifest builder](scripts/brain-sync.mjs), [AI routes](app/api/ai) | [Retrieval and indexing](docs/operator-workflows.md#search-and-indexing) |
| Diagnose sign-in or tenant membership | [App-origin SSO Worker](sso), [portal auth routes](app/auth), [membership verifier](lib/auth-membership.ts), [documentation sessions](lib/auth.ts) | [Identity integration](docs/portal-sign-in.md) and [release status](docs/operator-release.md) |
| Change tickets, staff settings or escalation | [Customer workspace](app/support), [staff pages](app/admin), [write endpoints](app/api/tickets), [ticket accessors](lib/tickets.ts) | [Customer and staff workflows](docs/operator-workflows.md#customer-and-staff-workflows) |
| Find unanswered questions, or process an approved documentation gap | [Staff review](app/admin/doc-gaps), [agent endpoint](app/api/ai/gaps), [MCP server](scripts/doc-gaps-mcp.mjs), [queue client](scripts/brain-gaps.mjs) | [Review through publication](docs/documentation-gap-workflow.md) and the [batch prompt](docs/agent-doc-batch.md) |
| Investigate an email | [Drain](app/api/tickets/drain/route.ts), [rendering](lib/ticket-email.ts), [scheduler](worker.mjs), [staff settings](app/admin/settings) | [Sender, retries and receipts](docs/support-email.md) |
| Change the launch gate, headers or status page | [Gate](lib/launch-gate.mjs), [status](lib/ops-status.ts), [retention](lib/ops-retention.mjs) | [Private preview](docs/operator-release.md#private-preview), [release status page](docs/operator-release.md#release-status-page) |
| Change schema or release the Worker | [Versioned migrations](supabase/migrations), [SQL fixtures](supabase/tests), [CI](.github/workflows), [Worker entry](worker.mjs), [Wrangler settings](wrangler.jsonc) | [Environment, deployment and verification](docs/operator-release.md) and [AGENTS.md](AGENTS.md#database-migrations) |

## Glossary

| Term | Meaning |
| --- | --- |
| Gap | A `doc_gaps` row: evidence that the guides missed something (`low_confidence`, `thumbs_down`, `ticket_escalation`, `resolved_ticket`). Stages: Needs review, Approved, Claimed, PR open, Published, Dismissed. |
| Bound owner | The one account pinned in `support_owner_binding` at the owner's first sign-in. Only it can approve gaps for agents or open `/admin/status`. Another account that later reuses the email cannot take it over. |
| Staff-only session | A documentation session for a CleanQuote platform account with no business. It is accepted only if `support_staff` lists the account, it never sees customer pages, and it reaches only `/admin`. |
| Lease | A time-limited claim. An agent's gap claim lasts 2 hours. An index batch lease stops two cron ticks doing the same work. A notification `sending` claim lets a lost send be reconciled as `unknown`. |
| Manifest | Written by `npm run build:worker`: chunkless `.open-next/docs-index-meta.json` (hash, input format and build commit, imported by `worker.mjs`) and the full `.open-next/assets/cdn-cgi/docs-index.json` (ordered chunks of every guide, loaded lazily from `ASSETS` by the cron and hash-verified). The Worker stamps the hash on every request, and the cron publishes an index for exactly that hash. |
| Input format | The embedding input version (`docs-input-v2`). A change re-embeds everything into a separate index. |
| Blue/green publication | The new index revision is fully built beside the old one, then switched in one transaction. Readers never see a half-built index. |
| Staged gate | `PORTAL_LIVE` not `true`: every request gets the 503 unless it proves it knows the preview secret. Scheduled email is also off. |
| Preview cookie | `__Host-docs-preview`, issued by `POST /__preview`: an expiry plus an HMAC keyed by the secret, valid 8 hours. Rotating the secret ends every preview. |
| Outbox states | `pending` (waiting), `sending` (claimed), `accepted` (SendGrid 202), `failed` (permanent or retries exhausted), `unknown` (response lost; might have sent), `cancelled` (recipient no longer eligible, or dismissed by the owner). |
| Coalescing | At most one pending email per recipient per ticket. Later events fold into it and raise `coalesced_count`. `assigned` is never downgraded. |
| Escalation | Turning an assistant conversation into a ticket. It is allowed only after a decline or a thumbs-down. |
| Tenant | A CleanQuote business ID (opaque text). Customer access always checks user **and** tenant. |

## Documentation index

| Document | Read it for |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Rules and workflow for coding agents |
| [docs/decisions.md](docs/decisions.md) | Dated decision log and open items |
| [docs/blueprint-delta.md](docs/blueprint-delta.md) | How the build differs from the original blueprint |
| [docs/operator-release.md](docs/operator-release.md) | Release snapshot, environment matrix, Workers Builds, go-live checklist, preview, rotation, recovery |
| [docs/operator-workflows.md](docs/operator-workflows.md) | Indexing, assistant behavior, customer and staff workflows, safe verification, troubleshooting |
| [docs/portal-sign-in.md](docs/portal-sign-in.md) | Sign-in, membership, sessions, platform accounts, SSO |
| [docs/support-email.md](docs/support-email.md) | Sender, outbox, rendering, retries, delivery states |
| [docs/documentation-gap-workflow.md](docs/documentation-gap-workflow.md) | Gap lifecycle, privacy guard, MCP server, token rotation |
| [docs/agent-doc-batch.md](docs/agent-doc-batch.md) | Ready-to-paste prompt for a documentation agent |
| [docs/content-program.md](docs/content-program.md) | Guide inventory, screenshot conventions and content backlog |
