import { handleCanvasFeedRequest } from "@/lib/server/canvas-feed";

export function POST(request: Request) {
  return handleCanvasFeedRequest(request);
}
