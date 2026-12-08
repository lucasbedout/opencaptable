---
title: "Connect an AI agent"
description: "Let Claude, ChatGPT or any MCP client read and draft changes to your cap table, with you approving every write"
order: 5
tags: ["founders", "AI", "MCP", "agents"]
---

OpenCaptable has an MCP server. Connect Claude, ChatGPT or any MCP client, and your agent can answer questions about your cap table and draft changes for you to approve.

## 1. Create a token

1. Go to **/admin**.
2. Create an **MCP token**. It starts with `eqa_`.
3. Copy it and keep it somewhere safe. Treat it like a password.

## 2. Connect your client

Point your MCP client at:

```
https://app.opencaptable.dev/api/mcp
```

with this header:

```
Authorization: Bearer eqa_...
```

The exact steps depend on your client (Claude, ChatGPT, or another MCP client). See the [docs](https://opencaptable.dev/docs) for each one.

## What the agent can do

- **Read** your cap table: holders, grants, vesting, the pool.
- **Draft changes**: new grants, new holders, corrections.
- **Look up the knowledge base**: US and French rules, benchmarks and resources, so it can answer "what is a normal pool size at seed?" or "which companies can issue BSPCE?" with sources.

## You stay in control

- **Writes become drafts.** By default, anything the agent changes lands in the approval inbox. Nothing is live until an admin reviews it and applies it.
- **Everything is logged.** Every change, by a person or an agent, goes into an append-only audit log. Entries cannot be edited or deleted.
- **One token per use.** Create a separate token for each agent or teammate, so you always know who did what.

## Example prompts

- "List everyone whose cliff falls in the next 90 days."
- "Draft a grant of 4,000 options for our new engineer, 4 years with a 1-year cliff, at the current strike price."
- "How much of the option pool is left?"

Details, tools and examples: [docs](https://opencaptable.dev/docs).
