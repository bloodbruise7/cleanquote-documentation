# Review and publish a documentation gap

## Staff review

Sign in to the support dashboard and open **Documentation gaps** at `/admin/doc-gaps`. Open one item and read its private assistant conversation or the linked ticket and staff resolution. Check the product behavior in the CleanQuote source at the revision that implements it. If the report describes a product defect or a customer-specific account problem, use the support process and ignore the documentation gap when appropriate.

Write a new, general product question. Remove customer names, contact information, account details, customer identifiers, copied messages, and private URLs. Supply one to eight verified references in the form `<40-character commit SHA>:<repository-relative file path>`. Confirm the question and references are safe to share with the documentation agent, then approve. The agent will receive the reviewed question, reference paths, category and related public guide. The raw conversation and ticket stay in the staff portal.

## Documentation pull request

Give the agent access to the authorized read-only CleanQuote source checkout and the documentation repository. Configure its private environment with `DOCS_ORIGIN` and the scoped `DOCS_GAP_AGENT_TOKEN`. A GitHub identity permitted to open a documentation pull request is also required. Run:

```sh
node scripts/brain-gaps.mjs claim
```

A null result means that no approved gap is ready. Keep the returned queue ID and lease token in the agent's private execution context. For each evidence reference, open the file at the supplied commit and confirm the exact user-visible behavior. If the evidence is insufficient, release the lease and tell the reviewer what additional evidence the question needs. The queue releases abandoned claims after two hours.

Draft or revise the relevant guide under `content/docs/`, update navigation if needed, and run `npm run verify`. Open a pull request in `bloodbruise7/cleanquote-documentation` with only the public-facing article change and its verification. Keep staff context, tokens, raw customer content and private source excerpts out of the PR. Record the canonical PR URL privately:

```sh
node scripts/brain-gaps.mjs pr_opened <gap-id> <lease-token> https://github.com/bloodbruise7/cleanquote-documentation/pull/<number>
```

Recording the same URL again is safe. To give up a claim before opening a PR, use `node scripts/brain-gaps.mjs release <gap-id> <lease-token>`.

## Confirm publication

After the PR merges and the site deploys, open the public guide and verify it answers the reviewed question. In the staff gap detail enter the deployed article path, such as `/docs/service-area-and-hours`, check the verification box and select **Confirm publication**. The queue retains the PR URL and the published article link.
