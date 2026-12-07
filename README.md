# CleanQuote Help Center

The help center at [documentation.thecleanquote.com](https://documentation.thecleanquote.com) serves public product guides and search. Signed-in CleanQuote users can ask about a guide, escalate an unanswered question, and follow their ticket. Support staff manage conversations, notifications, and documentation requests in `/admin`.

## Run locally

Use Node 24 and run `npm ci` followed by `npm run dev`. Public guides and keyword search work without provider credentials. The assistant, tickets, and staff pages require a verified identity and the dedicated documentation database.

- `npm run verify` checks application types, regression tests, and article indexing.
- `npm run build:worker` produces the OpenNext Cloudflare Worker, static assets, and the document manifest.
- `npx wrangler deploy --dry-run` checks the deployable bundle. The GitHub database workflow installs the schema on a disposable PostgreSQL server and exercises the support and indexing transactions.

## Content and support

Write articles under `content/docs` and order them in `meta.json`. Verify feature names and instructions against the CleanQuote app source. Only screenshots from a local demo using entirely fictional customer and business data belong in this repository.

Each Worker deployment packages a manifest of public article sections. A scheduled task embeds new sections and publishes the index once the complete manifest is ready. Keyword search continues during indexing. Verified customers can open a ticket when the assistant lacks a documented answer or after negative feedback. Staff replies and flagged resolutions stay in the private support database. Staff can approve an anonymized question with source references for a documentation pull request.

## Deployment

This project uses a dedicated Cloudflare Worker and Supabase project. Runtime credentials belong in Worker secrets. The committed Wrangler configuration controls the host and launch state. While `PORTAL_LIVE` is false, the public domain returns a prelaunch response. A protected preview accepts the operator's `X-Docs-Preview` header. Review the integrated customer and staff workflows before changing the launch setting.

See [sign-in integration](docs/portal-sign-in.md) and [support email configuration](docs/support-email.md). Grant internal documentation agents the scoped queue token. Reserve database service credentials for portal operations.
