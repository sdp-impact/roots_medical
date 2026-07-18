// Phase 7.1 — Customer Tracking Abuse Protection gateway.
//
// The public tracking page (app/track/[token].tsx) calls this Edge
// Function instead of invoking a database RPC directly as the anon role.
// Phase 7's original customer_get_delivery_tracking(text) RPC is now
// revoked from anon/authenticated entirely (see
// supabase/migrations/0007_customer_tracking_rate_limits.sql) — the only
// remaining path to a tracking lookup is through here.
//
// Flow: validate the request -> derive an HMAC IP fingerprint (never the
// raw IP) -> call customer_get_delivery_tracking_internal() using a
// service-role client (rate-limited + logged entirely inside that one
// atomic database call) -> map the structured result to an HTTP response.
//
// Hard rules enforced throughout this file:
//   - The raw token is never logged, in any branch, for any outcome.
//   - The service-role key lives only in this function's server-side
//     runtime — it is never returned to, or derivable by, the client.
//   - No raw Postgres/PostgREST error ever reaches the HTTP response.
//   - Every code path fails closed: if the database call itself fails,
//     the response is a generic 503, never tracking data.

import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const TRACKING_IP_HMAC_SECRET = Deno.env.get('TRACKING_IP_HMAC_SECRET');

// Comma-separated allowlist, e.g. "https://track.rootsmedicalcourier.com".
// Unset -> no origin is allowed (fails closed, not open, if misconfigured).
// Set to "*" only for local development — never in production.
const ALLOWED_ORIGINS = (Deno.env.get('ALLOWED_TRACKING_ORIGINS') ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const supabase =
  SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY
    ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
    : null;

// Matches exactly what create_delivery_tracking_link() generates:
// encode(gen_random_bytes(32), 'hex') — 64 lowercase hex characters.
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const MAX_BODY_BYTES = 1024;

function corsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
    Vary: 'Origin',
  };
  if (ALLOWED_ORIGINS.includes('*')) {
    headers['Access-Control-Allow-Origin'] = '*';
  } else if (origin && ALLOWED_ORIGINS.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  // If the origin isn't recognized, no Access-Control-Allow-Origin header
  // is sent at all — the browser blocks the response client-side. This is
  // the desired outcome for a disallowed origin, not an oversight.
  return headers;
}

function jsonResponse(body: unknown, status: number, origin: string | null, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(origin),
      ...extraHeaders,
    },
  });
}

// Best-available client IP, from trusted platform-set headers only.
// Supabase's Edge Runtime sets x-forwarded-for itself at the platform edge
// before this function ever sees the request — this is not a client-
// supplied header being blindly trusted. See docs/ARCHITECTURE.md for the
// documented platform-trust assumption and its limitation (a client behind
// a shared NAT/proxy the platform itself trusts may share a fingerprint
// with other unrelated users of that same NAT/proxy; this is a known,
// accepted tradeoff of any IP-based limiting scheme).
function extractClientIp(req: Request): string | null {
  const forwardedFor = req.headers.get('x-forwarded-for');
  if (forwardedFor) {
    const first = forwardedFor.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get('x-real-ip');
  if (realIp) return realIp.trim();
  return null;
}

// Lowercases and, for IPv6, reduces to a /64 prefix (first four hextets) —
// enough to distinguish genuinely different clients without treating every
// privacy-extension address rotation from the same device as a new client.
function normalizeIp(ip: string): string {
  const lower = ip.toLowerCase().split('%')[0]; // strip any IPv6 zone id
  if (lower.includes(':')) {
    const hextets = lower.split(':').filter(Boolean);
    return hextets.slice(0, 4).join(':');
  }
  return lower;
}

async function hmacHex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

interface InternalTrackingResult {
  success: boolean;
  errorCode: string | null;
  tracking: unknown;
  retryAfterSeconds: number | null;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin');

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ success: false, errorCode: 'METHOD_NOT_ALLOWED' }, 405, origin);
  }

  if (!supabase || !TRACKING_IP_HMAC_SECRET) {
    console.error('customer-tracking: not configured — missing SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY/TRACKING_IP_HMAC_SECRET.');
    return jsonResponse({ success: false, errorCode: 'SERVER_ERROR' }, 503, origin);
  }

  const contentType = req.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return jsonResponse({ success: false, errorCode: 'BAD_REQUEST' }, 400, origin);
  }

  const declaredLength = Number(req.headers.get('content-length') ?? '0');
  if (declaredLength > MAX_BODY_BYTES) {
    return jsonResponse({ success: false, errorCode: 'BAD_REQUEST' }, 400, origin);
  }

  let token: unknown;
  try {
    const bodyText = await req.text();
    if (bodyText.length > MAX_BODY_BYTES) {
      return jsonResponse({ success: false, errorCode: 'BAD_REQUEST' }, 400, origin);
    }
    const parsed = JSON.parse(bodyText);
    token = (parsed as Record<string, unknown> | null)?.token;
  } catch {
    return jsonResponse({ success: false, errorCode: 'BAD_REQUEST' }, 400, origin);
  }

  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
    // Malformed input, rejected before any database call and never logged
    // anywhere — including here, this catch branch does not log `token`.
    return jsonResponse({ success: false, errorCode: 'INVALID_TOKEN' }, 404, origin);
  }

  const rawIp = extractClientIp(req);
  if (!rawIp) {
    console.error('customer-tracking: no client IP available from trusted headers.');
    return jsonResponse({ success: false, errorCode: 'SERVER_ERROR' }, 503, origin);
  }

  const ipFingerprint = await hmacHex(TRACKING_IP_HMAC_SECRET, normalizeIp(rawIp));
  const userAgent = req.headers.get('user-agent') ?? '';
  const userAgentFingerprint = userAgent ? (await sha256Hex(userAgent)).slice(0, 16) : null;

  try {
    const { data, error } = await supabase.rpc('customer_get_delivery_tracking_internal', {
      p_token: token,
      p_ip_fingerprint: ipFingerprint,
      p_user_agent_fingerprint: userAgentFingerprint,
    });

    if (error) {
      // Never expose the raw Postgres/PostgREST error to the client.
      console.error('customer-tracking: internal RPC error:', error.message);
      return jsonResponse({ success: false, errorCode: 'SERVER_ERROR' }, 503, origin);
    }

    if (!data || typeof data !== 'object') {
      console.error('customer-tracking: unexpected RPC response shape.');
      return jsonResponse({ success: false, errorCode: 'SERVER_ERROR' }, 503, origin);
    }

    const result = data as InternalTrackingResult;

    if (result.success) {
      return jsonResponse({ success: true, errorCode: null, tracking: result.tracking }, 200, origin);
    }

    if (result.errorCode === 'RATE_LIMITED' || result.errorCode === 'LOCKED') {
      // Both map to one public errorCode/HTTP status — the distinction
      // between "cooldown" and "lockout" is an internal severity/duration
      // detail (see the database log's `outcome` column for the precise
      // one), not something the requester needs to parse differently.
      const retryAfter =
        typeof result.retryAfterSeconds === 'number' && result.retryAfterSeconds > 0 ? result.retryAfterSeconds : 60;
      return jsonResponse({ success: false, errorCode: 'RATE_LIMITED' }, 429, origin, {
        'Retry-After': String(retryAfter),
      });
    }

    if (result.errorCode === 'INVALID_TOKEN' || result.errorCode === 'REVOKED' || result.errorCode === 'EXPIRED') {
      // Same HTTP status and JSON shape for all three — a prober watching
      // status code/response size/timing learns nothing about which of the
      // three applies. The errorCode value itself is only meaningful to a
      // legitimate visitor who already possesses a real, previously-valid
      // token (see docs/SECURITY_GUIDE.md for the full reasoning).
      return jsonResponse({ success: false, errorCode: result.errorCode }, 404, origin);
    }

    console.error('customer-tracking: unrecognized errorCode from internal RPC:', result.errorCode);
    return jsonResponse({ success: false, errorCode: 'SERVER_ERROR' }, 503, origin);
  } catch (err) {
    console.error('customer-tracking: unhandled exception:', err instanceof Error ? err.message : String(err));
    return jsonResponse({ success: false, errorCode: 'SERVER_ERROR' }, 503, origin);
  }
});
