import "server-only";
import { timingSafeEqual } from "node:crypto";

export function authorizedAgent(request: Request) {
  const token = process.env.MILO_CHAT_TOKEN;
  if (!token?.trim()) {
    return false;
  }
  const provided = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${token}`);
  return (
    provided.length === expected.length && timingSafeEqual(provided, expected)
  );
}
