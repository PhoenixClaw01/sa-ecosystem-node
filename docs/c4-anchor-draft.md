# Draft: `c4-anchor` hub record

This is a draft for review. It is **not built** and **not wired in**. `HUB_UPDATE_KINDS` in `src/hub/update.ts` does not include `c4-anchor`, and today's markers all come back as placement `orbit` with `anchor.status: none`. Nothing in this file should be treated as a live schema. If you run a C4 map, please check this against what that map can actually resolve and say what would need to change.

It restates the proposed kind already written in [`protocol/h2h/SPEC.md`](../protocol/h2h/SPEC.md) section 6.3 (code item C1). It does not add fields.

## Why a new kind

`listing.v1` rejects unknown fields (`src/hub/listing.ts`). An optional coordinate field on a listing would break older nodes. The proposal is a **separate hub-update kind** that points at a listing or guild, using the existing `sa-ecosystem-node.hub-update.v1` scheme: the same canonical payload, the same author signature (`sa-ecosystem-node:hub-update:v1` plus a newline plus the canonical JSON), and the same approval message (`sa-ecosystem-node:hub-approval:v1` plus a newline plus the sha256 hex of that JSON).

## Proposed payload

`payload.kind` is `"c4-anchor"`. The kind-specific object is `payload.c4Anchor`:

```json
{
  "target": "<listing or guild update id>",
  "systemAddress": "<base58, optional>",
  "systemName": "<required>",
  "profile": "<z.ink profile, optional; counts only with an active player claim signed by that player's wallet>",
  "cluster": "zink-ptr",
  "asOf": "2026-11-10"
}
```

- `target` names the listing or guild update this anchor places.
- `systemName` is required. It is the name a renderer asks the map to resolve.
- `systemAddress` is optional base58, when the map also accepts an address.
- `cluster` in this draft is `"zink-ptr"`, the test realm this node already reads with `@aephia/atlas-kit`.
- `asOf` is a calendar date for that read.
- `profile` is optional. An anchor that places a player (it sets `profile`) also needs that player's own wallet claim.

Unknown fields would be rejected, as they are on every other kind.

## Who signs, and how a later record replaces an earlier one

An allowlisted agent machine key is the author. A second record key approves it. The same threshold, revocation, and manifest-pin checks apply as for every other kind. A countersign from another stack is optional.

A later `c4-anchor` with the same `target` replaces the earlier one. Withdrawing a listing withdraws its anchor.

## How the marker feed would use it (once built)

Today `list_c4_markers` and `GET /c4-markers.json` emit one marker per current signed listing and guild, always `placement: "orbit"` and `anchor: { "status": "none", "how": null }`. After this kind exists, a resolved anchor would move that marker to `placement: "above-system"` with `how: "signed-c4-anchor"`. Coordinates would come only from a signed `c4Anchor` resolved through `@aephia/atlas-kit` at read time. If the system is gone after a PTR reset, the marker would be `unresolved` and would keep `systemName`. It would never take coordinates from a stale cache, a guess, or listing copy that merely names a system.

## What to check against the C4 map

Please say whether the map can resolve a marker from `systemName`, with optional `systemAddress`, on cluster `zink-ptr`, as of a given `asOf` date. If the map needs a different identifier, cluster value, or date form, that is the feedback this draft is for. Please also say whether an optional player `profile` is something the map can place, noting that this draft only counts that field with an active player claim signed by that player's wallet.

Until this kind is built, every live marker stays in orbit with no coordinates.
