# Temporary inbox domains (vendored)

`domains.json` is a copy of the blocklist of the disposable-email-domains project:
https://github.com/disposable-email-domains/disposable-email-domains

License: CC0 1.0 Universal (public domain dedication). No attribution is required; we keep this note
so the source stays clear.

Commit: dca9932d56b7a38a6337efe296c8838bf0562a87
Refreshed: 2026-12-08
Domains: 10829

Refresh with `node bin/refresh-disposable-domains.mjs`, then run `pnpm test`. Domains we saw in abuse
ourselves go in `EXTRA_DOMAINS` (lib/disposable-email.server.ts), never in `domains.json`.
