import {
  deletePlannerState,
  readPlannerState,
  writePlannerState,
  type PlannerStateScope,
} from "@/db/planner-state";
import { ownerFromRequest } from "@/lib/server/owner";
import { readBodyText, REQUEST_BODY_LIMITS } from "@/lib/server/request-guards";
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

/** A plain 500 for the browser. What went wrong goes to the server log only. */
function errorResponse(error: unknown, operation: "read" | "write" | "delete") {
  console.warn("Planner state storage failed", {
    operation,
    errorType: error instanceof Error ? error.name : typeof error,
    reason: error instanceof Error ? error.message : String(error),
  });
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
    const owner = ownerFromRequest(request);
    const row = await readPlannerState(owner.ownerId, scope);
    return Response.json(
      {
        state: row ? JSON.parse(row.payload) : null,
        schemaVersion: row?.schema_version ?? null,
        updatedAt: row?.updated_at ?? null,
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
    const owner = ownerFromRequest(request);
    const body = await readBodyText(request, REQUEST_BODY_LIMITS.plannerState);
    if (body === null) {
      return Response.json({ message: "Planner state is too large to save." }, { status: 413 });
    }
    const parsed = JSON.parse(body) as { schemaVersion?: unknown; state?: unknown };
    if (
      parsed.schemaVersion !== 1 ||
      !parsed.state ||
      typeof parsed.state !== "object" ||
      Array.isArray(parsed.state)
    ) {
      return Response.json({ message: "Planner state is invalid." }, { status: 400 });
    }

    const row = await writePlannerState(
      owner.ownerId,
      scope,
      parsed.schemaVersion,
      JSON.stringify(parsed.state),
    );
    return Response.json(
      { saved: true, updatedAt: row?.updated_at ?? null },
      { headers: responseHeaders(owner.setCookie) },
    );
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
    const owner = ownerFromRequest(request);
    await deletePlannerState(owner.ownerId, scope);
    return new Response(null, {
      status: 204,
      headers: responseHeaders(owner.setCookie),
    });
  } catch (error) {
    return errorResponse(error, "delete");
  }
}
