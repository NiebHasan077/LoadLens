import assert from "node:assert/strict";
import type { Page } from "playwright";

// A stand-in for Google's sign-in: the page where a student chooses an account,
// and the endpoint that exchanges the code from there for an ID token. It
// refuses what Google would refuse, so a test that signs in shows that LoadLens
// asks as Google's documentation says.

/** The settings of a LoadLens that students can sign in to. */
export const GOOGLE_SETTINGS = {
  GOOGLE_CLIENT_ID: "123-loadlens.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "a-secret-for-tests",
};

export const SIGN_IN_PAGE = "https://accounts.google.com/o/oauth2/v2/auth";
export const TOKENS = "https://oauth2.googleapis.com/token";

export const ZOE = { sub: "109876543210987654321", email: "zoë.šimić@school.example" };
export const SAM = { sub: "200000000000000000002", email: "sam@school.example" };

export type Student = { email?: string; sub: string };
type Claims = Record<string, unknown>;

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function idToken(claims: Claims) {
  return [base64url({ alg: "RS256", kid: "1", typ: "JWT" }), base64url(claims), "c2lnbmF0dXJl"].join(".");
}

/** `answers` changes what the token endpoint says, for the ID token's claims or for all of its answer. */
export function createGoogle(answers: { claims?: Claims; response?: () => Response | Promise<Response> } = {}) {
  const codes = new Map<string, { claims: Claims; redirectUri: string }>();
  let given = 0;
  /** What LoadLens has sent to the token endpoint. */
  const exchanges: URLSearchParams[] = [];

  /** The address that Google sends the browser back to. */
  function back(signInPage: string, answer: Record<string, string>) {
    const page = new URL(signInPage);
    assert.equal(page.origin + page.pathname, SIGN_IN_PAGE);
    const asked = Object.fromEntries(page.searchParams);
    const { nonce, redirect_uri: redirectUri, state, ...rest } = asked;
    assert.deepEqual(rest, {
      client_id: GOOGLE_SETTINGS.GOOGLE_CLIENT_ID,
      prompt: "select_account",
      response_type: "code",
      scope: "openid email",
    });
    const url = new URL(redirectUri);
    url.search = new URLSearchParams({ state, ...answer }).toString();
    return { nonce, redirectUri, url: url.href };
  }

  return {
    exchanges,
    /** The student chooses an account on Google's page, and is sent back to this address. */
    choose(signInPage: string, { email, sub }: Student) {
      given += 1;
      const code = `4/code-${given}`;
      const { nonce, redirectUri, url } = back(signInPage, { code, scope: "openid email", authuser: "0" });
      const now = Math.floor(Date.now() / 1_000);
      codes.set(code, {
        redirectUri,
        claims: {
          iss: "https://accounts.google.com",
          azp: GOOGLE_SETTINGS.GOOGLE_CLIENT_ID,
          aud: GOOGLE_SETTINGS.GOOGLE_CLIENT_ID,
          sub,
          ...(email !== undefined && { email, email_verified: true }),
          nonce,
          iat: now,
          exp: now + 3_600,
        },
      });
      return url;
    },
    /** The student chooses Cancel on Google's page. */
    cancel(signInPage: string) {
      return back(signInPage, { error: "access_denied" }).url;
    },
    /** Answers what LoadLens fetches. */
    async answer(input: unknown, init: RequestInit = {}): Promise<Response> {
      assert.equal(String(input), TOKENS);
      assert.equal(init.method, "POST");
      assert.equal(new Headers(init.headers).get("content-type"), "application/x-www-form-urlencoded");
      assert.equal(init.redirect, "manual", "no redirect may carry the client's secret elsewhere");
      assert.ok(init.signal, "a Google that does not answer may not hold the student for ever");
      const asked = new URLSearchParams(String(init.body));
      exchanges.push(asked);
      if (answers.response) return answers.response();
      const code = codes.get(asked.get("code") ?? "");
      codes.delete(asked.get("code") ?? "");
      const isRight = code !== undefined
        && asked.get("grant_type") === "authorization_code"
        && asked.get("redirect_uri") === code.redirectUri;
      const isClient = asked.get("client_id") === GOOGLE_SETTINGS.GOOGLE_CLIENT_ID
        && asked.get("client_secret") === GOOGLE_SETTINGS.GOOGLE_CLIENT_SECRET;
      if (!isClient) return Response.json({ error: "invalid_client" }, { status: 401 });
      if (!isRight) return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({
        access_token: "ya29.secret",
        expires_in: 3_599,
        id_token: idToken({ ...code.claims, ...answers.claims }),
        scope: "openid https://www.googleapis.com/auth/userinfo.email",
        token_type: "Bearer",
      });
    },
  };
}

/**
 * Shows `page` a page of this Google wherever LoadLens leads it to the real
 * one. Playwright's routes miss it, since the browser gets there by a redirect,
 * so this answers through the browser's own protocol.
 */
export async function showGoogleTo(page: Page, google: ReturnType<typeof createGoogle>, students: Student[]) {
  const network = await page.context().newCDPSession(page);
  network.on("Fetch.requestPaused", ({ request, requestId }) => {
    const links = [
      ...students.map((student) => [google.choose(request.url, student), `Continue as ${student.email}`]),
      [google.cancel(request.url), "Cancel"],
    ];
    const body = links.map(([url, text]) => `<p><a href="${url.replaceAll("&", "&amp;")}">${text}</a></p>`).join("");
    void network.send("Fetch.fulfillRequest", {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: "content-type", value: "text/html; charset=utf-8" }],
      body: Buffer.from(body).toString("base64"),
    });
  });
  await network.send("Fetch.enable", { patterns: [{ urlPattern: `${SIGN_IN_PAGE}*` }] });
}
