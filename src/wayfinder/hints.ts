import { PUBLIC_SITE, publicPages } from "./install.js";

export type NextAction = {
  verb: "call_tool" | "read_resource" | "get_prompt" | "open_url";
  name?: string;
  uri?: string;
  url?: string;
  why: string;
};

const pages = publicPages();

function tool(name: string, why: string): NextAction {
  return { verb: "call_tool", name, why };
}

function resource(uri: string, why: string): NextAction {
  return { verb: "read_resource", uri, why };
}

function prompt(name: string, why: string): NextAction {
  return { verb: "get_prompt", name, why };
}

function url(href: string, why: string): NextAction {
  return { verb: "open_url", url: href, why };
}

/** Suggested next reads. Hints name tools and public pages. They do not copy the caller's query. */
export function nextActionsFor(toolName: string): NextAction[] {
  switch (toolName) {
    case "list_listings":
      return [
        tool("claim_status", "List every claim, or pass an identity to read one. A missing claim is not a verified owner."),
        tool("directory_summary", "Counts of listings, guild markers, and claims, and where a player or a business starts a claim."),
        resource("sa-node://trust-levels", "What signed, claimed, and verified labels mean."),
        prompt("claim-a-listing", "Steps for a player or a business to claim a listing."),
        url(pages.directory, "Human directory page."),
      ];
    case "ecosystem_pulse":
      return [
        tool("list_listings", "Open the current listing rows a pulse points at."),
        tool("directory_summary", "Counts of listings, guild markers, and claims."),
        tool("claim_status", "See which listings have an active claim."),
        url(`${PUBLIC_SITE}/pulse.md`, "The same pulse as a markdown page."),
      ];
    case "list_c4_markers":
      return [
        tool("list_listings", "Logos and the claimed flag live on listings, not on the marker feed."),
        tool("claim_status", "Claims are not copied onto markers."),
        resource("sa-node://feeds/card", "Capability card: MCP URL, feeds, and the hub store."),
        url(pages.directory, "Human directory page."),
      ];
    case "search_hub":
      return [
        tool("directory_summary", "Omit query for counts, or read this summary of what the directory holds."),
        tool("list_listings", "Browse current listings when a search is empty."),
        resource("sa-node://gaps", "Coarse empty and unmatched directory reads. No query text is stored."),
        prompt("read-the-directory", "A short order for reading markers, listings, and claim labels."),
      ];
    case "claim_status":
      return [
        resource("sa-node://trust-levels", "What each claim state means, and what it does not mean."),
        tool("list_listings", "See the listing row a claim would bind to."),
        prompt("claim-a-listing", "How a player or a business files a claim. This node does not publish it."),
        url(pages.claim, "The claim page collects a player signature and does not upload it."),
      ];
    case "hub_updates":
      return [
        tool("list_listings", "Current listings are the newest non-withdrawn listing updates."),
        tool("list_c4_markers", "One orbit marker per current listing and guild."),
        resource("sa-node://trust-levels", "A signature publishes a row. It is not a payment and not a trust level."),
      ];
    case "list_community_tools":
      return [
        resource("sa-node://tools", "This node's own tool names and one-click install links."),
        url(pages.developers, "The same tool list as JSON."),
        prompt("read-the-directory", "Read the directory before adding a tool pointer."),
      ];
    case "directory_summary":
      return [
        tool("list_listings", "Open the listing rows behind the counts."),
        tool("claim_status", "See claims. Omit identity to list every claim."),
        resource("sa-node://trust-levels", "Labels for signed, claimed, and verified."),
        prompt("claim-a-listing", "Claim steps for a player or a business."),
        url(pages.claim, "Player claim page. It does not publish."),
        url(pages.directory, "Human directory page."),
      ];
    case "trust_levels":
      return [
        tool("claim_status", "Read claim state for one identity, or for every claim."),
        tool("list_listings", "claimed is true only when an active claim covers that listing."),
        prompt("claim-a-listing", "How a player or a business starts a claim."),
        url(pages.support, "Support page. Read-only. No payment."),
        url(pages.terms, "Terms page."),
      ];
    default:
      return [];
  }
}

export function withNextActions<T extends Record<string, unknown>>(toolName: string, body: T): T & { next_actions: NextAction[] } {
  return { ...body, next_actions: nextActionsFor(toolName) };
}
