import { callClaudeStructured } from "@/lib/server/ai-gateway";
import { handleCoachRequest } from "@/lib/server/coach-handler";

export async function POST(request: Request) {
  return handleCoachRequest(request, {
    callClaude: callClaudeStructured,
    env: process.env,
    warn: (message, details) => console.warn(message, details),
  });
}
