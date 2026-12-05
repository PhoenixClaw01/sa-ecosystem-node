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
 *   The one-line summary must not repeat that X text. The fold percent-decodes,
 *   normalizes, drops format and ignorable characters, and collapses whitespace
 *   before a hostname is read.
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

const PERCENT_SEQUENCE = /(?:%[0-9A-Fa-f]{2})+/g;
/**
 * Single-dot characters that NFKC leaves in place.
 * U+2025 TWO DOT LEADER is not here: it becomes ".." and `x‥com` is not an X host.
 */
const DOT_LOOKALIKE = /[\u00B7\u0387\u16EB\u2027\u2219\u22C5\u2E31\u2E33\u3002\u30FB]/g;

/** One UTF-8 percent-decode. A broken sequence is decoded `%HH` by `%HH`, and a bad pair is left as written. */
function decodePercentSequence(value: string): string {
  return value.replace(PERCENT_SEQUENCE, (sequence) => {
    try {
      return decodeURIComponent(sequence);
    } catch {
      let out = "";
      for (const part of sequence.match(/%[0-9A-Fa-f]{2}/g) ?? []) {
        try {
          out += decodeURIComponent(part);
        } catch {
          out += part;
        }
      }
      return out;
    }
  });
}

/**
 * Comparison form for a summary and for an X note.
 * Up to three UTF-8 percent-decodes, then NFKC. Every format character
 * (\p{Cf}, including U+0600, U+06DD, U+070F, U+08E2, and U+FFF9-FFFB) and
 * every other Default_Ignorable_Code_Point is removed (variation selectors,
 * U+034F, Mongolian variation selectors). Whitespace runs, including U+2800
 * BRAILLE PATTERN BLANK, then collapse to a single space. The same fold is
 * applied before a hostname is read. Dot lookalikes become ".", then the text
 * is case-folded.
 */
function foldPulseText(value: string): string {
  let decoded = value;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = decodePercentSequence(decoded);
    if (next === decoded) break;
    decoded = next;
  }
  return decoded
    .normalize("NFKC")
    .replace(/\p{Cf}|\p{Default_Ignorable_Code_Point}/gu, "")
    .replace(/[\s\u2800]+/gu, " ")
    .replace(DOT_LOOKALIKE, ".")
    .toLowerCase();
}

/** A folded note shorter than this is ordinary prose (`a`, `to`, `en`). */
const FOLDED_NOTE_MIN = 8;

/** Hostname with every trailing dot removed. `x.com.` and `x.com..` are `x.com`. */
function hostIsX(host: string): boolean {
  const name = host.toLowerCase().replace(/\.+$/u, "");
  return name === "x.com" || name === "twitter.com" || name.endsWith(".x.com") || name.endsWith(".twitter.com");
}

const SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:/i;
/** Whitespace plus the wrappers that hide a URL inside a token, including a backtick. */
const CANDIDATE_SPLIT = /[\s()[\]<>"'`,;|`]+/u;

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isSchemeChar(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 43 || code === 45 || code === 46;
}

function isHostChar(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 45 || code === 46;
}

function looksLikeUrl(value: string): boolean {
  return value.includes(".") || value.includes(":") || value.includes("/") || value.includes("\\");
}

/**
 * A schemed token is parsed as written (`https:x.com` and `https:/x.com` included).
 * When that parsed scheme contains a dot (`x.com:443`), the token is parsed again
 * with an `https://` prefix. A token with no scheme uses that prefix only.
 * Every parse that succeeds contributes its host.
 */
function tokenHostIsX(token: string): boolean {
  if (SCHEME_PREFIX.test(token)) {
    try {
      const parsed = new URL(token);
      if (hostIsX(parsed.hostname)) return true;
      if (parsed.protocol.slice(0, -1).includes(".")) {
        try {
          return hostIsX(new URL(`https://${token}`).hostname);
        } catch {
          return false;
        }
      }
    } catch {
      // Not a URL.
    }
    return false;
  }
  try {
    return hostIsX(new URL(`https://${token}`).hostname);
  } catch {
    return false;
  }
}

/**
 * True when `part` is already a URL, so its host has been parsed.
 * An unschemed token is tried with an `https://` prefix, which keeps
 * `example.com//x.com/archive` inside example.com.
 */
function urlAlreadyParsed(part: string): boolean {
  try {
    if (SCHEME_PREFIX.test(part)) {
      new URL(part);
      return true;
    }
    new URL(`https://${part}`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Suffixes of one structural piece. Colons, slash pairs, and host runs are
 * scanned directly, with no nested quantifiers. The summary cap is 600 characters.
 * Only the start of a scheme run is pushed. A `//` inside a URL whose host
 * already parsed is left alone. A host run does not start after `/` or `\`.
 */
function pushUrlSuffixes(part: string, candidates: string[]): void {
  for (let index = 0; index < part.length; index += 1) {
    if (part.charCodeAt(index) !== 58) continue;
    let start = index - 1;
    while (start >= 0 && isSchemeChar(part.charCodeAt(start))) start -= 1;
    const schemeStart = start + 1;
    if (schemeStart > 0 && schemeStart < index && isAsciiLetter(part.charCodeAt(schemeStart))) {
      candidates.push(part.slice(schemeStart));
    }
  }
  if (!urlAlreadyParsed(part)) {
    for (let index = 0; index < part.length - 1; index += 1) {
      if (index > 0 && part.charCodeAt(index) === 47 && part.charCodeAt(index + 1) === 47) candidates.push(part.slice(index));
    }
  }
  for (let index = 0; index < part.length; index += 1) {
    const code = part.charCodeAt(index);
    if (!isAsciiLetter(code) && (code < 48 || code > 57)) continue;
    if (index > 0) {
      const previous = part.charCodeAt(index - 1);
      // `=` and `?` are not path separators, so example.com/search?q=x.com stays rejected on purpose.
      if (isHostChar(previous) || previous === 47 || previous === 92) continue;
    }
    let end = index;
    let dot = false;
    while (end < part.length && isHostChar(part.charCodeAt(end))) {
      if (part.charCodeAt(end) === 46) dot = true;
      end += 1;
    }
    if (dot && index > 0) candidates.push(part.slice(index));
    if (end > index) index = end - 1;
  }
}

/** Pieces split on whitespace and wrappers, plus each scheme, `//`, and host-like suffix. */
function urlCandidates(body: string): string[] {
  const candidates: string[] = [];
  for (const part of body.split(CANDIDATE_SPLIT)) {
    if (part.length === 0) continue;
    candidates.push(part);
    pushUrlSuffixes(part, candidates);
  }
  return candidates;
}

/** True when any structural candidate's hostname is x.com, twitter.com, or a subdomain. */
function summaryHasXHost(body: string): boolean {
  for (const candidate of urlCandidates(body)) {
    if (looksLikeUrl(candidate) && tokenHostIsX(candidate)) return true;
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
  if (summaryHasXHost(body) || summaryHasXHost(folded)) return true;
  return rows.some((row) => {
    const url = foldPulseText(row.url);
    if (url.length > 0 && folded.includes(url)) return true;
    const note = row.note === undefined ? "" : foldPulseText(row.note);
    return note.length >= FOLDED_NOTE_MIN && folded.includes(note);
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
