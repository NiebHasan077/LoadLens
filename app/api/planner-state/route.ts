import { deletePlannerState, readPlannerState, writePlannerState } from "@/db/planner-state";
import {
  isPlannerStateScope,
  type PlannerStateScope,
  type Revision,
  type SaveBasis,
} from "@/lib/loadlens/persistence";
import { isUnknown, ownerMark, ownerOf, withOwnerCookies } from "@/lib/server/owner";
import { readBodyText, REQUEST_BODY_LIMITS } from "@/lib/server/request-guards";
import { storageFailure } from "@/db/storage-error";

const NO_STORE = { "Cache-Control": "no-store" };

function scopeFromRequest(request: Request): PlannerStateScope | null {
  const scope = new URL(request.url).searchParams.get("scope");
  return isPlannerStateScope(scope) ? scope : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isRevision(value: unknown): value is Revision {
  return isRecord(value)
    && typeof value.page === "string" && value.page.length <= 64
    && Number.isSafeInteger(value.save) && Number(value.save) >= 0;
}

/** What a request says it is and replaces, or null when it does not say so clearly. */
function saveBasis(value: unknown): SaveBasis | null {
  if (!isRecord(value)) return null;
  const { owner, replaces, revision } = value;
  if (typeof owner !== "string") return null;
  if (!isRevision(revision) || revision.page === "") return null;
  if (replaces !== null && !isRevision(replaces)) return null;
  return { owner, replaces, revision };
}

/**
 * For a page that does not know what is stored now: another one saved it or
 * deleted what this one knew, or the browser has signed in or out since.
 */
function outdatedResponse() {
  return Response.json(
    { message: "A newer version of this planner is saved." },
    { status: 409, headers: NO_STORE },
  );
}

/**
 * For a page that has loaded, in a browser that did not keep the cookie it got
 * with that. Whatever is saved for such a browser, nobody finds again.
 */
function noCookiesResponse() {
  return Response.json(
    { message: "This browser keeps no cookies, so LoadLens cannot save anything for it." },
    { status: 400, headers: NO_STORE },
  );
}

/** A plain 500 for the browser. What went wrong goes to the server log only. */
function errorResponse(error: unknown, operation: "read" | "write" | "delete") {
  const failure = storageFailure("Planner state storage failed", error);
  console.warn(failure.message, { operation, ...failure.details });
  return Response.json(
    { message: "LoadLens could not access saved planner data." },
    { status: 500, headers: NO_STORE },
  );
}

export async function GET(request: Request) {
  const scope = scopeFromRequest(request);
  if (!scope) {
    return Response.json({ message: "A valid planner scope is required." }, { status: 400 });
  }

  try {
    const owner = await ownerOf(request, { renew: true });
    const row = await readPlannerState(owner.ownerId, scope);
    return withOwnerCookies(Response.json(
      {
        owner: await ownerMark(owner),
        state: row ? JSON.parse(row.payload) : null,
        schemaVersion: row?.schemaVersion ?? null,
        updatedAt: row?.updatedAt ?? null,
        revision: row?.revision ?? null,
      },
      { headers: NO_STORE },
    ), owner);
  } catch (error) {
    return errorResponse(error, "read");
  }
}

export async function PUT(request: Request) {
  const scope = scopeFromRequest(request);
  if (!scope) {
    return Response.json({ message: "A valid planner scope is required." }, { status: 400 });
  }

  try {
    const owner = await ownerOf(request, { renew: true });
    let body: string | null;
    try {
      body = await readBodyText(request, REQUEST_BODY_LIMITS.plannerState);
    } catch {
      // The upload broke off, usually because the browser went away. Nothing
      // was stored, and storage did not fail.
      return Response.json({ message: "Planner state did not arrive in full." }, { status: 400 });
    }
    if (body === null) {
      return Response.json({ message: "Planner state is too large to save." }, { status: 413 });
    }
    const save: unknown = JSON.parse(body);
    const basis = saveBasis(save);
    if (!isRecord(save) || !basis || save.schemaVersion !== 1 || !isRecord(save.state)) {
      return Response.json({ message: "Planner state is invalid." }, { status: 400 });
    }
    if (isUnknown(request)) return noCookiesResponse();

    const saved = basis.owner === await ownerMark(owner) && await writePlannerState(
      owner.ownerId,
      scope,
      save.schemaVersion,
      JSON.stringify(save.state),
      basis,
    );
    const answer = saved ? Response.json({ saved: true }, { headers: NO_STORE }) : outdatedResponse();
    return withOwnerCookies(answer, owner);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return Response.json({ message: "Planner state must be valid JSON." }, { status: 400 });
    }
    return errorResponse(error, "write");
  }
}

export async function DELETE(request: Request) {
  const scope = scopeFromRequest(request);
  if (!scope) {
    return Response.json({ message: "A valid planner scope is required." }, { status: 400 });
  }

  try {
    const owner = await ownerOf(request, { renew: true });
    const body = await readBodyText(request, REQUEST_BODY_LIMITS.plannerReset);
    // A page whose plan did not load sends no body, and deletes what is there.
    const basis = body ? saveBasis(JSON.parse(body)) : null;
    if (body !== "" && !basis) {
      return Response.json({ message: "The reset is invalid." }, { status: 400 });
    }
    if (basis && isUnknown(request)) return noCookiesResponse();
    const deleted = (!basis || basis.owner === await ownerMark(owner))
      && await deletePlannerState(owner.ownerId, scope, basis);
    const answer = deleted ? new Response(null, { status: 204, headers: NO_STORE }) : outdatedResponse();
    return withOwnerCookies(answer, owner);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return Response.json({ message: "The reset must be valid JSON." }, { status: 400 });
    }
    return errorResponse(error, "delete");
  }
}
