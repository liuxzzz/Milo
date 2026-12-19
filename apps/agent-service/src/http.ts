import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { HealthResponse } from "@milo/domain";

import { type ChatDependencies, handleChat } from "./chat-http.js";
import { handleModel, type ModelDependencies } from "./model-http.js";
import { sendJson } from "./responses.js";

interface HealthDependencies extends ChatDependencies, ModelDependencies {
  checkReady: () => Promise<boolean>;
}

const sendHealth = (response: ServerResponse, available: boolean) => {
  const body = {
    service: "agent-service",
    status: available ? "ok" : "unavailable",
    timestamp: new Date().toISOString(),
  } satisfies HealthResponse;
  sendJson(response, available ? 200 : 503, body);
};

const handleRequest = async (
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: HealthDependencies
) => {
  const path = request.url?.split("?")[0];

  if (path === "/model") {
    return handleModel(request, response, dependencies);
  }

  if (path === "/chat") {
    return handleChat(request, response, dependencies);
  }

  if (path !== "/health/live" && path !== "/health/ready") {
    sendJson(response, 404, { error: "not_found" });
    return;
  }

  if (request.method !== "GET") {
    response.setHeader("allow", "GET");
    sendJson(response, 405, { error: "method_not_allowed" });
    return;
  }

  if (path === "/health/live") {
    sendHealth(response, true);
    return;
  }

  try {
    const ready = await dependencies.checkReady();
    sendHealth(response, ready);
  } catch {
    sendHealth(response, false);
  }
};

export const createHealthServer = (dependencies: HealthDependencies) => {
  const server = createServer((request, response) => {
    handleRequest(request, response, dependencies).catch(() => {
      if (response.headersSent) {
        response.destroy();
      } else {
        sendJson(response, 500, { error: "internal_error" });
      }
    });
  });

  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return server;
};
