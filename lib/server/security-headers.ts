/**
 * The security headers that every answer of LoadLens carries. The worker adds them to
 * its own answers (worker/index.ts). The files that Cloudflare serves without the worker
 * get the same ones from public/_headers, so a change here belongs there too.
 */
const SECURITY_HEADERS = {
  // No other site can show LoadLens in a frame and collect a student's presses.
  // LoadLens itself has no plugin content and no <base> element.
  "Content-Security-Policy": "frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  // The first of these rules, for browsers that do not know it.
  "X-Frame-Options": "DENY",
  // A browser takes an answer for what its Content-Type says and never guesses.
  "X-Content-Type-Options": "nosniff",
  // Another site does not learn that its visitor comes from LoadLens.
  "Referrer-Policy": "same-origin",
  // A browser that has been here once comes back over HTTPS only.
  "Strict-Transport-Security": "max-age=31536000",
};

/** The same answer with the security headers. Its body stays a stream. */
export function withSecurityHeaders(response: Response): Response {
  const secured = new Response(response.body, response);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) secured.headers.set(name, value);
  return secured;
}
