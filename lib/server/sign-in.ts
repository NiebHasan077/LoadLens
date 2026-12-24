import { endSignIn, signedInAccount, type Account } from "../../db/accounts.ts";
import { cookieIn, forgetCookie, setCookie } from "./cookies.ts";

// A browser that is signed in to an account holds a random token in a cookie,
// and the database holds the token's hash (db/accounts.ts). So the token works
// until the student signs out, here or everywhere, or for a year after their
// last visit.
//
// The cookie also holds the address of the student's Google account, to tell
// them which one it is. It is nowhere else, and nothing but this browser's own
// page ever shows it.

const COOKIE = "loadlens_sign_in";
const TOKEN_BYTES = 32;
const YEAR_SECONDS = 31_536_000;

/** What the cookie of a browser says. Only the token shows that it is true. */
export type SignIn = { token: string; email: string };

/** Text that nobody can guess, in characters that a cookie and a URL take. */
export function randomToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)), (byte) =>
    byte.toString(16).padStart(2, "0")).join("");
}

/** What the database holds of a token. */
export async function hashOf(token: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function signInOf(request: Request): SignIn | null {
  const [, token, email] = /^([0-9a-f]{64})\.(.*)$/.exec(cookieIn(request, COOKIE) ?? "") ?? [];
  if (!token) return null;
  try {
    return { token, email: decodeURIComponent(email) };
  } catch {
    return null;
  }
}

/** The account that the browser of a request is signed in to, or null. */
export async function accountOf(request: Request): Promise<Account | null> {
  const signIn = signInOf(request);
  return signIn && signedInAccount(await hashOf(signIn.token));
}

/** Signs the browser of a request out. The browser must forget its cookie too (endedSignInCookie). */
export async function signOut(request: Request): Promise<void> {
  const signIn = signInOf(request);
  if (signIn) await endSignIn(await hashOf(signIn.token));
}

export function signInCookie(request: Request, { email, token }: SignIn): string {
  return setCookie(request, COOKIE, `${token}.${encodeURIComponent(email)}`, YEAR_SECONDS);
}

export function endedSignInCookie(request: Request): string {
  return forgetCookie(request, COOKIE);
}
