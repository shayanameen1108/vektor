# Coding standards

The judgement calls a reviewer checks. Mechanical formatting, linting, type checking, token rules (`scripts/check-tokens.mjs`), Vitest (`unit` + `@cloudflare/vitest-plugin` `workers`), build, and deploy dry-run checks run via `vp run ready` (`.github/workflows/check.yml`), complemented by Playwright smoke/axe checks (`vp run test:smoke`).

## Sources of truth

Check [`AGENTS.md`](AGENTS.md) guardrails first, then GitHub Issues, [`docs/adr/`](docs/adr/), and [`GLOSSARY.md`](GLOSSARY.md), in that order. Name things with the glossary's terms and none of its _Avoid_ words. A change that contradicts an ADR waits for approval. A Catalog price, the five Credits on a new Company, a Verdict threshold, and a Referral amount or cap wait for approval too. Those live in the code.

## Stack first

Use Cloudflare Workers (`cf@1.0.0`, D1, R2, Workers AI, Email Sending `SEND_EMAIL`), TanStack Start, shadcn, Drizzle, and Better Auth before writing custom code or adding a library. Custom code that stays carries a one-line comment explaining why the stack cannot do it. A package a shadcn component imports as written stays while that component does.

## Design

- shadcn first: a component shadcn has is added with its CLI and used as written; it changes only through the tokens in `src/styles.css` and its variants.
- A link that goes to a page is a link. A button is the one action on the screen. A row of buttons that only navigate is a list of links.
- Copy uses the glossary's words.
- One primary action a screen; a price as a Catalog line; a loading, an empty, and an error state for every list.
- Every page is usable on a `320px` phone viewport and in dark mode.

## Shape

- A rule that spends a Credit, scores a Tender, confirms an EFT, uploads/replaces R2 documents, creates/deletes a Company, or grants a Referral lives in `src/lib`. The route validates the request and passes it through.
- An abstraction earns its place by removing duplication in three or more places.
- Config states only what differs from a default.
- A write that depends on what it read carries that condition into the write (as the Credit update does with `credits > 0`), and any R2 write followed by D1 persistence cleans up the uploaded object in `try/catch` on failure.
- Log errors with `console.error` and auth/refusal warnings with `console.warn` using one structured object (`{ what, ...ids, error }`) for Cloudflare Workers Logs. Cron handlers rethrow after logging so Workers Cron observability marks failed runs.

## Data and migrations

Every D1 migration must work with the live code, because a deploy applies migrations before the new Worker goes live and rollbacks do not reverse them. Add a column or table first, deploy code that uses it, and drop the old one in a later deploy. Destructive changes (drop, rename, tightening constraint on existing rows) take two deploys. See [migration recovery](docs/operations.md#recover-from-a-failed-d1-migration) if a migration fails.

## Tests

- Drive the public functions and assert what a caller can observe: exact Credit balances, Verdicts, confirmed or rejected EFTs, and R2 cleanup on failure. Avoid spying on private implementation details (`Math.random`, `__reactProps$`).
- Near-duplicates become one table-driven test.
- Playwright smoke tests run offline against the built preview server (`vp preview`), covering the public pages, the full Credit/EFT vertical chain, and `@axe-core/playwright` across light, dark, and `320px` phone viewports.

## Commits

One concern per commit, and `vp run ready` passes after each.
