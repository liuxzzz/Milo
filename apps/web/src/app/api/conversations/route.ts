import {
  conversationRequest,
  directory,
  newConversation,
} from "@/server/services/conversations";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function GET(request: Request) {
  return conversationRequest(request, directory);
}
export function POST(request: Request) {
  return conversationRequest(request, () => newConversation(request));
}
