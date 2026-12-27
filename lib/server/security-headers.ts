/**
 * What the page may load, run and talk to, which is LoadLens itself. Whatever else gets
 * into the page does not run, and can send nothing of the student's to another site.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "connect-src 'self'",
  "img-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  // The form that signs a student in leads on to Google.
  "form-action 'self' https://accounts.google.com",
  // No other site can show LoadLens in a frame and collect a student's presses.
  "frame-ancestors 'none'",
  "base-uri 'none'",
];

/**
 * The security headers that every answer of LoadLens carries. The worker adds them to
 * its own answers (worker/index.ts), and the build tells Cloudflare to add them to the
 * files that it serves without the worker (build/headers.ts).
 */
export const SECURITY_HEADERS = {
  "Content-Security-Policy": CONTENT_SECURITY_POLICY.join("; "),
  // The same as frame-ancestors, for browsers that do not know it.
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
