import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import type { DaoReaders } from "../dao/readers.js";
import { H2H_CARD } from "../h2h/data.generated.js";
import { READ_ONLY_TOOLS } from "../tool-names.js";
import { SERVER_VERSION } from "../version.js";
import { gapLedger } from "./gaps.js";
import { installLinks, publicPages, REGISTRY_VERSION } from "./install.js";
import { directorySummary } from "./summary.js";
import { trustLevelsDocument } from "./trust.js";

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

function jsonResource(uri: URL, value: unknown) {
  return {
    contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(value, null, 2) }],
  };
}

function textPrompt(text: string) {
  return {
    messages: [
      {
        role: "user" as const,
        content: { type: "text" as const, text },
      },
    ],
  };
}

export function registerWayfinder(server: McpServer, dao: DaoReaders): void {
  server.registerTool(
    "trust_levels",
    {
      title: "Trust levels",
      description:
        "Explain claim and verify labels: signed, claimed, and self-attested. A shown trust level is not built. Read-only. This does not take a payment or decide a claim.",
      inputSchema: z.object({}),
      annotations: readOnlyAnnotations,
    },
    async () => {
      const document = trustLevelsDocument();
      return {
        content: [{ type: "text" as const, text: JSON.stringify(document, null, 2) }],
        structuredContent: document,
      };
    },
  );

  server.registerTool(
    "directory_summary",
    {
      title: "Directory summary",
      description:
        "Counts of current listings, guild markers, and claims, plus where a player or a business starts a claim. No query. Read-only. This does not publish a claim.",
      inputSchema: z.object({}),
      annotations: readOnlyAnnotations,
    },
    async () => {
      const document = await directorySummary(dao);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(document, null, 2) }],
        structuredContent: document,
      };
    },
  );

  server.registerResource(
    "h2h-card",
    "sa-node://feeds/card",
    {
      title: "H2H capability card",
      description: "The in-repo capability card. The live copy is also GET /.well-known/h2h-card.json.",
      mimeType: "application/json",
    },
    async (uri) => jsonResource(uri, H2H_CARD),
  );

  server.registerResource(
    "trust-levels",
    "sa-node://trust-levels",
    {
      title: "Trust levels",
      description: "What signed, claimed, and verified labels mean. Read-only.",
      mimeType: "application/json",
    },
    async (uri) => jsonResource(uri, trustLevelsDocument()),
  );

  server.registerResource(
    "gaps",
    "sa-node://gaps",
    {
      title: "Gap ledger",
      description: "Coarse empty and unmatched directory reads from this process. No query text.",
      mimeType: "application/json",
    },
    async (uri) => jsonResource(uri, gapLedger()),
  );

  server.registerResource(
    "tools",
    "sa-node://tools",
    {
      title: "Developer tool list",
      description: "Tool names and one-click install links for this source tree.",
      mimeType: "application/json",
    },
    async (uri) =>
      jsonResource(uri, {
        name: "sa-ecosystem-node",
        sourceVersion: SERVER_VERSION,
        registryVersion: REGISTRY_VERSION,
        readOnly: true,
        tools: READ_ONLY_TOOLS,
        install: installLinks(),
        pages: publicPages(),
        note: "The Official MCP Registry listing stays at the registryVersion until a later publish. This response does not publish it.",
      }),
  );

  server.registerPrompt(
    "read-the-directory",
    {
      title: "Read the directory",
      description: "Read signed listings and guild markers, then check what a claim label means. Read-only.",
    },
    () =>
      textPrompt(
        "Read the Star Atlas ecosystem directory. Call list_c4_markers, then list_listings, then claim_status with no identity. Read the resource sa-node://trust-levels before you describe a row as verified or claimed. Do not invent coordinates. Do not treat a marker as a fleet. Do not move money.",
      ),
  );

  server.registerPrompt(
    "claim-a-listing",
    {
      title: "Claim a listing",
      description: "How a player or a business finds a listing and starts a claim. This node does not publish the claim.",
    },
    () =>
      textPrompt(
        "Help a player or a business find a listing and start a claim. Call directory_summary, then list_listings, then claim_status. A player claims a new listingId on the player stream and signs with their own wallet. A business or a guild needs a curator countersign. The page /plain/claim/ collects a player signature and does not upload it. A hub editor still commits the file. Do not publish the claim yourself. Do not take a payment.",
      ),
  );
}
