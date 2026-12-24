/** An answer that belongs to one student, so nothing on the way may keep it. */
export function jsonResponse(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}
