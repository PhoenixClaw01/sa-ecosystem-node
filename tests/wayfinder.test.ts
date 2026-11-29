import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { loadConfig } from "../src/config.js";
import { createDaoReaders } from "../src/dao/readers.js";
import { createNodeHandler } from "../src/handler.js";
import { createPublicMcpFetch } from "../src/public-mcp.js";
import { createRateLimiter } from "../src/rate-limit.js";
import { READ_ONLY_TOOLS } from "../src/tool-names.js";
import { createToolTelemetry } from "../src/telemetry.js";
import { TELEMETRY_META_FIELDS } from "../src/telemetry.js";
import { SERVER_VERSION } from "../src/version.js";
import { GAP_ENUM_FIELDS, gapLedger, resetGapLedger } from "../src/wayfinder/gaps.js";
import { installLinks, publicPages } from "../src/wayfinder/install.js";

const FORBIDDEN = [/rome-guild-ops/i, /\bRome\b/, /\bRyden\b/, /\bSRSLY\b/, /guild ops/i, /private MCP/i];

afterEach(() => {
  resetGapLedger();
});

function textOf(result: { content?: { type: string; text?: string }[] }): string {
  return (result.content ?? []).map((item) => item.text ?? "").join("\n");
}

async function connect(): Promise<{ client: Client; close: () => Promise<void> }> {
  const config = loadConfig({});
  const handler = createNodeHandler(
    {
      ...createDaoReaders(config, async () => new Response("no", { status: 404 })),
      async listStarSystems() {
        return { total: 0, systems: [] };
      },
      async getFleet() {
        return { fleets: [], unreadableFleetCount: 0 };
      },
      async auditProfile() {
        throw new Error("unused");
      },
      async playerLegacy() {
        throw new Error("unused");
      },
    },
    config,
    createRateLimiter({ limit: 100, windowMs: 60_000 }),
  );
  const fetchMcp = createPublicMcpFetch(handler);
  const transport = new StreamableHTTPClientTransport(new URL("http://127.0.0.1/api/mcp"), {
    fetch: (input, init) => fetchMcp(new Request(input, init)),
  });
  const client = new Client({ name: "wayfinder-test", version: "0" }, { versionNegotiation: { mode: "auto" } });
  await client.connect(transport);
  return {
    client,
    close: async () => {
      await client.close();
      await handler.close();
    },
  };
}

describe("wayfinder", () => {
  it("serves trust labels, a bare directory summary, resources, and prompts", async () => {
    const session = await connect();
    try {
      const trust = await session.client.callTool({ name: "trust_levels", arguments: {} });
      expect(trust.isError).toBeFalsy();
      const trustBody = trust.structuredContent as { labels: { signed: string }; claimStates: string[]; next_actions: { verb: string }[]; money: string };
      expect(trustBody.labels.signed.toLowerCase()).toContain("published");
      expect(trustBody.claimStates).toContain("active");
      expect(trustBody.claimStates).toContain("unclaimed");
      expect(trustBody.money.toLowerCase()).toContain("does not take payment");
      expect(trustBody.next_actions.some((action) => action.verb === "open_url")).toBe(true);
      expect(textOf(trust)).not.toMatch(/rome-guild-ops|Ryden|SRSLY/i);

      const summary = await session.client.callTool({ name: "directory_summary", arguments: {} });
      expect(summary.isError).toBeFalsy();
      const summaryBody = summary.structuredContent as { mode: string; listings: number; find: { players: string; businesses: string }; next_actions: { name?: string }[] };
      expect(summaryBody.mode).toBe("summary");
      expect(summaryBody.listings).toBe(0);
      expect(summaryBody.find.players.toLowerCase()).toContain("player");
      expect(summaryBody.find.businesses.toLowerCase()).toContain("business");
      expect(summaryBody.next_actions.some((action) => action.name === "claim_status")).toBe(true);

      const bare = await session.client.callTool({ name: "search_hub", arguments: {} });
      expect(bare.isError).toBeFalsy();
      const bareBody = bare.structuredContent as { mode: string; results?: unknown };
      expect(bareBody.mode).toBe("summary");
      expect(bareBody.results).toBeUndefined();

      const listed = await session.client.callTool({ name: "list_listings", arguments: {} });
      const listedBody = listed.structuredContent as { summary: { count: number; unclaimed: number }; next_actions: unknown[] };
      expect(listedBody.summary.count).toBe(listedBody.summary.unclaimed);
      expect(listedBody.next_actions.length).toBeGreaterThan(0);

      const resources = await session.client.listResources();
      const uris = resources.resources.map((resource) => resource.uri).sort();
      expect(uris).toEqual(["sa-node://feeds/card", "sa-node://gaps", "sa-node://tools", "sa-node://trust-levels"]);
      const gaps = await session.client.readResource({ uri: "sa-node://gaps" });
      const gapText = gaps.contents.map((item) => ("text" in item ? item.text : "")).join("\n");
      expect(gapText).toContain("sa-node.gaps.v1");
      expect(gapText).toContain("does not store query text");

      const prompts = await session.client.listPrompts();
      expect(prompts.prompts.map((prompt) => prompt.name).sort()).toEqual(["claim-a-listing", "read-the-directory"]);
      const claim = await session.client.getPrompt({ name: "claim-a-listing" });
      const claimText = claim.messages.map((message) => (message.content.type === "text" ? message.content.text : "")).join("\n");
      expect(claimText.toLowerCase()).toContain("do not publish");
      expect(claimText.toLowerCase()).toContain("payment");
    } finally {
      await session.close();
    }
  });

  it("counts an empty directory read in the gap ledger without the query", async () => {
    const QUERY = "unique-gap-phrase-qq";
    const telemetry = createToolTelemetry({
      env: { MCP_TELEMETRY_ENV: "test" },
      sink: () => undefined,
    });
    const fetchMcp = createPublicMcpFetch(
      {
        async fetch() {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                content: [{ type: "text", text: JSON.stringify({ results: [] }) }],
                structuredContent: { results: [] },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
        async close() {},
      },
      { telemetry },
    );
    const response = await fetchMcp(
      new Request("http://127.0.0.1/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_hub", arguments: { query: QUERY } } }),
      }),
    );
    expect(response.status).toBe(200);
    await telemetry.settled();
    const ledger = gapLedger();
    expect(ledger.gaps).toEqual([
      expect.objectContaining({ tool: "search_hub", outcome: "empty", count: 1 }),
    ]);
    expect(JSON.stringify(ledger)).not.toContain(QUERY);
    expect(GAP_ENUM_FIELDS).toEqual([...TELEMETRY_META_FIELDS]);
  });

  it("publishes a dated sitemap, support and terms pages, and a tool list", () => {
    const developers = JSON.parse(readFileSync("developers.json", "utf8")) as {
      sourceVersion: string;
      registryVersion: string;
      tools: string[];
      install: Record<string, string>;
      pages: Record<string, string>;
    };
    const dashboardCopy = readFileSync("dashboard/developers.json", "utf8");
    expect(dashboardCopy).toBe(readFileSync("developers.json", "utf8"));
    expect(developers.sourceVersion).toBe(SERVER_VERSION);
    expect(developers.registryVersion).toBe("1.0.3");
    expect(developers.tools).toEqual([...READ_ONLY_TOOLS]);
    expect(developers.install).toEqual(installLinks());
    expect(developers.pages).toEqual(publicPages());

    const sitemap = readFileSync("dashboard/sitemap.xml", "utf8");
    expect(sitemap).toContain("<lastmod>2026-11-29</lastmod>");
    expect(sitemap).toContain("https://sa-ecosystem-node-dashboard.vercel.app/support/");
    expect(sitemap).toContain("https://sa-ecosystem-node-dashboard.vercel.app/terms/");
    const schema = readFileSync("dashboard/schema.jsonld", "utf8");
    expect(schema).toContain("2026-11-29");
    expect(schema).toContain("termsOfService");
    expect(schema).not.toMatch(/price|payment due|buy now/i);

    const support = readFileSync("dashboard/support/index.html", "utf8");
    const terms = readFileSync("dashboard/terms/index.html", "utf8");
    expect(support).toContain("does not take payment");
    expect(terms).toContain("does not take payment");
    expect(support).toContain('src="/schema.jsonld"');
    expect(terms).toContain('src="/schema.jsonld"');
    const vercel = readFileSync("dashboard/vercel.json", "utf8");
    expect(vercel).toContain('"/support"');
    expect(vercel).toContain('"/terms"');

    const packed = [support, terms, sitemap, schema, dashboardCopy, readFileSync("llms.txt", "utf8"), readFileSync("PLUG-IN.md", "utf8")].join("\n");
    for (const pattern of FORBIDDEN) expect(packed).not.toMatch(pattern);
  });
});
