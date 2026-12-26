// Asks Google who a student is, with OpenID Connect's code flow. The browser
// goes to Google, where the student chooses an account, and comes back with a
// code. The server exchanges the code for an ID token, which names the account.
//
// https://developers.google.com/identity/openid-connect/openid-connect
// (read on 2026-12-24). The token comes straight from Google over https and
// for the client's secret, so Google's documentation says that its signature
// needs no check. What it is for is checked all the same.

const SIGN_IN_PAGE = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKENS = "https://oauth2.googleapis.com/token";
const ISSUERS: unknown[] = ["https://accounts.google.com", "accounts.google.com"];
const TIMEOUT_MS = 10_000;

const PLACEHOLDERS = ["replace_with_your_google_client_id", "replace_with_your_google_client_secret"];

type Environment = Readonly<Record<string, string | undefined>>;

export type GoogleClient = { id: string; secret: string };
export type GoogleAccount = { id: string; email: string };

/** What a browser takes along to Google and back. */
export type Trip = {
  /** Google puts it into the ID token, so a token from another sign-in is of no use here. */
  nonce: string;
  redirectUri: string;
};

/** LoadLens as Google knows it, or null when the owner has set no client up. Then nobody can sign in. */
export function googleClient(env: Environment): GoogleClient | null {
  const id = env.GOOGLE_CLIENT_ID?.trim();
  const secret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!id || !secret || PLACEHOLDERS.includes(id) || PLACEHOLDERS.includes(secret)) return null;
  return { id, secret };
}

/** The page of Google where the student chooses an account. Google sends the browser back with `state`. */
export function googleSignInPage(client: GoogleClient, { nonce, redirectUri }: Trip, state: string): string {
  return `${SIGN_IN_PAGE}?${new URLSearchParams({
    client_id: client.id,
    nonce,
    // Always asks, since a student can have a school account too, or share the computer.
    prompt: "select_account",
    redirect_uri: redirectUri,
    response_type: "code",
    // The address tells the student's accounts apart on the page, and is not stored.
    scope: "openid email",
    state,
  })}`;
}

/** Why Google's answer names no account, in a code for the log. */
export class GoogleSignInError extends Error {
  override name = "GoogleSignInError";
}

/** The claims of an ID token (a JWT), whose middle part holds them as JSON. */
function claimsOf(idToken: unknown): Record<string, unknown> {
  try {
    const [, claims] = String(idToken).split(".");
    const bytes = Uint8Array.from(atob(claims.replace(/-/g, "+").replace(/_/g, "/")), (character) =>
      character.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
  } catch {
    throw new GoogleSignInError("id_token_unreadable");
  }
}

/** The account that the student has chosen, for the code that their browser brought back. */
export async function googleAccountFor(
  client: GoogleClient,
  code: string,
  { nonce, redirectUri }: Trip,
): Promise<GoogleAccount> {
  const response = await fetch(TOKENS, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: client.id,
      client_secret: client.secret,
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    }).toString(),
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const answer = await response.json().catch(() => null) as { error?: unknown; id_token?: unknown } | null;
  if (!response.ok) {
    // Google's codes are short words, such as invalid_client for a wrong secret.
    throw new GoogleSignInError(`google_refused ${response.status} ${String(answer?.error).slice(0, 40)}`);
  }

  const { aud, email, exp, iss, nonce: tokenNonce, sub } = claimsOf(answer?.id_token);
  const isForThisSignIn = ISSUERS.includes(iss)
    && aud === client.id
    && tokenNonce === nonce
    && typeof exp === "number" && exp * 1_000 > Date.now();
  if (!isForThisSignIn) throw new GoogleSignInError("id_token_not_for_this_sign_in");
  if (typeof sub !== "string" || sub === "") throw new GoogleSignInError("id_token_without_account");
  return { id: sub, email: typeof email === "string" ? email : "" };
}
