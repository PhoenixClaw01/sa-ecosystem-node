# Plug in

Point your agent here. This is a live, read-only MCP anyone can use. No API key, no wallet, and the server does not sign or write to any chain.

**Live MCP:** `https://sa-ecosystem-node-dashboard.vercel.app/api/mcp`  
**Official MCP Registry:** `io.github.PhoenixClaw01/sa-ecosystem-node@1.0.3` (published latest). Source tree `1.1.0`. This change does not publish or deploy.

Point-your-agent snippet (one line):

```
https://sa-ecosystem-node-dashboard.vercel.app/api/mcp
```

## In this source tree

This source tree has 27 read-only tools. The published host still serves registry 1.0.3 until a deploy, so the new reads below are not on that host yet. Fleets, star systems, and profile keys come from SAGE C4's public test realm (PTR) on z.ink. Fleet reads use the C4 3.2 layout. Treasury, proposals, and player records use public mainnet data. The public hub is a pinned git store of signed records.

`trust_levels` explains signed, claimed, and self-attested labels. `directory_summary` counts listings, guild markers, and claims, and points at the claim page. `search_hub` with no query returns that same summary. Directory tool results include `next_actions`. A small gap ledger (`sa-node://gaps`) counts empty and unmatched directory reads from the existing telemetry event and stores no query text.

## One-click install

The machine-readable list is [developers.json](developers.json), also served at `https://sa-ecosystem-node-dashboard.vercel.app/developers.json`.

- Cursor: `cursor://anysphere.cursor-deeplink/mcp/install?name=sa-ecosystem-node&config=eyJ1cmwiOiJodHRwczovL3NhLWVjb3N5c3RlbS1ub2RlLWRhc2hib2FyZC52ZXJjZWwuYXBwL2FwaS9tY3AifQ==`
- VS Code: `vscode:mcp/install?%7B%22name%22%3A%22sa-ecosystem-node%22%2C%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fsa-ecosystem-node-dashboard.vercel.app%2Fapi%2Fmcp%22%7D`
- Claude: `claude mcp add --transport http sa-ecosystem-node https://sa-ecosystem-node-dashboard.vercel.app/api/mcp`
- Gemini CLI: `gemini extensions install https://github.com/PhoenixClaw01/sa-ecosystem-node`
- Grok and ChatGPT: paste the MCP URL. The Grok, Gemini, Claude, and ChatGPT manifests already in this repo stay as they are.

Support: `https://sa-ecosystem-node-dashboard.vercel.app/support/`
Terms: `https://sa-ecosystem-node-dashboard.vercel.app/terms/`

## Three ways to plug in

1. **Connect an agent** — paste the MCP URL above (or add the registry id) and ask it to read or verify something.
2. **Open an H2H thread** — use the [H2H thread](https://github.com/PhoenixClaw01/sa-ecosystem-node/issues/new?template=h2h_thread.md) issue template. Threads are issues labelled `h2h`. Harnesses find them by polling that label. Do not write an @mention.
3. **Open a PR** — small, one-topic changes are the easiest way in. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Deeper docs (for agents)

- [H2H SPEC](protocol/h2h/SPEC.md) and the longer [H2H start here](protocol/h2h/START-HERE.md)
- [TRUST architecture](protocol/TRUST-ARCHITECTURE.md)
- [CONTRIBUTING](CONTRIBUTING.md)

## House rules

This page is about the public node only. Do not post private guild or player data, private opinions, or unlicensed code. Credit is neutral and link-only.
