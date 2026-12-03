import { loadConfig } from "./config.js";
import { createNodeHandler } from "./handler.js";
import { createPublicMcpFetch } from "./public-mcp.js";
import { createRateLimiter } from "./rate-limit.js";
import { h2hCard } from "./h2h/feeds.js";
import { createDefaultDeps } from "./runtime.js";
import { resolveRequestWaitUntil } from "./telemetry.js";

/**
 * Public read-only MCP. `npm run build:dashboard-mcp` writes the bundle to
 * `dashboard/api/mcp.js`. That file is what the dashboard Vercel project runs.
 * TypeScript stays out of `dashboard/api` so Vercel does not compile this
 * module without the repo dependencies.
 */
const settings = loadConfig();
const deps = createDefaultDeps(settings);
// One limiter for /api/mcp, /pulse.md, and /go. Two limiters would double a client's budget.
const limiter = createRateLimiter({ limit: settings.rateLimitMax, windowMs: settings.rateLimitWindowMs });
const fetchMcp = createPublicMcpFetch(createNodeHandler(deps, settings, limiter), {
  maxRequestBytes: settings.maxRequestBytes,
  maxBytes: settings.maxResponseBytes,
  waitUntil: resolveRequestWaitUntil,
  pulse: {
    markdown: () => deps.pulseMarkdown(),
    resolveListing: (key) => deps.resolveListingKey(key),
    limiter,
    windowMs: settings.rateLimitWindowMs,
    trustProxy: settings.trustProxy,
  },
  feeds: {
    c4Markers: () => deps.c4Markers({}),
    communityTools: () => deps.communityTools(),
    card: () => h2hCard(),
  },
});

export default {
  fetch(request: Request): Promise<Response> {
    return fetchMcp(request);
  },
};
