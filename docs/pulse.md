# Ecosystem pulse

A weekly, signed summary of what changed in the Star Atlas community: listings added, updated, or withdrawn, community happenings with dates and links, and IP and business news. It is the node keeping its directory current without waiting for owners to claim and maintain their own rows.

It is read-only. The node does not sign, fetch the scout's sources, or take payment. Unofficial. Inspired by Star Atlas.

## What a reader gets

- The MCP tool `ecosystem_pulse`. Optional `section`: `all` (default), `listings`, `happenings`, or `ip_news`.
- `GET /pulse.md`, the same pulse as a markdown page. It is served as inert text with `Content-Security-Policy: default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`. On Vercel the path is rewritten to `/api/mcp?pulse=md`.
- `GET /go/<listing key>`, the click-through for a listing. See [telemetry.md](telemetry.md#per-listing-receipts).

With no verified pulse the tool answers `status: "none"` and the page says so. Nothing is invented. A pulse more than 14 days old is shown with `stale: true`.

## How it is signed

A pulse is a hub update of kind `pulse`. The weekly scout writes the update file, an allowlisted agent key signs it, and a second key approves it, exactly like a listing or a guild. Put that scout key only in a new signer set, and keep it out of `hub/signers.json` and `hub/signers/agents.json`:

```json
{ "id": "scout", "threshold": 2, "kinds": ["pulse"] }
```

The set's own file holds the scout key and the second approver. Add the set to `hub.signerSets` (or `HUB_SIGNER_SETS`) with its own `path`. `kinds` is `["pulse"]`, so the scout key can publish a pulse and nothing else. Do not add that key to the default signer files.

The node accepts a pulse only when:

1. the manifest hash matches the pinned commit,
2. the author is on a trusted signer set (a set can be scoped to `"kinds": ["pulse"]`, so a scout key can publish pulses and nothing else),
3. the author signature verifies over the canonical bytes, including the whole `pulse` object,
4. the set's threshold of distinct, non-revoked approvals is met, and
5. the payload matches the schema below. An unknown field anywhere rejects the whole update.

`HUB_REVOKED_SIGNERS` drops approvals only. A listed key's approval does not count toward the threshold. The list does not remove the key from a signer set, and it does not drop the author signature. A pulse can still be authored by a key that remains on the set when other, non-revoked approvals meet the threshold.

A changed row breaks the signature. A pulse dated in the future is held back until that day. When two pulses are valid, the newest `weekOf` wins, so republishing an old week does not replace the current one. Earlier weeks are listed in `history`.

Publish with the same CLI as other kinds:

```bash
npm run hub-add-update -- --store ../sa-ecosystem-hub --id pulse-2026-12-08 --kind pulse \
  --body "One-line summary of the week." --keypair ~/.config/phoenix/agent.json --approve \
  --pulse '{"weekOf":"2026-12-08","listings":[{"ref":"shop-one","change":"added"}],"happenings":[],"ipNews":[]}'
```

## Schema (`pulse` object)

| Field | Rule |
|---|---|
| `weekOf` | `YYYY-MM-DD`, a real UTC date |
| `listings` | Up to 10 rows of `ref`, `change` (`added`, `updated`, `withdrawn`), and an optional `note` (200 characters). No two rows share a `ref` |
| `happenings` | Up to 10 rows of `title` (120), `date`, optional `endDate` (on or after `date`, at most 90 days), `category` (`tournament`, `community_event`, `guild_dac`, `creator_series`, `bounty`, `game_economy`), `url`, `source`, optional `note` |
| `ipNews` | Up to 10 rows of `title`, `date`, `kind` (`product`, `launch`, `shop`, `announcement`), `url`, `source`, optional `note` |

`body` on the update is a one-line summary of at most 600 characters. When the pulse has an `x_signal` row, that summary must not carry X text. The fold percent-decodes UTF-8 up to three times, applies NFKC, strips every format character and every other Default_Ignorable_Code_Point, collapses whitespace and U+2800 to a single space, maps single-dot lookalikes to `.`, and case-folds. The summary is split on whitespace and on parentheses, brackets, angle brackets, quotes, backticks, commas, semicolons, and pipes. Each piece is parsed with `new URL` on the raw text and on the folded text. A piece that starts with a scheme is parsed as written, and parsed again with an `https://` prefix when that scheme contains a dot. A piece with no scheme is parsed with an `https://` prefix. A suffix is parsed when it is the start of a scheme run, a `//` outside a URL whose host already parsed, or a host-like run. An unschemed piece is tried with `https://` before that `//` decision. A host run does not start after `/` or `\`. A hostname, with trailing dots removed, of `x.com`, `twitter.com`, or a subdomain of either is rejected. The folded summary must not contain that row's URL. A folded note of 8 characters or more must not appear in the summary.

Every text field is plain text with no control, bidi, or zero-width characters, no leading or trailing space, and no wallet-shaped token. Every `url` is a canonical public `https` URL: no userinfo, no `localhost`, no IP address.

`source` is `official`, `community`, or `x_signal`.

### Listing rows carry a key, not a link

`ref` is the listing's signed `listingId`, or its hub update id when it has none. Set `listingId` on every listing so the key stays the same across updates. The node resolves `ref` against its own verified, current, non-expired listing rows. The link the reader gets is the `url` on that row, and the page links through `/go/<key>`. A `ref` that does not resolve is left out and counted in `unresolvedListings`. A `withdrawn` row shows the key and note only, because a withdrawn listing has no current row. A listing on the `player` stream is never resolved.

### What X may contribute

X is a signal layer, not a mirror. A row with `source: "x_signal"` is a derived signal plus a link:

- `title` is the fixed label `X signal`. Any other title is rejected. It is not free text.
- `url` must be an `https://x.com/<handle>/status/<id>` link with no query or fragment. The port is 443: omitted, or written as `:443`. Any other port is refused. Profile pages, search pages, and other hosts are refused.
- `note` is the only free text on the row. It is at most 120 characters, shorter than the 200 for other sources.
- There is no field for a post's text, a quote, an image, or a thread. A row that carries one is rejected as an unknown field.
- The 600-character summary must not carry that X text. The fold is three UTF-8 percent-decodes or until the text stops changing, then NFKC, then removal of every format character (`\p{Cf}`, which includes U+0600, U+06DD, U+070F, U+08E2, and U+FFF9–FFFB) and every other Default_Ignorable_Code_Point, then whitespace runs and U+2800 collapse to one space, then single-dot lookalikes become `.`, then case-folding. That covers percent-encoded letters and dots, UTF-8 dots, fullwidth letters, userinfo (the hostname is what counts), variation selectors, the format characters listed above, and a braille blank used as a space. The row URL uses that same fold. A folded note shorter than 8 characters is ignored. `x‥com` is two dots after NFKC, so it is left as a non-matching host. `notx.com`, `box.com`, `x.com.evil.example`, `box.com:443`, `notx.com:443`, `x.com.evil.example:443`, a path such as `example.com/x.com/archive`, `example.com//x.com/archive`, `example.com\x.com\archive`, `file:///x.com/a`, Cyrillic `х.com`, and Greek `χ.com` stay allowed. `example.com/search?q=x.com`, `#x.com`, `@x.com`, and `https://example.com/@x.com` stay rejected on purpose. A slash or backslash in a query (`?q=/x.com`, `?next=//x.com/a`) is allowed, because that URL's real host is not X. Note fields are not host-scanned. Only the summary is.

The page labels these rows "signal from X, link only".

## Receipts

`ecosystem_pulse`, `list_listings`, `search_hub`, and `/pulse.md` write one `lookup` receipt per public listing they return. `/go/<key>` writes one `click` receipt. A receipt has the listing key, a surface name, a time, a coarse environment label, a coarse client family, and a self-traffic flag. It has no caller detail. Fields, switches, and the optional receipts table are in [telemetry.md](telemetry.md#per-listing-receipts).

## Security posture

- Fail closed: any signature, threshold, pin, revocation, schema, or reader failure shows nothing. `/pulse.md` answers 503 with a fixed message. `/go` answers 404 or 503 and never redirects without a verified destination.
- No open redirect: `/go` takes a key, never a URL. The key must match `^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$` and name exactly one current listing. The `Location` is that row's signed `url`. `/go` follows that signed URL. The node checks the name when the listing is verified and does not resolve DNS, so the name may resolve to a loopback address. A client that follows the redirect connects there.
- Markdown is escaped on output. Controls are refused at parse time. Backslash escapes cover `\ ` * _ { } [ ] ( ) < > # + ! | ~ &. `<`, `>`, and `&` are also HTML-entity-escaped (`&lt;`, `&gt;`, `&amp;`) before those backslashes, and link targets are written in angle brackets, so signed text cannot become markup, an image, or a script link.
- `/pulse.md`, `/go`, and `/api/mcp` share one per-client rate limiter on the public entry. A limited request is HTTP 429, and `Retry-After` is `RATE_LIMIT_WINDOW_MS` rounded up to seconds. The default window is 60 seconds.
- On `/api/mcp`, more than one of `h2h`, `pulse`, and `go`, or one of those keys repeated with different values, is HTTP 400. Neither the feed nor the pulse is served. The `/pulse.md` and `/go/:key` rewrites require those query keys to be missing, so a conflicting query is not merged in.
- Receipts never block or change a response. A sink error, a bad key, or a thrown error is swallowed.
- No payment, no signing, no write. The server holds no key.

## Not in this slice

`find_collab` needs and offers, a pulse HTML page, and a scout that writes the update file for you are later work. `/pulse.md` and `/go` are served by the public entry (`api/mcp`); the plain `npm start` HTTP server serves `/mcp` only, as it does for the H2H feeds.
