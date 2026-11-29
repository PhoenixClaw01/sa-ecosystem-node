/**
 * Shared signing helpers for the public pages.
 * Wallet signing uses the Solana Wallet Standard (solana:signMessage).
 * There is no per-wallet adapter and no deep link.
 * Key-file signing uses WebCrypto Ed25519, with tweetnacl as a fallback
 * when /plain/shared/tweetnacl.min.js has already loaded.
 */

export const WALLET_STANDARD_REGISTER = "wallet-standard:register-wallet";
export const WALLET_STANDARD_READY = "wallet-standard:app-ready";
export const FEATURE_CONNECT = "standard:connect";
export const FEATURE_SIGN_MESSAGE = "solana:signMessage";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function encodeBase58(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return "";
  const digits = [0];
  for (const byte of bytes) {
    let carry = byte;
    for (let index = 0; index < digits.length; index += 1) {
      carry += (digits[index] ?? 0) << 8;
      digits[index] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let encoded = "";
  for (let index = 0; bytes[index] === 0 && index < bytes.length - 1; index += 1) encoded += "1";
  for (let index = digits.length - 1; index >= 0; index -= 1) encoded += ALPHABET[digits[index] ?? 0] ?? "";
  return encoded;
}

export function decodeBase58(text) {
  if (typeof text !== "string" || text.length === 0 || text.length > 128) throw new Error("Invalid base58.");
  const bytes = [0];
  for (const char of text) {
    const value = ALPHABET.indexOf(char);
    if (value < 0) throw new Error("Invalid base58.");
    let carry = value;
    for (let index = 0; index < bytes.length; index += 1) {
      carry += (bytes[index] ?? 0) * 58;
      bytes[index] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let zeros = 0;
  for (let index = 0; text[index] === "1" && index < text.length - 1; index += 1) zeros += 1;
  const decoded = new Uint8Array(zeros + bytes.length);
  for (let index = 0; index < bytes.length; index += 1) decoded[decoded.length - 1 - index] = bytes[index] ?? 0;
  return decoded;
}

export function toSignatureBytes(signed) {
  const raw = signed && signed.signature ? signed.signature : signed;
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw || []);
  if (bytes.length !== 64) throw new Error("The wallet did not return a signature.");
  return bytes;
}

function base64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

function bytesEqual(left, right) {
  if (!left || !right || left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  return diff === 0;
}

function asByteArray(value) {
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value) && value.every((entry) => typeof entry === "number" && entry >= 0 && entry <= 255)) {
    return new Uint8Array(value);
  }
  return null;
}

function wipe(bytes) {
  if (bytes && bytes.fill) bytes.fill(0);
}

/** Solana CLI JSON array of 64 bytes (32-byte seed plus 32-byte public key). */
export function parseSolanaKeyFileText(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("The key file could not be read. It must be a Solana JSON array of 64 bytes.");
  }
  if (!Array.isArray(parsed) || parsed.length !== 64) {
    throw new Error("The key file must be a Solana JSON array of 64 bytes.");
  }
  if (parsed.some((entry) => typeof entry !== "number" || !Number.isInteger(entry) || entry < 0 || entry > 255)) {
    throw new Error("The key file must be a Solana JSON array of 64 bytes.");
  }
  return Uint8Array.from(parsed);
}

export function publicKeyFromSolanaKey(solanaKey) {
  if (!(solanaKey instanceof Uint8Array) || solanaKey.length !== 64) {
    throw new Error("The key file must be a Solana JSON array of 64 bytes.");
  }
  return solanaKey.subarray(32);
}

async function signWithWebCrypto(message, seed, publicKey) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("missing-webcrypto");
  const jwk = { kty: "OKP", crv: "Ed25519", d: base64Url(seed), x: base64Url(publicKey), key_ops: ["sign"] };
  try {
    const key = await subtle.importKey("jwk", jwk, { name: "Ed25519" }, false, ["sign"]);
    return new Uint8Array(await subtle.sign({ name: "Ed25519" }, key, message));
  } finally {
    jwk.d = "";
  }
}

function derivedPublicKey(seed) {
  const nacl = globalThis.nacl;
  if (!nacl?.sign?.keyPair?.fromSeed) return null;
  const pair = nacl.sign.keyPair.fromSeed(seed);
  try {
    return Uint8Array.from(pair.publicKey);
  } finally {
    wipe(pair.secretKey);
  }
}

function signWithTweetNaCl(message, seed, publicKey) {
  const nacl = globalThis.nacl;
  if (!nacl?.sign?.detached || !nacl.sign.keyPair?.fromSeed) throw new Error("missing-nacl");
  const pair = nacl.sign.keyPair.fromSeed(seed);
  try {
    if (!bytesEqual(pair.publicKey, publicKey)) throw new Error("The key file does not contain a matching public key.");
    return nacl.sign.detached(message, pair.secretKey);
  } finally {
    wipe(pair.secretKey);
  }
}

/**
 * Detached ed25519 over the exact message bytes.
 * Wipes the key copy it is given when `wipeKey` is true (the default).
 */
export async function signEd25519Detached(message, solanaKey, options = {}) {
  if (!(solanaKey instanceof Uint8Array) || solanaKey.length !== 64) {
    throw new Error("The key file must be a Solana JSON array of 64 bytes.");
  }
  const seed = solanaKey.subarray(0, 32);
  const publicKey = Uint8Array.from(solanaKey.subarray(32));
  const address = encodeBase58(publicKey);
  let signature;
  try {
    const derived = derivedPublicKey(seed);
    if (derived && !bytesEqual(derived, publicKey)) {
      throw new Error("The key file does not contain a matching public key.");
    }
    try {
      signature = await signWithWebCrypto(message, seed, publicKey);
    } catch (error) {
      if (String(error && error.message ? error.message : "").includes("matching public key")) throw error;
      signature = signWithTweetNaCl(message, seed, publicKey);
    }
    if (!(signature instanceof Uint8Array) || signature.length !== 64) {
      throw new Error("The key file could not sign this message.");
    }
    return { publicKey: address, signature: encodeBase58(signature), bytes: signature };
  } finally {
    if (options.wipeKey !== false) wipe(solanaKey);
  }
}

/** Discover Wallet Standard wallets that implement solana:signMessage. */
export function discoverStandardWallets(view = globalThis) {
  const wallets = [];
  const seen = new Set();
  const register = (wallet) => {
    if (!wallet || typeof wallet !== "object" || seen.has(wallet)) return;
    const features = wallet.features || {};
    if (!features[FEATURE_SIGN_MESSAGE] || typeof features[FEATURE_SIGN_MESSAGE].signMessage !== "function") return;
    seen.add(wallet);
    wallets.push(wallet);
  };
  const api = { register };
  if (typeof view.addEventListener === "function") {
    view.addEventListener(WALLET_STANDARD_REGISTER, (event) => {
      const callback = event && event.detail;
      if (typeof callback === "function") callback(api);
    });
  }
  if (typeof view.dispatchEvent === "function") {
    const EventCtor = view.CustomEvent || view.Event || CustomEvent;
    try {
      view.dispatchEvent(new EventCtor(WALLET_STANDARD_READY, { detail: api }));
    } catch {
      const event = typeof Event === "function" ? new Event(WALLET_STANDARD_READY) : { type: WALLET_STANDARD_READY };
      event.detail = api;
      view.dispatchEvent(event);
    }
  }
  if (Array.isArray(view.__standardWallets)) {
    for (const wallet of view.__standardWallets) register(wallet);
  }
  return wallets;
}

export async function signWithStandardWallet(wallet, message, expectedAddress) {
  if (!wallet) throw new Error("Open a Solana wallet that can sign a message.");
  const features = wallet.features || {};
  const connect = features[FEATURE_CONNECT];
  if (connect && typeof connect.connect === "function") await connect.connect();
  const accounts = Array.isArray(wallet.accounts) ? wallet.accounts : [];
  let account = expectedAddress ? accounts.find((entry) => entry && entry.address === expectedAddress) : accounts[0];
  if (!account && expectedAddress) throw new Error("The connected wallet does not match this record.");
  if (!account) throw new Error("The wallet did not share an account.");
  const signer = features[FEATURE_SIGN_MESSAGE];
  const results = await signer.signMessage({ account, message });
  const first = Array.isArray(results) ? results[0] : results;
  const signedMessage = asByteArray(first && first.signedMessage);
  if (signedMessage && !bytesEqual(signedMessage, message)) {
    throw new Error("The wallet signed different bytes than the approval text on this page.");
  }
  const bytes = toSignatureBytes(first);
  if (typeof account.address !== "string" || account.address.length < 32 || account.address.length > 44) {
    throw new Error("The wallet did not share an account.");
  }
  return { publicKey: account.address, signature: encodeBase58(bytes), bytes, walletName: String(wallet.name || "wallet") };
}

/**
 * Sign UTF-8 bytes.
 * Preference: options.wallet (injected hook, used by the claim page tests),
 * then a Wallet Standard wallet, then a generic window.solana provider.
 */
export async function signUtf8Message(text, options = {}) {
  const bytes = new TextEncoder().encode(text);
  if (options.wallet && typeof options.wallet.signMessage === "function") {
    if (typeof options.wallet.connect === "function") await options.wallet.connect();
    const address =
      options.wallet.publicKey && typeof options.wallet.publicKey.toString === "function"
        ? options.wallet.publicKey.toString()
        : "";
    if (options.expectedAddress && address !== options.expectedAddress) {
      throw new Error("The connected wallet does not match this record.");
    }
    const signed = await options.wallet.signMessage(bytes, "utf8");
    const signature = toSignatureBytes(signed);
    return { publicKey: address, signature: encodeBase58(signature), bytes: signature };
  }
  const wallet = options.standardWallet || null;
  if (wallet) return signWithStandardWallet(wallet, bytes, options.expectedAddress);
  const wallets = discoverStandardWallets(options.view || globalThis);
  if (wallets.length === 1) return signWithStandardWallet(wallets[0], bytes, options.expectedAddress);
  if (wallets.length > 1) {
    const error = new Error("Choose a wallet.");
    error.wallets = wallets;
    throw error;
  }
  const injected = (options.view && options.view.solana) || globalThis.solana;
  if (injected && typeof injected.signMessage === "function") {
    return signUtf8Message(text, { ...options, wallet: injected, standardWallet: undefined });
  }
  throw new Error("Open a Solana wallet that supports message signing (Wallet Standard). This page does not send a transaction.");
}
