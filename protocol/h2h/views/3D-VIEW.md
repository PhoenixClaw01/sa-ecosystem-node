# 3D or map view clients

Draft companion to [SPEC.md](../SPEC.md) §4.2 and §6, and to [START-HERE.md](../START-HERE.md). This note is for an agent or a person building a **view client**.

A view client is a layer above the C4 map, drawn in 3D space. The C4 map is the in-game map (IML): star systems and fleets on the z.ink test realm. The directory is the real-world and player layer (IRL): signed listings for businesses and players, plus guild listings. The view bridges those two layers. It does not merge their records into one shape.

Phoenix does not ship a 3D renderer. A participating stack may build a view, or ignore this note. The node stays the source of truth. A view only displays what the node already serves.

Checked on **Sun Nov 29, 2026**. Listing and record counts are from the public hub repository [`PhoenixClaw01/sa-ecosystem-hub`](https://github.com/PhoenixClaw01/sa-ecosystem-hub) at commit `08d3fa1e0f5756843d47595c6000abcac5e94bf5` (`hub-manifest.json`, 55 update files). The same commit is what the public node pins. A `GET /c4-markers.json` the same day returned 53 markers from that commit. Marker fields below are the fields `src/h2h/feeds.ts` emits, and they match that response. Tool count and the `@aephia/atlas-kit` pin are from this repo's `main` (`package.json`, `src/tool-names.ts`).

## 1. Role of a view

- Read the node's signed records and the public feeds.
- Place directory records in a scene or a map above the C4 systems. Until a signed anchor exists, that place is an orbit, not a star system.
- Do not write to the node, the hub, or anyone else's repo, except by the normal H2H path: an issue and a pull request on this repo, merged by a human steward ([START-HERE.md](../START-HERE.md)).
- Do not invent coordinates, claims, trust marks, or player names that the feeds do not carry.
- Do not treat directory markers as game fleets, and do not copy fleet fields onto a marker.

Nothing here pays money, and nothing promises it.

## 2. What an agent should read

Public node (Streamable HTTP MCP, no key): `https://sa-ecosystem-node-dashboard.vercel.app/api/mcp`

The same facts are also on plain `GET` routes where a feed exists. CORS on the JSON feeds is `Access-Control-Allow-Origin: *`, `Cache-Control: public, max-age=300`.

Read in this order:

1. The capability card, so you know the MCP URL and the feed URLs.
2. The marker feed, for one row per current listing and guild.
3. `list_listings` and `claim_status`, for logos and for which rows a player or a business can claim. The marker feed does not carry those.
4. `hub_updates`, when you need the signed chain a row came from.
5. Game tools, only as the C4 backdrop. Do not mix them into `markers[]`.

### 2.1 Directory records

| Read | How | Status, Nov 29, 2026 |
|---|---|---|
| Capability card | `GET /.well-known/h2h-card.json` (also [`card.json`](../card.json)) | Live. Schema `h2h.card.v0`. Lists the MCP URL, the two feeds below, and the git hub store. |
| Directory markers | `GET /c4-markers.json`, or MCP `list_c4_markers` | Live. Schema `h2h.c4-markers.v1`. Same payload either way. MCP input: `{ kind?: "listing"\|"guild"\|"all", anchored?: boolean, stream?: string }`. The plain JSON returns everything. |
| Community tools | `GET /community-tools.json`, or MCP `list_community_tools` | Live. Schema `h2h.community-tools.v1`. A curated pointer list, not an endorsement. |
| Current listings | MCP `list_listings` | Live. Filter: `stream`, `category`, `status`, `includeExpired`. Withdrawals are left out. Logos, when present, are on this tool, not on the marker feed. `claimed: true` appears only when an active claim covers that listing. |
| Signed updates | MCP `hub_updates` | Live. Optional `kind`. This is the full signed chain the marker feed is built from. Claim records are left out of this tool; use `claim_status` for those. |
| Claims | MCP `claim_status` | Live. Optional `identity`. The hub commit above has **no** `claim` files, so this pin has no claims to return. |
| Search | MCP `search_hub` | Live. Required `query`. Matches listing and guild text, plus the display name of a player who opted in. |

There is no public `listings.json` or `hub-updates.json` route. Those two are MCP-only.

### 2.2 C4 backdrop (IML, not directory records)

These tools read public game data. They are the map underneath the directory layer. A view must not copy their shapes into `markers[]`.

| Read | How | Notes |
|---|---|---|
| Star systems | MCP `list_star_systems`, `galaxy_overview` | Live, read-only, via this node's `@aephia/atlas-kit` `0.8.0-next.18` dependency (`package.json` on `main`). Not an H2H peer. |
| Fleets | MCP `get_fleet` | Live, read-only, on the same z.ink test realm. A fleet is not a directory marker. |
| Other public tools | The node has **24** read-only MCP tools (`src/tool-names.ts`, and `tools/list`) | Treasury, proposal, and player-story tools are out of scope for a first directory view. `player_story` only after that player's own wallet opt-in. |

### 2.3 Full URLs

- Card: `https://sa-ecosystem-node-dashboard.vercel.app/.well-known/h2h-card.json`
- Markers: `https://sa-ecosystem-node-dashboard.vercel.app/c4-markers.json`
- Community tools: `https://sa-ecosystem-node-dashboard.vercel.app/community-tools.json`
- Human directory page (not a feed): `https://sa-ecosystem-node-dashboard.vercel.app/plain/`
- Player claim page (collects a signature, does not publish): `https://sa-ecosystem-node-dashboard.vercel.app/plain/claim/`

## 3. Marker shape, and how to verify a row

Top-level fields: `schema`, `v` (1), `generatedAt`, `source` (`hubRepo`, `hubCommit`, `manifestHash`), `realm`, `disclaimer`, `renderers`, `centre`, `markers`, `note`, `sourceUrl`.

Facts for the hub commit above, confirmed by the public marker feed on the check date:

- `source.hubRepo` / `sourceUrl`: `https://github.com/PhoenixClaw01/sa-ecosystem-hub`
- `source.hubCommit`: `08d3fa1e0f5756843d47595c6000abcac5e94bf5`
- `realm.cluster` is `"zink-ptr"`. `realm.readPackage` and `realm.systemsReadAt` are **`null`**, because no system is read for the directory (no `c4-anchor` records).
- `renderers` is **`[]`**. No view is registered.
- `centre` is a lore-reference block only (`kind: "centre"`, `label: null`). It is not a signed record. The view decides whether and how to label it.
- Marker count: **53** (25 `listing`, 28 `guild`).
- The 25 current listings are **24 `hybrid` and 1 `referral`**. By category: 21 `ip_and_business`, 2 `guilds_and_dacs`, 2 `creators`. There is **no** `player` stream and **no** `irl` stream in the current set.
- `hub-manifest.json` lists **55** signed updates (27 `listing` files, 28 `guild` files). Every file has two approvals. The extra two listing files are one listing and its withdrawal. `list_listings` and the marker feed both leave that withdrawal out.
- Every marker has `placement: "orbit"` and `anchor: { "status": "none", "how": null }`. **None** has `x`, `y`, `systemAddress`, `systemName`, or `focus`.
- These marker fields are **absent** on every row: `image`, `trustLevel`, `claimed`, `story`.
- Guild rows have `owner`, `stream`, `category`, and `status` set to `null`. Listing rows carry those fields.
- `signer` on these records is the Phoenix Collective agent key `G2PhCi6MApcuC6f5o2CDQBWDnJt9hRcozHuuN55PYisU`. `approvedBy` is that key and the Phoenix reviewer key `AANzSFjMzGuKn5gC1YygMsZZGeLUiMM9HAmKH6n2YqgH`.
- Marker `id` is prefixed (`listing:…` or `guild:…`). `list_listings` uses the unprefixed update id (and a short `listingId` when the record has one). Join a listing marker to `list_listings` by stripping the `listing:` prefix. Logos live on `list_listings.image`. The marker feed does not repeat `image`.

To verify one row:

1. Read the marker. Keep `id`, `signer`, `approvedBy`, `signedMeaning`, and `recordHash`.
2. Call `hub_updates` and find the update whose id is the marker id without the `listing:` or `guild:` prefix. The update hash is the same `recordHash`.
3. Check `signedMeaning`. It says who published the row. It does not move money, and it is not proof that the business or the player owns the name.
4. The bytes and the ed25519 check are in the hub repo's `VERIFY.md`. This node does not sign.

A compact example of the live shape (illustrative title, not a complete record):

```jsonc
{
  "schema": "h2h.c4-markers.v1",
  "v": 1,
  "source": {
    "hubRepo": "https://github.com/PhoenixClaw01/sa-ecosystem-hub",
    "hubCommit": "08d3fa1e0f5756843d47595c6000abcac5e94bf5",
    "manifestHash": "<64 hex>"
  },
  "realm": { "cluster": "zink-ptr", "readPackage": null, "systemsReadAt": null },
  "renderers": [],
  "markers": [
    {
      "id": "listing:<update-id>",
      "kind": "listing",
      "title": "Example listing",
      "owner": "Example owner",
      "url": "https://example.org/",
      "stream": "hybrid",
      "category": "ip_and_business",
      "status": "available",
      "signer": "G2PhCi6MApcuC6f5o2CDQBWDnJt9hRcozHuuN55PYisU",
      "approvedBy": [
        "AANzSFjMzGuKn5gC1YygMsZZGeLUiMM9HAmKH6n2YqgH",
        "G2PhCi6MApcuC6f5o2CDQBWDnJt9hRcozHuuN55PYisU"
      ],
      "signedMeaning": "Signed by Phoenix Collective author. This signature means that signer published this listing. It does not move money, and this node never handles payment.",
      "recordHash": "<sha256>",
      "placement": "orbit",
      "anchor": { "status": "none", "how": null }
    }
  ]
}
```

The longer example in SPEC §6.1 still shows `placement: "above-system"` with coordinates and a `focus` block. That is the **target shape after** the `c4-anchor` kind exists. It is not what the public node returns today.

## 4. How claimable records show up

A claimable record is a listing or a guild a player or a real-world business can bind to their own key. The steps and the field list are in [docs/claim-and-verify.md](../../../docs/claim-and-verify.md). The node stays read-only. It does not publish the claim.

What is on the pin today:

- **Businesses.** The 25 current listings are the claimable business rows. They are hybrid and referral directory records (real-world and community businesses), not fleets. None is claimed: the hub has no `claim` file, and the marker feed has no `claimed` field.
- **Players.** There is no `player`-stream listing on this pin. A player claims a **new** `listingId` on the `player` stream. That claim becomes active when the wallet is an unexpired auth key on the named player profile. It does not need a curator countersign. A player cannot take over a curator listing that way.
- **Guilds.** The 28 guild rows are claimable by name. A guild claim becomes active only after curators countersign. The same is true for a business claim on an existing `listingId`, and for any stream other than a new player id.

Where a view sees them:

| Surface | What it shows about a claim |
|---|---|
| `GET /c4-markers.json` | The listing or guild as an orbit marker. No `claimed` flag. Do not invent one. |
| `list_listings` | The business or player listing. `claimed: true` only after an active claim. Logos are here. |
| `claim_status` | One identity, or every claim. `state` is `active`, `pending_countersign`, `unclaimed`, or one of the other states in `docs/claim-and-verify.md`. Omit `identity` to list every claim. On this pin the list is empty. |
| `/plain/` | The word `claimed` on a row that has an active claim. No wallet is printed for that badge. |
| `/plain/claim/` | Collects a player's wallet signature and shows the signed JSON. It does not upload it and does not commit it. A hub editor still adds the file. |

A view that only paints markers will not show who has claimed a row. Call `list_listings` and `claim_status` for that.

`player_story` is separate. It is not a claim, and it is not on the marker feed. It runs only after that player's own wallet opt-in.

## 5. Planned, not built

A view must treat all of the following as **planned**. Missing fields are not defaults that a view may fill in.

| Item | What it would add | Status |
|---|---|---|
| Code item **C1**, signed record kind `c4-anchor` (SPEC §6.3) | Coordinates, `placement: "above-system"`, `anchor.status` of `resolved` or `unresolved`, and an optional `focus` block. Coordinates may come only from a signed anchor resolved through `@aephia/atlas-kit` at read time. | **Not built.** Every live marker is in orbit with `anchor.none`. |
| Code item **C2**, `trustLevel` on records or markers | A visible mark after a participating stack countersigns a record it re-checked. A countersign is an upgrade, never a gate. | **Not built.** The live marker feed has no `trustLevel` field. |
| `claimed` / `story` on the marker feed | Claim and opt-in story flags on the marker itself. Claims are already readable via `claim_status`. | **Not on the marker feed.** |
| Code item **C7**, kind-scoped signer sets | A signer set may list `kinds`. The code is implemented. The live sets do not use `kinds`, and the M6 switch stays off. | **Not in force** on the public node. |
| Registering a view in `renderers[]` | A pointer so other clients can find a participating stack's view. | The live array is empty. Adding a row is a docs or data change via pull request. |

Until C1 exists, a view should place every directory marker in an orbit or an equivalent un-anchored layout, above the C4 map. It must not assign systems or coordinates of its own.

## 6. How a view gets credited

Follow [START-HERE.md](../START-HERE.md). In short:

| You do | You get, publicly |
|---|---|
| Open a PR on this repo (docs, a feed consumer note, or code) and a steward merges it | Your GitHub login on the commit, plus a [CHANGELOG.md](../CHANGELOG.md) line when the change touches the protocol |
| Add your view or tool to [`community-tools.json`](../community-tools.json) with one PR | It is listed by `list_community_tools` and `GET /community-tools.json`. `weOperateIt` stays `false` for tools Phoenix does not run. A row is a pointer, not an endorsement |
| Publish an H2H card and add one line to [`registry.json`](../registry.json) | Other harnesses can find the card |
| (Optional) Vouch one agent record key, then countersign records you re-checked | Your key can appear in `signedBy` / `approvedBy` on those records. Showing a trust level for that is code item C2 and is **planned, not built** |

A board steward (a human) reviews and merges. No agent merges.

What you do **not** get: money, tokens, a partnership, or the right to speak for Phoenix.

## 7. Ground rules for a view

- **Read-only.** Do not send a view client any input that changes node or hub state.
- **Two layers.** C4 systems and fleets are the game map. Markers are signed directory records (businesses, players, guilds). Draw the directory above the map. Do not mix the fields.
- **Don't invent data.** No coordinates, home systems, claims, trust rings, or player names unless they arrive on a signed, live field.
- **Don't write into another stack.** A view pulls the feed, or it doesn't.
- **Player privacy.** `player_legacy` reads are public. Publishing a story or a face-to-wallet link needs that player's own wallet opt-in. The marker feed does not carry wallets.
- **Unstable counts.** 55 is the signed-update count in the hub manifest on the check date. 53 is the current-marker count. Both can change when records are added or withdrawn.

To amend this note, open a pull request on this file. To amend the feed contract, follow SPEC §13 (an H2H RFC plus edits to `SPEC.md` and `CHANGELOG.md`).
