import { jsonResponse } from "../lib/server/json-response.ts";
import { refusal } from "../lib/server/request-guards.ts";

/** What a file in app/api/ exports: a function for each way of asking that it answers, such as GET. */
export type Route = Partial<Record<string, (request: Request) => Response | Promise<Response>>>;

/** Where in the code an error came from, without its message, which can hold what a student wrote. */
function placesOf(error: Error) {
  return error.stack?.replace(error.message, "").match(/^\s+at .+$/gm)?.slice(0, 5);
}

/**
 * Answers a request with the file that lies at its address, such as
 * app/api/opening/route.ts for /api/opening. `routes` holds these files by their
 * paths from this folder.
 */
export async function answerApi(request: Request, routes: Record<string, Route>): Promise<Response> {
  const route = routes[`../app${new URL(request.url).pathname}/route.ts`];
  if (!route) {
    return refusal(404, { code: "not_found", message: "LoadLens has nothing at this address.", retryable: false });
  }
  const answer = route[request.method];
  if (!answer) {
    const response = refusal(405, {
      code: "method_not_allowed",
      message: "LoadLens does not take this kind of request here.",
      retryable: false,
    });
    response.headers.set("Allow", Object.keys(route).join(", "));
    return response;
  }
  try {
    return await answer(request);
  } catch (error) {
    console.error("An answer failed", error instanceof Error
      ? { errorType: error.name, where: placesOf(error) }
      : { errorType: typeof error });
    return jsonResponse(
      { type: "error", code: "failed", message: "LoadLens could not answer. Try again.", retryable: true },
      500,
    );
  }
}
