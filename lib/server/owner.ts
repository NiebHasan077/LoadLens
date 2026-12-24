import { signedInAccount } from "../../db/accounts.ts";
import { cookieIn, setCookie, withCookies } from "./cookies.ts";
import { endedSignInCookie, hashOf, signInCookie, signInOf } from "./sign-in.ts";

// Whom saved plans, a Canvas link and the daily AI allowance belong to: the
// account that a browser is signed in to (P12) or, without one, the browser
// itself, which an HttpOnly cookie with a random id tells from others. That id
// proves nothing about who sends it.
//
// Both cookies last a year (lib/server/cookies.ts). The planner-state route
// renews the one that counts on each visit, so it runs a year from the last
// visit, not the first, and saved data stays reachable for as long as the
// student keeps using LoadLens.

const OWNER_COOKIE = "loadlens_owner";
/** The id of an account has a colon (db/accounts.ts), so no cookie can name one. */
const OWNER_PATTERN = /^[a-zA-Z0-9-]{16,64}$/;
const YEAR_SECONDS = 31_536_000;

export type Owner = {
  ownerId: string;
  /** What the browser has to learn or forget, as Set-Cookie headers. */
  cookies: string[];
};

type Options = {
  /** Sends a cookie that the browser holds back to it with a fresh Max-Age. */
  renew?: boolean;
};

/** The id in the browser's cookie. Null when it has none, or a malformed one. */
function browserIdIn(request: Request): string | null {
  const id = cookieIn(request, OWNER_COOKIE);
  return id !== null && OWNER_PATTERN.test(id) ? id : null;
}

/** Whether a browser says nothing about who it is. After its first load only one that keeps no cookies does that. */
export function isUnknown(request: Request): boolean {
  return browserIdIn(request) === null && signInOf(request) === null;
}

/** The browser itself, whether or not it is signed in. */
export function browserOf(request: Request, { renew = false }: Options = {}): Owner {
  const existing = browserIdIn(request);
  // The browser must be told a new id, or what is kept under it is lost.
  const ownerId = existing ?? crypto.randomUUID();
  return {
    ownerId,
    cookies: existing && !renew ? [] : [setCookie(request, OWNER_COOKIE, ownerId, YEAR_SECONDS)],
  };
}

/** The account that the browser is signed in to, or the browser itself. */
export async function ownerOf(request: Request, options: Options = {}): Promise<Owner> {
  const signIn = signInOf(request);
  if (!signIn) return browserOf(request, options);
  const account = await signedInAccount(await hashOf(signIn.token));
  if (account) {
    return { ownerId: account.ownerId, cookies: options.renew ? [signInCookie(request, signIn)] : [] };
  }
  // Signed out from another browser, or not seen for a year.
  const browser = browserOf(request, options);
  return { ...browser, cookies: [...browser.cookies, endedSignInCookie(request)] };
}

/**
 * Tells owners apart for a page, which must not learn their ids: whoever has the
 * id of a browser can open its plans. A page gives the mark back with each save,
 * so that a plan never lands with an owner whom the page was not opened for.
 */
export async function ownerMark({ ownerId }: Owner): Promise<string> {
  return (await hashOf(ownerId)).slice(0, 16);
}

/** `response`, with what the browser has to learn or forget about its owner. */
export function withOwnerCookies(response: Response, owner: Owner): Response {
  return withCookies(response, owner.cookies);
}
