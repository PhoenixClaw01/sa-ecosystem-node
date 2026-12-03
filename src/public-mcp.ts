import { publicErrorMessage } from "./errors.js";
import type { NodeHandler } from "./handler.js";
import { h2hFeedResponse, type H2hFeeds } from "./h2h/routes.js";
import { pulseRouteResponse, type PulseRoutes } from "./pulse-routes.js";
import { createToolTelemetry, type ToolTelemetry, type WaitUntil } from "./telemetry.js";

/** Public ecosystem node. The dashboard project serves this path. */
export const PUBLIC_MCP_URL = "https://sa-ecosystem-node-dashboard.vercel.app/api/mcp";

/** Return before the platform cuts the invocation off, so the client gets a clean error. */
export const REQUEST_TIMEOUT_MS = 20_000;

/** Under Vercel's 4.5 MB response limit. A larger body is replaced, not truncated. */
export const MAX_RESPONSE_BYTES = 512 * 1024;

/** Same cap on the request body. A larger body is refused before the handler runs. */
export const MAX_REQUEST_BYTES = 512 * 1024;

const CORS_HEADERS: Readonly<Record<string, string>> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id, authorization",
  "access-control-expose-headers": "mcp-session-id",
  "access-control-max-age": "86400",
};

export function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) headers.set(key, value);
  if (!headers.has("cache-control")) headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function jsonRpcError(message: string, status = 500): Response {
  return withCors(
    new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message }, id: null }), {
      status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    }),
  );
}

/**
 * Limits in front of the stateless MCP handler.
 * The rate limiter behind this is in-memory and per instance.
 */
export function createPublicMcpFetch(
  handler: NodeHandler,
  options?: {
    timeoutMs?: number;
    maxBytes?: number;
    maxRequestBytes?: number;
    feeds?: H2hFeeds;
    /** GET /pulse.md and GET /go/<listing key>. Omit it and those paths are not served. */
    pulse?: PulseRoutes;
    /** Pass null to force telemetry off. Omit it to read operator env (stdout by default, off in tests). */
    telemetry?: ToolTelemetry | null;
    /** Read during a sink send. The public entry supplies the Vercel request context. */
    waitUntil?: () => WaitUntil | undefined;
  },
): (request: Request) => Promise<Response> {
  const timeoutMs = options?.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const maxBytes = options?.maxBytes ?? MAX_RESPONSE_BYTES;
  const maxRequestBytes = options?.maxRequestBytes ?? MAX_REQUEST_BYTES;
  const telemetry = resolveTelemetry(options);

  return async (request: Request): Promise<Response> => {
    if (request.method === "OPTIONS") return withCors(new Response(null, { status: 204 }));

    const started = Date.now();
    let observed: Awaited<ReturnType<ToolTelemetry["observe"]>> = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = (async () => {
      if (routingQueryConflict(request)) return routingConflict();
      // Path forms /pulse.md and /go/ are chosen before a feed. Query forms are not.
      if (options?.pulse && prefersPulseRoute(request)) {
        const routed = await pulseRouteResponse(request, options.pulse, telemetry);
        if (routed) return routed;
      }
      if (options?.feeds) {
        const feed = await h2hFeedResponse(request, options.feeds);
        if (feed) return feed;
      }
      if (options?.pulse && !prefersPulseRoute(request)) {
        const routed = await pulseRouteResponse(request, options.pulse, telemetry);
        if (routed) return routed;
      }
      const prepared = await limitedRequest(request, maxRequestBytes);
      if (prepared instanceof Response) return prepared;
      if (telemetry) {
        try {
          observed = await telemetry.observe(prepared.clone(), request.headers.get("user-agent"));
        } catch {
          observed = null;
        }
      }
      return handler.fetch(prepared);
    })().catch((error: unknown) => jsonRpcError(publicErrorMessage(error)));
    const timeout = new Promise<Response>((resolve) => {
      timer = setTimeout(() => resolve(jsonRpcError("The read timed out. No data was invented.", 504)), timeoutMs);
    });
    try {
      const response = await Promise.race([pending, timeout]);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > maxBytes) {
        const outgoing = jsonRpcError("The response exceeded the size cap. No partial data was returned.", 413);
        await reportResponse(telemetry, observed, outgoing, started);
        return outgoing;
      }
      const headers = new Headers(response.headers);
      headers.set("content-length", String(bytes.byteLength));
      reportBytes(telemetry, observed, bytes, response.status, started);
      return withCors(new Response(bytes, { status: response.status, statusText: response.statusText, headers }));
    } catch (error) {
      const outgoing = jsonRpcError(publicErrorMessage(error));
      await reportResponse(telemetry, observed, outgoing, started);
      return outgoing;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

const ROUTING_QUERY_KEYS = ["h2h", "pulse", "go"] as const;

/**
 * True when `/api/mcp` carries more than one of `h2h`, `pulse`, and `go`,
 * or one of those keys is repeated with two different values. Neither route is served.
 */
function routingQueryConflict(request: Request): boolean {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  if (url.pathname !== "/api/mcp") return false;
  let names = 0;
  for (const key of ROUTING_QUERY_KEYS) {
    const values = url.searchParams.getAll(key);
    if (values.length === 0) continue;
    if (new Set(values).size > 1) return true;
    names += 1;
  }
  return names > 1;
}

function routingConflict(): Response {
  return new Response("Bad request.\n", {
    status: 400,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

/** Path forms win over a feed. `?pulse=` and `?go=` are handled later, and only on `/api/mcp`. */
function prefersPulseRoute(request: Request): boolean {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  return url.pathname === "/pulse.md" || url.pathname.startsWith("/go/");
}

function resolveTelemetry(options?: {
  telemetry?: ToolTelemetry | null;
  waitUntil?: () => WaitUntil | undefined;
}): ToolTelemetry | null {
  if (options && Object.prototype.hasOwnProperty.call(options, "telemetry")) {
    return options.telemetry?.enabled ? options.telemetry : null;
  }
  const fromEnv = createToolTelemetry({ waitUntil: options?.waitUntil });
  return fromEnv.enabled ? fromEnv : null;
}

function reportBytes(
  telemetry: ToolTelemetry | null,
  observed: Awaited<ReturnType<ToolTelemetry["observe"]>>,
  bytes: Uint8Array,
  status: number,
  started: number,
): void {
  if (!telemetry) return;
  try {
    telemetry.finish(observed, bytes, status, started);
  } catch {
    // Telemetry never changes the MCP response.
  }
}

async function reportResponse(
  telemetry: ToolTelemetry | null,
  observed: Awaited<ReturnType<ToolTelemetry["observe"]>>,
  response: Response,
  started: number,
): Promise<void> {
  if (!telemetry) return;
  try {
    reportBytes(telemetry, observed, new Uint8Array(await response.clone().arrayBuffer()), response.status, started);
  } catch {
    // Telemetry never changes the MCP response.
  }
}

const REQUEST_TOO_LARGE = "The request exceeded the size cap.";

async function limitedRequest(request: Request, maxRequestBytes: number): Promise<Request | Response> {
  if (request.method === "GET" || request.method === "HEAD") return request;
  const declared = request.headers.get("content-length");
  if (declared !== null && declared !== "") {
    if (!/^\d+$/.test(declared)) return jsonRpcError("The request body size could not be read.", 400);
    if (BigInt(declared) > BigInt(maxRequestBytes)) {
      await request.body?.cancel().catch(() => undefined);
      return jsonRpcError(REQUEST_TOO_LARGE, 413);
    }
  }
  if (request.body === null) return request;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxRequestBytes) {
      await reader.cancel().catch(() => undefined);
      return jsonRpcError(REQUEST_TOO_LARGE, 413);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  headers.delete("transfer-encoding");
  return new Request(request.url, {
    method: request.method,
    headers,
    body: body.byteLength > 0 ? body : undefined,
    signal: request.signal,
  });
}
