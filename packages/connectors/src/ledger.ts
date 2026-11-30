import {
  type CallToolResult,
  Client,
  SdkHttpError,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import { readLedgerSnapshot } from "./ledger-data.js";

export const ledgerMcpEndpoint = "https://tzzb.10jqka.com.cn/mcp";

export class LedgerConnectionError extends Error {
  readonly unauthorized: boolean;

  constructor(unauthorized: boolean) {
    super(unauthorized ? "投资记账本需要重新授权" : "无法取得完整持仓");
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

/** Only the three read tools used by readLedgerSnapshot can be invoked here. */
export async function fetchLedgerHoldings(
  accessToken: string,
  request = fetch
) {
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
    return await readLedgerSnapshot(async (name, args) =>
      readResult(
        await client.callTool(
          { name, arguments: args },
          { signal: deadline, timeout: 25_000 }
        )
      )
    );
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
