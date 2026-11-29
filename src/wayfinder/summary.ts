import type { DaoReaders } from "../dao/readers.js";
import { DISCLAIMER } from "../disclaimer.js";
import { withNextActions } from "./hints.js";
import { publicPages } from "./install.js";

function asRecords(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item));
}

export function listingCounts(rows: readonly Record<string, unknown>[]): {
  count: number;
  claimed: number;
  unclaimed: number;
  byStream: Record<string, number>;
} {
  const byStream: Record<string, number> = {};
  let claimed = 0;
  for (const row of rows) {
    const stream = typeof row.stream === "string" ? row.stream : "unknown";
    byStream[stream] = (byStream[stream] ?? 0) + 1;
    if (row.claimed === true) claimed += 1;
  }
  return { count: rows.length, claimed, unclaimed: rows.length - claimed, byStream };
}

/** Bare-argument directory summary. No query text is accepted or stored. */
export async function directorySummary(dao: Pick<DaoReaders, "listListings" | "claimStatus" | "c4Markers">): Promise<Record<string, unknown>> {
  const listings = await dao.listListings({});
  const claims = await dao.claimStatus({});
  const markers = await dao.c4Markers({});
  const listingRows = asRecords(listings.listings);
  const counts = listingCounts(listingRows);
  let listingMarkers = 0;
  let guildMarkers = 0;
  for (const marker of asRecords(markers.markers)) {
    if (marker.kind === "listing") listingMarkers += 1;
    if (marker.kind === "guild") guildMarkers += 1;
  }
  const pages = publicPages();
  return withNextActions("directory_summary", {
    readOnly: true,
    disclaimer: DISCLAIMER,
    mode: "summary",
    listings: counts.count,
    claimed: counts.claimed,
    unclaimed: counts.unclaimed,
    byStream: counts.byStream,
    markers: listingMarkers + guildMarkers,
    listingMarkers,
    guildMarkers,
    claims: asRecords(claims.claims).length,
    find: {
      businesses:
        "Current listings are the claimable business rows. Call list_listings with no filter, or search_hub with a name. A business claim on an existing listing needs a curator countersign.",
      players:
        "A player claims a new listingId on the player stream. The wallet must be an unexpired auth key on the named player profile. The claim page collects the signature and does not publish it.",
      guilds: "Guild rows are markers with kind guild. A guild claim needs a curator countersign. Search them with search_hub.",
      pages: { directory: pages.directory, claim: pages.claim },
    },
    note: "Counts come from the pinned hub. claimed is true only when an active claim covers that listing. This summary does not invent rows.",
  });
}
