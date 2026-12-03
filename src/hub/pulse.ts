import { isPublicHttpsUrl } from "./https-url.js";

/**
 * Weekly ecosystem pulse carried on a hub update of kind `pulse`.
 * The weekly scout writes it and an allowlisted agent key signs it, with the
 * same author signature, approval threshold, revocation, and pin checks as any
 * other hub update. The pulse is a fixed schema, not free text:
 *
 * - `listings` names listings that changed this week by their stable key
 *   (`listingId`, or the hub update id). The node resolves each key against its
 *   own verified listing rows. A link in the pulse never carries a URL of its own.
 * - `happenings` and `ipNews` carry a title, a date, a public https link, and a
 *   short note. There is no field for a post body, a quote, or an author text.
 *   A row sourced from X (`source: "x_signal"`) is a derived signal plus a link to
 *   the post. The link must be an x.com post on port 443. The title is the fixed
 *   label `X signal`. The note is the only free text, and it is capped shorter.
 *   The one-line summary must not repeat that X text. The comparison folds case,
 *   compatibility characters, and format characters before it looks for a host.
 *
 * Unknown fields are rejected at every level. A wallet-shaped token is rejected
 * in every text field. Dates are real UTC calendar dates.
 */

export const PULSE_SCHEMA = "sa-ecosystem-node.pulse.v1";

export const PULSE_LISTING_CHANGES = ["added", "updated", "withdrawn"] as const;
export const PULSE_HAPPENING_CATEGORIES = [
  "tournament",
  "community_event",
  "guild_dac",
  "creator_series",
  "bounty",
  "game_economy",
] as const;
export const PULSE_IP_NEWS_KINDS = ["product", "launch", "shop", "announcement"] as const;
export const PULSE_SOURCES = ["official", "community", "x_signal"] as const;

export type PulseListingChange = (typeof PULSE_LISTING_CHANGES)[number];
export type PulseHappeningCategory = (typeof PULSE_HAPPENING_CATEGORIES)[number];
export type PulseIpNewsKind = (typeof PULSE_IP_NEWS_KINDS)[number];
export type PulseSource = (typeof PULSE_SOURCES)[number];

export const PULSE_SECTION_MAX = 10;
export const PULSE_SUMMARY_MAX = 600;
/** The only title an `x_signal` row may carry. It is not free text. */
export const X_SIGNAL_TITLE = "X signal";
const TITLE_MAX = 120;
const NOTE_MAX = 200;
const X_NOTE_MAX = 120;
const MAX_EVENT_DAYS = 90;
const DAY_MS = 86_400_000;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const WALLET_TOKEN = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/;
const X_POST_PATH = /^\/[A-Za-z0-9_]{1,15}\/status\/\d{1,25}$/;

export interface PulseListingRef {
  /** Stable listing key: `listingId` when the listing has one, otherwise the listing's hub update id. */
  ref: string;
  change: PulseListingChange;
  note?: string;
}

export interface PulseHappening {
  title: string;
  date: string;
  endDate?: string;
  category: PulseHappeningCategory;
  url: string;
  source: PulseSource;
  note?: string;
}

export interface PulseIpNews {
  title: string;
  date: string;
  kind: PulseIpNewsKind;
  url: string;
  source: PulseSource;
  note?: string;
}

export interface PulseRecord {
  /** UTC date of the scout run this pulse covers. */
  weekOf: string;
  listings: PulseListingRef[];
  happenings: PulseHappening[];
  ipNews: PulseIpNews[];
}

const PULSE_KEYS = new Set(["happenings", "ipNews", "listings", "weekOf"]);
const LISTING_REF_KEYS = new Set(["change", "note", "ref"]);
const HAPPENING_KEYS = new Set(["category", "date", "endDate", "note", "source", "title", "url"]);
const IP_NEWS_KEYS = new Set(["date", "kind", "note", "source", "title", "url"]);

function hasForbiddenCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127 || code === 0x85 || code === 0xfeff) return true;
    if (code >= 0x200b && code <= 0x200f) return true;
    if (code === 0x2028 || code === 0x2029) return true;
    if (code >= 0x202a && code <= 0x202e) return true;
    if (code >= 0x2066 && code <= 0x2069) return true;
  }
  return false;
}

function plainText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > max || value !== value.trim()) return null;
  if (hasForbiddenCharacter(value) || WALLET_TOKEN.test(value)) return null;
  return value;
}

function utcMidnight(value: unknown): number | null {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return null;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const time = Date.UTC(year, month - 1, day);
  const date = new Date(time);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return time;
}

function oneOf<T extends string>(allowed: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

/**
 * True for an x.com post link. Profile pages, search pages, and other hosts are refused.
 * The port is 443: omitted in the canonical spelling, or written as `:443`. Any other port is refused.
 */
export function isXPostUrl(value: string): boolean {
  if (typeof value !== "string" || value.length === 0 || value.length > 500) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  // The URL parser drops the https default port, so an explicit :443 has an empty port and a shorter href.
  if (parsed.hostname !== "x.com" || (parsed.port !== "" && parsed.port !== "443")) return false;
  const canonical = parsed.href;
  const withPort = canonical.replace("://x.com/", "://x.com:443/");
  if (value !== canonical && value !== withPort) return false;
  if (!isPublicHttpsUrl(canonical)) return false;
  return !parsed.search && !parsed.hash && X_POST_PATH.test(parsed.pathname);
}

function linkAllowed(url: unknown, source: PulseSource): url is string {
  if (source === "x_signal") return typeof url === "string" && isXPostUrl(url);
  return isPublicHttpsUrl(url);
}

function noteFor(record: Record<string, unknown>, source: PulseSource): { ok: true; note?: string } | { ok: false } {
  if (!("note" in record)) return { ok: true };
  const note = plainText(record.note, source === "x_signal" ? X_NOTE_MAX : NOTE_MAX);
  return note ? { ok: true, note } : { ok: false };
}

/** An X row has one fixed title. Every other source keeps a plain title. */
function titleFor(record: Record<string, unknown>, source: PulseSource): string | null {
  if (source === "x_signal") return record.title === X_SIGNAL_TITLE ? X_SIGNAL_TITLE : null;
  return plainText(record.title, TITLE_MAX);
}

function asRecord(value: unknown, allowed: ReadonlySet<string>): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !allowed.has(key))) return null;
  return record;
}

function parseListingRef(value: unknown): PulseListingRef | null {
  const record = asRecord(value, LISTING_REF_KEYS);
  if (!record) return null;
  if (typeof record.ref !== "string" || !KEY_PATTERN.test(record.ref)) return null;
  if (!oneOf(PULSE_LISTING_CHANGES, record.change)) return null;
  const note = noteFor(record, "official");
  if (!note.ok) return null;
  return { ref: record.ref, change: record.change, ...(note.note ? { note: note.note } : {}) };
}

function parseHappening(value: unknown): PulseHappening | null {
  const record = asRecord(value, HAPPENING_KEYS);
  if (!record) return null;
  if (!oneOf(PULSE_SOURCES, record.source) || !oneOf(PULSE_HAPPENING_CATEGORIES, record.category)) return null;
  const title = titleFor(record, record.source);
  const start = utcMidnight(record.date);
  if (!title || start === null || !linkAllowed(record.url, record.source)) return null;
  let endDate: string | undefined;
  if ("endDate" in record) {
    const end = utcMidnight(record.endDate);
    if (end === null || end < start || (end - start) / DAY_MS > MAX_EVENT_DAYS) return null;
    endDate = record.endDate as string;
  }
  const note = noteFor(record, record.source);
  if (!note.ok) return null;
  return {
    title,
    date: record.date as string,
    ...(endDate ? { endDate } : {}),
    category: record.category,
    url: record.url,
    source: record.source,
    ...(note.note ? { note: note.note } : {}),
  };
}

function parseIpNews(value: unknown): PulseIpNews | null {
  const record = asRecord(value, IP_NEWS_KEYS);
  if (!record) return null;
  if (!oneOf(PULSE_SOURCES, record.source) || !oneOf(PULSE_IP_NEWS_KINDS, record.kind)) return null;
  const title = titleFor(record, record.source);
  if (!title || utcMidnight(record.date) === null || !linkAllowed(record.url, record.source)) return null;
  const note = noteFor(record, record.source);
  if (!note.ok) return null;
  return {
    title,
    date: record.date as string,
    kind: record.kind,
    url: record.url,
    source: record.source,
    ...(note.note ? { note: note.note } : {}),
  };
}

function parseList<T>(value: unknown, parse: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(value) || value.length > PULSE_SECTION_MAX) return null;
  const rows: T[] = [];
  for (const item of value) {
    const row = parse(item);
    if (!row) return null;
    rows.push(row);
  }
  return rows;
}

/** A fresh record, or null when the value is not a v1 pulse. Nothing is repaired. */
export function parsePulse(value: unknown): PulseRecord | null {
  const record = asRecord(value, PULSE_KEYS);
  if (!record) return null;
  if ([...PULSE_KEYS].some((key) => !(key in record))) return null;
  if (utcMidnight(record.weekOf) === null) return null;
  const listings = parseList(record.listings, parseListingRef);
  const happenings = parseList(record.happenings, parseHappening);
  const ipNews = parseList(record.ipNews, parseIpNews);
  if (!listings || !happenings || !ipNews) return null;
  if (new Set(listings.map((row) => row.ref)).size !== listings.length) return null;
  return { weekOf: record.weekOf as string, listings, happenings, ipNews };
}

/**
 * One comparison form for the summary, an X note, and an X URL.
 * NFKC folds fullwidth letters and fullwidth dots. Format characters (including
 * U+2060) and the soft hyphen U+00AD are removed. An ideographic full stop is a dot.
 * Whitespace, including NBSP, collapses, then the text is case-folded.
 */
function foldPulseText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/\p{Cf}|\u00AD/gu, "")
    .replace(/\u3002/g, ".")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

/** One pass. `%252e` stays `%2e`. Replacements are not decoded again. */
function decodePercentOnce(value: string): string {
  return value.replace(/%([0-9a-f]{2})/g, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

const URL_LIKE = /(?:[a-z][a-z0-9+.-]*:\/\/)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:(?:\.|%2e)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/g;

function hostIsX(host: string): boolean {
  const name = host.endsWith(".") ? host.slice(0, -1) : host;
  return name === "x.com" || name === "twitter.com" || name.endsWith(".x.com") || name.endsWith(".twitter.com");
}

/** True when a URL-like token's host is x.com, twitter.com, or a subdomain of either. */
function textHasXHost(folded: string): boolean {
  URL_LIKE.lastIndex = 0;
  for (const match of folded.matchAll(URL_LIKE)) {
    const decoded = decodePercentOnce(match[0]);
    const absolute = /^[a-z][a-z0-9+.-]*:\/\//.test(decoded) ? decoded : `http://${decoded}`;
    try {
      if (hostIsX(new URL(absolute).hostname)) return true;
    } catch {
      // A token that is not a URL has no host to reject.
    }
  }
  return false;
}

/**
 * True when the summary repeats text from an `x_signal` row.
 * The note on that row is the only free text. The summary is week prose and does not carry the post.
 */
function summaryCarriesXText(body: string, pulse: PulseRecord): boolean {
  const rows = [...pulse.happenings, ...pulse.ipNews].filter((row) => row.source === "x_signal");
  if (rows.length === 0) return false;
  const folded = foldPulseText(body);
  if (textHasXHost(folded)) return true;
  return rows.some((row) => {
    const note = row.note === undefined ? "" : foldPulseText(row.note);
    const url = foldPulseText(row.url);
    return (note.length > 0 && folded.includes(note)) || (url.length > 0 && folded.includes(url));
  });
}

/** The update body is the pulse's short summary. It is plain prose on one line, and it does not carry X text. */
export function pulseBodyProblem(body: string, pulse: PulseRecord): boolean {
  if (plainText(body, PULSE_SUMMARY_MAX) === null) return true;
  return summaryCarriesXText(body, pulse);
}

export function copyPulse(pulse: PulseRecord): PulseRecord {
  return {
    weekOf: pulse.weekOf,
    listings: pulse.listings.map((row) => ({ ...row })),
    happenings: pulse.happenings.map((row) => ({ ...row })),
    ipNews: pulse.ipNews.map((row) => ({ ...row })),
  };
}

type Canonical = null | boolean | number | string | Canonical[] | { [key: string]: Canonical };

/** Plain object for the signed bytes. Key order is fixed by the canonical JSON writer. */
export function pulseCanonical(pulse: PulseRecord): Canonical {
  return {
    happenings: pulse.happenings.map((row) => ({ ...row })),
    ipNews: pulse.ipNews.map((row) => ({ ...row })),
    listings: pulse.listings.map((row) => ({ ...row })),
    weekOf: pulse.weekOf,
  };
}
