import {
  deletePlannerState,
  readPlannerState,
  writePlannerState,
  type PlannerStateScope,
} from "@/db/planner-state";

const MAX_PAYLOAD_BYTES = 250_000;
const scopes = new Set<PlannerStateScope>(["weekly", "courses"]);
const OWNER_COOKIE = "loadlens_owner";
const OWNER_PATTERN = /^[a-zA-Z0-9-]{16,64}$/;

function ownerFromRequest(request: Request) {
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
    // browser must be told that id, or the data saved under it is lost.
    setCookie: valid
      ? null
      : `${OWNER_COOKIE}=${ownerId}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure}`,
  };
}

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

function errorResponse(error: unknown) {
  const message = error instanceof Error
    ? error.message
    : "LoadLens could not access saved planner data.";
  return Response.json({ message }, { status: 500 });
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
    return errorResponse(error);
  }
}

export async function PUT(request: Request) {
  const scope = scopeFromRequest(request);
  if (!scope) {
    return Response.json({ message: "A valid planner scope is required." }, { status: 400 });
  }

  try {
    const owner = ownerFromRequest(request);
    const body = await request.text();
    if (new TextEncoder().encode(body).byteLength > MAX_PAYLOAD_BYTES) {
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
    return errorResponse(error);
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
    return errorResponse(error);
  }
}
