import { readFileSync } from "node:fs";
import path from "node:path";

import { loadSignerAllowlist, validHubSignerLabel } from "./allowlist.js";
import { base58Decode, base58Encode } from "./base58.js";

/** Display-only labels for allowlisted keys. Not a trust input. */
export const SIGNER_DIRECTORY_METHODS = ["agent-key", "wallet", "passkey", "key-file"] as const;
export type SignerDirectoryMethod = (typeof SIGNER_DIRECTORY_METHODS)[number];

export interface SignerDirectoryEntry {
  label: string;
  holder: string;
  device: string;
  method: SignerDirectoryMethod;
  howToSign: string;
  addedAt: string;
  rotateBy: string;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const LINE_MAX = 200;
const DEFAULT_FILES = ["hub/signers.json", "hub/signers/agents.json", "hub/signers/player-tools.json"];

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

function validLine(value: string, max = LINE_MAX): boolean {
  return value.length > 0 && value.length <= max && value.trim() === value && !/[\r\n]/.test(value);
}

function validDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  return new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
}

export function parseSignerDirectory(value: unknown): Map<string, SignerDirectoryEntry> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The signer directory does not match schema v1.");
  }
  const record = value as Record<string, unknown>;
  if (record.v !== 1 || !record.signers || typeof record.signers !== "object" || Array.isArray(record.signers) || Object.keys(record).length !== 2) {
    throw new Error("The signer directory does not match schema v1.");
  }
  const signers = record.signers as Record<string, unknown>;
  const directory = new Map<string, SignerDirectoryEntry>();
  const labels = new Set<string>();
  for (const [key, entry] of Object.entries(signers)) {
    const publicKey = canonicalAddress(key);
    if (!publicKey) throw new Error("The signer directory has a public key that is not a Solana address.");
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("The signer directory has an entry that is not complete.");
    }
    const fields = entry as Record<string, unknown>;
    const expected = ["label", "holder", "device", "method", "howToSign", "addedAt", "rotateBy"];
    if (Object.keys(fields).length !== expected.length || expected.some((name) => !Object.hasOwn(fields, name))) {
      throw new Error("The signer directory has an entry that is not complete.");
    }
    if (typeof fields.label !== "string" || !validHubSignerLabel(fields.label)) {
      throw new Error("The signer directory has a label that is not valid.");
    }
    if (typeof fields.holder !== "string" || !validLine(fields.holder, 80)) {
      throw new Error("The signer directory has a holder that is not valid.");
    }
    if (typeof fields.device !== "string" || !validLine(fields.device, 80)) {
      throw new Error("The signer directory has a device that is not valid.");
    }
    if (typeof fields.method !== "string" || !(SIGNER_DIRECTORY_METHODS as readonly string[]).includes(fields.method)) {
      throw new Error("The signer directory has a method that is not recognized.");
    }
    if (typeof fields.howToSign !== "string" || !validLine(fields.howToSign)) {
      throw new Error("The signer directory has a howToSign line that is not valid.");
    }
    if (typeof fields.addedAt !== "string" || !validDate(fields.addedAt)) {
      throw new Error("The signer directory has an addedAt date that is not valid.");
    }
    if (typeof fields.rotateBy !== "string" || !validDate(fields.rotateBy)) {
      throw new Error("The signer directory has a rotateBy date that is not valid.");
    }
    if (labels.has(fields.label)) throw new Error("The signer directory repeats a label.");
    labels.add(fields.label);
    directory.set(publicKey, {
      label: fields.label,
      holder: fields.holder,
      device: fields.device,
      method: fields.method as SignerDirectoryMethod,
      howToSign: fields.howToSign,
      addedAt: fields.addedAt,
      rotateBy: fields.rotateBy,
    });
  }
  return directory;
}

export function loadSignerDirectoryFile(filePath: string): Map<string, SignerDirectoryEntry> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch {
    throw new Error("The signer directory could not be read.");
  }
  return parseSignerDirectory(parsed);
}

/** Union of public keys across the shipped allowlist files. */
export function allowlistedPublicKeys(root = process.cwd()): Set<string> {
  const keys = new Set<string>();
  for (const file of DEFAULT_FILES) {
    for (const key of loadSignerAllowlist(path.resolve(root, file))) keys.add(key);
  }
  return keys;
}

export function shortPublicKey(publicKey: string): string {
  if (publicKey.length < 8) return publicKey;
  return `${publicKey.slice(0, 4)}…${publicKey.slice(-4)}`;
}

/** Example: AANz…YqgH (Founder reviewer K2, laptop key file) */
export function formatDirectoryLabel(publicKey: string, entry: SignerDirectoryEntry | undefined): string {
  const short = shortPublicKey(publicKey);
  if (!entry) return short;
  return `${short} (${entry.label}, ${entry.device})`;
}

export function loadDirectoryIfPresent(root = process.cwd()): Map<string, SignerDirectoryEntry> | null {
  const filePath = path.resolve(root, "hub/signers/directory.json");
  try {
    return loadSignerDirectoryFile(filePath);
  } catch {
    return null;
  }
}
