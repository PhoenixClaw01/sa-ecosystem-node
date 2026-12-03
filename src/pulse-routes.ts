import { SafeClientError } from "./errors.js";
import { clientKeyFromRequest, retryAfterSeconds, type RateLimiter } from "./rate-limit.js";
import type { ToolTelemetry } from "./telemetry.js";

/**
 * Plain GET routes for the ecosystem pulse: `GET /pulse.md` and `GET /go/<listing key>`.
 * GET and HEAD only. Nothing a caller sends changes state.
 *
 * - `/pulse.md` is the pulse as markdown. It is served as inert text with a CSP that allows
 *   nothing, so a browser never runs or embeds it.
 * - `/go/<key>` redirects to the listing page of one verified, current listing and writes one
 *   click-through receipt. The destination is never read from the request. A key that does not
 *   name exactly one current listing answers 404 and redirects nowhere.
 *
 * On Vercel, dashboard/vercel.json rewrites each path to /api/mcp?pulse=md or /api/mcp?go=<key>.
 * Those query forms are accepted only on /api/mcp. The path forms are /pulse.md and /go/<key>.
 */
export interface PulseRoutes {
  markdown(): Promise<{ markdown: string; listingKeys: string[] }>;
  resolveListing(key: string): Promise<{ url: string } | null>;
  /**
   * Per-client limit for these routes. Omit it and the routes are not limited here.
   * On the public entry this is the same limiter as `/api/mcp`.
   */
  limiter?: RateLimiter;
  /** Window for Retry-After when the limiter does not carry one. Milliseconds. */
  windowMs?: number;
  trustProxy?: boolean;
}

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

/** Nothing loads, runs, frames, or posts. `sandbox` also drops scripts and same-origin access. */
export const PULSE_CSP = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox";

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy": PULSE_CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex",
};

export type PulseRoute = { kind: "markdown" } | { kind: "go"; key: string | null };

/** Which pulse route this request asks for, or null when it is not one. */
export function pulseRouteFor(request: Request): PulseRoute | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return null;
  }
  if (url.pathname === "/pulse.md") return { kind: "markdown" };
  if (url.pathname.startsWith("/go/")) return { kind: "go", key: decodeKey(url.pathname.slice("/go/".length)) };
  if (url.pathname !== "/api/mcp") return null;
  if (url.searchParams.get("pulse") === "md") return { kind: "markdown" };
  const query = url.searchParams.get("go");
  if (query !== null) return { kind: "go", key: decodeKey(query) };
  return null;
}

function decodeKey(raw: string): string | null {
  let value: string;
  try {
    value = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return KEY_PATTERN.test(value) ? value : null;
}

function isPrefetch(request: Request): boolean {
  const purpose = `${request.headers.get("sec-purpose") ?? ""} ${request.headers.get("purpose") ?? ""} ${request.headers.get("x-moz") ?? ""}`.toLowerCase();
  return purpose.includes("prefetch") || purpose.includes("prerender");
}

function text(request: Request, status: number, body: string, extra: Record<string, string> = {}): Response {
  return new Response(request.method === "HEAD" ? null : body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...SECURITY_HEADERS, ...extra },
  });
}

export async function pulseRouteResponse(
  request: Request,
  routes: PulseRoutes,
  telemetry: ToolTelemetry | null,
): Promise<Response | null> {
  const route = pulseRouteFor(request);
  if (!route) return null;
  if (routes.limiter) {
    const decision = routes.limiter.check(clientKeyFromRequest(request, routes.trustProxy === true));
    if (!decision.allowed) {
      const seconds = retryAfterSeconds(routes.windowMs ?? routes.limiter.windowMs);
      return text(request, 429, "Too many requests. Try again in a minute.\n", { "retry-after": seconds });
    }
  }
  const userAgent = request.headers.get("user-agent");
  if (route.kind === "markdown") {
    let page: { markdown: string; listingKeys: string[] };
    try {
      page = await routes.markdown();
    } catch (error) {
      const message = error instanceof SafeClientError ? error.message : "The pulse is unavailable right now. No data was returned.";
      return text(request, 503, `${message}\n`, { "retry-after": "300" });
    }
    if (request.method === "GET") {
      for (const key of page.listingKeys) {
        telemetry?.receipt?.({ receipt: "lookup", listingKey: key, surface: "pulse_md", userAgent, headers: request.headers });
      }
    }
    return new Response(request.method === "HEAD" ? null : page.markdown, {
      status: 200,
      headers: {
        "content-type": "text/markdown; charset=utf-8",
        "cache-control": "public, max-age=300, s-maxage=300",
        ...SECURITY_HEADERS,
      },
    });
  }
  if (route.key === null) return text(request, 404, "Not found.\n");
  let target: { url: string } | null;
  try {
    target = await routes.resolveListing(route.key);
  } catch {
    return text(request, 503, "This link cannot be checked right now. No redirect was made.\n", { "retry-after": "300" });
  }
  if (!target) return text(request, 404, "Not found.\n");
  if (request.method === "GET" && !isPrefetch(request)) {
    telemetry?.receipt?.({ receipt: "click", listingKey: route.key, surface: "go", userAgent, headers: request.headers });
  }
  return new Response(null, {
    status: 302,
    headers: { location: target.url, "cache-control": "no-store", ...SECURITY_HEADERS },
  });
}
