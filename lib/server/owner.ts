// The owner is one browser, known by an HttpOnly cookie that holds a random
// id. Saved planner data (H5) and the daily AI allowance (H7) are kept per
// owner. There are no accounts yet, so the id proves nothing about who sends it.

export const OWNER_COOKIE = "loadlens_owner";
const OWNER_PATTERN = /^[a-zA-Z0-9-]{16,64}$/;

export type Owner = {
  ownerId: string;
  /** The cookie to send back, or null when the browser already holds it. */
  setCookie: string | null;
};

export function ownerFromRequest(request: Request): Owner {
  const cookieHeader = request.headers.get("cookie") ?? "";
  const existing = cookieHeader
    .split(";")
    .map((cookie) => cookie.trim().split("="))
    .find(([name]) => name === OWNER_COOKIE)?.[1];
  const valid = existing !== undefined && OWNER_PATTERN.test(existing);
  const ownerId = valid ? existing : crypto.randomUUID();
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return {
    ownerId,
    // A missing cookie and a malformed one both get a new owner id, and the
    // browser must be told that id, or what is kept under it is lost.
    setCookie: valid
      ? null
      : `${OWNER_COOKIE}=${ownerId}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure}`,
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
