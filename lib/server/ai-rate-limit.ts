import {
  countRequest,
  type LimitEnvironment,
  type LimitOptions,
  limitRefusal,
  positiveWholeNumber,
  resolveLimitOptions,
} from "./ai-limits.ts";

// Each client address may make a set number of AI requests per minute (H8),
// and so with the calendars that the server fetches from Canvas (P3).
// The daily allowance (ai-allowance.ts) follows the browser's cookie, which a
// script can drop; this limit follows the address, so a burst from one place
// is refused before any model call. IPv6 clients are counted by their /64
// network, because one home or phone usually holds a whole /64.
//
// Cloudflare's Rate Limiting binding would avoid the D1 write, but reports
// from Workers Free users say it never refuses there, so the count lives in
// D1 like the allowance. The window is the calendar minute in UTC.
//
// People behind one address (a campus or office network) share the limit,
// which is why the default is generous for one person and the setting exists.

export const AI_REQUESTS_PER_MINUTE_DEFAULT = 10;

const UNKNOWN_ADDRESS = "unknown";

const RATE_LIMIT_MESSAGE =
  "Too many AI requests came from this network just now. Nothing was changed, the local planner still works, and AI requests are available again within a minute.";

// The ai_rate table holds one row per address and kind of request, reused each
// minute. An AI request has the address alone as its key.
// A later minute starts the count again. Within the same minute the request
// is counted only while the address is under the limit, and no row comes
// back when it is refused. A minute older than the stored one (clocks that
// disagree) counts toward the stored minute instead of resetting it.
const COUNT_ONE_REQUEST = `
  INSERT INTO ai_rate (address, window_start, requests) VALUES (?, ?, 1)
  ON CONFLICT(address) DO UPDATE SET
    requests = CASE WHEN excluded.window_start > window_start THEN 1 ELSE requests + 1 END,
    window_start = MAX(window_start, excluded.window_start)
    WHERE excluded.window_start > window_start OR requests < ?
  RETURNING requests
`;

const IPV4 =
  /^(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}$/;
const HEXTET = /^[0-9a-f]{1,4}$/i;

/** AI_REQUESTS_PER_MINUTE_PER_ADDRESS as a whole number of at least 1, or the default. */
export function aiRequestsPerMinute(env: LimitEnvironment): number {
  return positiveWholeNumber(env.AI_REQUESTS_PER_MINUTE_PER_ADDRESS, AI_REQUESTS_PER_MINUTE_DEFAULT);
}

/** The colon-separated groups of an IPv6 text, or null when a group is not valid. */
function ipv6Part(text: string, mayEndInIpv4: boolean): number[] | null {
  if (text === "") return [];
  const pieces = text.split(":");
  const groups: number[] = [];
  for (const [index, piece] of pieces.entries()) {
    if (mayEndInIpv4 && index === pieces.length - 1 && IPV4.test(piece)) {
      const [a, b, c, d] = piece.split(".").map(Number);
      groups.push(a * 256 + b, c * 256 + d);
    } else if (HEXTET.test(piece)) {
      groups.push(Number.parseInt(piece, 16));
    } else {
      return null;
    }
  }
  return groups;
}

/** The eight 16-bit groups of an IPv6 address, or null when it is not one. */
function ipv6Groups(address: string): number[] | null {
  const halves = address.split("::");
  if (halves.length > 2) return null;
  if (halves.length === 1) {
    const groups = ipv6Part(address, true);
    return groups?.length === 8 ? groups : null;
  }
  const head = ipv6Part(halves[0], false);
  const tail = ipv6Part(halves[1], true);
  if (!head || !tail) return null;
  const missing = 8 - head.length - tail.length;
  return missing >= 1 ? [...head, ...new Array<number>(missing).fill(0), ...tail] : null;
}

/**
 * The key the rate limit counts under: the IPv4 address from
 * CF-Connecting-IP, the /64 network of an IPv6 address, or "unknown" when
 * the header is missing or holds no address. Cloudflare always sets the
 * header on requests from the internet.
 */
export function clientAddressKey(request: Request): string {
  const address = request.headers.get("cf-connecting-ip")?.trim() ?? "";
  if (IPV4.test(address)) return address;
  const groups = address.includes(":") ? ipv6Groups(address) : null;
  if (!groups) return UNKNOWN_ADDRESS;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return `${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`;
  }
  return `${[g0, g1, g2, g3].map((group) => group.toString(16)).join(":")}::/64`;
}

function nextMinute(now: Date) {
  const next = new Date(now.getTime());
  next.setUTCSeconds(60, 0);
  return next;
}

/** One kind of request that an address may make only so often in a minute. */
type RateLimit = {
  /** Keeps its count apart from the one for AI requests, which have none. */
  kind?: string;
  /** For the log. */
  name: string;
  perMinute: number;
  /** What the student reads once the minute's requests are used up. */
  refusal: string;
  /** What the student reads when the count cannot be checked, unless that is about AI. */
  unavailable?: { code: string; message: string };
};

/** Counts one AI request for the address `request` came from (`limitRequestRate`). */
export async function limitAiRequestRate(
  request: Request,
  options: LimitOptions = {},
): Promise<Response | null> {
  return limitRequestRate(request, options, {
    name: "AI rate limit",
    perMinute: aiRequestsPerMinute(resolveLimitOptions(options).env),
    refusal: RATE_LIMIT_MESSAGE,
  });
}

/**
 * Counts one request for the address it came from. Returns null when the
 * request may go ahead, or the response to send instead: 429 once the address
 * has used this minute's requests, 503 when the limit cannot be checked.
 */
export async function limitRequestRate(
  request: Request,
  options: LimitOptions,
  limit: RateLimit,
): Promise<Response | null> {
  const resolved = resolveLimitOptions(options);
  const { now } = resolved;
  const address = clientAddressKey(request);
  if (address === UNKNOWN_ADDRESS) {
    // Expected in local development. On Cloudflare it means something in
    // front of the worker drops the header, and every visitor shares a count.
    resolved.warn(`${limit.name} found no client address`, {
      header: "cf-connecting-ip",
      effect: "requests without one share a single count",
    });
  }
  const outcome = await countRequest(resolved, {
    name: limit.name,
    count: COUNT_ONE_REQUEST,
    values: [limit.kind ? `${limit.kind} ${address}` : address, now.toISOString().slice(0, 16), limit.perMinute],
    unavailable: limit.unavailable,
  });
  if (outcome === "counted") return null;
  if (outcome !== "refused") return outcome;

  const resetAt = nextMinute(now);
  return limitRefusal(
    429,
    {
      code: "rate_limited",
      message: limit.refusal,
      retryable: true,
      resetAt: resetAt.toISOString(),
    },
    { "retry-after": String(Math.ceil((resetAt.getTime() - now.getTime()) / 1000)) },
  );
}
