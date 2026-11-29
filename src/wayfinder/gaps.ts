/**
 * In-process projection of empty and unmatched directory reads.
 * The durable copy is the existing tool-telemetry event. This ledger
 * keeps the tool name, the outcome, a count, a time, and the same fixed
 * enum fields telemetry already keeps. It does not store query text,
 * identities, addresses, or headers.
 */

export const GAP_TOOLS = ["search_hub", "claim_status", "list_listings", "list_c4_markers"] as const;

/** Same names as TELEMETRY_META_FIELDS. A test checks the two lists match. */
export const GAP_ENUM_FIELDS = [
  "stream",
  "category",
  "status",
  "kind",
  "direction",
  "mint",
  "wallet_role",
  "granularity",
  "include_expired",
  "include_internal",
  "include_fees",
  "allow_partial",
  "anchored",
  "story_status",
] as const;

const GAP_TOOL_SET = new Set<string>(GAP_TOOLS);
const MAX_GAPS = 32;

export interface GapRow {
  tool: string;
  outcome: "empty" | "unmatched";
  count: number;
  last_seen: string;
  enums: Record<string, string | boolean>;
}

const rows = new Map<string, GapRow>();

export function resetGapLedger(): void {
  rows.clear();
}

export function noteDirectoryGap(event: Record<string, unknown>): void {
  const tool = event.tool;
  const outcome = event.outcome;
  if (typeof tool !== "string" || !GAP_TOOL_SET.has(tool)) return;
  if (outcome !== "empty" && outcome !== "unmatched") return;
  const enums: Record<string, string | boolean> = {};
  for (const field of GAP_ENUM_FIELDS) {
    const value = event[field];
    if (typeof value === "string" || typeof value === "boolean") enums[field] = value;
  }
  const key = `${tool}\n${outcome}\n${JSON.stringify(enums)}`;
  const previous = rows.get(key);
  const lastSeen = typeof event.called_at === "string" ? event.called_at : new Date().toISOString();
  rows.set(key, {
    tool,
    outcome,
    count: (previous?.count ?? 0) + 1,
    last_seen: lastSeen,
    enums,
  });
  if (rows.size <= MAX_GAPS) return;
  let oldestKey: string | null = null;
  let oldestSeen = "";
  for (const [rowKey, row] of rows) {
    if (oldestKey === null || row.last_seen < oldestSeen) {
      oldestKey = rowKey;
      oldestSeen = row.last_seen;
    }
  }
  if (oldestKey) rows.delete(oldestKey);
}

export function gapLedger(): {
  schema: "sa-node.gaps.v1";
  readOnly: true;
  gaps: GapRow[];
  note: string;
} {
  return {
    schema: "sa-node.gaps.v1",
    readOnly: true,
    gaps: [...rows.values()],
    note: "In-process projection of empty and unmatched directory reads. The durable copy is the existing tool-telemetry event: one JSON line on stdout, or an optional HTTP sink when the operator turns that on. This list stores the tool name, the outcome, a count, a time, and the same fixed enum fields telemetry already keeps. It does not store query text, identities, addresses, or headers. A fresh process starts empty.",
  };
}
