import {
  conversationDetail,
  conversationRequest,
} from "@/server/services/conversations";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  return conversationRequest(request, async () => {
    const { id } = await context.params;
    return conversationDetail(id, request);
  });
}
