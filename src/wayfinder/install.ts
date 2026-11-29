import { PUBLIC_MCP_URL } from "../public-mcp.js";

export const PUBLIC_SITE = "https://sa-ecosystem-node-dashboard.vercel.app";

export const REGISTRY_VERSION = "1.0.3";

export function cursorInstallUrl(): string {
  const config = Buffer.from(JSON.stringify({ url: PUBLIC_MCP_URL })).toString("base64");
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=sa-ecosystem-node&config=${config}`;
}

export function vscodeInstallUrl(): string {
  const payload = JSON.stringify({ name: "sa-ecosystem-node", type: "http", url: PUBLIC_MCP_URL });
  return `vscode:mcp/install?${encodeURIComponent(payload)}`;
}

export function claudeInstallCommand(): string {
  return `claude mcp add --transport http sa-ecosystem-node ${PUBLIC_MCP_URL}`;
}

export const GEMINI_INSTALL = "gemini extensions install https://github.com/PhoenixClaw01/sa-ecosystem-node";

export function installLinks(): {
  cursor: string;
  vscode: string;
  claude: string;
  gemini: string;
  grok: string;
  chatgpt: string;
} {
  return {
    cursor: cursorInstallUrl(),
    vscode: vscodeInstallUrl(),
    claude: claudeInstallCommand(),
    gemini: GEMINI_INSTALL,
    grok: PUBLIC_MCP_URL,
    chatgpt: PUBLIC_MCP_URL,
  };
}

export function publicPages(): {
  support: string;
  terms: string;
  llms: string;
  developers: string;
  claim: string;
  approve: string;
  directory: string;
  sitemap: string;
} {
  return {
    support: `${PUBLIC_SITE}/support/`,
    terms: `${PUBLIC_SITE}/terms/`,
    llms: `${PUBLIC_SITE}/llms.txt`,
    developers: `${PUBLIC_SITE}/developers.json`,
    claim: `${PUBLIC_SITE}/plain/claim/`,
    approve: `${PUBLIC_SITE}/plain/approve/`,
    directory: `${PUBLIC_SITE}/plain/`,
    sitemap: `${PUBLIC_SITE}/sitemap.xml`,
  };
}
