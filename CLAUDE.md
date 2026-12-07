# Claude Code

@AGENTS.md

Claude-specific notes, on top of AGENTS.md:

- **Supabase tools.** Use them only with project `dipqlymqsddvswjvmypk`, and only read-only tools (for example `list_migrations`, `list_tables`) unless the owner approved a write. Never call `apply_migration` or `execute_sql` against `jdkwdtpcodpycloktvyy`.
- **Cloudflare tools and `wrangler`.** Read-only commands are fine: `deployments list`, `secret list` (names only) and `tail`. Anything that deploys, puts a secret or edits a route needs the owner.
- **Subagents and workflows.** Start them only when your task says to. When you run in a parallel worktree, stay inside the files your task names.
- **Scratch files** go in your session scratchpad, never in the repository. `.dev.vars` and `.env*` are ignored, but they must not hold production or documentation-project credentials unless the owner asked for that test.
