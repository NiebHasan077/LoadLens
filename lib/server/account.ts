import { accountFor, deleteAccount, endAllSignIns, keepSignIn } from "../../db/accounts.ts";
import { deleteCanvasLink } from "../../db/canvas-links.ts";
import { deletePlannerState, movePlans, replacePlan, savedPlans } from "../../db/planner-state.ts";
import { loadLensSettings } from "../../db/runtime-env.ts";
import { storageFailure } from "../../db/storage-error.ts";
import { isAccountAction, type AccountAction, type AccountState } from "../loadlens/account.ts";
import { isPlannerStateScope } from "../loadlens/persistence.ts";
import { limitRequestRate } from "./ai-rate-limit.ts";
import { moveCanvasLink } from "./canvas-feed.ts";
import { cookieIn, forgetCookie, setCookie, withCookies } from "./cookies.ts";
import { googleAccountFor, googleClient, googleSignInPage, GoogleSignInError } from "./google.ts";
import { browserOf } from "./owner.ts";
import { crossSiteRefusal, readBodyText, REQUEST_BODY_LIMITS } from "./request-guards.ts";
import {
  accountOf,
  endedSignInCookie,
  hashOf,
  randomToken,
  signInCookie,
  signInOf,
  signOut,
} from "./sign-in.ts";

// What a student does about an account (P12): signing in with Google, signing
// out, deleting it, and settling which plan it keeps. Each is a form of the
// page, and the answer sends the browser on: to Google, or back to the page,
// which then shows how things stand.

/** Where Google sends the browser back to. The owner of LoadLens registers this address with Google. */
const CALLBACK = "/api/account/callback";

/**
 * What a browser takes along to Google. Only a browser that comes back with the
 * same state is signed in, so nobody can sign a student in to an account of
 * theirs by sending them a link.
 */
const TRIP_COOKIE = "loadlens_to_google";
const TRIP_SECONDS = 600;

/** Where a browser goes that has just been signed in, on its way to the page. */
const ARRIVED = "/api/account/arrived";

/** Many students can share the address of their campus. Each sign-in costs a request to Google. */
export const SIGN_INS_PER_MINUTE = 30;

type Environment = Readonly<Record<string, string | undefined>>;

function logFailure(subject: string, error: unknown) {
  if (error instanceof GoogleSignInError) {
    console.warn(subject, { reason: error.message });
    return;
  }
  const failure = storageFailure(subject, error);
  console.warn(failure.message, failure.details);
}

function sendTo(location: string, cookies: readonly string[]) {
  return withCookies(
    new Response(null, { status: 303, headers: { "cache-control": "no-store", location } }),
    cookies,
  );
}

/** Back to the page, which tells the student when something failed. */
function toPage(cookies: readonly string[] = [], failed?: AccountAction) {
  return sendTo(failed ? `/?failed=${failed}` : "/", cookies);
}

const redirectUriOf = (request: Request) => new URL(CALLBACK, request.url).href;

function toGoogle(request: Request, env: Environment) {
  const client = googleClient(env);
  if (!client) return toPage([], "sign-in");
  const [state, nonce] = [randomToken(), randomToken()];
  return sendTo(
    googleSignInPage(client, { nonce, redirectUri: redirectUriOf(request) }, state),
    [setCookie(request, TRIP_COOKIE, `${state}.${nonce}`, TRIP_SECONDS)],
  );
}

const NO_SUCH_FORM = "LoadLens has no such form.";

function unknownForm() {
  return Response.json({ message: NO_SUCH_FORM }, { status: 400 });
}

/** Does what one of the page's forms asks for. */
export async function handleAccountAction(request: Request, env: Environment = loadLensSettings()): Promise<Response> {
  const crossSite = crossSiteRefusal(request);
  if (crossSite) return crossSite;
  const body = await readBodyText(request, REQUEST_BODY_LIMITS.account, NO_SUCH_FORM);
  if (typeof body !== "string") return body;
  const form = new URLSearchParams(body);
  const action = form.get("action");
  if (!isAccountAction(action)) return unknownForm();
  if (action === "sign-in") return toGoogle(request, env);

  try {
    const account = await accountOf(request);
    if (action === "use-browser-plan" || action === "delete-browser-plan") {
      const planner = form.get("planner");
      if (!isPlannerStateScope(planner)) return unknownForm();
      const { ownerId: browser } = browserOf(request);
      if (account && action === "use-browser-plan") await replacePlan(browser, account.ownerId, planner);
      if (account && action === "delete-browser-plan") await deletePlannerState(browser, planner, null);
      return toPage();
    }
    if (action === "sign-out") await signOut(request);
    if (account && action === "sign-out-everywhere") await endAllSignIns(account);
    if (account && action === "delete-account") {
      // One that failed to move into the account would be this browser's again.
      await deleteCanvasLink(browserOf(request).ownerId);
      await deleteAccount(account);
    }
    return toPage([endedSignInCookie(request)]);
  } catch (error) {
    logFailure(`Account action ${action} failed`, error);
    // Without its cookie this browser is signed out, whatever became of the sign-in.
    return action === "sign-out" ? toPage([endedSignInCookie(request)]) : toPage([], action);
  }
}

/**
 * Moves what the browser has saved into an account. A plan that the account has
 * one of its own for stays with the browser, and the page then offers it
 * (AccountState.browserPlans). So does what fails to move.
 */
async function bringAlong(request: Request, to: string, env: Environment) {
  const { ownerId: browser } = browserOf(request);
  const failed = (error: unknown) => logFailure("Moving what a browser saved into an account failed", error);
  await movePlans(browser, to).catch(failed);
  await moveCanvasLink(browser, to, env).catch(failed);
}

/** Signs in a browser that comes back from Google. */
export async function handleReturnFromGoogle(request: Request, env: Environment = loadLensSettings()): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const tripEnds = forgetCookie(request, TRIP_COOKIE);
  const refusal = query.get("error");
  // The student chose Cancel there.
  if (refusal === "access_denied") return toPage([tripEnds]);

  try {
    if (refusal) throw new GoogleSignInError(`google_answered ${refusal.slice(0, 40)}`);
    const client = googleClient(env);
    const code = query.get("code");
    const [state, nonce] = (cookieIn(request, TRIP_COOKIE) ?? "").split(".");
    if (!client || !code || !nonce || query.get("state") !== state) {
      throw new GoogleSignInError("not_begun_in_this_browser");
    }
    const limited = await limitRequestRate(request, { env }, {
      kind: "sign-in",
      name: "Sign-in rate limit",
      perMinute: SIGN_INS_PER_MINUTE,
      refusal: "Too many sign-ins came from this network just now.",
    });
    if (limited) return toPage([tripEnds], "sign-in");

    const { email, id } = await googleAccountFor(client, code, { nonce, redirectUri: redirectUriOf(request) });
    const account = await accountFor(id);
    const token = randomToken();
    await signOut(request);
    await keepSignIn(await hashOf(token), account);
    return sendTo(ARRIVED, [tripEnds, signInCookie(request, { email, token })]);
  } catch (error) {
    logFailure("Signing in with Google failed", error);
    return toPage([tripEnds], "sign-in");
  }
}

const LOOKUP_FAILED = "Looking an account up failed";

/**
 * Brings along what a browser has saved, once it is signed in, and sends it on
 * to the page. That it asks shows that the sign-in has reached it. Before, the
 * answer could still get lost, and the student would find their plans gone.
 */
export async function handleArrival(request: Request, env: Environment = loadLensSettings()): Promise<Response> {
  try {
    const account = await accountOf(request);
    if (account) await bringAlong(request, account.ownerId, env);
  } catch (error) {
    logFailure(LOOKUP_FAILED, error);
  }
  return toPage();
}

/** What the page shows about the account of the browser that asks. It sets no cookie (app/api/opening/route.ts). */
export async function accountState(request: Request, env: Environment = loadLensSettings()): Promise<AccountState> {
  const state: AccountState = { browserPlans: {}, canSignIn: googleClient(env) !== null, email: null };
  const signIn = signInOf(request);
  if (!signIn) return state;
  try {
    if (!await accountOf(request)) return state;
    return { ...state, browserPlans: await savedPlans(browserOf(request).ownerId), email: signIn.email };
  } catch (error) {
    // The planners do not load then either, and say so.
    logFailure(LOOKUP_FAILED, error);
    return { ...state, email: signIn.email };
  }
}
