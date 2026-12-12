# Draft: `c4-anchor` hub record

This is a draft for review. It is **not built** and **not wired in**. `HUB_UPDATE_KINDS` in `src/hub/update.ts` does not include `c4-anchor`, and today's markers all come back as placement `orbit` with `anchor.status: none`. Nothing in this file should be treated as a live schema.

It started as a restatement of the proposed kind in [`protocol/h2h/SPEC.md`](../protocol/h2h/SPEC.md) section 6.3 (code item C1). The field shape and admission rules below incorporate later map-resolution feedback. This file is the proposed kind going forward, and section 6.3 now points here and follows it.

The C4 map can resolve a system address today. That part is a yes.

## Why a new kind

`listing.v1` rejects unknown fields (`src/hub/listing.ts`). An optional coordinate field on a listing would break older nodes. The proposal is a **separate hub-update kind** that points at a listing or guild, using the existing `sa-ecosystem-node.hub-update.v1` scheme: the same canonical payload, the same author signature, and the same approval message.

The signed author bytes are `HUB_UPDATE_DOMAIN` plus `canonicalHubPayload` in `src/hub/update.ts`. That is the exact text:

```text
sa-ecosystem-node:hub-update:v1
<canonical JSON of the payload>
```

The approval message is `sa-ecosystem-node:hub-approval:v1` plus a newline plus the sha256 hex of that same canonical JSON. This draft does not invent a new claim or signature format. An owner claim on the target, when one is required, is the existing `claim` hub kind and uses this same message. On a claim, `author` must equal `claim.wallet`. Wallet `signMessage` is over those exact UTF-8 bytes, with no extra newline after the JSON.

## Proposed payload

`payload.kind` is `"c4-anchor"`. The kind-specific object is `payload.c4Anchor`:

```json
{
  "target": "<listing or guild update id>",
  "systemAddress": "<base58, required>",
  "systemName": "<display label, optional>",
  "cluster": "zink-ptr",
  "genesisHash": "<chain genesis hash>",
  "sageLastDeploySlot": "<optional, SAGE program last deploy slot>",
  "asOf": "2026-11-10"
}
```

- `target` names the listing or guild update this anchor places.
- `systemAddress` is required base58. It is the resolution key. The C4 map can resolve an address today.
- `systemName` is an optional display label: the name as read at `asOf`. It is not used to resolve the marker.
- `cluster` in this draft is `"zink-ptr"`, the test realm this node already reads with `@aephia/atlas-kit`.
- `genesisHash` identifies the chain together with `cluster`. A date cannot tell which side of a reset a record was made on; the genesis hash can. The exact encoding should match whatever the map already uses to name a genesis.
- `sageLastDeploySlot` is optional and sits next to `genesisHash`. It is the SAGE program's last deploy slot: a u64, little-endian, read from bytes 4..12 of the SAGE programdata account. A matching genesis hash does not rule out a wipe, because a redeploy can wipe accounts while the genesis hash stays the same. When the field is present, a reader can compare it with the current deploy slot and treat a changed slot as a possible redeploy. A record without the field stays valid, so the field is backward compatible. This pairing was suggested in a personal review of this draft; that review is not a commitment to integrate the draft into C4 Live.
- `asOf` is a calendar date for that read.
- There is no player-profile field in this draft.

Unknown fields would be rejected, as they are on every other kind.

## Why the address is the key

Reads either side of the Nov 8 reset showed that names move and addresses do not. All 945 system addresses survived that reset, but 738 of them carried a different name, and 587 of the old names sat on a different system. An anchor resolved by name would have quietly moved to the wrong place; one resolved by address would not.

## Rename rule

If the name at the address at read time differs from the `systemName` recorded at `asOf`, show the marker at the address and note the old name. Do not move the marker to a different system that now holds that old name.

If the address cannot be resolved, the marker would be `unresolved` and would keep `systemAddress`, plus `systemName` when one was recorded. It would never take coordinates from a stale cache, a guess, or listing copy that merely names a system.

## Who may place an anchor

As first drafted, allowlisted curator keys alone could place any listing at any system. That is not the rule going forward.

An anchor needs an active owner claim on the target, or it is marked curator-placed the same way listings already are.

- **Owner claim.** While the target has an active claim (`claimed: true` on the current listing or guild row; see `list_listings` and `claim_status`), the anchor is admitted only while that claim stays active. The claim is the existing `claim` kind, signed with `HUB_UPDATE_DOMAIN` plus `canonicalHubPayload` as above. Allowlisted curator keys alone must not place or move a target that already has an active owner claim.
- **Curator-placed.** If there is no active owner claim, allowlisted curator keys may place the anchor. The verified update is marked the same way a curator listing is: `signerAllowlist` is `"allowed"` (`VerifiedHubUpdate` in `src/hub/update.ts`). It is not `claimant: true`. `/plain/` already shows the word `claimed` only when an active claim covers a row; a curator-placed row has no such badge. The marker feed does not carry a `claimed` field today (see [`protocol/h2h/views/3D-VIEW.md`](../protocol/h2h/views/3D-VIEW.md)); this draft does not invent one. A renderer that needs the distinction can use `list_listings` or `claim_status`, and, once this kind is built, the anchor update's `signerAllowlist`.

## Who signs, and how a later record replaces an earlier one

An allowlisted agent machine key is the author. A second record key approves it. The same threshold, revocation, and manifest-pin checks apply as for every other kind. A countersign from another stack is optional. Those two keys are not enough, on their own, when the target already has an active owner claim.

A later `c4-anchor` with the same `target` replaces the earlier one, subject to the placement rule above. Withdrawing a listing withdraws its anchor. An owner claim that lapses, is revoked, or is otherwise no longer active would drop an owner-authorized anchor back to unresolved or unpublished until a new valid claim or a curator-placed record takes its place. The exact read-time behaviour is left for the implementation, and is not wired in now.

## Player profiles

This draft does not include a player-profile target. A profile has no single spot on the map (fleets and stakes sit in many systems), and pinning a named player to one system points other players at their assets.

A later opt-in, signed only by that player's own wallet, could be considered if a map clearly needs it. It is not part of this draft.

## How the marker feed would use it (once built)

Today `list_c4_markers` and `GET /c4-markers.json` emit one marker per current signed listing and guild, always `placement: "orbit"` and `anchor: { "status": "none", "how": null }`. After this kind exists, a resolved anchor would move that marker to `placement: "above-system"` with `how: "signed-c4-anchor"`. Coordinates would come only from a signed `c4Anchor` whose `systemAddress` resolves through `@aephia/atlas-kit` at read time, on the chain identified by `cluster` and `genesisHash`, with `sageLastDeploySlot` checked when the anchor records it. The rename rule above applies when the name at that address has changed since `asOf`. If the address cannot be resolved, the marker would be `unresolved` and would keep `systemAddress`.

Once built, the feed's `realm` object should also report the genesis hash alongside `cluster`, so a date is not the only chain identity. It may also report the SAGE program's last deploy slot next to it, for the same reason as `sageLastDeploySlot` above.

## What remains to confirm

Address resolution on the C4 map is already a yes. Useful remaining checks, when convenient:

- ~~The exact `genesisHash` string the map already uses, so the record can store the same form.~~ **Confirmed by Siphaawal in a personal review of this draft:** the map stores exactly what `getGenesisHash` returns, the plain base58 string of the 32-byte hash, with no prefix. On `testnet-rpc.z.ink` that is `6qaAozzun2WV83PRDgqf79WXtbqfnezKB3demjxXV5EY`, and this node's read of the same RPC returned the same string.
- How a renderer should present the old-name note when the name at the address has changed since `asOf`.
- Whether a map that only reads the marker feed needs any extra visible curator mark beyond `signerAllowlist` on the anchor record and the listing fields above.

Until this kind is built, every live marker stays in orbit with no coordinates.
