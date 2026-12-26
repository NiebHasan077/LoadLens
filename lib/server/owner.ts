// The owner is one browser, known by an HttpOnly cookie that holds a random
// id. Saved planner data (H5) and the daily AI allowance (H7) are kept per
// owner. There are no accounts yet, so the id proves nothing about who sends it.
//
// On https the cookie carries the __Host- prefix (H18). Browsers accept such
// a cookie only from this host, with Secure, Path=/ and no Domain, so another
// site under the same parent domain cannot plant an id that LoadLens would
// then save the student's data under. Plain http, as in local development,
// keeps the plain name, because the prefix needs Secure.
//
// The cookie lasts a year. The planner-state route renews it on each visit,
// so it runs a year from the last visit, not the first, and saved data stays
// reachable for as long as the student keeps using LoadLens.

const OWNER_COOKIE = "loadlens_owner";
const SECURE_OWNER_COOKIE = `__Host-${OWNER_COOKIE}`;
const OWNER_PATTERN = /^[a-zA-Z0-9-]{16,64}$/;

export type Owner = {
  ownerId: string;
  /** The cookie to send back, or null when the browser already holds it and no renewal was asked for. */
  setCookie: string | null;
};

/** `renew` sends a valid cookie back with a fresh Max-Age. */
export function ownerFromRequest(request: Request, options: { renew?: boolean } = {}): Owner {
  const secure = new URL(request.url).protocol === "https:";
  const name = secure ? SECURE_OWNER_COOKIE : OWNER_COOKIE;
  const values = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(`${name}=`))
    .map((cookie) => cookie.slice(name.length + 1));
  // Two cookies of one name mean one was set with another domain or path, so
  // neither is trusted.
  const existing = values.length === 1 ? values[0] : undefined;
  const valid = existing !== undefined && OWNER_PATTERN.test(existing);
  const ownerId = valid ? existing : crypto.randomUUID();
  return {
    ownerId,
    // A missing cookie and a malformed one both get a new owner id, and the
    // browser must be told that id, or what is kept under it is lost.
    setCookie: valid && !options.renew
      ? null
      : `${name}=${ownerId}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`,
  };
}

/** `response`, carrying the owner cookie when the browser has to learn a new id. */
export function withOwnerCookie(response: Response, owner: Owner): Response {
  if (!owner.setCookie) return response;
  const headers = new Headers(response.headers);
  headers.append("Set-Cookie", owner.setCookie);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
