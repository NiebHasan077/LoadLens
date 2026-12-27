import { handleArrival } from "@/lib/server/account";

export function GET(request: Request) {
  return handleArrival(request);
}
