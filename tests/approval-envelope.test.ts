import { createPrivateKey, sign as nodeSign } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";

import {
  APPROVAL_ENVELOPE_SCHEMA,
  approvalFromEnvelope,
  buildApprovalEnvelope,
  parseApprovalEnvelope,
  verifyApprovalEnvelope,
} from "../src/hub/approval-envelope.js";
import { base58Encode } from "../src/hub/base58.js";
import { runSignCli } from "../src/hub/sign-cli.js";
import {
  allowlistedPublicKeys,
  formatDirectoryLabel,
  loadSignerDirectoryFile,
} from "../src/hub/signer-directory.js";
import {
  approvalSignatureValid,
  authorSignatureValid,
  canonicalHubPayload as nodeCanonical,
  hubApprovalMessageText,
  hubUpdateHash,
  parseHubPayload,
  verifyHubUpdates,
  type HubUpdatePayload,
} from "../src/hub/update.js";
import { parseSolanaKeyFileText, signEd25519Detached } from "../dashboard/plain/shared/sign-adapter.js";
import { canonicalHubPayload, hubUpdateHash as browserHash } from "../dashboard/plain/shared/hub-canonical.js";

/** Canonical approval text for a hub record published 2026-11-29. Public hash only; no payload body is stored here. */
export const PUBLISHED_PAYLOAD_SHA256 = "2035f4141c8cc6d594ebad69b49f360b55bfa51de8eebf4568142058df87d0cc";
export const PUBLISHED_APPROVAL_MESSAGE = `sa-ecosystem-node:hub-approval:v1\n${PUBLISHED_PAYLOAD_SHA256}`;

function keyPair() {
  const pair = nacl.sign.keyPair();
  return {
    pair,
    publicKey: base58Encode(pair.publicKey),
    solanaKey: pair.secretKey,
  };
}

function payloadFor(author: string, over: Partial<HubUpdatePayload> = {}): HubUpdatePayload {
  return {
    v: 1,
    id: over.id ?? "update-approval-1",
    created_at: over.created_at ?? "2026-11-29T00:00:00.000Z",
    author,
    kind: over.kind ?? "announcement",
    body: over.body ?? "Approval envelope test.",
    refs: { pip: null, txs: [] },
    prev: over.prev ?? null,
  };
}

function writeKey(directory: string, name: string, solanaKey: Uint8Array) {
  const file = path.join(directory, name);
  writeFileSync(file, JSON.stringify([...solanaKey]));
  return file;
}

function writeJson(directory: string, name: string, value: unknown) {
  const file = path.join(directory, name);
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  return file;
}

describe("approval envelope", () => {
  it("builds identical messages from an agent key, a wallet mock, and a key file, and folds at threshold 2", async () => {
    const scratch = mkdtempSync(path.join(tmpdir(), "approval-envelope-"));
    const author = keyPair();
    const reviewer = keyPair();
    const body = payloadFor(author.publicKey);
    expect(canonicalHubPayload(body)).toBe(
      (await import("../src/hub/update.js")).canonicalHubPayload(body),
    );
    expect(await browserHash(body)).toBe(hubUpdateHash(body));

    const payloadPath = writeJson(scratch, "payload.json", body);
    const authorKey = writeKey(scratch, "author.json", author.solanaKey);
    const signedPath = path.join(scratch, "signed.json");
    const signed = runSignCli(["--keypair", authorKey, "--payload", payloadPath, "--out", signedPath]);
    expect(signed.code).toBe(0);

    const agentEnvelopePath = path.join(scratch, "author.envelope.json");
    const emitted = runSignCli(["--keypair", authorKey, "--approve", signedPath, "--emit-envelope", "--out", agentEnvelopePath]);
    expect(emitted.code, emitted.stderr).toBe(0);
    const agentEnvelope = JSON.parse(readFileSync(agentEnvelopePath, "utf8")) as { message: string; publicKey: string };

    const message = hubApprovalMessageText(body);
    const walletSignature = nacl.sign.detached(new TextEncoder().encode(message), reviewer.solanaKey);
    const walletEnvelope = buildApprovalEnvelope({
      payload: body,
      publicKey: reviewer.publicKey,
      signature: base58Encode(walletSignature),
      method: "wallet",
      signedAt: "2026-11-29T12:00:00.000Z",
    });

    const keyFile = writeKey(scratch, "reviewer.json", reviewer.solanaKey);
    const keyBytes = parseSolanaKeyFileText(readFileSync(keyFile, "utf8"));
    const keySigned = await signEd25519Detached(new TextEncoder().encode(message), keyBytes, { wipeKey: false });
    const keyEnvelope = buildApprovalEnvelope({
      payload: body,
      publicKey: keySigned.publicKey,
      signature: keySigned.signature,
      method: "key-file",
      signedAt: "2026-11-29T12:00:00.000Z",
    });

    expect(agentEnvelope.message).toBe(message);
    expect(walletEnvelope.message).toBe(message);
    expect(keyEnvelope.message).toBe(message);
    expect(agentEnvelope.message).toBe(walletEnvelope.message);
    expect(walletEnvelope.message).toBe(keyEnvelope.message);
    expect(keyEnvelope.signature).toBe(walletEnvelope.signature);
    expect(parseApprovalEnvelope(walletEnvelope)?.schema).toBe(APPROVAL_ENVELOPE_SCHEMA);

    const allowlist = new Set([author.publicKey, reviewer.publicKey]);
    expect(verifyApprovalEnvelope(JSON.parse(readFileSync(agentEnvelopePath, "utf8")), body, { allowlist }).ok).toBe(true);
    expect(verifyApprovalEnvelope(walletEnvelope, body, { allowlist }).ok).toBe(true);
    expect(verifyApprovalEnvelope(keyEnvelope, body, { allowlist }).ok).toBe(true);

    const authorApprovedPath = path.join(scratch, "author-approved.json");
    const foldedAuthor = runSignCli(["--approve", signedPath, "--envelope", agentEnvelopePath, "--out", authorApprovedPath]);
    expect(foldedAuthor.code, foldedAuthor.stderr).toBe(0);
    expect(foldedAuthor.stderr).toContain(author.publicKey.slice(0, 4));

    const reviewerEnvelopePath = writeJson(scratch, "reviewer.envelope.json", keyEnvelope);
    const foldedPath = path.join(scratch, "folded.json");
    const folded = runSignCli(["--approve", authorApprovedPath, "--envelope", reviewerEnvelopePath, "--out", foldedPath]);
    expect(folded.code, folded.stderr).toBe(0);

    const document = JSON.parse(readFileSync(foldedPath, "utf8")) as { payload: HubUpdatePayload; signature: string; approvals: { publicKey: string }[] };
    expect(authorSignatureValid(document.payload, document.signature)).toBe(true);
    expect(document.approvals).toHaveLength(2);
    const checked = verifyHubUpdates([document], allowlist, 2, undefined, { allowAuthorApproval: true });
    expect(checked.rejected).toEqual([]);
    expect(checked.updates).toHaveLength(1);
    expect(checked.updates[0]?.approvalCount).toBe(2);
  });

  it("refuses a tampered payload, a hash mismatch, a non-allowlisted key, a wrong record id, and a reused envelope", () => {
    const author = keyPair();
    const reviewer = keyPair();
    const outsider = keyPair();
    const body = payloadFor(author.publicKey);
    const other = payloadFor(author.publicKey, { id: "update-approval-2", body: "A different record." });
    const signature = base58Encode(nacl.sign.detached(new TextEncoder().encode(hubApprovalMessageText(body)), reviewer.solanaKey));
    const envelope = buildApprovalEnvelope({
      payload: body,
      publicKey: reviewer.publicKey,
      signature,
      method: "wallet",
      signedAt: "2026-11-29T12:00:00.000Z",
    });
    const allowlist = new Set([author.publicKey, reviewer.publicKey]);

    const tampered = { ...body, body: "tampered" };
    const tamperedResult = verifyApprovalEnvelope(envelope, tampered, { allowlist });
    expect(tamperedResult.ok).toBe(false);
    if (tamperedResult.ok) throw new Error("expected failure");
    expect(tamperedResult.reason).toBe("sha_mismatch");

    const hashMismatch = { ...envelope, payloadSha256: "0".repeat(64), message: `sa-ecosystem-node:hub-approval:v1\n${"0".repeat(64)}` };
    const hashResult = verifyApprovalEnvelope(hashMismatch, body, { allowlist });
    expect(hashResult.ok).toBe(false);
    if (hashResult.ok) throw new Error("expected failure");
    expect(hashResult.reason).toBe("sha_mismatch");

    const outsiderSig = base58Encode(nacl.sign.detached(new TextEncoder().encode(hubApprovalMessageText(body)), outsider.solanaKey));
    const outsiderEnvelope = buildApprovalEnvelope({
      payload: body,
      publicKey: outsider.publicKey,
      signature: outsiderSig,
      method: "key-file",
      signedAt: "2026-11-29T12:00:00.000Z",
    });
    const outsiderResult = verifyApprovalEnvelope(outsiderEnvelope, body, { allowlist });
    expect(outsiderResult.ok).toBe(false);
    if (outsiderResult.ok) throw new Error("expected failure");
    expect(outsiderResult.reason).toBe("not_allowlisted");
    expect(approvalSignatureValid(body, outsider.publicKey, outsiderSig)).toBe(true);

    const wrongId = { ...envelope, recordId: other.id };
    const wrongIdResult = verifyApprovalEnvelope(wrongId, body, { allowlist });
    expect(wrongIdResult.ok).toBe(false);
    if (wrongIdResult.ok) throw new Error("expected failure");
    expect(wrongIdResult.reason).toBe("record_id_mismatch");
    const reused = verifyApprovalEnvelope(envelope, other, { allowlist });
    expect(reused.ok).toBe(false);
    if (reused.ok) throw new Error("expected failure");
    expect(reused.reason).toBe("record_id_mismatch");

    expect(parseApprovalEnvelope({ ...envelope, extra: true })).toBeNull();
    const malformed = verifyApprovalEnvelope({ ...envelope, signature: envelope.signature.slice(0, 8) }, body, { allowlist });
    expect(malformed.ok).toBe(false);
    if (malformed.ok) throw new Error("expected failure");
    expect(malformed.reason).toBe("malformed");
  });

  it("re-signs the published approval message via the key-file path the same way as the Node crypto signer", async () => {
    expect(PUBLISHED_APPROVAL_MESSAGE).toBe(`sa-ecosystem-node:hub-approval:v1\n${PUBLISHED_PAYLOAD_SHA256}`);
    const pair = nacl.sign.keyPair();
    const message = new TextEncoder().encode(PUBLISHED_APPROVAL_MESSAGE);
    const seed = pair.secretKey.subarray(0, 32);
    const publicKey = pair.publicKey;
    const jwk = {
      kty: "OKP",
      crv: "Ed25519",
      d: Buffer.from(seed).toString("base64url"),
      x: Buffer.from(publicKey).toString("base64url"),
    };
    const nodeSignature = nodeSign(null, Buffer.from(message), createPrivateKey({ key: jwk, format: "jwk" }));
    const keySigned = await signEd25519Detached(message, pair.secretKey, { wipeKey: false });
    expect(Buffer.from(keySigned.bytes)).toEqual(nodeSignature);
    expect(nacl.sign.detached.verify(message, keySigned.bytes, publicKey)).toBe(true);
  });

  it("covers every allowlisted key in the display directory", () => {
    const directory = loadSignerDirectoryFile("hub/signers/directory.json");
    const dashboardCopy = readFileSync("dashboard/hub/signers/directory.json");
    expect(dashboardCopy.equals(readFileSync("hub/signers/directory.json"))).toBe(true);
    const allowlisted = allowlistedPublicKeys();
    expect(allowlisted.size).toBe(directory.size);
    for (const key of allowlisted) {
      const entry = directory.get(key);
      expect(entry, key).toBeDefined();
      expect(formatDirectoryLabel(key, entry)).toContain(entry!.label);
      expect(formatDirectoryLabel(key, entry)).toContain(entry!.device);
    }
    expect(formatDirectoryLabel("AANzSFjMzGuKn5gC1YygMsZZGeLUiMM9HAmKH6n2YqgH", directory.get("AANzSFjMzGuKn5gC1YygMsZZGeLUiMM9HAmKH6n2YqgH"))).toBe(
      "AANz…YqgH (Founder reviewer K2, laptop key file)",
    );
  });

  it("signs the 98-byte approval text, sorts txs like the node, and ignores envelope metadata", async () => {
    const author = keyPair();
    const reviewer = keyPair();
    const later = "5".repeat(64);
    const earlier = "4".repeat(64);
    const raw = payloadFor(author.publicKey);
    raw.refs = { pip: null, txs: [later, earlier] };
    const parsed = parseHubPayload(raw);
    expect(parsed).not.toBeNull();
    if (!parsed) return;
    expect(parsed.refs.txs).toEqual([earlier, later]);
    expect(await browserHash(raw)).toBe(hubUpdateHash(parsed));
    expect(canonicalHubPayload(raw)).toBe(nodeCanonical(parsed));

    const message = hubApprovalMessageText(parsed);
    expect(new TextEncoder().encode(message)).toHaveLength(98);
    expect(message.endsWith("\n")).toBe(false);
    expect(message).toBe(`sa-ecosystem-node:hub-approval:v1\n${hubUpdateHash(parsed)}`);

    const signature = base58Encode(nacl.sign.detached(new TextEncoder().encode(message), reviewer.solanaKey));
    const envelope = buildApprovalEnvelope({
      payload: parsed,
      publicKey: reviewer.publicKey,
      signature,
      method: "wallet",
      signedAt: "2026-11-29T12:00:00.000Z",
    });
    const allowlist = new Set([reviewer.publicKey]);
    const verified = verifyApprovalEnvelope(envelope, parsed, { allowlist });
    expect(verified).toEqual({ ok: true, publicKey: reviewer.publicKey, signature });
    if (!verified.ok) return;
    expect(approvalFromEnvelope(verified)).toEqual({ publicKey: reviewer.publicKey, signature });

    const annotated = {
      ...envelope,
      hub: "https://example.com/other-hub",
      method: "passkey" as const,
      signedAt: "2026-11-29T18:00:00.000Z",
    };
    expect(verifyApprovalEnvelope(annotated, parsed, { allowlist })).toEqual(verified);

    const trailing = verifyApprovalEnvelope({ ...envelope, message: `${message}\n` }, parsed, { allowlist });
    expect(trailing.ok).toBe(false);
    if (!trailing.ok) expect(trailing.reason).toBe("message_mismatch");

    const newlineSignature = base58Encode(nacl.sign.detached(new TextEncoder().encode(`${message}\n`), reviewer.solanaKey));
    const newlineEnvelope = buildApprovalEnvelope({
      payload: parsed,
      publicKey: reviewer.publicKey,
      signature: newlineSignature,
      method: "key-file",
      signedAt: "2026-11-29T12:00:00.000Z",
    });
    const newlineResult = verifyApprovalEnvelope(newlineEnvelope, parsed, { allowlist });
    expect(newlineResult.ok).toBe(false);
    if (!newlineResult.ok) expect(newlineResult.reason).toBe("bad_signature");

    const authorSignature = base58Encode(
      nacl.sign.detached(new TextEncoder().encode(`sa-ecosystem-node:hub-update:v1\n${nodeCanonical(parsed)}`), author.solanaKey),
    );
    const confused = buildApprovalEnvelope({
      payload: parsed,
      publicKey: author.publicKey,
      signature: authorSignature,
      method: "agent-key",
      signedAt: "2026-11-29T12:00:00.000Z",
    });
    const confusedResult = verifyApprovalEnvelope(confused, parsed, { allowlist: new Set([author.publicKey]) });
    expect(confusedResult.ok).toBe(false);
    if (!confusedResult.ok) expect(confusedResult.reason).toBe("bad_signature");

    const small = buildApprovalEnvelope({
      payload: parsed,
      publicKey: "11111111111111111111111111111111",
      signature: "1".repeat(64),
      method: "key-file",
      signedAt: "2026-11-29T12:00:00.000Z",
    });
    const smallResult = verifyApprovalEnvelope(small, parsed, { allowlist: new Set(["11111111111111111111111111111111"]) });
    expect(smallResult.ok).toBe(false);
    if (!smallResult.ok) expect(smallResult.reason).toBe("bad_signature");
    expect(approvalSignatureValid(parsed, small.publicKey, small.signature)).toBe(false);
  });
});
