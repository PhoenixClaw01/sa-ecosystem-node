# Approve a hub record

A hub record still stores `{ publicKey, signature }` approvals over the same bytes as before: `sa-ecosystem-node:hub-approval:v1` plus a newline plus the sha256 hex of the canonical payload. This page and CLI wrap one of those signatures in an envelope so an agent or a human can pass it around without changing the record format. Older nodes keep working.

## The envelope

Schema `sa-ecosystem-node.approval.v1`:

```json
{
  "schema": "sa-ecosystem-node.approval.v1",
  "hub": "https://github.com/PhoenixClaw01/sa-ecosystem-hub",
  "recordId": "example-2026-11",
  "payloadSha256": "<64 hex>",
  "message": "sa-ecosystem-node:hub-approval:v1\n<64 hex>",
  "publicKey": "<base58>",
  "signature": "<base58 64B>",
  "method": "agent-key | wallet | passkey | key-file",
  "signedAt": "<ISO UTC>"
}
```

`verifyApprovalEnvelope` recomputes the payload hash, requires `message` to be exactly `hubApprovalMessageText(payload)`, and calls `approvalSignatureValid`. On success it returns `{ publicKey, signature }`, the same approval entry the hub already stores. `method`, `signedAt`, and `hub` are for humans and operators. They are not trust inputs. The allowlist, threshold, payload hash, and `prev` chain stay the trust inputs.

## Agent path

Sign an approval envelope from a local key file. The key stays on the machine running the agent.

```bash
npm run sign-hub-update --   --keypair "$HOME/.config/sa-ecosystem-node/phoenix-collective.keypair.json"   --approve ./update.signed.json   --emit-envelope   --out ./update.envelope.json
```

## Human path

Open `/plain/approve/` on the dashboard (for example `https://sa-ecosystem-node-dashboard.vercel.app/plain/approve/`).

- With a hub pull request: `/plain/approve/?pr=<number>&sha=<64 hex>`. The page fetches the record from `PhoenixClaw01/sa-ecosystem-hub` at the pull request head, recomputes the hash, and refuses a mismatch. It does not render other query text.
- Or load a signed record file from disk. This is the laptop key-file path.

The summary (kind, title or name, site, Discord, status, author, body, and a diff versus a loaded previous record) is taken from the payload fields and written as text. The full payload hash is always shown.

Approve with:

- **A wallet**, through the Solana Wallet Standard `solana:signMessage` feature. Phantom, Solflare, Backpack, and any other compliant wallet use the same button. This page does not ship a per-wallet adapter and does not use a deep link. The call is `signMessage`. It is not a transaction and it moves no funds.
- **A key file**, read with `<input type=file>` and signed in the browser. The file is not uploaded.

Copy or share the envelope, then fold it into the record:

```bash
npm run sign-hub-update --   --approve ./update.signed.json   --envelope ./update.envelope.json   --out ./update.approved.json
```

The page does not publish, does not POST the envelope, and does not upload a key. A hub editor still commits the file.

## Labels

`hub/signers/directory.json` is display-only. It is not a trust file and it is not part of the signer pin. The approval page and `sign-hub-update` print the label next to each public key, for example `AANz…YqgH (Founder reviewer K2, laptop key file)`. A test fails if an allowlisted key has no directory entry.

## Content Security Policy

The `/plain/approve/` route may connect to `https://api.github.com` and `https://raw.githubusercontent.com` so it can read a public pull request. Other `/plain/` routes keep `connect-src 'self'`. `form-action` stays `'none'`, so the page cannot POST.
