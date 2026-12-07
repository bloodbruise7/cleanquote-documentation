# Portal workflows and troubleshooting

## Search and indexing

The homepage uses Fumadocs keyword search first and semantic search when keywords yield no matches. Keyword results come from the built public guides. The semantic route and signed-in assistant use the deployed manifest, the configured embedding model and the dedicated pgvector index. A guide can be available in keyword search while its new semantic index is pending.

1. `npm run build:worker` compiles the Worker and emits `.open-next/docs-index.json` from public MDX. The manifest hash covers ordered titles, URLs and text. Per-input embedding keys include the input-format version (`docs-input-v2`), so an anchor move reuses unchanged text vectors while a format change always triggers a clean re-embed. For `gemini-embedding-2`, document inputs are sent as `title: <title> | text: <body>`, semantic queries as `task: search result | query: <q>`, and assistant queries as `task: question answering | query: <q>` (no `taskType` field).
2. The outer Worker places the built manifest hash into the internal request. A scheduled trigger runs every five minutes, including during gated preview. Within each tick, the index worker keeps leasing batches (up to 6 inputs per batch, 2 simultaneous Gemini embedding requests) until the manifest reaches `published`, `current`, `busy`, or `superseded`, or hits the per-tick safety cap (10 batches / ~55 s). The launch corpus (about 40 chunks) publishes within one or two ticks.
3. Publication is blue/green and atomic. Completed vectors are saved in `docs_vector_cache` keyed by `(model_name, input_format, input_hash)`. While a newer manifest rebuilds after a deploy, semantic search and the assistant continue answering from the previously published index as long as the embedding model and input format match. Once every chunk for the target manifest is cached, `docs_save_index_batch` inserts the complete replacement revision, moves `docs_index_state` to it, and prunes the superseded revision inside one transaction. Vectors from two embedding models or input formats are never mixed in a published index.
4. Each scheduled tick writes one structured JSON line to Cloudflare Workers Logs (`npx wrangler tail cleanquote-documentation`), without secrets or document text:
   - `{"event":"docs-index","status":"published","manifest":"<first 12 hex>","model":"gemini-embedding-2","batches":<n>,"embedded":<chunks>}` — rebuilt and switched atomically.
   - `status: "current"` — already up to date (`batches: 0, embedded: 0`).
   - `status: "pending"` — hit the per-tick batch/time cap; progress is saved in `docs_vector_cache` and resumes on the next 5-minute tick.
   - `status: "busy"` or `"superseded"` — another lease is active or a newer deployment tick took over.
   - `status: "unconfigured","missing":["GEMINI_API_KEY",...]` — one or more required settings are absent (names only, never values). Note that while `unconfigured`, the cron makes no database calls, so a free-tier Supabase project can auto-pause; once configured, the 5-minute cron checks also keep the project active.
   - `status: "error","httpStatus":...,"providerStatus":...` — Gemini or storage call failed; any vectors embedded before the failure were checkpointed first and will resume on the next tick.
5. The assistant retrieves documentation matches, asks Gemini to select up to three directly responsive passages and validates exact quotations and heading URLs before presenting them. Streaming returns progress and verified persisted passages. Unsupported questions, an unavailable model or negative feedback can make a conversation eligible for escalation. Storage failure must be repaired before a persisted support conversation is available.
6. SQL-enforced limits bound assistant and semantic retrieval spend: the assistant allows 30 messages per user per UTC hour, 150 messages per business per UTC day, and global ceilings of 45 requests per minute and 1,500 requests per UTC day; semantic search allows 90 requests per minute and 5,000 requests per UTC day, plus 20 requests per minute per client network through the `SEMANTIC_RATE_LIMITER` Worker binding (HTTP 429 with `Retry-After` before any database or Gemini call). Keyword search is a static index: `/api/search` exports it once and the browser searches it, so typing costs no Worker requests. Exceeding a per-user or per-business limit returns HTTP 429 with a `Retry-After` header before any Gemini call; exceeding a global budget returns an unavailable assistant turn (still eligible for support escalation) or empty semantic results. If an operator sees empty semantic results or unavailable assistant answers, inspect the manifest, model, minute and daily budgets, provider response and cron before editing articles.

**Read-only index check.** Run against the dedicated documentation project. Compare the hash with `node scripts/brain-sync.mjs --check` from the precise Worker commit. A matching target, model and published revision plus the expected chunk count establish storage publication. An actual query and heading link establish retrieval behavior.

```sql
select j.manifest_hash,
       j.model_name,
       jsonb_array_length(j.manifest) as target_chunks,
       s.model as published_model,
       (j.published_revision = s.revision) as revision_matches,
       (select count(*) from public.docs_chunks) as searchable_chunks
from public.docs_index_job as j
left join public.docs_index_state as s on s.singleton = j.singleton;
```

Avoid re-embedding the corpus to test index health. Compare the intended deployment and read state before retrying failed work. Use [the deployed index fixture](../scripts/brain-index-fixture.sql) and [the publication fixture](../supabase/tests/index_publication.sql) to reproduce partial batches, stale leases, rollbacks, blue/green switches and model/format changes offline.

## Customer and staff workflows

- **Customer.** A verified member opens `/ask`, asks a question and follows the cited public passages. If the answer fails to help, the customer can record negative feedback or escalate an unsupported answer. `/support?conversation=…` verifies the saved conversation belongs to that user and business and is eligible. The server validates Turnstile, enforces a business-wide cap of five active tickets and snapshots the server-stored conversation and its related searches. Creating a ticket enqueues a customer receipt email (`received:<ticket_id>`) in addition to the staff alert. Escalating the same conversation again with a new request appends the message as a customer reply while the ticket is active, or returns `already_open` if the ticket is resolved, so message text is never silently discarded. The portal does not attach unrelated browsing history.
- **Customer follow-up.** `/support` lists the signed-in user's own tickets for the verified business. Replies go into the private ticket thread, throttled to 20 customer messages per author per rolling 60-minute window (`rate_limited` on the 21st; staff replies and system entries are exempt). Customers can close their own active ticket (`status='resolved'`, `closed_by='customer'`, system reply + coalesced staff alert) and reopen a resolved ticket within 30 days (`reopen_expired` after 30 days) when the business is below the five-active-ticket cap (`active_limit`).
- **Staff.** `/admin` requires both verified portal identity and a matching staff record. Agents can filter status, open a ticket, reply, assign it, set staff-only priority (`low`, `normal`, `high`, `urgent`), change status and flag a resolution for documentation. Assigning a ticket to a different subscribed staff member enqueues a single `assigned:<request>` alert for that assignee; unassigning, reassigning to the same person, or assigning to an unsubscribed member sends nothing. Pending outbox notifications are coalesced per `(ticket_id, recipient, audience)` across both staff and customer audiences until claimed by `support_claim()`, keeping at most one pending email per recipient per ticket. Customers receive a sign-in link to their ticket; staff deep links open `/admin/tickets/[id]`.
- **Owner.** The first genuine sign-in by the designated verified owner account pins its immutable Auth user ID. A later account reusing that email cannot acquire ownership. Before that binding the default support address can receive eligible alerts without gaining dashboard access. Owners use `/admin/settings` to enroll/remove staff and adjust each member's `receive_ticket_emails` preference. Agents cannot change the directory.
- **Privacy.** The service uses both verified user ID and business ID for customer access. A staff session is elevated separately. Treat the authenticated thread, search history, customer identity and any support resolutions as private business records.

## Documentation gap to published guide

Low-confidence responses, negative feedback, escalations and flagged resolved tickets feed the private review queue. Staff inspect the original private evidence, write a new generalized question and verify commit-pinned product references. They may dismiss an inappropriate gap. A scoped documentation agent can claim an approved item, inspect the permitted evidence, open a public-facing MDX pull request and record the PR URL. Staff confirm publication after the article is available on the deployed site. The PR receipt, public article and queue status answer different questions during handoff.

Use the [staff and documentation-agent procedure](documentation-gap-workflow.md) for exact CLI commands, lease handling and completion criteria. The CLI targets the authenticated queue endpoint and takes its origin and token from the private environment. The outer private-preview gate still applies during the staged phase. An unmodified queue client sends its scoped bearer token only. An authorized staged test needs the preview header on that same docs-origin request as well. Never put the preview or lease token in a PR.

## Verify safely

| Test | Where to run | Evidence |
| --- | --- | --- |
| Clean database installation and permissions | `npm run test:db` (in-memory PGlite with pgvector, no Docker) or `node scripts/ci-db.mjs` (the pinned Supabase PostgreSQL 17 image that the SQL step of the [CI workflow](../.github/workflows/ci.yml) uses). The fixtures assume isolated synthetic data. | All migrations apply in order. The ticket, owner binding, brain and deployed index assertions complete. Synthetic rows roll back. |
| Signed-out access and search | Start the local dev server or protected preview. Follow `/docs`, `/support`, `/ask`, `/admin`, a ticket deep link and sign-in return. | Public pages work, private paths request sign-in, unknown/private ticket identifiers reveal no customer information. |
| Assistant and ticket intake | Synthetic auth/membership fixtures and mocked provider responses in development. For a deployed walkthrough use only approved existing test identities and fictional message text. | A grounded answer has a real heading citation. An unsupported question can become a ticket after verification. A direct create, foreign conversation, unauthorized staff action and sixth active ticket are denied. |
| Staff ownership, response and gap review | SQL fixtures or a controlled private environment. Test agent and owner permissions separately. | Verified binding persists, access is scoped, resolution and flag are recorded once, and unreviewed private records never reach the agent endpoint. |
| Email transport | Mock transport or a separately authorized, isolated mailbox exercise. Test 202, 429, permanent rejection and ambiguous response independently. | An outbox receipt and provider acceptance are identifiable. Inbox arrival requires independent mailbox evidence. No replay of historic events. |

The production documentation project is not a disposable fixture database. Do not execute fixture files, create real core accounts, replay a live customer's ticket or drain a shared outbox solely for QA. A synthetic **ticket** can still queue a real default-owner alert. In any authorized staged UI walkthrough, isolate recipients and confirm what will happen to queued rows before enabling live scheduling.

## Troubleshooting by symptom

| Symptom | First checks |
| --- | --- |
| Public root, asset and `/api` all return 503 | Check `PORTAL_LIVE` and the active Worker version. A staged 503 includes the prelaunch body and retry header. Test the protected preview on the exact docs origin. |
| Private preview page works but styles or subrequests fail | Verify every same-origin asset and API request gets the preview header, without sharing it with third parties. Hard-refresh after a deployment. |
| Login loops, membership denied or deep link opens the wrong destination | Confirm exact docs origin, verified account, user-scoped membership response, supported role, secure cookies, return path allowlist, session expiry and current bridge deployment. Review [sign-in integration](portal-sign-in.md). |
| No semantic matches or assistant declines a known answer | Check that the public guide has an indexed heading, compare runtime manifest/model with published state, inspect scheduled failures, and test keyword search separately. A bare dev server does not stamp a deployed manifest. |
| Ticket form absent | Check the verified account and business, saved conversation, prior AI interaction and escalation eligibility. Existing ticket replies are available directly. |
| Verification or ticket creation fails | Check Turnstile site and secret pair, allowed hostname and action `support_ticket`, then check scoped conversation and active cap. Count both open and waiting tickets for the business. |
| No staff access despite receiving an email | Check verified user ID and email against the staff directory and the immutable owner binding. Initial notifications alone confer no access. |
| Staff do not receive a ticket alert | Check launch mode, staff subscription at enqueue and at claim, scheduler, sender authorization and outbox receipt. See the [delivery runbook](support-email.md). |
| Agent claim returns no item or PR recording returns 409 | Check staff approval, evidence references, active lease, canonical repository PR URL and whether an earlier receipt already succeeded. Check the staff gap record before opening another PR. |
