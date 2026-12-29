import "server-only";
import { existsSync } from "node:fs";
import { LedgerHttpError } from "../ledger-access";

export function agentEndpoint(path: "/chat" | "/model" = "/chat") {
  const url = URL.parse(
    process.env.MILO_AGENT_URL ||
      `http://127.0.0.1:${process.env.AGENT_PORT || "4111"}`
  );
  const compose =
    url?.origin === "http://agent-service:4111" && existsSync("/.dockerenv");
  if (
    !url ||
    url.username ||
    url.password ||
    !["http:", "https:"].includes(url.protocol) ||
    !(compose || ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))
  ) {
    throw new LedgerHttpError(
      503,
      "invalid_agent_url",
      "请使用本机的 Agent 服务地址。"
    );
  }
  return new URL(path, url);
}
