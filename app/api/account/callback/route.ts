import { handleReturnFromGoogle } from "@/lib/server/account";

export function GET(request: Request) {
  return handleReturnFromGoogle(request);
}
