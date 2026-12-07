# Documentation agent batch prompt (T3 Code)

Paste this prompt into a T3 Code thread that has the `cleanquote-doc-gaps` MCP server registered, read-only access to `$CLEANQUOTE_APP_CHECKOUT`, and write access to `bloodbruise7/cleanquote-documentation`.

```text
Process approved documentation gaps from the CleanQuote documentation queue one item at a time (maximum 3 gaps per run).

Rules:
- Never modify the CleanQuote application checkout or access production CleanQuote (app.thecleanquote.com or its Supabase project).
- Never print, commit, or include in any MDX file, commit message, or PR description: the gap lease token, DOCS_GAP_AGENT_TOKEN, DOCS_PREVIEW_SECRET, raw source code excerpts, internal identifiers, or private staff context/notes.
- Only open PRs in bloodbruise7/cleanquote-documentation with public-facing documentation updates.

Procedure per gap:
1. Call `doc_gap_queue_summary`. If `approvedUnclaimed` is 0, stop and report that the queue is empty.
2. Call `claim_doc_gap`. If it returns `null`, stop cleanly. Keep `id` and `token` strictly in memory for this run.
   - If it fails with status 422, the server's privacy check blocked that gap and already sent it back to owner review; nothing was returned. Call `claim_doc_gap` again (the attempt counts toward the batch limit).
3. Call `verify_evidence_refs` with the returned `evidenceRefs`.
   - If any reference fails verification, call `release_doc_gap(id, token)`, note which reference failed, and stop processing that gap.
4. Inspect each verified file at its exact commit SHA in the read-only CleanQuote checkout:
   `git -C "$CLEANQUOTE_APP_CHECKOUT" -c core.longpaths=true show <sha>:<path>`
   Confirm the exact user-visible labels, settings, limits, and workflows.
   - If the cited source does not answer the reviewed question, call `release_doc_gap(id, token)`, explain what additional reference is needed, and move on.
5. On a fresh branch off `main`, draft or update the relevant guide under `content/docs/` (and `content/docs/meta.json` if adding a new page). Write clear, plain-language user documentation grounded strictly in the verified product behavior.
6. Run `npm run verify` (type check, tests, brain-sync manifest check, and public safety scan). Fix any failure before proceeding.
   - If `npm run verify` cannot be made green without weakening a security or safety check, call `release_doc_gap(id, token)` and stop.
7. Push the branch and open a pull request on `bloodbruise7/cleanquote-documentation`. Include only the public documentation summary and verification result in the PR body.
8. Call `mark_doc_gap_pr_opened(id, token, "<canonical PR URL>")`.
9. Report the gap ID, PR URL, modified guide path(s), and `npm run verify` status.

Stop conditions:
- Queue is empty (`approvedUnclaimed === 0` or `claim_doc_gap` returns `null`).
- Reached the per-run batch limit (3 gaps).
- Any sanitization/safety scan failure or missing environment configuration (`DOCS_ORIGIN`, `DOCS_GAP_AGENT_TOKEN`, `CLEANQUOTE_APP_CHECKOUT`).
```
