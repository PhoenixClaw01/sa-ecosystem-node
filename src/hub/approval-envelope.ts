import { base58Decode, base58Encode } from "./base58.js";
import { approvalSignatureValid, hubApprovalMessageText, hubUpdateHash, type HubApproval, type HubUpdatePayload } from "./update.js";

/** Envelope wrapping one detached hub approval. The stored record format is unchanged. */
export const APPROVAL_ENVELOPE_SCHEMA = "sa-ecosystem-node.approval.v1";
export const DEFAULT_APPROVAL_HUB = "https://github.com/PhoenixClaw01/sa-ecosystem-hub";
export const APPROVAL_METHODS = ["agent-key", "wallet", "passkey", "key-file"] as const;

export type ApprovalMethod = (typeof APPROVAL_METHODS)[number];

export interface ApprovalEnvelope {
  schema: typeof APPROVAL_ENVELOPE_SCHEMA;
  hub: string;
  recordId: string;
  payloadSha256: string;
  message: string;
  publicKey: string;
  signature: string;
  method: ApprovalMethod;
  signedAt: string;
}

const HASH_PATTERN = /^[0-9a-f]{64}$/;
const TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const HUB_MAX = 200;

export function isApprovalMethod(value: string): value is ApprovalMethod {
  return (APPROVAL_METHODS as readonly string[]).includes(value);
}

function canonicalAddress(value: string): string | null {
  try {
    const bytes = base58Decode(value);
    if (bytes.length !== 32) return null;
    const encoded = base58Encode(bytes);
    return encoded === value ? encoded : null;
  } catch {
    return null;
  }
}

function canonicalSignature(value: string): string | null {
  try {
    const bytes = base58Decode(value);
    if (bytes.length !== 64) return null;
    const encoded = base58Encode(bytes);
    return encoded === value ? encoded : null;
  } catch {
    return null;
  }
}

function validTime(value: string): boolean {
  if (!TIME_PATTERN.test(value)) return false;
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === value;
}

function validHub(value: string): boolean {
  if (value.length === 0 || value.length > HUB_MAX || value.trim() !== value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && url.hash === "" && url.search === "";
  } catch {
    return false;
  }
}

/** Strict parse. Unknown keys are refused. method, signedAt, and hub are not trust inputs. */
export function parseApprovalEnvelope(value: unknown): ApprovalEnvelope | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const expected = ["schema", "hub", "recordId", "payloadSha256", "message", "publicKey", "signature", "method", "signedAt"];
  const keys = Object.keys(record);
  if (keys.length !== expected.length || expected.some((key) => !keys.includes(key))) return null;
  if (record.schema !== APPROVAL_ENVELOPE_SCHEMA) return null;
  if (typeof record.hub !== "string" || !validHub(record.hub)) return null;
  if (typeof record.recordId !== "string" || !ID_PATTERN.test(record.recordId)) return null;
  if (typeof record.payloadSha256 !== "string" || !HASH_PATTERN.test(record.payloadSha256)) return null;
  if (typeof record.message !== "string" || record.message.length > 200) return null;
  if (typeof record.publicKey !== "string") return null;
  const publicKey = canonicalAddress(record.publicKey);
  if (!publicKey) return null;
  if (typeof record.signature !== "string") return null;
  const signature = canonicalSignature(record.signature);
  if (!signature) return null;
  if (typeof record.method !== "string" || !isApprovalMethod(record.method)) return null;
  if (typeof record.signedAt !== "string" || !validTime(record.signedAt)) return null;
  return {
    schema: APPROVAL_ENVELOPE_SCHEMA,
    hub: record.hub,
    recordId: record.recordId,
    payloadSha256: record.payloadSha256,
    message: record.message,
    publicKey,
    signature,
    method: record.method,
    signedAt: record.signedAt,
  };
}

export function buildApprovalEnvelope(input: {
  payload: HubUpdatePayload;
  publicKey: string;
  signature: string;
  method: ApprovalMethod;
  signedAt?: string;
  hub?: string;
}): ApprovalEnvelope {
  const publicKey = canonicalAddress(input.publicKey);
  if (!publicKey) throw new Error("The public key must be a Solana address.");
  const signature = canonicalSignature(input.signature);
  if (!signature) throw new Error("The approval signature must be 64 bytes as base58.");
  if (!isApprovalMethod(input.method)) throw new Error("The approval method is not recognized.");
  const signedAt = input.signedAt ?? new Date().toISOString();
  if (!validTime(signedAt)) throw new Error("The signedAt time is not a UTC timestamp with milliseconds.");
  const hub = input.hub ?? DEFAULT_APPROVAL_HUB;
  if (!validHub(hub)) throw new Error("The hub URL is not a valid https address.");
  return {
    schema: APPROVAL_ENVELOPE_SCHEMA,
    hub,
    recordId: input.payload.id,
    payloadSha256: hubUpdateHash(input.payload),
    message: hubApprovalMessageText(input.payload),
    publicKey,
    signature,
    method: input.method,
    signedAt,
  };
}

export type EnvelopeVerifyReason =
  | "malformed"
  | "sha_mismatch"
  | "message_mismatch"
  | "record_id_mismatch"
  | "not_allowlisted"
  | "bad_signature";

export type EnvelopeVerifyResult =
  | { ok: true; publicKey: string; signature: string }
  | { ok: false; reason: EnvelopeVerifyReason; detail: string };

/**
 * Recomputes the payload hash, requires the envelope message to be
 * hubApprovalMessageText(payload), and calls approvalSignatureValid.
 * On success it returns the same { publicKey, signature } the hub stores today.
 */
export function verifyApprovalEnvelope(
  env: unknown,
  payload: HubUpdatePayload,
  options?: { allowlist?: ReadonlySet<string> },
): EnvelopeVerifyResult {
  const parsed = parseApprovalEnvelope(env);
  if (!parsed) {
    return { ok: false, reason: "malformed", detail: "The approval envelope does not match sa-ecosystem-node.approval.v1." };
  }
  if (parsed.recordId !== payload.id) {
    return { ok: false, reason: "record_id_mismatch", detail: "The envelope record id does not match this payload." };
  }
  const expectedHash = hubUpdateHash(payload);
  if (parsed.payloadSha256 !== expectedHash) {
    return { ok: false, reason: "sha_mismatch", detail: "The envelope hash does not match this payload." };
  }
  if (parsed.message !== hubApprovalMessageText(payload)) {
    return { ok: false, reason: "message_mismatch", detail: "The envelope message is not the approval text for this payload." };
  }
  if (options?.allowlist && !options.allowlist.has(parsed.publicKey)) {
    return { ok: false, reason: "not_allowlisted", detail: "This public key is not on the allowlist." };
  }
  if (!approvalSignatureValid(payload, parsed.publicKey, parsed.signature)) {
    return { ok: false, reason: "bad_signature", detail: "The approval signature did not verify." };
  }
  return { ok: true, publicKey: parsed.publicKey, signature: parsed.signature };
}

export function approvalFromEnvelope(result: Extract<EnvelopeVerifyResult, { ok: true }>): HubApproval {
  return { publicKey: result.publicKey, signature: result.signature };
}
