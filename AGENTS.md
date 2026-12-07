# Agent guide: CleanQuote Help Center

This file is for coding agents (Claude, Codex, T3 Code builders and reviewers) and for engineers who work like them. [README.md](README.md) explains the system. This file says what you may and may not do, and how to finish a change. If anything here conflicts with a task prompt, the hard rules win. Stop and ask the owner.

## Hard rules

Breaking one of these is a failed task, however good the code is.

1. **Production CleanQuote is hands-off.** That covers the Supabase project `jdkwdtpcodpycloktvyy`, app.thecleanquote.com and the app repository (TheCleanQuote/cleanquote-supabase).
   - No SQL, no migrations, no Auth or dashboard changes, no writes of any kind.
   - Never use a production service-role key.
   - Never point a Supabase tool (MCP or CLI) at that project.
   - Read product facts only from a read-only clone of the app.
   - Code may reach production only through the existing pinned endpoints:
     - the browser's password grant (`/auth/v1/token?grant_type=password` in [app/auth/login/login-form.tsx](app/auth/login/login-form.tsx));
     - `GET /auth/v1/user`;
     - the caller-scoped `GET /rest/v1/profiles?...&id=eq.<caller>` read;
     - `POST /auth/v1/logout?scope=local` in [lib/auth-membership.ts](lib/auth-membership.ts);
     - for the SSO bridge only, `/auth/v1/oauth/token` and `/auth/v1/oauth/userinfo`.
   - **`scope=local` must never change.** GoTrue's default scope is global, which signs the user out of CleanQuote on every device. Tests pin the exact URL.
2. **The owner approved these production touches on 2026-12-07, and nothing else:**
   - (a) the sign-in calls above;
   - (b) turning on the Supabase OAuth 2.1 server with Authorization Path `/__docs-sso/consent` and dynamic registration off. This is done; it is inert, with zero clients;
   - (c) registering **one** documentation OAuth client. Pending;
   - (d) deploying the SSO Worker route `app.thecleanquote.com/__docs-sso/*`. Pending;
   - (e) one clearly labeled SendGrid acceptance test from the shared account.

   (c) and (d) wait on the SSO prerequisites in [docs/decisions.md](docs/decisions.md#2026-12-07-single-sign-on-bridge-built-and-off-at-launch). Each still needs the owner's go-ahead at the time. Anything else that touches production needs a fresh, explicit ask.
3. **Only the documentation project, `dipqlymqsddvswjvmypk`.** Confirm the project ref in the same command or tool call before any database action. It is not a scratch database: never run `supabase/tests` fixtures, test inserts or "quick checks" that write to it.
4. **Nothing outward without the owner's go-ahead.** That covers:
   - `wrangler deploy`, `wrangler secret put` and dashboard changes;
   - `git push` and opening or merging PRs;
   - applying migrations to any remote database;
   - triggering GitHub Actions (`gh workflow run`);
   - sending email, including calling `/api/tickets/drain`, which sends every due notification;
   - calling Gemini with a real key;
   - changing `PORTAL_LIVE`.

   Local builds, `wrangler dev` and `--dry-run` are fine.
5. **Public repository hygiene.**
   - No secrets, tokens, keys, JWTs, private keys or cookies, anywhere: code, tests, docs, commit messages or PR text.
   - No real customer names, emails, phone numbers or business data. Fixtures use `example.invalid` addresses and fictional businesses.
   - Never print a secret's value. Refer to settings by name. Never put a secret in a URL or query string.
   - [scripts/safety-scan.mjs](scripts/safety-scan.mjs) runs in `npm run verify` and in CI, but it catches only patterns. You are responsible for the rest.
6. **Never weaken a security check to make a test pass.** That includes:
   - origin checks, the nonce and state binding, RLS and grants;
   - service-role-only functions and `redirect: 'error'` on outbound fetches;
   - the `fetch_redirect_error` compatibility flag, the launch gate and the preview cookie;
   - the gap privacy guard, membership role lists, `scope=local`, Turnstile and the rate limits.

   If a check blocks you, explain why in your report.
7. **Migrations are append-only.** Never edit a file in `supabase/migrations`: they are applied in order and some are live. Follow [Database migrations](#database-migrations).
8. **Before every commit, run `npm run verify` and `npm run test:db`.** Both must pass. Also run `npm run build` (or `npm run build:worker`) when you touch app, build or Worker code.
9. **Keep GitHub Actions usage low.**
   - Don't push to re-run CI, add workflows or add `push` triggers.
   - Draft PRs skip CI on purpose.
   - Local checks are the main gate.
10. **Decisions are settled.** [docs/decisions.md](docs/decisions.md) records what the owner decided. Don't reopen one in code without the owner; propose it in your report instead.

## How to work

1. **Orient.** Read [README.md](README.md), especially [where to start](README.md#where-to-start), then the runbook in `docs/` for the area you are changing. Check the current state before assuming anything is deployed or applied ([read-only procedure](README.md#read-the-current-state-without-changing-anything)).
2. **Set up.** Use Node 24 (`.node-version`), then `npm ci`. npm 11 warns that `esbuild` and `workerd` install scripts are not covered by `allowScripts`. That is expected.
3. **Stay in scope.** Several agents often work in parallel worktrees from one commit, and an orchestrator merges them. Touch only the files your task names. If you must touch another file, say so in your report.
4. **Change behavior only with a test.**
   - Unit tests go in `tests/*.test.mjs` or next to the script in `scripts/*.test.mjs`. They use `node --test` and import `.ts` directly through Node's type stripping.
   - To load a route file, copy the module-hook pattern in [tests/fixtures](tests/fixtures) (`ticket-hooks.mjs`, `next-ui-stubs.mjs`, `auth-stub.mjs`).
   - SQL behavior gets a fixture in [supabase/tests](supabase/tests).
   - Write the failing test first when you fix a bug.
5. **Keep the docs true in the same commit.** Update each of these that your change affects:

   | If you change... | Update |
   | --- | --- |
   | A route or who can use it | README routes table |
   | A runtime setting | [operator-release.md environment matrix](docs/operator-release.md#portal-environment-matrix), [go-live step 3](docs/operator-release.md#go-live-checklist), the README configuration table, and `SETTINGS` in [lib/ops-status.ts](lib/ops-status.ts) |
   | A migration | [go-live step 2](docs/operator-release.md#go-live-checklist) and the README data model |
   | A log line | README troubleshooting |
   | A decision | [docs/decisions.md](docs/decisions.md) |

   [tests/env-matrix.test.mjs](tests/env-matrix.test.mjs) and [tests/docs-links.test.mjs](tests/docs-links.test.mjs) fail on most drift.
6. **Verify.** `npm run verify` and `npm run test:db`, plus the build commands below where relevant.
7. **Commit** on your worktree's branch. Write a clear message that ends with your model's `Co-Authored-By:` line. Do not push.
8. **Report** in a few lines:
   - the branch (`git rev-parse --abbrev-ref HEAD`) and SHA (`git rev-parse HEAD`);
   - what changed, file by file;
   - the tests you added, with the exact verify, test:db and build results;
   - anything unfinished and any assumption you made;
   - every operator step your change needs: a migration to apply, a secret to set, or a provider setting.

## Commands

| Command | When |
| --- | --- |
| `npm run verify` | Always. Types, every `node --test` suite, the MDX manifest check and the safety scan. |
| `npm run test:db` | Always. Every migration plus every SQL fixture in an in-memory PGlite with pgvector. No Docker, no network. |
| `npm run build` | App, component or config changes. |
| `npm run build:worker` then `npx wrangler deploy --dry-run --outdir .worker-check` | Worker, gate, bindings, `wrangler.jsonc` or dependency changes. Also run `node scripts/check-bundle-size.mjs .worker-check/worker.js`. |
| `node sso/build.mjs && npx wrangler deploy --dry-run --config sso/wrangler.jsonc` | `sso/`, `lib/auth-sso.ts` or `lib/auth-membership.ts` changes. |
| `npx wrangler dev --test-scheduled` (after `build:worker`) | To exercise the gate and a cron tick locally. See the README's [local Worker section](README.md#run-it-locally). |
| `node scripts/ci-db.mjs` | Optional. The CI Postgres 17 image (needs Docker). |
| `node scripts/brain-sync.mjs --check` | Prints the manifest hash for the current guides. |

## Database migrations

- **Name:** `supabase/migrations/<YYYYMMDDHHMMSS>_<snake_name>.sql`, with a timestamp later than every existing file. If your task assigns a prefix, use exactly that prefix. A file that sorts before an applied migration is a bug: `tests/docs-links.test.mjs` pins the applied initial set.
- **Never edit an existing migration**, even a typo. Fix forward with a new file that uses `create or replace` or `alter`. Say in its header comment which file it supersedes and why.
- **Tables:** enable RLS on every table. Grant nothing to `anon` or `authenticated`; revoke from `public, anon, authenticated` and grant to `service_role` only.
- **Functions:**
  - `security invoker`, unless the header comment gives a written reason;
  - `set search_path = ''`;
  - fully qualified names (`public.x`, `extensions.vector`, the `operator(extensions.<=>)` form);
  - `revoke all on function ... from public, anon, authenticated`, then `grant execute ... to service_role`.

  A few early functions predate the `search_path = ''` rule. Don't copy their `search_path = public, extensions`.
- **Fixture:** add `supabase/tests/<name>.sql`. It must `raise exception` on any failed expectation. `npm run test:db` and CI apply every migration in filename order on a fresh database, then run every fixture.
- **Docs:** add the file to the numbered list in [go-live step 2](docs/operator-release.md#go-live-checklist) (the test fails otherwise). Add any new table to the README data model.
- **Applying it** to `dipqlymqsddvswjvmypk` is an operator step for the owner. Do not apply it yourself.

## Code conventions

- **Style:** TypeScript and small focused modules. Match the surrounding code. Under type stripping, use plain class fields rather than constructor parameter properties (see `TicketError` in [lib/tickets.ts](lib/tickets.ts)).
- **Outbound calls:** every `fetch` uses `redirect: 'error'`, an `AbortSignal.timeout(...)` and a pinned origin. Database access goes through [lib/db.ts](lib/db.ts) or the pinned RPC helpers, which refuse any project but the documentation project.
- **Logs:** one JSON line with an `event` and a `status`. Never include secrets, user text, document text or row contents. Counts, hashes, HTTP statuses and setting names are fine.
- **Errors:** user-facing failures say "temporarily unavailable" and fail closed. Never fall back to a less-checked path.
- **Guides:** customer-facing guides live in [content/docs](content/docs). Verify every label and step against the app source at a known commit, in a read-only clone. The safety scan forbids UUIDs, phone numbers and SSN-like numbers in MDX. See [docs/content-program.md](docs/content-program.md).

## Documentation agents (Tier 4)

If you were started to process documentation gaps:

- Use the `cleanquote-doc-gaps` MCP server and follow [docs/agent-doc-batch.md](docs/agent-doc-batch.md) exactly.
- Never write the lease token, `DOCS_GAP_AGENT_TOKEN`, the preview secret, private source excerpts or staff context into a PR, commit, MDX file or log.
- Release a gap whose evidence does not answer its question instead of guessing.

## Where things are

- **System overview, routes, configuration, data model, troubleshooting:** [README.md](README.md).
- **Release, environment matrix, go-live checklist, rotation, recovery:** [docs/operator-release.md](docs/operator-release.md).
- **Decisions and open items:** [docs/decisions.md](docs/decisions.md). **Original plan versus the build:** [docs/blueprint-delta.md](docs/blueprint-delta.md).
- **Runbooks:**
  - sign-in: [docs/portal-sign-in.md](docs/portal-sign-in.md);
  - email: [docs/support-email.md](docs/support-email.md);
  - indexing, workflows and symptoms: [docs/operator-workflows.md](docs/operator-workflows.md);
  - gaps: [docs/documentation-gap-workflow.md](docs/documentation-gap-workflow.md).
