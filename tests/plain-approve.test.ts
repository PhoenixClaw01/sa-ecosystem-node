import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Window } from "happy-dom";
import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";

import {
  bindApprovePage,
  buildEnvelopeRecord,
  decodeGitHubBase64,
  displayDirectoryFromJson,
  formatDirectoryLabel,
  highlightHash,
  parseApproveQuery,
} from "../dashboard/plain/approve/approve.js";
import { canonicalHubPayload } from "../dashboard/plain/shared/hub-canonical.js";
import { FEATURE_CONNECT, FEATURE_SIGN_MESSAGE, signWithStandardWallet, WALLET_STANDARD_READY } from "../dashboard/plain/shared/sign-adapter.js";
import { verifyApprovalEnvelope } from "../src/hub/approval-envelope.js";
import { base58Encode } from "../src/hub/base58.js";
import { loadSignerDirectoryFile } from "../src/hub/signer-directory.js";
import { canonicalHubPayload as nodeCanonical, hubApprovalMessageText, hubUpdateHash, type HubUpdatePayload } from "../src/hub/update.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TIGHT_PLAIN = "/plain/((?!approve(?:/|$)).*)";
const PUBLISHED_SHA = "2035f4141c8cc6d594ebad69b49f360b55bfa51de8eebf4568142058df87d0cc";

function keyPair() {
  const pair = nacl.sign.keyPair();
  return { pair, publicKey: base58Encode(pair.publicKey), solanaKey: pair.secretKey };
}

function payloadFor(author: string): HubUpdatePayload {
  return {
    v: 1,
    id: "update-plain-approve-1",
    created_at: "2026-11-29T00:00:00.000Z",
    author,
    kind: "announcement",
    body: "Plain approve page test.",
    refs: { pip: null, txs: [] },
    prev: null,
  };
}

function standardWallet(name: string, pair: nacl.SignKeyPair, address: string) {
  const account = { address };
  const wallet = {
    name,
    accounts: [account],
    features: {
      [FEATURE_CONNECT]: {
        connect: async () => {
          wallet.accounts = [account];
          return { accounts: wallet.accounts };
        },
      },
      [FEATURE_SIGN_MESSAGE]: {
        signMessage: async ({ message }: { message: Uint8Array }) => [
          { signature: nacl.sign.detached(message, pair.secretKey), signedMessage: message },
        ],
      },
    },
  };
  return wallet;
}

describe("plain approve page", () => {
  it("renders no URL-supplied text, always shows the full hash, and shows directory labels", async () => {
    const author = keyPair();
    const reviewer = keyPair();
    const body = payloadFor(author.publicKey);
    expect(canonicalHubPayload(body)).toBe(nodeCanonical(body));
    const hash = hubUpdateHash(body);
    const message = hubApprovalMessageText(body);
    const authorSig = base58Encode(nacl.sign.detached(new TextEncoder().encode("sa-ecosystem-node:hub-update:v1\n" + nodeCanonical(body)), author.solanaKey));
    const document = { payload: body, signature: authorSig, approvals: [] as { publicKey: string; signature: string }[] };
    const directory = Object.fromEntries(loadSignerDirectoryFile("hub/signers/directory.json"));
    const injected = "https://evil.example/injected-title";

    const html = readFileSync(path.join(ROOT, "dashboard/plain/approve/index.html"), "utf8");
    const source = readFileSync(path.join(ROOT, "dashboard/plain/approve/approve.js"), "utf8");
    const home = readFileSync(path.join(ROOT, "dashboard/plain/index.html"), "utf8");
    expect(html).toContain("This page does not publish");
    expect(html).not.toContain("Star Atlas");
    expect(html).not.toMatch(/\son\w+=/);
    expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
    expect(home).toContain('href="/plain/approve/"');
    expect(parseApproveQuery(`?pr=12&sha=${hash}&title=${injected}&body=injected-body`)).toEqual({ pr: 12, sha: hash });

    const window = new Window({
      url: `https://preview.example/plain/approve/?pr=12&sha=${hash}&title=${encodeURIComponent(injected)}&body=injected-body`,
      settings: { disableJavaScriptFileLoading: true },
    });
    window.document.write(html.replace(/<script[\s\S]*?<\/script>/gi, ""));
    const doc = window.document;
    const requests: { url: string; method: string; body: string | null }[] = [];
    const fetchFn = async (input: string | URL | Request, init?: { method?: string; body?: string }) => {
      const url = String(typeof input === "string" || input instanceof URL ? input : input.url);
      const method = init?.method || "GET";
      const requestBody = init?.body ? String(init.body) : null;
      requests.push({ url, method, body: requestBody });
      if (url.startsWith("https://api.github.com/repos/PhoenixClaw01/sa-ecosystem-hub/pulls/12") && !url.includes("/files") && !url.includes("/contents/")) {
        return new Response(JSON.stringify({ head: { sha: "a".repeat(40) } }), { status: 200 });
      }
      if (url.includes("/pulls/12/files")) {
        return new Response(JSON.stringify([{ filename: "updates/update-plain-approve-1.json" }]), { status: 200 });
      }
      if (url.includes("/contents/updates/update-plain-approve-1.json")) {
        const content = Buffer.from(`${JSON.stringify(document)}\n`).toString("base64");
        return new Response(JSON.stringify({ encoding: "base64", content }), { status: 200 });
      }
      return new Response("no", { status: 404 });
    };

    bindApprovePage(doc, {
      view: window,
      fetch: fetchFn,
      location: window.location,
      directory,
      allowlist: new Set([author.publicKey, reviewer.publicKey]),
      now: new Date("2026-11-29T15:00:00.000Z"),
      autoLoad: true,
    });
    await window.happyDOM.waitUntilComplete();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(doc.body.textContent).not.toContain("injected-title");
    expect(doc.body.textContent).not.toContain("injected-body");
    expect(doc.body.textContent).not.toContain("evil.example");
    const hashNode = doc.getElementById("payload-hash");
    expect(hashNode?.textContent).toBe(hash);
    expect(hashNode?.textContent).toHaveLength(64);
    const parts = highlightHash(hash);
    expect(hashNode?.querySelector(".hash-head")?.textContent).toBe(parts?.head);
    expect(hashNode?.querySelector(".hash-tail")?.textContent).toBe(parts?.tail);
    expect(doc.getElementById("approval-message")?.textContent).toBe(message);
    expect(new TextEncoder().encode(message)).toHaveLength(98);
    expect(message.endsWith("\n")).toBe(false);
    expect(doc.getElementById("canonical-payload")?.textContent).toBe(canonicalHubPayload(body));
    expect(doc.getElementById("summary")?.textContent).toContain("Plain approve page test.");
    expect(doc.getElementById("summary")?.textContent).toContain(formatDirectoryLabel(author.publicKey, undefined).slice(0, 8));

    const wallet = standardWallet("Fixture Wallet", reviewer.pair, reviewer.publicKey);
    (window as unknown as { __standardWallets: unknown[] }).__standardWallets = [wallet];
    // happy-dom's listener type is not the same as the DOM EventListener.
    (window.addEventListener as (type: string, listener: (event: { detail?: { register?: (item: unknown) => void } }) => void) => void)(
      WALLET_STANDARD_READY,
      (event) => {
        event.detail?.register?.(wallet);
      },
    );
    doc.getElementById("approve-wallet")?.dispatchEvent(new window.Event("click"));
    await window.happyDOM.waitUntilComplete();
    await new Promise((resolve) => setTimeout(resolve, 30));

    const envelopeText = doc.getElementById("envelope-file")?.textContent || "";
    const envelope = JSON.parse(envelopeText);
    expect(envelope.message).toBe(message);
    expect(verifyApprovalEnvelope(envelope, body, { allowlist: new Set([reviewer.publicKey]) }).ok).toBe(true);
    expect(doc.getElementById("envelope-label")?.textContent).toContain(reviewer.publicKey.slice(0, 4));
    expect(requests.every((request) => request.method === "GET" || !request.method)).toBe(true);
    expect(requests.every((request) => !request.body)).toBe(true);
    window.close();
  });

  it("forbids POST in the approve CSP and never sends key-file bytes off the page", async () => {
    const config = JSON.parse(readFileSync(path.join(ROOT, "dashboard/vercel.json"), "utf8")) as {
      headers: { source: string; headers: { key: string; value: string }[] }[];
      redirects: { source: string; destination: string }[];
    };
    expect(config.redirects).toContainEqual({ source: "/plain/approve", destination: "/plain/approve/", permanent: true });
    const tight = config.headers.find((item) => item.source === TIGHT_PLAIN)?.headers.find((item) => item.key === "Content-Security-Policy");
    expect(tight?.value).toContain("connect-src 'self'");
    expect(tight?.value).not.toContain("api.github.com");
    const approve = config.headers.find((item) => item.source === "/plain/approve/(.*)")?.headers.find((item) => item.key === "Content-Security-Policy");
    expect(approve?.value).toContain("form-action 'none'");
    expect(approve?.value).toContain("connect-src 'self' https://api.github.com https://raw.githubusercontent.com");
    expect(approve?.value).not.toMatch(/unsafe-inline|unsafe-eval/);

    const author = keyPair();
    const reviewer = keyPair();
    const body = payloadFor(author.publicKey);
    const hash = hubUpdateHash(body);
    const authorSig = base58Encode(nacl.sign.detached(new TextEncoder().encode("sa-ecosystem-node:hub-update:v1\n" + nodeCanonical(body)), author.solanaKey));
    const document = { payload: body, signature: authorSig, approvals: [] };
    const html = readFileSync(path.join(ROOT, "dashboard/plain/approve/index.html"), "utf8");
    const window = new Window({ url: "https://preview.example/plain/approve/", settings: { disableJavaScriptFileLoading: true } });
    window.document.write(html.replace(/<script[\s\S]*?<\/script>/gi, ""));
    const doc = window.document;
    const secret = JSON.stringify([...reviewer.solanaKey]);
    const requests: { url: string; method: string; body: string | null }[] = [];
    const fetchFn = async (input: string | URL | Request, init?: { method?: string; body?: string }) => {
      const url = String(typeof input === "string" || input instanceof URL ? input : input.url);
      requests.push({ url, method: init?.method || "GET", body: init?.body ? String(init.body) : null });
      throw new Error(`unexpected fetch ${url}`);
    };
    const state = bindApprovePage(doc, {
      view: window,
      fetch: fetchFn,
      location: window.location,
      allowlist: new Set([author.publicKey, reviewer.publicKey]),
      now: new Date("2026-11-29T15:00:00.000Z"),
      autoLoad: false,
    });

    const recordInput = doc.getElementById("record-file");
    Object.defineProperty(recordInput, "files", { configurable: true, value: [{ name: "record.json" }] });
    Object.defineProperty(window, "FileReader", {
      configurable: true,
      writable: true,
      value: class {
        result = "";
        listeners: Array<() => void> = [];
        addEventListener(_type: string, fn: () => void) {
          this.listeners.push(fn);
        }
        readAsText() {
          this.result = JSON.stringify(document);
          this.listeners.forEach((fn) => fn());
        }
      },
    });
    recordInput?.dispatchEvent(new window.Event("change"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(doc.getElementById("payload-hash")?.textContent).toBe(hash);

    const keyInput = doc.getElementById("key-file");
    Object.defineProperty(keyInput, "files", { configurable: true, value: [{ name: "reviewer.json" }] });
    Object.defineProperty(window, "FileReader", {
      configurable: true,
      writable: true,
      value: class {
        result = "";
        listeners: Array<() => void> = [];
        addEventListener(_type: string, fn: () => void) {
          this.listeners.push(fn);
        }
        readAsText() {
          this.result = secret;
          this.listeners.forEach((fn) => fn());
        }
      },
    });
    keyInput?.dispatchEvent(new window.Event("change"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    doc.getElementById("approve-key-file")?.dispatchEvent(new window.Event("click"));
    await window.happyDOM.waitUntilComplete();
    await new Promise((resolve) => setTimeout(resolve, 30));

    const envelope = JSON.parse(doc.getElementById("envelope-file")?.textContent || "null");
    expect(envelope).not.toBeNull();
    expect(verifyApprovalEnvelope(envelope, body, { allowlist: new Set([reviewer.publicKey]) }).ok).toBe(true);
    expect(envelope.method).toBe("key-file");
    expect(requests.map((request) => request.url)).toEqual(["/hub/signers/directory.json"]);
    expect(requests.every((request) => request.method === "GET" && !request.body)).toBe(true);
    expect(JSON.stringify(requests)).not.toContain(secret);
    expect(state.keyBytes).toBeNull();
    expect(doc.body.textContent).not.toContain(secret);
    expect(highlightHash(PUBLISHED_SHA)?.full).toBe(PUBLISHED_SHA);
    window.close();
  });

  it("builds an envelope the node verifier accepts", () => {
    const author = keyPair();
    const reviewer = keyPair();
    const body = payloadFor(author.publicKey);
    const hash = hubUpdateHash(body);
    const message = hubApprovalMessageText(body);
    const signature = base58Encode(nacl.sign.detached(new TextEncoder().encode(message), reviewer.solanaKey));
    const envelope = buildEnvelopeRecord({
      payload: body,
      hash,
      message,
      publicKey: reviewer.publicKey,
      signature,
      method: "wallet",
      signedAt: "2026-11-29T15:00:00.000Z",
      hub: undefined,
    });
    expect(verifyApprovalEnvelope(envelope, body).ok).toBe(true);
  });

  it("does not sign an unpinned pull request, decodes UTF-8, and skips unsafe paths", async () => {
    const author = keyPair();
    const body = payloadFor(author.publicKey);
    body.body = "Plain approve café.";
    const hash = hubUpdateHash(body);
    const message = hubApprovalMessageText(body);
    const document = { payload: body, signature: "1".repeat(64), approvals: [] };
    const html = readFileSync(path.join(ROOT, "dashboard/plain/approve/index.html"), "utf8");
    const window = new Window({ url: "https://preview.example/plain/approve/?pr=4", settings: { disableJavaScriptFileLoading: true } });
    window.document.write(html.replace(/<script[\s\S]*?<\/script>/gi, ""));
    const doc = window.document;
    const requests: string[] = [];
    const fetchFn = async (input: string | URL | Request) => {
      const url = String(typeof input === "string" || input instanceof URL ? input : input.url);
      requests.push(url);
      if (url === "/hub/signers/directory.json") return new Response("no", { status: 404 });
      if (url.endsWith("/pulls/4")) return new Response(JSON.stringify({ head: { sha: "b".repeat(40) } }), { status: 200 });
      if (url.endsWith("/pulls/4/files")) {
        return new Response(JSON.stringify([{ filename: "../secret.json" }, { filename: "updates/cafe.json" }]), { status: 200 });
      }
      if (url.includes("/contents/updates/cafe.json")) {
        const content = Buffer.from(JSON.stringify(document), "utf8").toString("base64");
        expect(decodeGitHubBase64(content)).toContain("café");
        return new Response(JSON.stringify({ encoding: "base64", content }), { status: 200 });
      }
      return new Response("no", { status: 404 });
    };
    bindApprovePage(doc, { view: window, fetch: fetchFn, location: window.location, autoLoad: true });
    await window.happyDOM.waitUntilComplete();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(requests.some((url) => url.includes("secret.json"))).toBe(false);
    expect(doc.getElementById("payload-hash")?.textContent).toBe(hash);
    expect(doc.getElementById("approval-message")?.textContent).toBe(message);
    expect(doc.body.textContent).toContain("café");
    expect((doc.getElementById("sign-actions") as { hidden?: boolean } | null)?.hidden).toBe(true);
    doc.getElementById("approve-wallet")?.dispatchEvent(new window.Event("click"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((doc.getElementById("envelope-panel") as { hidden?: boolean } | null)?.hidden).toBe(true);
    expect(doc.getElementById("approve-status")?.textContent).toContain("expected payload sha256");
    window.close();
  });

  it("shows a directory label and does not treat that file as an allowlist", async () => {
    const founder = "AANzSFjMzGuKn5gC1YygMsZZGeLUiMM9HAmKH6n2YqgH";
    const reviewer = keyPair();
    const body = payloadFor(founder);
    const hash = hubUpdateHash(body);
    const document = { payload: body, signature: "1".repeat(64), approvals: [] };
    const html = readFileSync(path.join(ROOT, "dashboard/plain/approve/index.html"), "utf8");
    const window = new Window({
      url: `https://preview.example/plain/approve/?pr=9&sha=${hash}`,
      settings: { disableJavaScriptFileLoading: true },
    });
    window.document.write(html.replace(/<script[\s\S]*?<\/script>/gi, ""));
    const doc = window.document;
    const directory = JSON.parse(readFileSync(path.join(ROOT, "hub/signers/directory.json"), "utf8"));
    const fetchFn = async (input: string | URL | Request) => {
      const url = String(typeof input === "string" || input instanceof URL ? input : input.url);
      if (url === "/hub/signers/directory.json") return new Response(JSON.stringify(directory), { status: 200 });
      if (url.includes("/pulls/9") && !url.includes("/files") && !url.includes("/contents/")) {
        return new Response(JSON.stringify({ head: { sha: "c".repeat(40) } }), { status: 200 });
      }
      if (url.includes("/pulls/9/files")) return new Response(JSON.stringify([{ filename: "updates/founder.json" }]), { status: 200 });
      if (url.includes("/contents/updates/founder.json")) {
        const content = Buffer.from(JSON.stringify(document), "utf8").toString("base64");
        return new Response(JSON.stringify({ encoding: "base64", content }), { status: 200 });
      }
      return new Response("no", { status: 404 });
    };
    bindApprovePage(doc, {
      view: window,
      fetch: fetchFn,
      location: window.location,
      allowlist: new Set<string>(),
      now: new Date("2026-11-29T15:00:00.000Z"),
      autoLoad: true,
    });
    await window.happyDOM.waitUntilComplete();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(displayDirectoryFromJson(directory)[founder]?.label).toBe("Founder reviewer K2");
    expect(doc.getElementById("summary")?.textContent).toContain("Founder reviewer K2");
    const wallet = standardWallet("Fixture Wallet", reviewer.pair, reviewer.publicKey);
    (window as unknown as { __standardWallets: unknown[] }).__standardWallets = [wallet];
    doc.getElementById("approve-wallet")?.dispatchEvent(new window.Event("click"));
    await window.happyDOM.waitUntilComplete();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(doc.getElementById("approve-status")?.textContent).toContain("not on the allowlist");
    expect((doc.getElementById("envelope-panel") as { hidden?: boolean } | null)?.hidden).toBe(true);
    window.close();
  });

  it("refuses a wallet that returns a signature over different bytes", async () => {
    const reviewer = keyPair();
    const message = new TextEncoder().encode(`sa-ecosystem-node:hub-approval:v1\n${"ab".repeat(32)}`);
    const wallet = standardWallet("Fixture Wallet", reviewer.pair, reviewer.publicKey);
    wallet.features[FEATURE_SIGN_MESSAGE].signMessage = async () => [{ signature: new Uint8Array(64), signedMessage: new Uint8Array([9]) }];
    await expect(signWithStandardWallet(wallet, message)).rejects.toThrow(/different bytes/);
  });

  it("keeps the GitHub connect-src widening on /plain/approve/ only", () => {
    const config = JSON.parse(readFileSync(path.join(ROOT, "dashboard/vercel.json"), "utf8")) as {
      headers: { source: string; headers: { key: string; value: string }[] }[];
    };
    const csp = (source: string) =>
      config.headers.find((item) => item.source === source)?.headers.find((item) => item.key === "Content-Security-Policy")?.value ?? "";
    const matches = (source: string, pathname: string) => new RegExp(`^${source}$`).test(pathname);
    const wide = ["/plain/approve", "/plain/approve/(.*)"];
    const tight = ["/plain", "/plain/((?!approve(?:/|$)).*)"];
    for (const pathName of ["/plain/approve", "/plain/approve/", "/plain/approve/index.html"]) {
      expect(wide.some((source) => matches(source, pathName))).toBe(true);
      expect(tight.some((source) => matches(source, pathName))).toBe(false);
      expect(wide.filter((source) => matches(source, pathName)).every((source) => csp(source).includes("api.github.com"))).toBe(true);
    }
    for (const pathName of ["/plain/", "/plain/claim/", "/plain/shared/tweetnacl.min.js", "/plain/approver", "/plain/approve.json"]) {
      expect(tight.some((source) => matches(source, pathName))).toBe(true);
      expect(wide.some((source) => matches(source, pathName))).toBe(false);
      expect(tight.filter((source) => matches(source, pathName)).every((source) => !csp(source).includes("api.github.com"))).toBe(true);
    }
  });
});
