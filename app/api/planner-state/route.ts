import { deletePlannerState, readPlannerState, writePlannerState } from "@/db/planner-state";
import type { PlannerStateScope, Revision, SaveBasis } from "@/lib/loadlens/persistence";
import { ownerFromRequest } from "@/lib/server/owner";
import { readBodyText, REQUEST_BODY_LIMITS } from "@/lib/server/request-guards";
import { storageFailure } from "@/db/storage-error";

const scopes = new Set<PlannerStateScope>(["weekly", "courses"]);

function responseHeaders(setCookie: string | null) {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (setCookie) headers.set("Set-Cookie", setCookie);
  return headers;
}

function scopeFromRequest(request: Request) {
  const scope = new URL(request.url).searchParams.get("scope");
  return scope && scopes.has(scope as PlannerStateScope)
    ? scope as PlannerStateScope
    : null;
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
  const { replaces, revision } = value;
  if (!isRevision(revision) || revision.page === "") return null;
  if (replaces !== null && !isRevision(replaces)) return null;
  return { replaces, revision };
}

/** For a page that does not know what is stored now: another one saved it, or deleted what this one knew. */
function outdatedResponse(setCookie: string | null) {
  return Response.json(
    { message: "A newer version of this planner is saved." },
    { status: 409, headers: responseHeaders(setCookie) },
  );
}

/** A plain 500 for the browser. What went wrong goes to the server log only. */
function errorResponse(error: unknown, operation: "read" | "write" | "delete") {
  const failure = storageFailure("Planner state storage failed", error);
  console.warn(failure.message, { operation, ...failure.details });
  return Response.json(
    { message: "LoadLens could not access saved planner data." },
    { status: 500, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: Request) {
  const scope = scopeFromRequest(request);
  if (!scope) {
    return Response.json({ message: "A valid planner scope is required." }, { status: 400 });
  }

  try {
    const owner = ownerFromRequest(request, { renew: true });
    const row = await readPlannerState(owner.ownerId, scope);
    return Response.json(
      {
        state: row ? JSON.parse(row.payload) : null,
        schemaVersion: row?.schemaVersion ?? null,
        updatedAt: row?.updatedAt ?? null,
        revision: row?.revision ?? null,
      },
      { headers: responseHeaders(owner.setCookie) },
    );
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
    const owner = ownerFromRequest(request, { renew: true });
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

    const saved = await writePlannerState(
      owner.ownerId,
      scope,
      save.schemaVersion,
      JSON.stringify(save.state),
      basis,
    );
    if (!saved) return outdatedResponse(owner.setCookie);
    return Response.json({ saved: true }, { headers: responseHeaders(owner.setCookie) });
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
    const owner = ownerFromRequest(request, { renew: true });
    const body = await readBodyText(request, REQUEST_BODY_LIMITS.plannerReset);
    // A page whose plan did not load sends no body, and deletes what is there.
    const basis = body ? saveBasis(JSON.parse(body)) : null;
    if (body !== "" && !basis) {
      return Response.json({ message: "The reset is invalid." }, { status: 400 });
    }
    if (!await deletePlannerState(owner.ownerId, scope, basis)) {
      return outdatedResponse(owner.setCookie);
    }
    return new Response(null, {
      status: 204,
      headers: responseHeaders(owner.setCookie),
    });
  } catch (error) {
    if (error instanceof SyntaxError) {
      return Response.json({ message: "The reset must be valid JSON." }, { status: 400 });
    }
    return errorResponse(error, "delete");
  }
}
