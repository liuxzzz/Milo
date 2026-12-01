import type { ServerResponse } from "node:http";

export const sendJson = (
  response: ServerResponse,
  statusCode: number,
  body: Record<string, string | undefined>
) => {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(body));
};
