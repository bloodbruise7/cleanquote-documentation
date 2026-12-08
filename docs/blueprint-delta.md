# Blueprint versus the build

On 2026-12-07 the owner gave an architecture blueprint for documentation.thecleanquote.com. It described four tiers:

1. Public documentation with hybrid search.
2. An authenticated AI assistant grounded in a pgvector "MCP-Brain".
3. Authenticated ticketing with a staff admin and SendGrid alerts.
4. A `doc_gaps` queue that t3code agents turn into new articles.

The blueprint's stack was Cloudflare Pages + Workers, Next.js with Fumadocs, a dedicated Supabase project, Gemini and SendGrid.

This document records, section by section, what was built as specified, what changed and why, and what was deferred. The reasons behind each change are dated in [decisions.md](decisions.md). The system as built is described in the [README](../README.md).

**Status key.**

- **As specified:** built the way the blueprint said.
- **Changed:** built, but differently; the reason is given.
- **Added:** not in the blueprint.
- **Deferred:** not built yet.

## Summary

| Blueprint section | Implementation | Deviation and reason | Status |
| --- | --- | --- | --- |
| 1. Isolated app, no cross-contamination with production | Separate repository, Worker and Supabase project (`dipqlymqsddvswjvmypk`). Production is read-only through pinned endpoints in `lib/auth-membership.ts`. | Stricter than the blueprint. Storage code refuses any other project, and only owner-approved production touches are allowed. | As specified |
| 1. Tiered funnel: search, then assistant, then ticket, then gap queue | All four tiers. A ticket requires an assistant conversation that declined or got a thumbs-down. | None. This matches "triggered only if the AI assistant cannot resolve the issue". | As specified |
| 2. Hosting: Cloudflare Pages + Workers | One Worker running the OpenNext build, with assets served Worker-first. | A single Worker lets one launch gate cover every route and asset, and holds the cron and rate-limit bindings. | Changed |
| 2. Cloudflare WAF, rate limiting, Turnstile | Turnstile on ticket creation. Workers Rate Limiting bindings for anonymous semantic search (20/min) and the preview form (5/min). Global spend budgets in SQL. | No WAF rules are configured from this repository; dashboard WAF is outside the code. | Changed |
| 2. Next.js App Router + Fumadocs | Next.js 16 App Router + Fumadocs (MDX, sidebar, TOC). | | As specified |
| 2. Pagefind static search | The Fumadocs static keyword index, exported once by `/api/search` and searched in the browser. | Fumadocs' own index works inside the Worker build with no post-build HTML crawl. | Changed |
| 2. Dedicated Supabase project (Free tier) with pgvector | Dedicated project with pgvector. | The owner approved a paid plan for the project. The 5-minute cron also keeps the database active. | Changed |
| 2. Gemini `gemini-2.5-flash` + `text-embedding-004` | `gemini-3.5-flash-lite` for answers and `gemini-embedding-2` (768 dimensions, task-prefixed inputs) for embeddings. Both are committed vars. | These newer models were available on 2026-12-07. | Changed |
| 2. SendGrid alerts to staff, defaulting to the owner | SendGrid through a transactional outbox drained by the cron. From `support@sending.thecleanquote.com`, Reply-To `brandon@thecleanquote.com`. Alerts default to the owner until the directory changes. | SendGrid authenticates only the `sending.` and `app.` subdomains, so the From address had to move off the root domain. | Changed |
| 3. Silent SSO with a shared `DOCS_SSO_SECRET` JWT from the app | Password sign-in against CleanQuote Auth in the browser, a caller-scoped `profiles` read, then a session owned by the help center. An OAuth/PKCE SSO bridge on `app.thecleanquote.com/__docs-sso/*` with a P-256 signed assertion is built but off. | No production app change or shared secret was needed for launch. The bridge avoids a long-lived shared secret. | Changed (SSO deferred) |
| 3. JWT payload with name, business name, plan tier, role | The session holds only the Auth user ID, business ID and email. Membership comes from the caller's own `profiles` row. | Data minimization; nothing else is needed. Plan tier is not read. | Changed |
| 3. Session cookie `cq_docs_session`, 7 days | `__Host-cq-support`, stored only as a hash in the database. 60 minutes idle, 8 hours at most. | It bounds how long a removed user keeps access. | Changed |
| 3. Direct visitors see a log-in prompt for Tiers 2 and 3 | `/ask`, `/support` and `/admin` show a sign-in entry that leads to `/auth/start`. Guides and search need no sign-in. | Sign-in happens on the help center itself. | As specified |
| 4A. `doc_chunks` (slug, anchor, heading, content, content hash, 768-d embedding, ivfflat index) | `docs_chunks` (title, `/docs` URL with anchor, body, 768-d embedding, revision), plus `docs_vector_cache` keyed by model, input format and input hash, and `docs_index_job` for progress. | Blue/green publication needs revisions, and the cache replaces per-row content hashes. No ANN index: an exact scan over about 41 chunks is fast and exact. | Changed |
| 4B. `support_staff` (id, email, display name, role, alert toggle, active flag), seeded with the owner | `support_staff` keyed by the CleanQuote Auth user ID, with email, role (`owner`/`agent`) and `receive_ticket_emails`. `support_owner_binding` pins the owner at first sign-in. | Identity by verified user ID, not email, so a reused email gains nothing. No display name or active flag; removing the row removes access. | Changed |
| 4C. `support_tickets` (user and business names, plan tier, initial search query, AI transcript, statuses `open`/`waiting_on_user`/`resolved`/`closed`, priority, assignee, `needs_doc_article`) | `support_tickets` with business ID, user ID, customer email, subject, status `open`/`waiting`/`resolved`, staff-only priority, assignee, required conversation ID, transcript and search-history snapshots, `docs_flagged`, `closed_by`, `resolved_at`. | Fewer personal fields. One terminal state (`resolved`, with `closed_by` saying who closed it). The search query lives in the search-history snapshot. | Changed |
| 4C. `ticket_messages` (sender type user/staff, sender email) | `support_replies` (author ID, author role `customer`/`staff`/`system`). | System entries record closes and reopens. Authors are IDs, not emails. | Changed |
| 4D. `doc_gaps` (source, user question, attempted answer, similarity score, context notes, statuses `pending`/`in_progress`/`pr_opened`/`published`/`ignored`, PR URL) | `doc_gaps` with `reason` (`low_confidence`, `thumbs_down`, `ticket_escalation`, `resolved_ticket`), references to the conversation, turn and ticket, `area`/`intent` taxonomy, `top_score`, `decline_kind`, owner-written `reviewed_question` and `reviewed_notes`, `evidence_refs`, private `triage_notes`, status `open`/`claimed`/`pr_opened`/`published`/`ignored`, a canonical `pr_url`, a claim lease and lifecycle timestamps. | Private text stays in the conversation and ticket. Agents receive only what the owner wrote after a privacy guard. | Changed |
| 5 (Tier 1). Search bar on the home page and sticky header; Pagefind plus semantic fallback | Both search UIs. Keyword search first; semantic results added after 600 ms when there are no keyword page hits or the query has 3 or more words. | Semantic calls are limited to queries likely to need them. | Changed |
| 5 (Tier 1). `scripts/sync-brain.ts` embeds at build time or in a GitHub Action | `npm run build:worker` writes a manifest. The deployed Worker's 5-minute cron embeds missing chunks and switches the index atomically. | Builds hold no database or Gemini secrets, readers never see a half-built index, and no Actions run is needed. | Changed |
| 5 (Tier 2). Assistant offered below search results and as a panel inside articles | "Didn't find it? Ask CleanQuote AI about …" in search results, `/ask`, and a panel at the foot of every guide. | | As specified |
| 5 (Tier 2). `POST /api/ai/ask`, 30 messages per user per hour in KV or Upstash | `POST /api/ai` (same origin, signed in). SQL limits: 30 per user per hour, 150 per business per day, plus global per-minute and per-day ceilings. | No extra datastore, and spend is bounded globally as well as per user. | Changed |
| 5 (Tier 2). Top 5 chunks; under 0.72 logs a low-confidence gap; streamed answer with Markdown links | Up to 6 passages at or above 0.55. A JSON reply with at most 3 sentences, shown only when a verbatim quote verifies, with citations to guide headings. A decline records a `low_confidence` gap with `top_score` and `decline_kind`. | Quote verification replaces trust in the model. 0.72 was tuned for a different embedding model; 0.55 stays until a live evaluation. | Changed |
| 5 (Tier 2). Thumbs up/down; thumbs-down logs a gap and offers a ticket | Both recorded. A thumbs-down records a `thumbs_down` gap and unlocks the ticket. A thumbs-up records nothing else. | | As specified |
| 5 (Tier 3). Ticket needs a session, Turnstile and at most 5 open per business | All three, counting `open` and `waiting` as active. Customer replies are throttled to 20 per hour. | | As specified |
| 5 (Tier 3). Subject pre-filled from the search query; transcript, email, business and plan tier attached; a `ticket_escalated` gap recorded | Subject pre-filled from the query or the conversation. Transcript, search history, email and business ID attached; no plan tier. A `ticket_escalation` gap is recorded. | No plan tier, as above. | Changed |
| 5 (Tier 3). HTML alert with business name, plan tier, message, transcript summary and a link to `/admin/tickets/[id]` | Text and HTML alert with ticket number, subject, an escaped excerpt (up to 1,000 characters), business ID, assistant taxonomy and a link to `/admin?ticket=` (`/admin/tickets/<id>` redirects there). Coalesced per recipient per ticket. | Less personal data. Coalescing prevents floods. | Changed |
| 5 (Tier 3). `/admin` protected by session email; `/admin/tickets` filter, inline reply that emails the user, assign, "Flag for Documentation" on resolve | Staff are checked on every request by Auth user ID, which must also match the directory email. Filter, reply, assign, priority, status, and a documentation flag on resolve (records a `resolved_ticket` gap). A staff reply emails the customer a sign-in link without the reply text. | Customer email never carries staff reply text. Only the ticket-received receipt echoes the customer's own subject and message. | Changed |
| 5 (Tier 3). `/admin/settings` to add or remove staff and toggle alerts without code | Owner-only. People sign in once, then are added from "Recent portal sign-ins" or by user ID. Alert toggles, a zero-recipient warning and delivery reconciliation are included. | | Changed |
| 5 (Tier 3). `/admin/doc-gaps` lists pending items | Six-stage triage. Owner-only approve, revoke and reopen; private triage notes. | | Changed |
| 6 (Tier 4). MCP or CLI tools `get_pending_doc_gaps(limit=10)` and `mark_doc_gap_status` using the service-role key | A zero-dependency stdio MCP server and a CLI calling `POST /api/ai/gaps` with a scoped token: queue summary, claim one gap (2-hour lease), verify evidence references, record the PR, release. | Agents never hold database credentials and only see owner-approved, sanitized gaps. | Changed |
| 6 (Tier 4). Agents read the app repository, draft MDX, open a PR; the merge deploys and embeds | [agent-doc-batch.md](agent-doc-batch.md) is the prompt. Workers Builds deploys `main`; the cron embeds. The owner confirms publication in `/admin/doc-gaps`. | | As specified |
| 7. Thirty-article starter map | 8 verified guides plus a getting-started index. The rest is the backlog in [content-program.md](content-program.md). | Each guide must be verified against the app source. Launch scope was set to "full ticketing and a handful of guides". | Deferred |
| "MCP-Brain" | The pgvector index and `lib/brain*.ts`, used by the assistant and semantic search. It is not exposed as an MCP server; only the gap queue is. | Retrieval is a server feature; no agent needs direct access to it. | Changed |

## Added beyond the blueprint

- **Launch gate and private preview.** A 503 with `noindex` while staged, the `X-Docs-Preview` header or an 8-hour HMAC preview cookie, and security headers on every response ([operator-release.md](operator-release.md#private-preview)).
- **Owner status page.** `/admin/status` shows the serving version, index, outbox, gaps, retention and settings by name.
- **Daily retention sweep.** It keeps conversations, tickets and gaps ([decisions](decisions.md#2026-12-07-data-retention)).
- **Customer close and reopen** within 30 days, staff-only priority, and system entries in the thread.
- **Staff-only sessions** for platform accounts without a business, plus owner binding by Auth user ID.
- **Outbox states and reconciliation:** `pending`, `sending`, `accepted`, `failed`, `unknown`, `cancelled`, with retry and dismiss in settings.
- **Public-repository safety scan, path-aware CI and documentation consistency tests:** [tests/env-matrix.test.mjs](../tests/env-matrix.test.mjs) and [tests/docs-links.test.mjs](../tests/docs-links.test.mjs).

## Deferred

| Item | Where it stands |
| --- | --- |
| Silent single sign-on from the app | The bridge is built and off. It needs an OAuth client registration, an SSO Worker deploy, a public key and a real-account test ([decisions](decisions.md#2026-12-07-single-sign-on-bridge-built-and-off-at-launch)). |
| Remaining starter articles | Backlog in [content-program.md](content-program.md), fed by the gap queue. |
| Sign-in for accounts with two-step verification | The "TOTP in docs login" spec. |
| Data-driven home page and categories, auto-resolving stale tickets, a local stack/dev harness, staged end-to-end tests | Separate specs, not started. |
| Live calibration of the similarity cutoff | `node scripts/brain-eval.mjs` with a real key (operator, owner approval). |
