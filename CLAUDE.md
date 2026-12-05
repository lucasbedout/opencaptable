# CLAUDE.md

Repo-local instructions for Claude Code and other AI agents.

**Read [`AGENTS.md`](AGENTS.md) first** — it is the operating manual for this repo (golden
rules, where things live, common tasks, gotchas). Everything an agent needs to change this
codebase safely is there or linked from it:

- Architecture & data flow → [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Deploy / migrate / rotate-key runbook → [`docs/runbook.md`](docs/runbook.md)
- Design decisions → [`docs/adr/`](docs/adr/)
- How to contribute → [`CONTRIBUTING.md`](CONTRIBUTING.md)

Non-negotiables (full list in AGENTS.md): never paste real cap-table data anywhere; strike
price tiers come from `company_facts` via `getStrikePrice`; no company figure in client code
(server-only modules, see docs/privacy.md); equity data lives in the DB and is
written by agents through `/api/mcp` (ADR-0003); every write is audited; never hard-delete equity.

Verify before claiming done: `pnpm typecheck && pnpm test && pnpm build`.
