// The cookies that LoadLens sets. No script of the page can read them, and a
// browser leaves them out of requests that another site makes.
//
// On https each carries the __Host- prefix (H18). Browsers accept such a
// cookie only from this host, with Secure, Path=/ and no Domain, so another
// site under the same parent domain cannot plant one, which would have
// LoadLens save the student's data where that site can read it. Plain http, as
// in local development, keeps the plain name, because the prefix needs Secure.

function isSecure(request: Request) {
  return new URL(request.url).protocol === "https:";
}

function fullName(request: Request, name: string) {
  return isSecure(request) ? `__Host-${name}` : name;
}

/**
 * The value of a cookie in a request, or null. Two cookies of one name mean one
 * was set with another domain or path, so neither is trusted.
 */
export function cookieIn(request: Request, name: string): string | null {
  const start = `${fullName(request, name)}=`;
  const values = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(start))
    .map((cookie) => cookie.slice(start.length));
  return values.length === 1 ? values[0] : null;
}

/** The Set-Cookie header that gives the browser of a request a cookie for so many seconds. */
export function setCookie(request: Request, name: string, value: string, seconds: number): string {
  const secure = isSecure(request) ? "; Secure" : "";
  return `${fullName(request, name)}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure}`;
}

/** The Set-Cookie header that makes the browser of a request forget a cookie. */
export function forgetCookie(request: Request, name: string): string {
  return setCookie(request, name, "", 0);
}

/** A response with these Set-Cookie headers. */
export function withCookies(response: Response, cookies: readonly string[]): Response {
  if (cookies.length === 0) return response;
  const headers = new Headers(response.headers);
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
