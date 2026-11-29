/**
 * Human approval page. It rebuilds the payload hash locally, shows a
 * plain-English summary from the payload fields, and emits one
 * sa-ecosystem-node.approval.v1 envelope. It does not publish and it
 * does not send a transaction.
 */

import {
  APPROVAL_ENVELOPE_SCHEMA,
  DEFAULT_APPROVAL_HUB,
  documentPayload,
  hubApprovalMessageText,
  hubUpdateHash,
} from "../shared/hub-canonical.js";
import {
  parseSolanaKeyFileText,
  signEd25519Detached,
  signUtf8Message,
  signWithStandardWallet,
} from "../shared/sign-adapter.js";

const HUB_OWNER = "PhoenixClaw01";
const HUB_REPO = "sa-ecosystem-hub";
const HUB_API = `https://api.github.com/repos/${HUB_OWNER}/${HUB_REPO}`;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const PR_PATTERN = /^[1-9][0-9]{0,9}$/;
const SAFE_PATH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,240}\.json$/;

export function parseApproveQuery(search) {
  const params = new URLSearchParams(typeof search === "string" ? search.replace(/^\?/, "") : "");
  const prRaw = params.get("pr") || "";
  const shaRaw = (params.get("sha") || "").trim().toLowerCase();
  return {
    pr: PR_PATTERN.test(prRaw) ? Number(prRaw) : null,
    sha: HASH_PATTERN.test(shaRaw) ? shaRaw : null,
  };
}

export function shortPublicKey(publicKey) {
  if (typeof publicKey !== "string" || publicKey.length < 8) return String(publicKey || "");
  return `${publicKey.slice(0, 4)}…${publicKey.slice(-4)}`;
}

export function formatDirectoryLabel(publicKey, entry) {
  const short = shortPublicKey(publicKey);
  if (!entry) return short;
  return `${short} (${entry.label}, ${entry.device})`;
}

export function highlightHash(hash) {
  if (!HASH_PATTERN.test(hash)) return null;
  return { head: hash.slice(0, 8), mid: hash.slice(8, -8), tail: hash.slice(-8), full: hash };
}

export function summarizePayload(payload, directory) {
  const listing = payload.listing || null;
  const guild = payload.guild || null;
  const rows = [
    ["Kind", String(payload.kind || "")],
    ["Record id", String(payload.id || "")],
    ["Created", String(payload.created_at || "")],
    ["Author", formatDirectoryLabel(payload.author, directory && directory[payload.author])],
    ["Body", String(payload.body || "")],
  ];
  if (listing) {
    rows.push(["Title", String(listing.title || "")]);
    rows.push(["Status", String(listing.status || "")]);
    rows.push(["Site", String(listing.url || "")]);
  }
  if (guild) {
    rows.push(["Name", String(guild.name || "")]);
    rows.push(["Site", String(guild.site || "")]);
    rows.push(["Discord", String(guild.discord || "")]);
  }
  return rows.filter((row) => row[1]);
}

export function diffAgainstPrev(payload, prevPayload) {
  if (!prevPayload) {
    return payload.prev
      ? `Previous record was not loaded.\nprev: ${payload.prev}`
      : "This is the first record in the chain. prev is null.";
  }
  const lines = [];
  const keys = ["kind", "id", "author", "body", "created_at", "prev"];
  for (const key of keys) {
    const before = String(prevPayload[key] ?? "");
    const after = String(payload[key] ?? "");
    if (before !== after) lines.push(`${key}: ${before || "∅"} → ${after || "∅"}`);
  }
  const beforeTitle = prevPayload.listing?.title || prevPayload.guild?.name || "";
  const afterTitle = payload.listing?.title || payload.guild?.name || "";
  if (beforeTitle !== afterTitle) lines.push(`name/title: ${beforeTitle || "∅"} → ${afterTitle || "∅"}`);
  const beforeSite = prevPayload.listing?.url || prevPayload.guild?.site || "";
  const afterSite = payload.listing?.url || payload.guild?.site || "";
  if (beforeSite !== afterSite) lines.push(`site: ${beforeSite || "∅"} → ${afterSite || "∅"}`);
  const beforeStatus = prevPayload.listing?.status || "";
  const afterStatus = payload.listing?.status || "";
  if (beforeStatus !== afterStatus) lines.push(`status: ${beforeStatus || "∅"} → ${afterStatus || "∅"}`);
  return lines.length ? lines.join("\n") : "No field changes versus the loaded previous record.";
}

/** @param {{ payload: object, hash: string, message: string, publicKey: string, signature: string, method: string, signedAt: string, hub?: string }} fields */
export function buildEnvelopeRecord({ payload, hash, message, publicKey, signature, method, signedAt, hub }) {
  return {
    schema: APPROVAL_ENVELOPE_SCHEMA,
    hub: hub || DEFAULT_APPROVAL_HUB,
    recordId: payload.id,
    payloadSha256: hash,
    message,
    publicKey,
    signature,
    method,
    signedAt,
  };
}

function asDirectoryMap(directory) {
  if (!directory) return {};
  if (directory instanceof Map) return Object.fromEntries(directory);
  if (directory.signers && typeof directory.signers === "object") return directory.signers;
  return directory;
}

function allowlistOf(options) {
  if (options.allowlist instanceof Set) return options.allowlist;
  if (Array.isArray(options.allowlist)) return new Set(options.allowlist);
  return null;
}

export async function hashRecord(document, subtle) {
  const payload = documentPayload(document);
  if (!payload) throw new Error("The file is not a signed hub record or payload.");
  const hash = await hubUpdateHash(payload, subtle);
  const message = await hubApprovalMessageText(payload, subtle);
  return { payload, hash, message, document };
}

function safeJsonPath(name) {
  const trimmed = String(name || "").replace(/^\/+/, "");
  return SAFE_PATH.test(trimmed) && !trimmed.includes("..") ? trimmed : null;
}

export async function loadRecordFromPullRequest(prNumber, expectedSha, fetchFn) {
  if (!Number.isInteger(prNumber) || prNumber < 1) throw new Error("The pull request number is not valid.");
  if (expectedSha && !HASH_PATTERN.test(expectedSha)) throw new Error("The expected hash must be 64 hex characters.");
  const prResponse = await fetchFn(`${HUB_API}/pulls/${prNumber}`, { headers: { Accept: "application/vnd.github+json" } });
  if (!prResponse.ok) throw new Error("The pull request could not be read from the hub repository.");
  const pr = await prResponse.json();
  const headSha = typeof pr.head?.sha === "string" ? pr.head.sha : "";
  if (!/^[0-9a-f]{40}$/i.test(headSha)) throw new Error("The pull request head commit is not valid.");
  const filesResponse = await fetchFn(`${HUB_API}/pulls/${prNumber}/files`, { headers: { Accept: "application/vnd.github+json" } });
  if (!filesResponse.ok) throw new Error("The pull request files could not be read from the hub repository.");
  const files = await filesResponse.json();
  if (!Array.isArray(files)) throw new Error("The pull request files could not be read from the hub repository.");
  const candidates = [];
  for (const file of files) {
    const filename = safeJsonPath(file && file.filename);
    if (!filename) continue;
    const contents = await fetchFn(`${HUB_API}/contents/${filename}?ref=${headSha}`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!contents.ok) continue;
    const body = await contents.json();
    if (typeof body.encoding === "string" && body.encoding === "base64" && typeof body.content === "string") {
      const text = atob(body.content.replaceAll("\n", ""));
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        continue;
      }
      candidates.push(parsed);
    }
  }
  if (candidates.length === 0) throw new Error("The pull request does not contain a signed hub record this page can read.");
  return { candidates, headSha };
}

function say(doc, text) {
  const node = doc.getElementById("approve-status");
  if (node) node.textContent = text;
}

function textOf(doc, id, text) {
  const node = doc.getElementById(id);
  if (node) node.textContent = text;
}

function setHidden(doc, id, hidden) {
  const node = doc.getElementById(id);
  if (node) node.hidden = hidden;
}

function renderHash(doc, hash) {
  const node = doc.getElementById("payload-hash");
  if (!node) return;
  node.replaceChildren();
  const parts = highlightHash(hash);
  if (!parts) {
    node.textContent = hash;
    return;
  }
  const head = doc.createElement("span");
  head.className = "hash-head";
  head.textContent = parts.head;
  const mid = doc.createTextNode(parts.mid);
  const tail = doc.createElement("span");
  tail.className = "hash-tail";
  tail.textContent = parts.tail;
  node.append(head, mid, tail);
}

function renderSummary(doc, payload, directory) {
  const list = doc.getElementById("summary");
  if (!list) return;
  list.replaceChildren();
  for (const [label, value] of summarizePayload(payload, directory)) {
    const dt = doc.createElement("dt");
    dt.textContent = label;
    const dd = doc.createElement("dd");
    dd.textContent = value;
    list.append(dt, dd);
  }
}

function renderApprovals(doc, document, directory) {
  const list = doc.getElementById("existing-approvals");
  if (!list) return;
  list.replaceChildren();
  const approvals = Array.isArray(document.approvals) ? document.approvals : [];
  if (approvals.length === 0) {
    const item = doc.createElement("li");
    item.textContent = "None yet.";
    list.append(item);
    return;
  }
  for (const approval of approvals) {
    const item = doc.createElement("li");
    const key = typeof approval.publicKey === "string" ? approval.publicKey : "";
    item.textContent = formatDirectoryLabel(key, directory[key]);
    list.append(item);
  }
}

function fillInput(doc, id, value) {
  const node = doc.getElementById(id);
  if (node && "value" in node && value) node.value = value;
}

export async function presentRecord(doc, loaded, options = {}) {
  const directory = asDirectoryMap(options.directory);
  const expected = options.expectedSha;
  if (expected && expected !== loaded.hash) {
    setHidden(doc, "preview", true);
    setHidden(doc, "sign-actions", true);
    say(doc, "The payload hash does not match the expected sha. Nothing was signed.");
    return false;
  }
  renderHash(doc, loaded.hash);
  textOf(doc, "hash-note", expected ? "The recomputed hash matches the expected sha." : "The hash was computed on this page from the payload.");
  renderSummary(doc, loaded.payload, directory);
  renderApprovals(doc, loaded.document || { approvals: [] }, directory);
  textOf(doc, "prev-diff", diffAgainstPrev(loaded.payload, options.prevPayload));
  setHidden(doc, "preview", false);
  setHidden(doc, "sign-actions", false);
  return true;
}

async function chooseCandidate(candidates, expectedSha, subtle) {
  const loaded = [];
  for (const document of candidates) {
    try {
      loaded.push(await hashRecord(document, subtle));
    } catch {
      // Skip a file that is not a hub record.
    }
  }
  if (expectedSha) {
    const match = loaded.find((item) => item.hash === expectedSha);
    if (match) return match;
    throw new Error("The payload hash does not match the expected sha. Nothing was signed.");
  }
  if (loaded.length === 1) return loaded[0];
  if (loaded.length === 0) throw new Error("The file is not a signed hub record or payload.");
  throw new Error("The pull request contains more than one record. Add the expected sha to the page address.");
}

async function emitEnvelope(doc, state, signed, method, options) {
  const directory = asDirectoryMap(options.directory);
  const allowlist = allowlistOf(options);
  if (allowlist && !allowlist.has(signed.publicKey)) {
    say(doc, "This public key is not on the allowlist. Nothing was signed.");
    return;
  }
  const loaded = state.loaded;
  if (!loaded) {
    say(doc, "Load a record first.");
    return;
  }
  const envelope = buildEnvelopeRecord({
    payload: loaded.payload,
    hash: loaded.hash,
    message: loaded.message,
    publicKey: signed.publicKey,
    signature: signed.signature,
    method,
    signedAt: (options.now || new Date()).toISOString(),
    hub: options.hub,
  });
  textOf(doc, "envelope-file", `${JSON.stringify(envelope, null, 2)}\n`);
  textOf(doc, "envelope-label", formatDirectoryLabel(signed.publicKey, directory[signed.publicKey]));
  setHidden(doc, "envelope-panel", false);
  state.envelope = envelope;
  say(doc, "Approval envelope stored on this page. Nothing was published.");
}

export function bindApprovePage(doc, options = {}) {
  const view = options.view || doc.defaultView || globalThis;
  const fetchFn = options.fetch || view.fetch?.bind(view) || globalThis.fetch;
  const subtle = options.subtle;
  const state = { loaded: null, envelope: null, keyText: "" };
  const query = parseApproveQuery((options.location || view.location)?.search || "");

  fillInput(doc, "pr-number", query.pr ? String(query.pr) : "");
  fillInput(doc, "expected-sha", query.sha || "");

  const readExpectedSha = () => {
    const node = doc.getElementById("expected-sha");
    const value = node && "value" in node ? String(node.value || "").trim().toLowerCase() : "";
    return HASH_PATTERN.test(value) ? value : null;
  };

  const adopt = async (document, extra = {}) => {
    const loaded = await hashRecord(document, subtle);
    const expected = extra.expectedSha ?? readExpectedSha();
    const ok = await presentRecord(doc, loaded, { ...options, expectedSha: expected, prevPayload: extra.prevPayload || options.prevPayload });
    state.loaded = ok ? loaded : null;
    if (ok) say(doc, "Check the hash and the summary, then approve. Nothing has been published.");
  };

  const loadFromPr = async () => {
    const prNode = doc.getElementById("pr-number");
    const prRaw = prNode && "value" in prNode ? String(prNode.value || "").trim() : "";
    const pr = PR_PATTERN.test(prRaw) ? Number(prRaw) : null;
    const expected = readExpectedSha();
    if (!pr) {
      say(doc, "Enter a pull request number from the hub repository.");
      return;
    }
    try {
      const { candidates } = await loadRecordFromPullRequest(pr, expected, fetchFn);
      const loaded = await chooseCandidate(candidates, expected, subtle);
      const ok = await presentRecord(doc, loaded, { ...options, expectedSha: expected });
      state.loaded = ok ? loaded : null;
      if (ok) say(doc, "Check the hash and the summary, then approve. Nothing has been published.");
    } catch (error) {
      state.loaded = null;
      setHidden(doc, "preview", true);
      setHidden(doc, "sign-actions", true);
      say(doc, error && error.message ? error.message : "The record could not be loaded.");
    }
  };

  doc.getElementById("load-pr")?.addEventListener("click", () => {
    void loadFromPr();
  });

  doc.getElementById("record-file")?.addEventListener("change", (event) => {
    const input = event.currentTarget;
    const file = input && input.files && input.files[0];
    if (!file) return;
    const reader = new (view.FileReader || FileReader)();
    reader.addEventListener("load", () => {
      try {
        const parsed = JSON.parse(String(reader.result || ""));
        void adopt(parsed);
      } catch {
        say(doc, "The record file could not be read.");
      }
    });
    reader.readAsText(file);
  });

  doc.getElementById("key-file")?.addEventListener("change", (event) => {
    const input = event.currentTarget;
    const file = input && input.files && input.files[0];
    const button = doc.getElementById("approve-key-file");
    if (!file) {
      state.keyText = "";
      if (button) button.disabled = true;
      return;
    }
    const reader = new (view.FileReader || FileReader)();
    reader.addEventListener("load", () => {
      state.keyText = String(reader.result || "");
      if (button) button.disabled = !state.keyText;
      say(doc, "Key file loaded in this browser. It is not uploaded.");
    });
    reader.readAsText(file);
  });

  const clearWalletList = () => {
    const list = doc.getElementById("wallet-list");
    if (list) {
      list.replaceChildren();
      list.hidden = true;
    }
  };

  const signWithWallet = async (wallet) => {
    if (!state.loaded) {
      say(doc, "Load a record first.");
      return;
    }
    try {
      const signed = wallet
        ? await signWithStandardWallet(wallet, new TextEncoder().encode(state.loaded.message))
        : await signUtf8Message(state.loaded.message, { view, standardWallet: options.standardWallet, wallet: options.wallet });
      await emitEnvelope(doc, state, signed, "wallet", options);
      clearWalletList();
    } catch (error) {
      if (error && Array.isArray(error.wallets)) {
        const list = doc.getElementById("wallet-list");
        if (list) {
          list.replaceChildren();
          for (const entry of error.wallets) {
            const button = doc.createElement("button");
            button.type = "button";
            button.textContent = `Approve with ${entry.name || "wallet"}`;
            button.addEventListener("click", () => {
              void signWithWallet(entry);
            });
            list.append(button);
          }
          list.hidden = false;
          say(doc, "Choose a wallet. This page does not send a transaction.");
        }
        return;
      }
      say(doc, error && error.message ? error.message : "The wallet did not sign. Nothing was published.");
    }
  };

  doc.getElementById("approve-wallet")?.addEventListener("click", () => {
    void signWithWallet(null);
  });

  doc.getElementById("approve-key-file")?.addEventListener("click", () => {
    if (!state.loaded) {
      say(doc, "Load a record first.");
      return;
    }
    if (!state.keyText) {
      say(doc, "Choose a key file first.");
      return;
    }
    void (async () => {
      let key;
      try {
        key = parseSolanaKeyFileText(state.keyText);
        const signed = await signEd25519Detached(new TextEncoder().encode(state.loaded.message), key);
        await emitEnvelope(doc, state, signed, "key-file", options);
      } catch (error) {
        say(doc, error && error.message ? error.message : "The key file could not sign. Nothing was published.");
      }
    })();
  });

  doc.getElementById("copy-envelope")?.addEventListener("click", async () => {
    if (!state.envelope) {
      say(doc, "Sign an envelope first.");
      return;
    }
    const text = `${JSON.stringify(state.envelope, null, 2)}\n`;
    try {
      if (view.navigator?.clipboard?.writeText) await view.navigator.clipboard.writeText(text);
      else throw new Error("no-clipboard");
      say(doc, "Envelope copied. Nothing was published.");
    } catch {
      say(doc, "Copy the envelope from the box below. Nothing was published.");
    }
  });

  doc.getElementById("share-envelope")?.addEventListener("click", async () => {
    if (!state.envelope) {
      say(doc, "Sign an envelope first.");
      return;
    }
    const text = `${JSON.stringify(state.envelope, null, 2)}\n`;
    try {
      if (!view.navigator?.share) throw new Error("no-share");
      await view.navigator.share({ text, title: "Hub approval envelope" });
      say(doc, "Envelope handed to the share sheet. Nothing was published.");
    } catch {
      say(doc, "Sharing is not available. Copy the envelope instead.");
    }
  });

  if (options.autoLoad !== false && query.pr) void loadFromPr();
  return state;
}

if (typeof document !== "undefined" && document.getElementById("load-record")) {
  bindApprovePage(document);
}
