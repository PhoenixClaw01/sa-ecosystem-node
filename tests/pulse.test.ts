import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import nacl from "tweetnacl";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { loadConfig, SIGNER_SET_KINDS } from "../src/config.js";
import { createDaoReaders } from "../src/dao/readers.js";
import { createNodeHandler } from "../src/handler.js";
import { base58Encode } from "../src/hub/base58.js";
import { isXPostUrl, parsePulse, pulseBodyProblem, PULSE_SECTION_MAX, X_SIGNAL_TITLE, type PulseRecord } from "../src/hub/pulse.js";
import { buildPulseDocument, pulseSignedMeaning, renderPulseMarkdown } from "../src/hub/pulse-view.js";
import { formatHubStoreManifest } from "../src/hub/store-init-cli.js";
import {
  HUB_APPROVAL_DOMAIN,
  HUB_UPDATE_DOMAIN,
  canonicalHubPayload,
  hubUpdateHash,
  parseHubPayload,
  type HubUpdatePayload,
} from "../src/hub/update.js";
import { canonicalHubPayload as browserCanonical } from "../dashboard/plain/shared/hub-canonical.js";
import { createPublicMcpFetch } from "../src/public-mcp.js";
import { pulseRouteFor, pulseRouteResponse, PULSE_CSP, type PulseRoutes } from "../src/pulse-routes.js";
import { createRateLimiter } from "../src/rate-limit.js";
import type { NodeDeps } from "../src/server.js";
import { createToolTelemetry, RECEIPT_FIELDS, RECEIPT_MAX_PER_CALL } from "../src/telemetry.js";
import { stubDaoReaders } from "./dao-stubs.js";

const NOW = new Date("2026-12-09T15:00:00.000Z");
const WEEK = "2026-12-08";

function signer() {
  const pair = nacl.sign.keyPair();
  const publicKey = base58Encode(pair.publicKey);
  return {
    publicKey,
    sign: (body: HubUpdatePayload) =>
      base58Encode(nacl.sign.detached(new TextEncoder().encode(HUB_UPDATE_DOMAIN + canonicalHubPayload(body)), pair.secretKey)),
    approve: (body: HubUpdatePayload) =>
      base58Encode(nacl.sign.detached(new TextEncoder().encode(HUB_APPROVAL_DOMAIN + hubUpdateHash(body)), pair.secretKey)),
  };
}

function git(cwd: string, args: string[]): string {
  const result = spawnSync("git", ["-c", "user.email=pulse@example.com", "-c", "user.name=pulse", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || "git failed");
  return (result.stdout ?? "").trim();
}

const GOOD_PULSE: PulseRecord = {
  weekOf: WEEK,
  listings: [
    { ref: "shop-one", change: "added", note: "New this week." },
    { ref: "gone-shop", change: "withdrawn" },
    { ref: "missing-shop", change: "updated" },
  ],
  happenings: [
    {
      title: "Fleet tournament",
      date: "2026-12-12",
      endDate: "2026-12-14",
      category: "tournament",
      url: "https://example.com/tournament",
      source: "community",
      note: "Open signup.",
    },
    {
      title: X_SIGNAL_TITLE,
      date: "2026-12-09",
      category: "game_economy",
      url: "https://x.com/someone/status/1234567890",
      source: "x_signal",
      note: "Signal: economy tuning notes posted.",
    },
  ],
  ipNews: [{ title: "New poster drop", date: "2026-12-07", kind: "shop", url: "https://example.com/posters", source: "official" }],
};

interface Fixture {
  env: Record<string, string>;
  author: ReturnType<typeof signer>;
  reviewer: ReturnType<typeof signer>;
  tip(): string | null;
  add(payload: Omit<HubUpdatePayload, "v" | "refs" | "prev" | "author"> & { author?: string; prev?: string | null }, who?: { author?: ReturnType<typeof signer>; approvers?: ReturnType<typeof signer>[]; tamper?: (doc: Record<string, unknown>) => void }): void;
  pin(): Record<string, string>;
}

/** A local pinned hub plus a signer set file. Threshold 2, and the author's approval counts. */
function fixture(): Fixture {
  const author = signer();
  const reviewer = signer();
  const outsider = signer();
  void outsider;
  const dir = mkdtempSync(path.join(tmpdir(), "pulse-hub-"));
  const repo = path.join(dir, "repo");
  mkdirSync(path.join(repo, "updates"), { recursive: true });
  git(repo, ["init", "-b", "main"]);
  const signers = path.join(dir, "signers.json");
  writeFileSync(
    signers,
    JSON.stringify({ v: 1, signers: [{ label: "Test agent", publicKey: author.publicKey }, { label: "Test reviewer", publicKey: reviewer.publicKey }] }),
  );
  const files: string[] = [];
  let tipHash: string | null = null;
  const fx: Fixture = {
    author,
    reviewer,
    env: {},
    tip: () => tipHash,
    add(partial, who = {}) {
      const signerKey = who.author ?? author;
      const payload: HubUpdatePayload = {
        v: 1,
        author: partial.author ?? signerKey.publicKey,
        refs: { pip: null, txs: [] },
        prev: partial.prev === undefined ? tipHash : partial.prev,
        ...partial,
      } as HubUpdatePayload;
      const approvers = who.approvers ?? [author, reviewer];
      const doc: Record<string, unknown> = {
        payload,
        signature: signerKey.sign(payload),
        approvals: approvers.map((approver) => ({ publicKey: approver.publicKey, signature: approver.approve(payload) })),
      };
      who.tamper?.(doc);
      const relative = `updates/${payload.id}.json`;
      writeFileSync(path.join(repo, relative), `${JSON.stringify(doc, null, 2)}\n`);
      files.push(relative);
      tipHash = hubUpdateHash(payload);
    },
    pin() {
      writeFileSync(path.join(repo, "hub-manifest.json"), formatHubStoreManifest(files));
      git(repo, ["add", "."]);
      git(repo, ["commit", "-m", "pin", "--allow-empty"]);
      return {
        HUB_GIT_REPO: repo,
        HUB_GIT_COMMIT: git(repo, ["rev-parse", "HEAD"]),
        HUB_STORE_MANIFEST_HASH: createHash("sha256").update(readFileSync(path.join(repo, "hub-manifest.json"))).digest("hex"),
        HUB_APPROVAL_THRESHOLD: "2",
        HUB_ALLOW_AUTHOR_APPROVAL: "true",
        HUB_SIGNER_SETS: JSON.stringify([{ id: "default", path: signers, threshold: 2 }]),
      };
    },
  };
  return fx;
}

function listingPayload(id: string, over: Record<string, unknown> = {}, created = "2026-12-01T00:00:00.000Z") {
  return {
    id,
    created_at: created,
    kind: "listing" as const,
    body: "Listing.",
    listing: {
      stream: "hybrid",
      category: "ip_and_business",
      title: `Title of ${id}`,
      owner: "Example Owner",
      url: `https://example.com/${id}`,
      status: "available",
      asOf: "2026-12-01",
      expiresAt: "2027-02-01",
      listingId: id,
      ...over,
    },
  };
}

function pulsePayload(id: string, pulse: unknown, created = "2026-12-08T11:00:00.000Z", body = "Weekly pulse.") {
  return { id, created_at: created, kind: "pulse" as const, body, pulse };
}

function readers(env: Record<string, string>, now = NOW) {
  return createDaoReaders(loadConfig(env), fetch, () => now);
}

function fullHub(options: { pulse?: unknown; extra?: (fx: Fixture) => void } = {}) {
  const fx = fixture();
  fx.add(listingPayload("shop-one") as never);
  fx.add(listingPayload("shop-player", { stream: "player", url: "https://example.com/me" }) as never);
  fx.add(pulsePayload("pulse-1", options.pulse ?? GOOD_PULSE) as never);
  options.extra?.(fx);
  return { fx, env: fx.pin() };
}

describe("pulse schema", () => {
  it("accepts the scout shape and returns a fresh copy", () => {
    const parsed = parsePulse(GOOD_PULSE);
    expect(parsed).toEqual(GOOD_PULSE);
    expect(parsed).not.toBe(GOOD_PULSE);
  });

  const bad: [string, (p: Record<string, unknown>) => void][] = [
    ["an unknown top-level field", (p) => (p.extra = 1)],
    ["a missing section", (p) => delete p.ipNews],
    ["a bad week date", (p) => (p.weekOf = "2026-02-30")],
    ["more than the section cap", (p) => (p.listings = Array.from({ length: PULSE_SECTION_MAX + 1 }, (_, i) => ({ ref: `k${i}`, change: "added" })))],
    ["a repeated listing ref", (p) => (p.listings = [{ ref: "a", change: "added" }, { ref: "a", change: "updated" }])],
    ["a listing ref with a url in it", (p) => (p.listings = [{ ref: "https://evil.example", change: "added" }])],
    ["a listing row that carries its own url", (p) => (p.listings = [{ ref: "a", change: "added", url: "https://evil.example" }])],
    ["an http link", (p) => (p.ipNews = [{ title: "t", date: "2026-12-07", kind: "shop", url: "http://example.com/a", source: "official" }])],
    ["a localhost link", (p) => (p.ipNews = [{ title: "t", date: "2026-12-07", kind: "shop", url: "https://localhost/a", source: "official" }])],
    ["a raw ip link", (p) => (p.ipNews = [{ title: "t", date: "2026-12-07", kind: "shop", url: "https://127.0.0.1/a", source: "official" }])],
    ["a link with userinfo", (p) => (p.ipNews = [{ title: "t", date: "2026-12-07", kind: "shop", url: "https://user:pw@example.com/a", source: "official" }])],
    ["an unknown news kind", (p) => (p.ipNews = [{ title: "t", date: "2026-12-07", kind: "rumor", url: "https://example.com/a", source: "official" }])],
    ["a quoted-text field on a happening", (p) => (p.happenings = [{ title: "t", date: "2026-12-08", category: "bounty", url: "https://example.com/a", source: "community", text: "full post" }])],
    ["an end date before the start", (p) => (p.happenings = [{ title: "t", date: "2026-12-08", endDate: "2026-12-01", category: "bounty", url: "https://example.com/a", source: "community" }])],
    ["an event longer than 90 days", (p) => (p.happenings = [{ title: "t", date: "2026-12-08", endDate: "2027-06-01", category: "bounty", url: "https://example.com/a", source: "community" }])],
    ["an X row that links to a profile", (p) => (p.happenings = [{ title: X_SIGNAL_TITLE, date: "2026-12-08", category: "bounty", url: "https://x.com/someone", source: "x_signal" }])],
    ["an X row that links to another host", (p) => (p.happenings = [{ title: X_SIGNAL_TITLE, date: "2026-12-08", category: "bounty", url: "https://example.com/someone/status/12", source: "x_signal" }])],
    ["an X row link with a query", (p) => (p.happenings = [{ title: X_SIGNAL_TITLE, date: "2026-12-08", category: "bounty", url: "https://x.com/a/status/12?s=20", source: "x_signal" }])],
    ["an X row link on a port other than 443", (p) => (p.happenings = [{ title: X_SIGNAL_TITLE, date: "2026-12-08", category: "bounty", url: "https://x.com:444/a/status/12", source: "x_signal" }])],
    ["an X row with a free title", (p) => (p.happenings = [{ title: "Dev update thread", date: "2026-12-08", category: "bounty", url: "https://x.com/a/status/12", source: "x_signal" }])],
    ["an X note longer than 120 characters", (p) => (p.happenings = [{ title: X_SIGNAL_TITLE, date: "2026-12-08", category: "bounty", url: "https://x.com/a/status/12", source: "x_signal", note: "n".repeat(121) }])],
    ["a wallet-shaped token in a note", (p) => (p.ipNews = [{ title: "t", date: "2026-12-07", kind: "shop", url: "https://example.com/a", source: "official", note: "send to G2PhCi6MApcuC6f5o2CDQBWDnJt9hRcozHuuN55PYisU" }])],
    ["a control character in a title", (p) => (p.ipNews = [{ title: "a\nb", date: "2026-12-07", kind: "shop", url: "https://example.com/a", source: "official" }])],
    ["a bidi override in a title", (p) => (p.ipNews = [{ title: "a\u202eb", date: "2026-12-07", kind: "shop", url: "https://example.com/a", source: "official" }])],
    ["a padded title", (p) => (p.ipNews = [{ title: " a ", date: "2026-12-07", kind: "shop", url: "https://example.com/a", source: "official" }])],
  ];
  for (const [label, mutate] of bad) {
    it(`refuses ${label}`, () => {
      const copy = JSON.parse(JSON.stringify(GOOD_PULSE)) as Record<string, unknown>;
      mutate(copy);
      expect(parsePulse(copy)).toBeNull();
    });
  }

  it("checks X post links exactly", () => {
    expect(isXPostUrl("https://x.com/a_b/status/1")).toBe(true);
    expect(isXPostUrl("https://x.com:443/a_b/status/1")).toBe(true);
    expect(isXPostUrl("https://x.com:444/a/status/1")).toBe(false);
    expect(isXPostUrl("https://x.com:8443/a/status/1")).toBe(false);
    expect(isXPostUrl("https://twitter.com/a/status/1")).toBe(false);
    expect(isXPostUrl("https://x.com/a/status/1/photo/1")).toBe(false);
    expect(isXPostUrl("https://x.com/search?q=a")).toBe(false);
    expect(isXPostUrl("https://x.com.evil.example/a/status/1")).toBe(false);
  });

  it("locks an X row title and keeps the note as the only free text", () => {
    const note = "n".repeat(120);
    const row = { title: X_SIGNAL_TITLE, date: "2026-12-08", category: "bounty" as const, url: "https://x.com/a/status/12", source: "x_signal" as const, note };
    const parsed = parsePulse({ ...GOOD_PULSE, happenings: [row] });
    expect(parsed?.happenings[0]).toMatchObject({ title: X_SIGNAL_TITLE, note });
    expect(parsePulse({ ...GOOD_PULSE, happenings: [{ ...row, title: "Copied post title" }] })).toBeNull();
    expect(parsePulse({ ...GOOD_PULSE, ipNews: [{ title: "Copied post", date: "2026-12-07", kind: "announcement", url: "https://x.com/a/status/12", source: "x_signal" }] })).toBeNull();
    const news = { title: X_SIGNAL_TITLE, date: "2026-12-07", kind: "announcement" as const, url: "https://x.com:443/a/status/12", source: "x_signal" as const, note };
    expect(parsePulse({ ...GOOD_PULSE, ipNews: [news] })?.ipNews[0]?.title).toBe(X_SIGNAL_TITLE);
  });

  it("refuses a summary that carries X text for an X row", () => {
    expect(pulseBodyProblem("Weekly pulse.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See https://x.com/someone/status/1234567890 today.", GOOD_PULSE)).toBe(true);
    expect(pulseBodyProblem("Discussed on twitter.com this week.", GOOD_PULSE)).toBe(true);
    expect(pulseBodyProblem("Signal: economy tuning notes posted.", GOOD_PULSE)).toBe(true);
    const official: PulseRecord = { ...GOOD_PULSE, happenings: GOOD_PULSE.happenings.filter((row) => row.source !== "x_signal") };
    expect(pulseBodyProblem("See https://x.com/someone/status/1", official)).toBe(false);
    const base = { v: 1, id: "p", created_at: "2026-12-08T00:00:00.000Z", author: signer().publicKey, kind: "pulse", refs: { pip: null, txs: [] }, prev: null, pulse: GOOD_PULSE };
    expect(parseHubPayload({ ...base, body: "Weekly pulse." })).not.toBeNull();
    expect(parseHubPayload({ ...base, body: "See https://x.com/someone/status/1234567890" })).toBeNull();
    expect(parseHubPayload({ ...base, body: GOOD_PULSE.happenings[1]?.note })).toBeNull();
  });

  it.each([
    ["a percent-encoded dot", "See x%2Ecom today."],
    ["a percent-encoded host", "See https://x%2Ecom/someone/status/1 today."],
    ["an ideographic dot", "See x\u3002com today."],
    ["a halfwidth ideographic dot", "See x\uFF61com today."],
    ["fullwidth letters and a fullwidth dot", "See \uFF58\uFF0E\uFF43\uFF4F\uFF4D today."],
    ["a subdomain of x.com", "See https://mobile.x.com/someone today."],
    ["a subdomain of twitter.com", "See video.twitter.com/today."],
    ["a case change in the note", "SIGNAL: ECONOMY TUNING NOTES POSTED."],
    ["an nbsp in the note", "Signal:\u00A0economy tuning notes posted."],
    ["a soft hyphen in the note", "Signal: economy tun\u00ADing notes posted."],
    ["a word joiner in the note", "Signal: economy tun\u2060ing notes posted."],
    ["a word joiner in the host", "See x\u2060.com/someone/status/1 today."],
    ["a case change in the row url", "HTTPS://X.COM/someone/status/1234567890"],
    ["%78.com", "See %78.com today."],
    ["x.%63om", "See x.%63om today."],
    ["%2e%63om", "See x%2e%63om today."],
    ["a utf-8 ideographic dot", "See x%e3%80%82com today."],
    ["a utf-8 fullwidth dot", "See x%ef%bc%8ecom today."],
    ["a utf-8 halfwidth ideographic dot", "See x%ef%bd%a1com today."],
    ["%74witter.com", "See %74witter.com today."],
    ["userinfo before an X host", "See https://user:pass@x.com/someone/status/1 today."],
    ["variation selector U+FE00", "See x\uFE00.com today."],
    ["variation selector U+FE0F", "See x\uFE0F.com today."],
    ["combining grapheme joiner U+034F", "See x\u034F.com today."],
    ["mongolian variation selector U+180B", "See x\u180B.com today."],
    ["mongolian variation selector U+180C", "See x\u180C.com today."],
    ["mongolian variation selector U+180D", "See x\u180D.com today."],
    ["a trailing dot on the host", "See https://x.com./someone/status/1 today."],
    ["two trailing dots on the host", "See https://mobile.x.com../a today."],
    ["a variation selector U+FE0E inside the note", "Signal: economy tun\uFE0Eing notes posted."],
    ["a scheme with no slashes", "See https:x.com/a today."],
    ["a scheme with one slash", "See https:/x.com/a today."],
    ["a scheme with a backslash", "See https:\\x.com/a today."],
    ["a scheme with a backslash and a slash", "See https:\\/x.com/a today."],
    ["a scheme with a slash and a backslash", "See https:/\\x.com/a today."],
    ["an http scheme with one slash", "See http:/x.com/a today."],
    ["an http scheme with a backslash", "See http:\\x.com/a today."],
    ["an uppercase scheme with one slash", "See HTTPS:/X.COM/a today."],
    ["an uppercase scheme with a backslash", "See HTTPS:\\X.COM/a today."],
    ["parentheses around an X url", "(https://x.com/someone/status/1)"],
    ["angle brackets around an X url", "<https://x.com/someone/status/1>"],
    ["a markdown link to an X url", "[post](https://x.com/someone/status/1)"],
    ["quotes around an X url", '"https://x.com/someone/status/1"'],
    ["a leading comma before an X url", ",https://x.com/a"],
    ["a comma glued to an X url", "see,https://x.com/a"],
    ["arabic number sign U+0600 in the host", "See x\u0600.com/a today."],
    ["arabic end of ayah U+06DD in the host", "See x\u06DD.com/a today."],
    ["syriac abbreviation mark U+070F in the host", "See x\u070F.com/a today."],
    ["arabic disputed end of ayah U+08E2 in the host", "See x\u08E2.com/a today."],
    ["interlinear annotation anchor U+FFF9 in the host", "See x\uFFF9.com/a today."],
    ["interlinear annotation separator U+FFFA in the host", "See x\uFFFA.com/a today."],
    ["interlinear annotation terminator U+FFFB in the host", "See x\uFFFB.com/a today."],
    ["a doubled space in the note", "Signal:  economy tuning notes posted."],
    ["arabic number sign U+0600 in the note", "Signal: economy tun\u0600ing notes posted."],
    ["the row url as a folded substring", "See https://x.com/some\u0600one/status/1234567890 today."],
    ["a bare x.com port", "See x.com:443/someone/status/1 today."],
    ["a bare mobile.x.com port", "See mobile.x.com:443/a today."],
    ["a bare twitter.com port", "See twitter.com:443/user/status/1 today."],
    ["a bare video.twitter.com port", "See video.twitter.com:80/a today."],
    ["a fullwidth colon before the port", "See x.com\uFF1A443/someone/status/1 today."],
    ["parentheses around a bare host port", "(x.com:443/a)"],
    ["backticks around a bare host port", "`x.com:443/a`"],
    ["a protocol-relative X host", "See //x.com/a today."],
    ["a file URL whose host is x.com", "See file://x.com/a today."],
    ["a search query that names x.com", "See example.com/search?q=x.com today."],
    ["an https search query that names x.com", "See https://example.com/search?q=x.com today."],
    ["a hash that names x.com", "See #x.com today."],
    ["an at-sign that names x.com", "See @x.com today."],
    ["an at-sign path on another host", "See https://example.com/@x.com today."],
    ["braille blank U+2800 in the note", "Signal:\u2800economy tuning notes posted."],
    ["braille blank U+2800 in the host", "See https://x.com\u2800/someone today."],
  ])("rejects a summary that hides X text with %s", (_label, body) => {
    expect(pulseBodyProblem(body, GOOD_PULSE)).toBe(true);
  });

  it("allows a host that only ends in the letters of x.com", () => {
    expect(pulseBodyProblem("See notx.com and box.com today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See https://x.com.evil.example/a today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See https://example.com/x.com/archive today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See https://example.com//x.com/archive today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See example.com//x.com/archive today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See example.com///x.com/archive today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See www.example.com//x.com/archive today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See https://example.com?q=/x.com today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See https://example.com?q=\\x.com today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See https://example.com?next=//x.com/a today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See https://example.com\\x.com\\archive today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See file:///x.com/a today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See box.com:443/a today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See notx.com:443/a today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See x.com.evil.example:443/a today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See x\u2025com today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See \u0445.com today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See \u03c7.com today.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("The fleet tournament opens Friday.", GOOD_PULSE)).toBe(false);
    expect(pulseBodyProblem("See %2e%63om today.", GOOD_PULSE)).toBe(false);
  });

  it("does not host-scan a note field", () => {
    const note = "See https://x.com/someone/status/1 today.";
    const pulse: PulseRecord = {
      ...GOOD_PULSE,
      happenings: GOOD_PULSE.happenings.map((row) => (row.source === "community" ? { ...row, note } : row)),
    };
    expect(parsePulse(pulse)?.happenings[0]?.note).toBe(note);
    expect(pulseBodyProblem("Weekly pulse.", pulse)).toBe(false);
  });

  it("ignores a folded x_signal note shorter than 8 characters", () => {
    const withNote = (note: string): PulseRecord => ({
      ...GOOD_PULSE,
      happenings: GOOD_PULSE.happenings.map((row) => (row.source === "x_signal" ? { ...row, note } : row)),
    });
    for (const note of ["a", "to", "en"]) {
      expect(pulseBodyProblem("The fleet tournament opens Friday.", withNote(note))).toBe(false);
    }
    expect(pulseBodyProblem("See https://x.com/a today.", withNote("en"))).toBe(true);
    expect(pulseBodyProblem("Crew abcdefg posted.", withNote("abcdefg"))).toBe(false);
    expect(pulseBodyProblem("Crew abcdefgh posted.", withNote("abcdefgh"))).toBe(true);
    expect(pulseBodyProblem("The fleet tournament opens Friday.", withNote("abcdefgh"))).toBe(false);
  });

  it("is a hub update kind only with a pulse object and a one-line body", () => {
    const base = { v: 1, id: "p", created_at: "2026-12-08T00:00:00.000Z", author: signer().publicKey, kind: "pulse", body: "Weekly.", refs: { pip: null, txs: [] }, prev: null };
    expect(parseHubPayload({ ...base, pulse: GOOD_PULSE })).not.toBeNull();
    expect(parseHubPayload(base)).toBeNull();
    expect(parseHubPayload({ ...base, pulse: { ...GOOD_PULSE, weekOf: "nope" } })).toBeNull();
    expect(parseHubPayload({ ...base, kind: "announcement", pulse: GOOD_PULSE })).toBeNull();
    expect(parseHubPayload({ ...base, pulse: GOOD_PULSE, body: "two\nlines" })).toBeNull();
    expect(parseHubPayload({ ...base, pulse: GOOD_PULSE, body: "x".repeat(601) })).toBeNull();
  });

  it("signs the pulse: a changed row changes the canonical bytes, and the browser bytes match", () => {
    const base = parseHubPayload({ v: 1, id: "p", created_at: "2026-12-08T00:00:00.000Z", author: signer().publicKey, kind: "pulse", body: "Weekly.", refs: { pip: null, txs: [] }, prev: null, pulse: GOOD_PULSE });
    expect(base).not.toBeNull();
    const first = canonicalHubPayload(base as HubUpdatePayload);
    expect(first).toContain('"pulse":{"happenings"');
    const changed = parseHubPayload({ ...(base as object), pulse: { ...GOOD_PULSE, ipNews: [{ ...GOOD_PULSE.ipNews[0], title: "Other" }] } });
    expect(canonicalHubPayload(changed as HubUpdatePayload)).not.toBe(first);
    expect(browserCanonical(base)).toBe(first);
  });

  it("is a kind a signer set can be scoped to", () => {
    expect(SIGNER_SET_KINDS).toContain("pulse");
  });
});

describe("verified pulse read", () => {
  it("returns the latest verified pulse, resolves listings from verified rows, and drops what it cannot verify", async () => {
    const { env } = fullHub();
    const result = await readers(env).ecosystemPulse({});
    expect(result.status).toBe("ok");
    const pulse = result.pulse as { listings: { change: string; ref: string; listing?: Record<string, unknown> }[]; unresolvedListings: number; stale: boolean; signerDisplayName: string; approvedBy: string[]; happenings: { when: string }[]; summary: string };
    expect(pulse.summary).toBe("Weekly pulse.");
    expect((result.pulse as { signedMeaning: string }).signedMeaning).toBe(pulseSignedMeaning("Test agent"));
    expect((result.pulse as { signedMeaning: string }).signedMeaning).not.toContain("published this listing");
    expect(pulse.signerDisplayName).toBe("Test agent");
    expect(pulse.approvedBy).toHaveLength(2);
    expect(pulse.stale).toBe(false);
    expect(pulse.listings.map((row) => [row.change, row.ref, Boolean(row.listing)])).toEqual([
      ["added", "shop-one", true],
      ["withdrawn", "gone-shop", false],
    ]);
    expect(pulse.unresolvedListings).toBe(1);
    expect(pulse.listings[0]?.listing).toMatchObject({ key: "shop-one", url: "https://example.com/shop-one", goPath: "/go/shop-one", claimed: false });
    expect(pulse.happenings.map((row) => row.when)).toEqual(["upcoming", "live"]);
    expect(result.history).toEqual([]);
  });

  it("filters one section and keeps the others out of the result", async () => {
    const { env } = fullHub();
    const result = await readers(env).ecosystemPulse({ section: "happenings" });
    const pulse = result.pulse as Record<string, unknown>;
    expect(pulse.happenings).toBeDefined();
    expect(pulse.listings).toBeUndefined();
    expect(pulse.ipNews).toBeUndefined();
  });

  it("never treats a player-stream listing as a pulse link", async () => {
    const { env } = fullHub({ pulse: { ...GOOD_PULSE, listings: [{ ref: "shop-player", change: "added" }] } });
    const result = await readers(env).ecosystemPulse({});
    const pulse = result.pulse as { listings: unknown[]; unresolvedListings: number };
    expect(pulse.listings).toEqual([]);
    expect(pulse.unresolvedListings).toBe(1);
  });

  it("answers status none and invents nothing when the node has no hub pin", async () => {
    const result = await readers({}).ecosystemPulse({});
    expect(result).toMatchObject({ status: "none", pulse: null });
    const page = await readers({}).pulseMarkdown();
    expect(page.markdown).toContain("No verified pulse");
    expect(page.listingKeys).toEqual([]);
  });

  it("fails closed: an unknown signer, a missing approval, a tampered row, and a revoked key are not shown", async () => {
    const stranger = signer();
    for (const [label, who] of [
      ["unknown signer", { author: stranger, approvers: [stranger] }],
      ["below threshold", { approvers: [] }],
      ["tampered", { tamper: (doc: Record<string, unknown>) => ((doc.payload as { body: string }).body = "Edited after signing.") }],
    ] as const) {
      const fx = fixture();
      fx.add(listingPayload("shop-one") as never);
      fx.add(pulsePayload("pulse-1", GOOD_PULSE) as never, who as never);
      const result = await readers(fx.pin()).ecosystemPulse({});
      expect(result.status, label).toBe("none");
    }
    const revoked = fullHub();
    const env = { ...revoked.env, HUB_REVOKED_SIGNERS: revoked.fx.reviewer.publicKey };
    expect((await readers(env).ecosystemPulse({})).status).toBe("none");
  });

  it("fails closed on a pulse with a field outside the schema", async () => {
    const fx = fixture();
    fx.add(listingPayload("shop-one") as never);
    fx.add(pulsePayload("pulse-1", { ...GOOD_PULSE, ipNews: [{ ...GOOD_PULSE.ipNews[0], text: "copied post text" }] }) as never);
    expect((await readers(fx.pin()).ecosystemPulse({})).status).toBe("none");
  });

  it("can be limited to a kind-scoped agent signer set", async () => {
    const fx = fixture();
    const scribe = signer();
    fx.add(listingPayload("shop-one") as never);
    fx.add(pulsePayload("pulse-1", GOOD_PULSE) as never, { author: scribe, approvers: [scribe, fx.reviewer] });
    const env = fx.pin();
    const dir = mkdtempSync(path.join(tmpdir(), "pulse-scope-"));
    const scribes = path.join(dir, "scribes.json");
    writeFileSync(scribes, JSON.stringify({ v: 1, signers: [{ label: "Scout", publicKey: scribe.publicKey }, { label: "Test reviewer", publicKey: fx.reviewer.publicKey }] }));
    const scoped = { ...env, HUB_SIGNER_SETS: JSON.stringify([...JSON.parse(env.HUB_SIGNER_SETS), { id: "scout", path: scribes, threshold: 2, kinds: ["pulse"] }]) };
    const ok = await readers(scoped).ecosystemPulse({});
    expect(ok.status).toBe("ok");
    expect((ok.pulse as { signerDisplayName: string }).signerDisplayName).toBe("Scout");
    // The scribe is not on the default set, so it cannot publish any other kind.
    const listings = await readers(scoped).listListings({});
    expect((listings.listings as unknown[]).length).toBe(1);
  });

  it("marks an old pulse stale, holds a future-dated one back, and prefers the newest week over a replay", async () => {
    const { env, fx } = fullHub({
      extra: (hub) => {
        hub.add(pulsePayload("pulse-2", { ...GOOD_PULSE, weekOf: "2026-12-15" }, "2026-12-08T12:00:00.000Z", "Dated ahead.") as never);
        hub.add(pulsePayload("pulse-3", { ...GOOD_PULSE, weekOf: "2026-11-17" }, "2026-12-08T13:00:00.000Z", "Replayed old week.") as never);
      },
    });
    void fx;
    const current = await readers(env).ecosystemPulse({});
    const pulse = current.pulse as { summary: string; weekOf: string };
    expect(pulse.weekOf).toBe(WEEK);
    expect(pulse.summary).toBe("Weekly pulse.");
    expect((current.history as { weekOf: string }[]).map((row) => row.weekOf)).toEqual(["2026-11-17"]);
    const later = await readers(env, new Date("2026-12-30T00:00:00.000Z")).ecosystemPulse({});
    expect((later.pulse as { stale: boolean; weekOf: string }).weekOf).toBe("2026-12-15");
    const stale = await readers(env, new Date("2027-01-20T00:00:00.000Z")).ecosystemPulse({});
    expect((stale.pulse as { stale: boolean }).stale).toBe(true);
  });
});

describe("pulse markdown", () => {
  it("renders the signed pulse and routes listing links through /go", async () => {
    const { env } = fullHub();
    const page = await readers(env).pulseMarkdown();
    expect(page.listingKeys).toEqual(["shop-one"]);
    expect(page.markdown).toContain("# Star Atlas ecosystem pulse");
    expect(page.markdown).toContain("[Title of shop\\-one](</go/shop-one>)".replace("\\-", "-"));
    expect(page.markdown).toContain("signal from X, link only");
    expect(page.markdown).toContain("[X signal](<https://x.com/someone/status/1234567890>)");
    expect(page.markdown).toContain("published this weekly pulse");
    expect(page.markdown).not.toContain("published this listing");
    expect(page.markdown).toContain("https://x.com/someone/status/1234567890");
    expect(page.markdown).not.toContain("https://example.com/shop-one");
    expect(page.markdown).toContain("1 named listing(s) could not be verified");
  });

  it("escapes markup and never builds an active link from signed text", () => {
    const pulse = parsePulse({
      ...GOOD_PULSE,
      listings: [],
      ipNews: [{ title: "[click](javascript:alert(1)) <script>x</script> *b* _i_", date: "2026-12-07", kind: "shop", url: "https://example.com/a?x=1&y=2", source: "official", note: "![img](https://evil.example/p.png) | table" }],
    }) as PulseRecord;
    const document = buildPulseDocument({
      pulses: [{ id: "p", pulse, weekOf: WEEK, created_at: "x", body: "Body <b>bold</b> & [a](https://evil.example)", hash: "h", signer: "s", signedBy: [], approvedBy: [], selfApproved: false, kind: "pulse" } as never],
      listings: [],
      now: NOW,
    });
    const text = renderPulseMarkdown(document);
    expect(text).not.toContain("[click](javascript");
    expect(text).toContain("\\[click\\]\\(javascript:alert\\(1\\)\\)");
    expect(text).not.toContain("<script>");
    expect(text).not.toContain("<b>");
    expect(text).toContain("\\&lt;script\\&gt;");
    expect(text).toContain("\\&lt;b\\&gt;");
    expect(text).toContain("\\&amp;");
    expect(text).not.toContain(" & ");
    expect(text).not.toContain("![img]");
    expect(text).not.toMatch(/\]\(https:\/\/evil/);
    expect(text).toContain("(<https://example.com/a?x=1&y=2>)");
  });
});

describe("pulse routes", () => {
  function routes(resolve: (key: string) => { url: string } | null = (key) => (key === "shop-one" ? { url: "https://example.com/shop-one" } : null)) {
    const seen: string[] = [];
    const receipts: { receipt: string; listingKey: string; surface: string }[] = [];
    const telemetry = {
      enabled: true,
      sinkKind: "custom",
      observe: async () => null,
      finish() {},
      noteStatus() {},
      receipt: (input: { receipt: string; listingKey: string; surface: string }) => receipts.push(input),
      settled: () => Promise.resolve(),
    } as unknown as Parameters<typeof pulseRouteResponse>[2];
    const value: PulseRoutes = {
      markdown: async () => ({ markdown: "# Pulse\n", listingKeys: ["shop-one"] }),
      resolveListing: async (key) => {
        seen.push(key);
        return resolve(key);
      },
    };
    return { value, seen, receipts, telemetry };
  }
  const get = (url: string, init?: RequestInit) => new Request(url, init);

  it("recognises the path and rewrite forms, and only for GET and HEAD", () => {
    expect(pulseRouteFor(get("https://n.example/pulse.md"))).toEqual({ kind: "markdown" });
    expect(pulseRouteFor(get("https://n.example/api/mcp?pulse=md"))).toEqual({ kind: "markdown" });
    expect(pulseRouteFor(get("https://n.example/go/shop-one"))).toEqual({ kind: "go", key: "shop-one" });
    expect(pulseRouteFor(get("https://n.example/api/mcp?go=shop-one"))).toEqual({ kind: "go", key: "shop-one" });
    expect(pulseRouteFor(get("https://n.example/c4-markers.json?pulse=md"))).toBeNull();
    expect(pulseRouteFor(get("https://n.example/.well-known/h2h-card.json?go=shop-one"))).toBeNull();
    expect(pulseRouteFor(get("https://n.example/other?pulse=md"))).toBeNull();
    expect(pulseRouteFor(get("https://n.example/pulse.md", { method: "POST" }))).toBeNull();
    expect(pulseRouteFor(get("https://n.example/go/shop-one", { method: "POST" }))).toBeNull();
    expect(pulseRouteFor(get("https://n.example/mcp"))).toBeNull();
  });

  it("serves /pulse.md as inert markdown with a CSP that allows nothing", async () => {
    const r = routes();
    const response = await pulseRouteResponse(get("https://n.example/pulse.md"), r.value, r.telemetry);
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(response?.headers.get("content-security-policy")).toBe(PULSE_CSP);
    expect(PULSE_CSP).toContain("default-src 'none'");
    expect(PULSE_CSP).toContain("sandbox");
    expect(response?.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response?.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await response?.text()).toBe("# Pulse\n");
    expect(r.receipts).toEqual([expect.objectContaining({ receipt: "lookup", listingKey: "shop-one", surface: "pulse_md" })]);
    const head = await pulseRouteResponse(get("https://n.example/pulse.md", { method: "HEAD" }), r.value, r.telemetry);
    expect(head?.status).toBe(200);
    expect(await head?.text()).toBe("");
    expect(r.receipts).toHaveLength(1);
  });

  it("answers 503 with no content when the pulse cannot be read", async () => {
    const value: PulseRoutes = { markdown: async () => { throw new Error("secret upstream detail"); }, resolveListing: async () => null };
    const response = await pulseRouteResponse(get("https://n.example/pulse.md"), value, null);
    expect(response?.status).toBe(503);
    const text = await response?.text();
    expect(text).not.toContain("secret");
  });

  it("redirects /go only to a verified listing url, and records one click", async () => {
    const r = routes();
    const response = await pulseRouteResponse(get("https://n.example/go/shop-one", { headers: { "user-agent": "Mozilla/5.0 Secret", "x-forwarded-for": "203.0.113.9", referer: "https://elsewhere.example/page" } }), r.value, r.telemetry);
    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe("https://example.com/shop-one");
    expect(response?.headers.get("cache-control")).toBe("no-store");
    expect(response?.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response?.headers.get("content-security-policy")).toBe(PULSE_CSP);
    expect(r.receipts).toEqual([{ receipt: "click", listingKey: "shop-one", surface: "go", userAgent: "Mozilla/5.0 Secret", headers: expect.anything() }]);
  });

  it("never redirects to a url from the request and never counts a prefetch or a HEAD", async () => {
    const r = routes();
    for (const url of [
      "https://n.example/go/unknown-shop",
      "https://n.example/go/https%3A%2F%2Fevil.example",
      "https://n.example/go/..%2F..%2Fetc",
      "https://n.example/go/%E0%A4%A",
      "https://n.example/go/",
      "https://n.example/api/mcp?go=https://evil.example",
      "https://n.example/go/shop-one?to=https://evil.example&url=https://evil.example",
    ]) {
      const response = await pulseRouteResponse(get(url), r.value, r.telemetry);
      if (url.includes("shop-one")) expect(response?.headers.get("location")).toBe("https://example.com/shop-one");
      else {
        expect(response?.status, url).toBe(404);
        expect(response?.headers.get("location")).toBeNull();
      }
    }
    expect(r.seen.every((key) => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(key))).toBe(true);
    const before = r.receipts.length;
    await pulseRouteResponse(get("https://n.example/go/shop-one", { headers: { "sec-purpose": "prefetch" } }), r.value, r.telemetry);
    await pulseRouteResponse(get("https://n.example/go/shop-one", { method: "HEAD" }), r.value, r.telemetry);
    expect(r.receipts).toHaveLength(before);
  });

  it("does not redirect when the check fails, and limits repeat callers", async () => {
    const failing = routes(() => {
      throw new Error("hub down");
    });
    const response = await pulseRouteResponse(get("https://n.example/go/shop-one"), failing.value, failing.telemetry);
    expect(response?.status).toBe(503);
    expect(response?.headers.get("location")).toBeNull();
    expect(failing.receipts).toEqual([]);
    const limited = routes();
    limited.value.limiter = createRateLimiter({ limit: 2, windowMs: 60_000 });
    const statuses: number[] = [];
    for (let index = 0; index < 4; index += 1) statuses.push((await pulseRouteResponse(get("https://n.example/go/shop-one"), limited.value, limited.telemetry))?.status ?? 0);
    expect(statuses).toEqual([302, 302, 429, 429]);
    expect(limited.receipts).toHaveLength(2);
    const blocked = await pulseRouteResponse(get("https://n.example/go/shop-one"), limited.value, limited.telemetry);
    expect(blocked?.headers.get("retry-after")).toBe("60");
    const custom = routes();
    custom.value.limiter = createRateLimiter({ limit: 1, windowMs: 15_000 });
    await pulseRouteResponse(get("https://n.example/pulse.md"), custom.value, custom.telemetry);
    const retry = await pulseRouteResponse(get("https://n.example/pulse.md"), custom.value, custom.telemetry);
    expect(retry?.status).toBe(429);
    expect(retry?.headers.get("retry-after")).toBe("15");
  });
});

describe("public pulse and h2h routing", () => {
  function entry(limit = 20, windowMs = 60_000) {
    const limiter = createRateLimiter({ limit, windowMs });
    const handler = createNodeHandler(stubDaoReaders() as unknown as NodeDeps, loadConfig({}), limiter);
    const fetchMcp = createPublicMcpFetch(handler, {
      pulse: {
        markdown: async () => ({ markdown: "# Pulse\n", listingKeys: [] }),
        resolveListing: async (key) => (key === "shop-one" ? { url: "https://example.com/shop-one" } : null),
        limiter,
        windowMs,
      },
      feeds: {
        c4Markers: async () => ({ schema: "h2h.c4-markers.v1" }),
        communityTools: () => ({ schema: "h2h.community-tools.v1" }),
        card: () => ({ schema: "h2h.card.v0", served: "card" }),
      },
    });
    return { fetchMcp, handler };
  }

  it("serves /pulse.md and /go when the query also asks for ?h2h=card", async () => {
    const { fetchMcp, handler } = entry();
    const page = await fetchMcp(new Request("http://127.0.0.1/pulse.md?h2h=card"));
    expect(page.headers.get("content-type")).toContain("text/markdown");
    expect(await page.text()).toBe("# Pulse\n");
    const go = await fetchMcp(new Request("http://127.0.0.1/go/shop-one?h2h=card"));
    expect(go.status).toBe(302);
    expect(go.headers.get("location")).toBe("https://example.com/shop-one");
    const card = await fetchMcp(new Request("http://127.0.0.1/api/mcp?h2h=card"));
    expect(card.status).toBe(200);
    expect(await card.json()).toMatchObject({ schema: "h2h.card.v0", served: "card" });
    await handler.close();
  });

  it("serves the feed when a pulse query is attached to an H2H path or to ?h2h=", async () => {
    const { fetchMcp, handler } = entry();
    const markers = await fetchMcp(new Request("http://127.0.0.1/c4-markers.json?pulse=md"));
    expect(markers.headers.get("content-type")).toContain("application/json");
    expect(await markers.json()).toMatchObject({ schema: "h2h.c4-markers.v1" });
    const card = await fetchMcp(new Request("http://127.0.0.1/.well-known/h2h-card.json?go=shop-one"));
    expect(card.status).toBe(200);
    expect(await card.json()).toMatchObject({ schema: "h2h.card.v0" });
    expect(card.headers.get("location")).toBeNull();
    const rewritten = await fetchMcp(new Request("http://127.0.0.1/api/mcp?h2h=c4-markers&pulse=md"));
    expect(rewritten.status).toBe(400);
    expect(await rewritten.text()).toBe("Bad request.\n");
    const pulseOnly = await fetchMcp(new Request("http://127.0.0.1/api/mcp?pulse=md"));
    expect(pulseOnly.headers.get("content-type")).toContain("text/markdown");
    expect(await pulseOnly.text()).toBe("# Pulse\n");
    await handler.close();
  });

  it("withholds the H2H rewrite when the query already asks for pulse or go", () => {
    const vercel = JSON.parse(readFileSync("dashboard/vercel.json", "utf8")) as {
      rewrites: { source: string; destination: string; missing?: { type: string; key: string }[] }[];
    };
    for (const source of ["/c4-markers.json", "/community-tools.json", "/.well-known/h2h-card.json"]) {
      const rule = vercel.rewrites.find((entry) => entry.source === source);
      expect(rule?.destination).toContain("h2h=");
      expect(rule?.missing).toEqual([
        { type: "query", key: "pulse" },
        { type: "query", key: "go" },
      ]);
    }
    const routeKeys = [
      { type: "query", key: "h2h" },
      { type: "query", key: "pulse" },
      { type: "query", key: "go" },
    ];
    for (const source of ["/pulse.md", "/go/:key"]) {
      const rule = vercel.rewrites.find((entry) => entry.source === source);
      expect(rule?.missing).toEqual(routeKeys);
    }
  });

  it("answers 400 for a merged rewrite query and serves neither route", async () => {
    const { fetchMcp, handler } = entry();
    const cases = [
      ["https://n.example/api/mcp?pulse=md", "https://n.example/pulse.md?h2h=card"],
      ["https://n.example/api/mcp?go=shop-one", "https://n.example/go/shop-one?h2h=card"],
      ["https://n.example/api/mcp?go=shop-one", "https://n.example/go/shop-one?pulse=md"],
    ];
    for (const [destination, incoming] of cases) {
      const dest = Object.fromEntries(new URL(destination).searchParams);
      const req = Object.fromEntries(new URL(incoming).searchParams);
      const query = Object.assign(dest, req);
      const url = new URL("http://127.0.0.1/api/mcp");
      for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
      const response = await fetchMcp(new Request(url));
      expect(response.status, url.toString()).toBe(400);
      expect(response.headers.get("location")).toBeNull();
      const text = await response.text();
      expect(text).toBe("Bad request.\n");
      expect(text).not.toContain("# Pulse");
      expect(text).not.toContain("h2h.card");
    }
    const repeated = await fetchMcp(new Request("http://127.0.0.1/api/mcp?h2h=card&h2h=c4-markers"));
    expect(repeated.status).toBe(400);
    const sameTwice = await fetchMcp(new Request("http://127.0.0.1/api/mcp?h2h=card&h2h=card"));
    expect(sameTwice.status).toBe(200);
    expect(await sameTwice.json()).toMatchObject({ schema: "h2h.card.v0" });
    await handler.close();
  });

  it("counts /pulse.md, /go, and /api/mcp on one limiter and sets Retry-After from the window", async () => {
    const { fetchMcp, handler } = entry(2, 90_000);
    expect((await fetchMcp(new Request("http://127.0.0.1/pulse.md"))).status).toBe(200);
    expect((await fetchMcp(new Request("http://127.0.0.1/go/shop-one"))).status).toBe(302);
    const mcp = await fetchMcp(new Request("http://127.0.0.1/api/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    expect(mcp.status).toBe(429);
    expect(mcp.headers.get("retry-after")).toBe("90");
    const again = await fetchMcp(new Request("http://127.0.0.1/pulse.md"));
    expect(again.status).toBe(429);
    expect(again.headers.get("retry-after")).toBe("90");
    await handler.close();
  });
});

describe("ecosystem_pulse tool", () => {
  let client: Client | undefined;
  let handler: ReturnType<typeof createNodeHandler> | undefined;
  afterEach(async () => {
    await client?.close();
    await handler?.close();
    client = undefined;
  });

  it("is registered read-only, validates its input, and returns the signed pulse", async () => {
    const { env } = fullHub();
    const deps = { ...stubDaoReaders(), ...readers(env) } as unknown as NodeDeps;
    handler = createNodeHandler(deps, loadConfig({}));
    const h = handler;
    client = new Client({ name: "pulse-test", version: "0.0.0" }, { versionNegotiation: { mode: "auto" } });
    await client.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1/mcp"), { fetch: (input, init) => h.fetch(new Request(input, init)) }));
    const tool = (await client.listTools()).tools.find((item) => item.name === "ecosystem_pulse");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    const ok = await client.callTool({ name: "ecosystem_pulse", arguments: { section: "ip_news" } });
    const body = ok.structuredContent as { status: string; readOnly: boolean; pulse: Record<string, unknown>; next_actions: unknown[] };
    expect(body).toMatchObject({ readOnly: true, status: "ok" });
    expect(body.pulse.ipNews).toBeDefined();
    expect(body.pulse.listings).toBeUndefined();
    expect(body.next_actions.length).toBeGreaterThan(0);
    const invalid = await client.callTool({ name: "ecosystem_pulse", arguments: { section: "everything" } });
    expect(invalid.isError).toBe(true);
  });
});

describe("per-listing receipts", () => {
  const WALLET = "G2PhCi6MApcuC6f5o2CDQBWDnJt9hRcozHuuN55PYisU";
  const IP = "203.0.113.77";
  const UA = "SecretAgent/9.9 (private build)";

  async function setup(options: { env?: Record<string, string>; throwSink?: boolean } = {}) {
    const { env } = fullHub();
    const events: Record<string, unknown>[] = [];
    const telemetry = createToolTelemetry({
      env: { MCP_TELEMETRY_ENV: "test", ...(options.env ?? {}) },
      sink: (event) => {
        if (options.throwSink) throw new Error(`sink down ${WALLET}`);
        events.push(event);
      },
    });
    const dao = readers(env);
    const deps = { ...stubDaoReaders(), ...dao } as unknown as NodeDeps;
    const handler = createNodeHandler(deps, loadConfig({}), { check: () => ({ allowed: true, limit: 1, remaining: 1, placeholder: true }) });
    const fetchMcp = createPublicMcpFetch(handler, {
      telemetry,
      pulse: { markdown: () => dao.pulseMarkdown(), resolveListing: (key) => dao.resolveListingKey(key) },
    });
    const rpc = (name: string, args: Record<string, unknown>, headers: Record<string, string> = {}) =>
      fetchMcp(
        new Request("http://127.0.0.1/api/mcp", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "user-agent": UA, "x-forwarded-for": IP, ...headers },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        }),
      );
    return { events, telemetry, fetchMcp, rpc, handler };
  }

  it("writes one lookup receipt per public listing a tool returns, and nothing for a player listing", async () => {
    const { events, telemetry, rpc, handler } = await setup();
    const response = await rpc("list_listings", {});
    expect(response.status).toBe(200);
    await telemetry.settled();
    const receipts = events.filter((event) => event.event === "listing_receipt");
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toEqual({
      event: "listing_receipt",
      receipt: "lookup",
      listing_key: "shop-one",
      surface: "list_listings",
      called_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      env: "test",
      client_family: "unknown",
      self_traffic: false,
    });
    expect(Object.keys(receipts[0] ?? {}).sort()).toEqual([...RECEIPT_FIELDS].sort());
    // The tool-outcome event is unchanged and has no listing field.
    const toolEvent = events.find((event) => event.tool === "list_listings");
    expect(toolEvent).toBeDefined();
    expect(Object.keys(toolEvent ?? {})).not.toContain("listing_key");
    await handler.close();
  });

  it("counts lookups from search_hub and ecosystem_pulse", async () => {
    const { events, telemetry, rpc, handler } = await setup();
    await rpc("search_hub", { query: "Title" });
    await rpc("ecosystem_pulse", {});
    await telemetry.settled();
    const surfaces = events.filter((event) => event.event === "listing_receipt").map((event) => `${String(event.surface)}:${String(event.listing_key)}`);
    expect(surfaces.sort()).toEqual(["ecosystem_pulse:shop-one", "search_hub:shop-one"]);
    await handler.close();
  });

  it("records a click receipt when /go redirects, and marks operator traffic", async () => {
    const { events, telemetry, fetchMcp, handler } = await setup();
    const go = await fetchMcp(new Request("http://127.0.0.1/go/shop-one", { headers: { "user-agent": "Mozilla/5.0 Firefox", "x-phoenix-agent": "1" } }));
    expect(go.status).toBe(302);
    expect(go.headers.get("location")).toBe("https://example.com/shop-one");
    await telemetry.settled();
    expect(events.filter((event) => event.event === "listing_receipt")).toEqual([
      expect.objectContaining({ receipt: "click", surface: "go", listing_key: "shop-one", client_family: "browser", self_traffic: true }),
    ]);
    const miss = await fetchMcp(new Request("http://127.0.0.1/go/not-a-listing"));
    expect(miss.status).toBe(404);
    await telemetry.settled();
    expect(events.filter((event) => event.event === "listing_receipt")).toHaveLength(1);
    await handler.close();
  });

  it("carries no caller detail in any event", async () => {
    const { events, telemetry, rpc, fetchMcp, handler } = await setup();
    await rpc("list_listings", { stream: "hybrid" });
    await fetchMcp(new Request("http://127.0.0.1/go/shop-one", { headers: { "user-agent": UA, "x-forwarded-for": IP, referer: "https://private.example/inbox?token=abc", cookie: "session=abc", authorization: "Bearer abc" } }));
    await fetchMcp(new Request("http://127.0.0.1/pulse.md", { headers: { "user-agent": UA, "x-forwarded-for": IP } }));
    await telemetry.settled();
    const text = JSON.stringify(events);
    for (const secret of [UA, "SecretAgent", IP, "private.example", "token=abc", "session=abc", "Bearer", WALLET]) expect(text).not.toContain(secret);
    expect(events.filter((event) => event.event === "listing_receipt").length).toBeGreaterThanOrEqual(3);
    await handler.close();
  });

  it("can be switched off without touching tool events, and a failing sink never changes a response", async () => {
    const off = await setup({ env: { MCP_TELEMETRY_RECEIPTS: "off" } });
    await off.rpc("list_listings", {});
    await off.fetchMcp(new Request("http://127.0.0.1/go/shop-one"));
    await off.telemetry.settled();
    expect(off.events.filter((event) => event.event === "listing_receipt")).toEqual([]);
    expect(off.events.some((event) => event.tool === "list_listings")).toBe(true);
    await off.handler.close();

    const broken = await setup({ throwSink: true });
    const response = await broken.rpc("list_listings", {});
    expect(response.status).toBe(200);
    const go = await broken.fetchMcp(new Request("http://127.0.0.1/go/shop-one"));
    expect(go.status).toBe(302);
    await broken.handler.close();
  });

  it("posts receipts only to a receipts endpoint, never to the tool-event endpoint", async () => {
    const sent: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] = [];
    const fetchImpl = ((url: string, init: RequestInit) => {
      sent.push({ url: String(url), body: JSON.parse(String(init.body)) as Record<string, unknown>, headers: init.headers as Record<string, string> });
      return Promise.resolve(new Response(null, { status: 201 }));
    }) as unknown as typeof fetch;
    const toolsOnly = createToolTelemetry({ env: { MCP_TELEMETRY_URL: "https://t.example/rest/v1/mcp_tool_calls", MCP_TELEMETRY_KEY: "k" }, fetch: fetchImpl });
    toolsOnly.receipt?.({ receipt: "click", listingKey: "shop-one", surface: "go", userAgent: null });
    await toolsOnly.settled();
    expect(sent).toEqual([]);
    const both = createToolTelemetry({
      env: { MCP_TELEMETRY_URL: "https://t.example/rest/v1/mcp_tool_calls", MCP_TELEMETRY_RECEIPTS_URL: "https://t.example/rest/v1/listing_receipts", MCP_TELEMETRY_KEY: "k" },
      fetch: fetchImpl,
    });
    both.receipt?.({ receipt: "click", listingKey: "shop-one", surface: "go", userAgent: null });
    await both.settled();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("https://t.example/rest/v1/listing_receipts");
    expect(sent[0]?.body).toMatchObject({ event: "listing_receipt", receipt: "click", listing_key: "shop-one" });
    expect(sent[0]?.headers).toMatchObject({ authorization: "Bearer k", apikey: "k" });
    const bad = createToolTelemetry({ env: { MCP_TELEMETRY_URL: "https://t.example/a", MCP_TELEMETRY_RECEIPTS_URL: "http://t.example/b" }, fetch: fetchImpl });
    bad.receipt?.({ receipt: "click", listingKey: "shop-one", surface: "go", userAgent: null });
    await bad.settled();
    expect(sent).toHaveLength(1);
  });

  it("seals only a valid key, kind, and surface, and caps one call", async () => {
    const events: Record<string, unknown>[] = [];
    const telemetry = createToolTelemetry({ env: { MCP_TELEMETRY_ENV: "test" }, sink: (event) => void events.push(event) });
    for (const key of ["", "has space", "a/b", "x".repeat(81), "https://evil.example", "\n"]) {
      telemetry.receipt?.({ receipt: "click", listingKey: key, surface: "go", userAgent: null });
    }
    telemetry.receipt?.({ receipt: "view" as never, listingKey: "ok-key", surface: "go", userAgent: null });
    telemetry.receipt?.({ receipt: "click", listingKey: "ok-key", surface: "elsewhere" as never, userAgent: null });
    expect(events).toEqual([]);
    expect(RECEIPT_MAX_PER_CALL).toBe(50);
  });
});
