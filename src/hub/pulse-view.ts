import { PULSE_SCHEMA, type PulseHappening, type PulseIpNews, type PulseListingRef } from "./pulse.js";
import { listingReceiptKey, type ListingView } from "./listing.js";
import type { VerifiedHubUpdate } from "./update.js";

/**
 * Builds the public ecosystem pulse from verified `pulse` updates and the node's own verified
 * listing rows. Nothing here reads the network and nothing is signed. A listing link in the
 * result comes from a verified listing row, never from text inside the pulse.
 */

export const PULSE_SECTIONS = ["all", "listings", "happenings", "ip_news"] as const;
export type PulseSection = (typeof PULSE_SECTIONS)[number];

/** A pulse older than this many days is marked stale. It is still shown. */
export const PULSE_STALE_DAYS = 14;
const HISTORY_MAX = 8;
const DAY_MS = 86_400_000;

export interface PulseListingView {
  key: string;
  title: string;
  owner: string;
  category: string;
  stream: string;
  status: string;
  /** The business's own https page. */
  url: string;
  /** Same-origin path that records a click-through receipt and redirects to `url`. */
  goPath: string;
  claimed: boolean;
}

export interface PulseListingRow {
  change: PulseListingRef["change"];
  ref: string;
  note?: string;
  /** Absent for `withdrawn`, which has no current row by design. */
  listing?: PulseListingView;
}

export type PulseWhen = "upcoming" | "live" | "past";

export interface PulseHappeningRow extends PulseHappening {
  when: PulseWhen;
}

export interface PulseView {
  id: string;
  weekOf: string;
  createdAt: string;
  hash: string;
  signer: string;
  signerDisplayName: string | null;
  signedBy: string[];
  approvedBy: string[];
  selfApproved: boolean;
  signedMeaning: string;
  summary: string;
  stale: boolean;
  ageDays: number;
  listings?: PulseListingRow[];
  /** Listing rows the pulse named that this node cannot verify today. They are left out, not guessed. */
  unresolvedListings?: number;
  happenings?: PulseHappeningRow[];
  ipNews?: PulseIpNews[];
}

export interface PulseDocument {
  schema: typeof PULSE_SCHEMA;
  status: "ok" | "none";
  section: PulseSection;
  pulse: PulseView | null;
  history: { id: string; weekOf: string; hash: string }[];
  note: string;
}

/** A pulse signature is not a listing signature. The sentence names the pulse. */
export function pulseSignedMeaning(displayName: string | null): string {
  const who = displayName ? displayName : "an allowlisted key";
  return `Signed by ${who}. This signature means that signer published this weekly pulse. It does not move money, and this node never handles payment.`;
}

export function goPath(key: string): string {
  return `/go/${encodeURIComponent(key)}`;
}

export function listingViewFor(row: ListingView): PulseListingView | null {
  const key = listingReceiptKey(row);
  if (!key) return null;
  return {
    key,
    title: row.title,
    owner: row.owner,
    category: row.category,
    stream: row.stream,
    status: row.status,
    url: row.url,
    goPath: goPath(key),
    claimed: row.claimed === true,
  };
}

/** Rows with one unambiguous key. A key two rows share resolves to nothing. */
export function listingsByKey(rows: readonly ListingView[]): Map<string, ListingView> {
  const seen = new Map<string, ListingView>();
  const ambiguous = new Set<string>();
  for (const row of rows) {
    const key = listingReceiptKey(row);
    if (!key) continue;
    if (seen.has(key)) ambiguous.add(key);
    else seen.set(key, row);
  }
  for (const key of ambiguous) seen.delete(key);
  return seen;
}

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function dayNumber(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00.000Z`) / DAY_MS);
}

function whenFor(item: { date: string; endDate?: string }, today: string): PulseWhen {
  const end = item.endDate ?? item.date;
  if (end < today) return "past";
  if (item.date > today) return "upcoming";
  return "live";
}

/** The pulse with the newest `weekOf` that is not dated in the future. A tie goes to the later chain entry. */
function currentPulse(pulses: readonly VerifiedHubUpdate[], today: string): VerifiedHubUpdate[] {
  const eligible = pulses
    .map((update, index) => ({ update, index }))
    .filter(({ update }) => update.pulse && update.pulse.weekOf <= today);
  eligible.sort((a, b) => {
    const left = a.update.pulse?.weekOf ?? "";
    const right = b.update.pulse?.weekOf ?? "";
    return left === right ? a.index - b.index : left < right ? -1 : 1;
  });
  return eligible.map(({ update }) => update);
}

export function buildPulseDocument(input: {
  pulses: readonly VerifiedHubUpdate[];
  listings: readonly ListingView[];
  labels?: ReadonlyMap<string, string>;
  section?: PulseSection;
  now: Date;
}): PulseDocument {
  const section = input.section ?? "all";
  const today = utcDay(input.now);
  const ordered = currentPulse(input.pulses, today);
  const latest = ordered[ordered.length - 1];
  const history = ordered
    .slice(0, -1)
    .reverse()
    .slice(0, HISTORY_MAX)
    .map((update) => ({ id: update.id, weekOf: update.pulse?.weekOf ?? "", hash: update.hash }));
  if (!latest || !latest.pulse) {
    return {
      schema: PULSE_SCHEMA,
      status: "none",
      section,
      pulse: null,
      history: [],
      note: "No verified pulse is published on this node yet. None was invented.",
    };
  }
  const record = latest.pulse;
  const byKey = listingsByKey(input.listings);
  const ageDays = Math.max(0, dayNumber(today) - dayNumber(record.weekOf));
  const displayName = input.labels?.get(latest.signer) ?? null;
  let unresolved = 0;
  const listingRows: PulseListingRow[] = [];
  for (const ref of record.listings) {
    if (ref.change === "withdrawn") {
      listingRows.push({ change: ref.change, ref: ref.ref, ...(ref.note ? { note: ref.note } : {}) });
      continue;
    }
    const row = byKey.get(ref.ref);
    const view = row ? listingViewFor(row) : null;
    if (!view) {
      unresolved += 1;
      continue;
    }
    listingRows.push({ change: ref.change, ref: ref.ref, ...(ref.note ? { note: ref.note } : {}), listing: view });
  }
  const pulse: PulseView = {
    id: latest.id,
    weekOf: record.weekOf,
    createdAt: latest.created_at,
    hash: latest.hash,
    signer: latest.signer,
    signerDisplayName: displayName,
    signedBy: [...latest.signedBy],
    approvedBy: [...latest.approvedBy],
    selfApproved: latest.selfApproved,
    signedMeaning: pulseSignedMeaning(displayName),
    summary: latest.body,
    stale: ageDays > PULSE_STALE_DAYS,
    ageDays,
    ...(section === "all" || section === "listings" ? { listings: listingRows, unresolvedListings: unresolved } : {}),
    ...(section === "all" || section === "happenings"
      ? { happenings: record.happenings.map((row) => ({ ...row, when: whenFor(row, today) })) }
      : {}),
    ...(section === "all" || section === "ip_news" ? { ipNews: record.ipNews.map((row) => ({ ...row })) } : {}),
  };
  return {
    schema: PULSE_SCHEMA,
    status: "ok",
    section,
    pulse,
    history,
    note: "Read from the signed hub store. The signer, threshold, revocation, and manifest-pin checks match hub_updates. A listing link comes from this node's verified listing row, and goPath records one click-through receipt. A happening or news row from X is a derived signal and a link to the post. Its title is the fixed label X signal, and the note is the only free text. The summary does not carry that X text.",
  };
}

const MARKDOWN_SPECIALS = /[\\`*_{}[\]()<>#+!|~&]/g;
const HTML_TEXT: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

/**
 * Escapes text for one markdown line.
 * Controls are refused at parse time. Backslash escapes are the second layer.
 * `<`, `>`, and `&` are HTML-escaped first, so a client that ignores the backslashes
 * still does not see a raw tag.
 * `%` stays as written. It does not start markdown markup. A percent-encoded
 * host is folded, up to three UTF-8 decodes, before the summary's hostname check.
 */
export function markdownText(value: string): string {
  const encoded = value.replace(/[&<>]/g, (character) => HTML_TEXT[character] ?? character);
  return encoded.replace(MARKDOWN_SPECIALS, (character) => `\\${character}`);
}

function link(label: string, url: string): string {
  return `[${markdownText(label)}](<${url}>)`;
}

function sourceTag(source: string): string {
  if (source === "x_signal") return "signal from X, link only";
  return source;
}

export function renderPulseMarkdown(document: PulseDocument): string {
  const lines: string[] = ["# Star Atlas ecosystem pulse", ""];
  const pulse = document.pulse;
  if (document.status !== "ok" || !pulse) {
    lines.push("No verified pulse is published on this node yet. None was invented.", "");
    lines.push(footer());
    return `${lines.join("\n")}\n`;
  }
  const signer = pulse.signerDisplayName ? markdownText(pulse.signerDisplayName) : "an allowlisted key";
  lines.push(`Week of ${pulse.weekOf}. Signed by ${signer}.${pulse.stale ? ` **Stale: ${pulse.ageDays} days old.**` : ""}`, "");
  lines.push(markdownText(pulse.summary), "");
  if (pulse.listings) {
    lines.push("## Listings", "");
    if (pulse.listings.length === 0) lines.push("No listing changes this week.");
    for (const row of pulse.listings) {
      const note = row.note ? ` ${markdownText(row.note)}` : "";
      if (row.listing) {
        lines.push(`- ${row.change}: ${link(row.listing.title, row.listing.goPath)} (${markdownText(row.listing.owner)}).${note}`);
      } else {
        lines.push(`- ${row.change}: \`${row.ref}\`.${note}`);
      }
    }
    if (pulse.unresolvedListings) lines.push("", `${pulse.unresolvedListings} named listing(s) could not be verified on this node and are left out.`);
    lines.push("");
  }
  if (pulse.happenings) {
    lines.push("## Happenings", "");
    if (pulse.happenings.length === 0) lines.push("No happenings this week.");
    for (const row of pulse.happenings) {
      const span = row.endDate ? `${row.date} to ${row.endDate}` : row.date;
      const note = row.note ? ` ${markdownText(row.note)}` : "";
      lines.push(`- ${span}, ${row.category.replace(/_/g, " ")} (${row.when}): ${link(row.title, row.url)} [${sourceTag(row.source)}].${note}`);
    }
    lines.push("");
  }
  if (pulse.ipNews) {
    lines.push("## IP and business news", "");
    if (pulse.ipNews.length === 0) lines.push("No IP or business news this week.");
    for (const row of pulse.ipNews) {
      const note = row.note ? ` ${markdownText(row.note)}` : "";
      lines.push(`- ${row.date}, ${row.kind}: ${link(row.title, row.url)} [${sourceTag(row.source)}].${note}`);
    }
    lines.push("");
  }
  lines.push(`Record hash \`${pulse.hash}\`. Signed by \`${pulse.signer}\`. ${markdownText(pulse.signedMeaning)}`, "");
  lines.push(footer());
  return `${lines.join("\n")}\n`;
}

function footer(): string {
  return [
    "---",
    "",
    "Unofficial. Inspired by Star Atlas. Read-only: this page does not sign, move money, or take payment.",
    "Rows from X are derived signals with a link to the post. No post text is copied here.",
    "The same data is the `ecosystem_pulse` MCP tool.",
  ].join("\n");
}
