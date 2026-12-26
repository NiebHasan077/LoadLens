import { handleAccountAction } from "@/lib/server/account";

export function POST(request: Request) {
  return handleAccountAction(request);
}
