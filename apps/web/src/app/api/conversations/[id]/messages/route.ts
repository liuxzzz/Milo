import {
  answerInConversation,
  conversationRequest,
} from "@/server/services/conversations";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  return conversationRequest(request, async () => {
    const { id } = await context.params;
    return answerInConversation(id, request);
  });
}
