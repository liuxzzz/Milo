import { modelResponse } from "@/server/services/model";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return modelResponse(request);
}

export const POST = GET;
export const PUT = GET;
