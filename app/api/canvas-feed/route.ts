import {
  handleCanvasDisconnect,
  handleCanvasFeedRequest,
  handleCanvasState,
} from "@/lib/server/canvas-feed";

export function GET(request: Request) {
  return handleCanvasState(request);
}

export function POST(request: Request) {
  return handleCanvasFeedRequest(request);
}

export function DELETE(request: Request) {
  return handleCanvasDisconnect(request);
}
