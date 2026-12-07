# Review and publish a documentation gap

## Lifecycle states and permissions

Every documentation gap moves through six triage stages in `/admin/doc-gaps`:

| Stage | Stored status | Who can act | Allowed transitions |
| --- | --- | --- | --- |
| **Needs review** | `open`, `reviewed_at is null` | Staff (triage, save private `triage_notes`, dismiss, dismiss related open items); **Bound support owner only** (approve) | `approve` → Approved; `ignore` → Dismissed |
| **Approved (waiting for agent)** | `open`, `reviewed_at is not null` | Staff (save private `triage_notes`, dismiss); **Bound support owner only** (revoke) | Agent `claim` → Claimed; `revoke` → Needs review (clears `reviewed_*`); `ignore` → Dismissed |
| **Claimed** | `claimed` | Staff (save private `triage_notes`); Scoped documentation agent (lease holder) | Agent `pr_opened` → PR open; Agent `release` → Needs review (clears `reviewed_*`, so the owner adds evidence and re-approves); egress-guard failure → Needs review (clears `reviewed_*`); automatic lease expiry after 2 hours |
| **PR open** | `pr_opened` | Staff (save private `triage_notes`, confirm publication, dismiss); **Bound support owner only** (reopen closed PR) | `published` → Published; `reopen` → Approved (clears `pr_url`, `claim_token`, `claimed_at`, preserves review); `ignore` → Dismissed |
| **Published** | `published` | Read-only archive | Terminal (`published_at` and verified `/docs/...` link recorded) |
| **Dismissed** | `ignored` | Read-only archive | Terminal (`ignored_at` recorded) |

Approving a gap for a coding agent, revoking an approval, and reopening a closed PR are restricted to the bound support owner (`public.support_owner_binding` + `support_staff.role = 'owner'`). All other staff members can triage, inspect `top_score` and `decline_kind`, save internal-only triage notes, dismiss individual or related gaps, and confirm publication after merge.

## Staff triage and owner approval

Sign in to the support dashboard and open **Documentation gaps** at `/admin/doc-gaps`. Use the stage tabs and filters (`reason`, `decline_kind`) to review `Needs review` items first. Each row displays the retrieval `top_score`, `decline_kind` (`no_match` or `model_declined`), a staff-only preview of up to 140 characters of the first user message, and a count of related gaps from the same conversation.

1. Open an item and read its private assistant conversation, linked ticket, and staff resolution. Use **Private staff triage notes** to leave internal notes for the owner; those notes never leave the portal.
2. If duplicate unreviewed gaps came from the same conversation, use **Dismiss related open items** to dismiss them through `support_review_gap('ignore')`.
3. If the report is a product defect or customer-specific account issue, dismiss the gap.
4. When a genuine documentation gap needs an article update, the **bound support owner** writes:
   - A new, generalized **product question** (10–400 characters).
   - Optional **sanitized notes for the documentation agent** (up to 1,200 characters) summarizing the general product behavior or staff resolution without private details.
   - One to eight verified **code references** in the form `<40-character commit SHA>:<repository-relative file path>`.
5. Check the privacy confirmation box and select **Approve for documentation**.

### Private-content sanitization guard

The server runs a blocking private-content lint (`lib/gap-sanitize.ts`) on every reviewed question, sanitized note, and evidence-ref path when approving (`POST /api/tickets/gaps`), and runs the same full lint again, against the same private context, on the exact fields returned to an agent (`POST /api/ai/gaps`). Approvals are rejected (with the category name only, never the matched text) if the text contains:

- Email addresses or `@` symbols, including spelled-out forms such as "name at domain dot com" or "name (at) domain [dot] com"
- URLs or bare domain names
- UUIDs or customer/business identifiers: `tenant_id`, the customer's user id, email address, email domain, and email local part (so "jane.doe@…" also blocks "Jane Doe"; shared role mailboxes such as `billing@` or `office@` are not treated as names). Identifiers match regardless of case, spacing, or separators (`biz_alpha_cleaning` = "Biz Alpha Cleaning")
- Phone numbers or any run of 5 or more digits (invoice, account, or ZIP numbers)
- Street or P.O. Box addresses
- Tokens, JWTs, bearer credentials, or high-entropy secrets
- Six or more consecutive normalized words copied verbatim from the gap's conversation, ticket subject, customer or staff replies, or the private triage notes

Before matching, the lint folds look-alike text to a comparison form: full-width letters, digits and `＠` become ASCII, zero-width characters and soft hyphens are removed, accents are stripped, Cyrillic/Greek look-alike letters are mapped to Latin, and Unicode dashes and spaces are treated as `-` and space. The stored and transmitted text is never rewritten.

The lint cannot recognize every personal or business name, vanity phone number (`1-800-FLOWERS`), number written out in words, or address without a street suffix. Owner approval is the control for those: only the bound owner can approve, after attesting that private details were removed.

If a gap is approved by mistake before an agent claims it, the bound owner can select **Revoke approval** to pull it immediately back to **Needs review**.

If a claimed gap fails the egress lint (for example, it was approved under an older version of the lint), the agent receives HTTP `422` with no gap text, and the gap goes straight back to **Needs review** with its approval cleared (`docs_return_gap_to_review`), so the queue moves on to the next gap. The Worker logs `{"event":"doc_gap_egress_blocked","gap":"<id>","categories":[…]}` (categories only, never text). Rewrite the question or notes and approve again.

## Documentation agent MCP server (T3 Code)

The preferred agent interface is the zero-dependency stdio MCP server at `scripts/doc-gaps-mcp.mjs`. It uses Node built-ins only, reads credentials strictly from environment variables (never files in the repo, never logged), and talks exclusively to `/api/ai/gaps` on `DOCS_ORIGIN` — never directly to Supabase and never to production CleanQuote.

Register it in T3 Code using `t3_mcp_server_update` with:

- **Command:** `node`
- **Args:** `["scripts/doc-gaps-mcp.mjs"]`
- **Environment variables (placeholders only — never commit real values):**
  - `DOCS_ORIGIN=https://documentation.thecleanquote.com`
  - `DOCS_GAP_AGENT_TOKEN=<32+-char-worker-secret>`
  - `DOCS_PREVIEW_SECRET=<preview-secret>` *(set only while the site is gated behind `PORTAL_LIVE != true`; remove once live)*
  - `CLEANQUOTE_APP_CHECKOUT=<absolute-path-to-readonly-cleanquote-clone>`

Exposed MCP tools:

- `doc_gap_queue_summary` — integer counts only (`approvedUnclaimed`, `claimed`, `prOpened`), no free text.
- `claim_doc_gap` — leases the next owner-approved gap (`id`, `token`, `reason`, `area`, `intent`, `publicDoc`, `question`, `evidenceRefs`, optional `notes`).
- `verify_evidence_refs` — runs `git -C $CLEANQUOTE_APP_CHECKOUT -c core.longpaths=true cat-file -e <sha>:<path>` for each ref.
- `mark_doc_gap_pr_opened` — records the canonical PR URL (`https://github.com/bloodbruise7/cleanquote-documentation/pull/<number>`).
- `release_doc_gap` — hands a claimed gap back to owner review when the approved evidence is insufficient. It does not return to the approved queue, where it would be claimed again first.

Never write the lease token, private source excerpts, or staff context into a PR, commit message, or MDX file. See [docs/agent-doc-batch.md](agent-doc-batch.md) for the ready-to-paste T3 agent prompt.

## CLI fallback

`scripts/brain-gaps.mjs` wraps the same `scripts/gap-client.mjs` module (supporting `DOCS_PREVIEW_SECRET` automatically when set):

```sh
node scripts/brain-gaps.mjs summary
node scripts/brain-gaps.mjs claim
node scripts/brain-gaps.mjs verify-refs <40-hex-sha>:<path/to/file.ts>
node scripts/brain-gaps.mjs pr_opened <gap-id> <lease-token> https://github.com/bloodbruise7/cleanquote-documentation/pull/<number>
node scripts/brain-gaps.mjs release <gap-id> <lease-token>
```

## Token rotation

To rotate `DOCS_GAP_AGENT_TOKEN`:

1. Generate a new random secret of at least 32 characters (for example 48 random bytes, base64url-encoded).
2. Update the `DOCS_GAP_AGENT_TOKEN` secret on the Cloudflare Worker (`wrangler secret put DOCS_GAP_AGENT_TOKEN`).
3. Update the MCP server environment in T3 Code (`t3_mcp_server_update`) with the new value.
4. Confirm `doc_gap_queue_summary` returns counts and old tokens receive HTTP `401`.

## Closed-PR recovery and publication confirmation

- **PR merged and deployed:** Open the published public guide, verify it answers the reviewed question, enter the canonical `/docs/...` path in the gap detail page, check the verification box, and select **Confirm publication**.
- **PR closed without merging:** In the gap detail page (while in **PR open**), the **bound support owner** checks the confirmation box ("PR was closed without merging") and selects **Reopen for agent**. This clears `pr_url`, `pr_opened_at`, `claim_token`, and `claimed_at`, invalidates the old lease token, and returns the reviewed gap to **Approved (waiting for agent)** so a fresh claim can open a replacement PR.
- **No longer needed:** Any staff member can select **Dismiss gap** from **Needs review**, **Approved**, or **PR open**.
