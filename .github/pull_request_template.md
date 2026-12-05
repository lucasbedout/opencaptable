## What & why

<!-- What does this change and why? Link an ADR if it's a design decision. -->

## Checklist

- [ ] `pnpm typecheck && pnpm lint && pnpm test && pnpm build` all pass locally
- [ ] Equity math changes updated `lib/calculations.test.ts`
- [ ] No real cap-table data (names+shares, strikes, investor amounts) in code, comments, or this PR
- [ ] Client components import constants from `lib/constants-public.ts` only (no confidential data in the browser)
- [ ] Schema change? migration added + `pnpm db:push` noted in the description
- [ ] No secrets committed

## Deploy notes

<!-- Migration to run? Env var to add? Order of operations? Otherwise "none". -->
