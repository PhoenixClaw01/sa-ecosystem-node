/**
 * Browser canonical payload and approval message.
 * The bytes match src/hub/update.ts (canonicalHubPayload, hubApprovalMessageText).
 * No dependencies.
 */

export const HUB_APPROVAL_DOMAIN = "sa-ecosystem-node:hub-approval:v1\n";
export const DEFAULT_APPROVAL_HUB = "https://github.com/PhoenixClaw01/sa-ecosystem-hub";
export const APPROVAL_ENVELOPE_SCHEMA = "sa-ecosystem-node.approval.v1";

export function canonicalJson(value) {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error("Canonical JSON only accepts safe integers.");
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  throw new Error("Value cannot be written as canonical JSON.");
}

function imageCanonical(image) {
  return image.link ? { alt: image.alt, url: image.url, link: image.link } : { alt: image.alt, url: image.url };
}

function listingCanonical(listing) {
  const document = {
    asOf: listing.asOf,
    category: listing.category,
    expiresAt: listing.expiresAt,
    owner: listing.owner,
    status: listing.status,
    stream: listing.stream,
    title: listing.title,
    url: listing.url,
  };
  if (listing.disclosure) document.disclosure = listing.disclosure;
  if (listing.offerText) document.offerText = listing.offerText;
  if (listing.ownershipProof) {
    document.ownershipProof = { method: listing.ownershipProof.method, evidenceRef: listing.ownershipProof.evidenceRef };
  }
  if (listing.verifyLiveNote) document.verifyLiveNote = listing.verifyLiveNote;
  if (listing.listingId) document.listingId = listing.listingId;
  if (listing.image) document.image = imageCanonical(listing.image);
  return document;
}

function guildCanonical(guild) {
  const document = { description: guild.description, links: [...guild.links], name: guild.name };
  if (guild.discord) document.discord = guild.discord;
  if (guild.site) document.site = guild.site;
  if (guild.tags) document.tags = [...guild.tags];
  if (guild.withdrawn) document.withdrawn = true;
  if (guild.image) document.image = imageCanonical(guild.image);
  return document;
}

function storyOptInCanonical(opt) {
  return { action: opt.action, date: opt.date, signature: opt.signature, wallet: opt.wallet };
}

function reputationLinkCanonical(link) {
  return { action: link.action, date: link.date, profile: link.profile, signature: link.signature, wallet: link.wallet };
}

function claimCanonical(claim) {
  const identity =
    claim.identity.type === "listing"
      ? { listingId: claim.identity.listingId, type: "listing" }
      : { name: claim.identity.name, type: "guild" };
  const document = {
    action: claim.action,
    expiresAt: claim.expiresAt,
    hubId: claim.hubId,
    identity,
    nonce: claim.nonce,
    subject: claim.subject,
    wallet: claim.wallet,
  };
  if (claim.discord) {
    const discord = { note: claim.discord.note };
    if (claim.discord.handle) discord.handle = claim.discord.handle;
    if (claim.discord.invite) discord.invite = claim.discord.invite;
    document.discord = discord;
  }
  if (claim.playerProfile) document.playerProfile = claim.playerProfile;
  if (claim.resolveId) document.resolveId = claim.resolveId;
  if (claim.showHandles) document.showHandles = true;
  if (claim.targetId) document.targetId = claim.targetId;
  if (claim.x) document.x = { handle: claim.x.handle, proofUrl: claim.x.proofUrl };
  return document;
}

function attestationCanonical(attestation) {
  const document = {
    action: attestation.action,
    expiresAt: attestation.expiresAt,
    hubId: attestation.hubId,
    issuedAt: attestation.issuedAt,
    method: attestation.method,
    nonce: attestation.nonce,
    verifierId: attestation.verifierId,
    wallet: attestation.wallet,
  };
  if (attestation.handle) document.handle = attestation.handle;
  if (attestation.handleCommitment) document.handleCommitment = attestation.handleCommitment;
  if (attestation.proofUrl) document.proofUrl = attestation.proofUrl;
  if (attestation.targetId) document.targetId = attestation.targetId;
  return document;
}

function pulseCanonical(pulse) {
  return {
    happenings: pulse.happenings.map((row) => ({ ...row })),
    ipNews: pulse.ipNews.map((row) => ({ ...row })),
    listings: pulse.listings.map((row) => ({ ...row })),
    weekOf: pulse.weekOf,
  };
}

/** Sorted keys, no whitespace. Same document as canonicalHubPayload. */
export function canonicalHubPayload(payload) {
  const document = {
    author: payload.author,
    body: payload.body,
    created_at: payload.created_at,
    id: payload.id,
    kind: payload.kind,
    prev: payload.prev,
    refs: {
      pip: payload.refs.pip,
      // parseHubPayload sorts txs before the node hashes. A raw file can list them in another order.
      txs: Array.isArray(payload.refs.txs) ? [...payload.refs.txs].sort() : payload.refs.txs,
    },
    v: payload.v,
  };
  if (payload.kind === "signer-change" && payload.change) {
    document.change = { op: payload.change.op, publicKey: payload.change.publicKey, set: payload.change.set };
  }
  if (payload.kind === "listing" && payload.listing) document.listing = listingCanonical(payload.listing);
  if (payload.kind === "guild" && payload.guild) document.guild = guildCanonical(payload.guild);
  if (payload.kind === "story-optin" && payload.storyOptIn) document.storyOptIn = storyOptInCanonical(payload.storyOptIn);
  if (payload.kind === "reputation-link" && payload.reputationLink) {
    document.reputationLink = reputationLinkCanonical(payload.reputationLink);
  }
  if (payload.kind === "claim" && payload.claim) document.claim = claimCanonical(payload.claim);
  if (payload.kind === "attestation" && payload.attestation) document.attestation = attestationCanonical(payload.attestation);
  if (payload.kind === "pulse" && payload.pulse) document.pulse = pulseCanonical(payload.pulse);
  return canonicalJson(document);
}

export async function sha256Hex(text, subtle) {
  const cryptoSubtle = subtle ?? globalThis.crypto?.subtle;
  if (!cryptoSubtle) throw new Error("This browser has no WebCrypto.");
  const digest = await cryptoSubtle.digest("SHA-256", new TextEncoder().encode(text));
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

export async function hubUpdateHash(payload, subtle) {
  return sha256Hex(canonicalHubPayload(payload), subtle);
}

export async function hubApprovalMessageText(payload, subtle) {
  return HUB_APPROVAL_DOMAIN + (await hubUpdateHash(payload, subtle));
}

export function documentPayload(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.payload && typeof value.payload === "object") return value.payload;
  if (value.v === 1 && typeof value.id === "string" && typeof value.author === "string") return value;
  return null;
}
