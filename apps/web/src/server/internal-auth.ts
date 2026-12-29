import "server-only";
import { timingSafeEqual } from "node:crypto";

// Match the Agent configuration parser in both directions.
export function agentToken() {
  return process.env.MILO_CHAT_TOKEN?.trim();
}

export function authorizedAgent(request: Request) {
  const token = agentToken();
  if (!token) {
    return false;
  }
  const provided = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${token}`);
  return (
    provided.length === expected.length && timingSafeEqual(provided, expected)
  );
}
