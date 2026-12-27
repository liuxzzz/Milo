import {
  type CallToolResult,
  Client,
  SdkHttpError,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import { readLedgerSnapshot } from "./ledger-data.js";
import { readThsMonth } from "./ths-history.js";

export { monthEnd } from "./ths-history.js";

export const ledgerMcpEndpoint = "https://tzzb.10jqka.com.cn/mcp";

export class LedgerConnectionError extends Error {
  readonly unauthorized: boolean;

  constructor(unauthorized: boolean) {
    super(unauthorized ? "投资记账本需要重新授权" : "无法取得完整账本数据");
    this.unauthorized = unauthorized;
  }
}

function readResult(result: CallToolResult): unknown {
  if (result.isError) {
    throw new LedgerConnectionError(false);
  }
  if (
    result.structuredContent !== undefined &&
    result.structuredContent !== null
  ) {
    return result.structuredContent;
  }
  const parts = result.content.filter((part) => part.type === "text");
  return JSON.parse(parts.map((part) => part.text).join("\n"));
}

interface Session {
  client: Client;
  deadline: AbortSignal;
}

async function withLedger<T>(
  accessToken: string,
  request: typeof fetch,
  run: (session: Session) => Promise<T>
): Promise<T> {
  const deadline = AbortSignal.timeout(120_000);
  const transport = new StreamableHTTPClientTransport(
    new URL(ledgerMcpEndpoint),
    {
      fetch: (input, init) => {
        const limit =
          init?.method === "DELETE" ? AbortSignal.timeout(2500) : deadline;
        const signal = init?.signal
          ? AbortSignal.any([init.signal, limit])
          : limit;
        return request(input, { ...init, signal });
      },
      requestInit: {
        cache: "no-store",
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    }
  );
  const client = new Client({ name: "milo-holdings", version: "1.0" });
  try {
    await client.connect(transport, { signal: deadline, timeout: 20_000 });
    return await run({ client, deadline });
  } catch (error) {
    // biome-ignore lint/style/useErrorCause: Provider errors can contain credentials and private account data.
    throw new LedgerConnectionError(
      error instanceof UnauthorizedError ||
        (error instanceof SdkHttpError && [401, 403].includes(error.status))
    );
  } finally {
    if (transport.sessionId) {
      // Legacy servers may not implement DELETE. Always release the local transport.
      await transport.terminateSession().catch(() => undefined);
    }
    await client.close();
  }
}

function invoke({ client, deadline }: Session) {
  return async (name: string, args: Record<string, string>) =>
    readResult(
      await client.callTool(
        { name, arguments: args },
        { signal: deadline, timeout: 25_000 }
      )
    );
}

export function fetchLedgerHoldings(accessToken: string, request = fetch) {
  return withLedger(accessToken, request, (session) =>
    readLedgerSnapshot(invoke(session))
  );
}

interface LedgerTool {
  name: string;
  parameters: { name: string; type: string; required: boolean }[];
}

function parameterType(definition: unknown) {
  return definition &&
    typeof definition === "object" &&
    "type" in definition &&
    typeof definition.type === "string"
    ? definition.type
    : "unknown";
}

// This diagnostic never calls a tool or returns provider examples/defaults.
export function listLedgerTools(accessToken: string, request = fetch) {
  return withLedger(accessToken, request, async ({ client, deadline }) => {
    // With no cursor SDK 2.4 walks all pages, with a bounded page count.
    const { tools } = await client.listTools(undefined, {
      signal: deadline,
      timeout: 25_000,
    });
    return tools.map(
      ({ name, inputSchema }): LedgerTool => ({
        name,
        parameters: Object.entries(inputSchema.properties ?? {}).map(
          ([key, definition]) => ({
            name: key,
            type: parameterType(definition),
            required: inputSchema.required?.includes(key) ?? false,
          })
        ),
      })
    );
  });
}

export function fetchThsMonth(
  accessToken: string,
  month: string,
  now: Date,
  request = fetch
) {
  return withLedger(accessToken, request, (session) =>
    readThsMonth(month, now, invoke(session))
  );
}
