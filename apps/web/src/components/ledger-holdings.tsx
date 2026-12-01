"use client";

import {
  type LedgerAccount,
  type LedgerAccountList,
  ledgerAccountListSchema,
} from "@milo/contracts";
import { matchHoldingIssuer } from "@milo/domain";
import { ChevronDown, Download, ExternalLink, RefreshCw } from "lucide-react";
import {
  type MouseEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { OpenIssuerThesis } from "@/components/issuer-picker";
import type { StartMandate } from "@/components/mandate-form";
import { PortfolioBreakdown } from "@/components/portfolio-breakdown";
import { Button } from "@/components/ui/button";

type Operation = "read" | "import";
const operations = {
  read: {
    url: "/api/ledger/accounts",
    method: "GET",
    error: "读取持仓失败，请重试。",
  },
  import: {
    url: "/api/ledger/import",
    method: "POST",
    error: "导入失败，请稍后重试。",
  },
};

interface LedgerError {
  message: string;
  needsConnection?: boolean;
}

const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "medium",
});

const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const phoneAuthorizationHint =
  "请先在运行 Milo 的电脑上连接投资记账本，再用手机刷新持仓。";
const resumeImportKey = "milo.ledger.resumeHoldingsImport";

function rememberImport() {
  try {
    sessionStorage.setItem(resumeImportKey, "1");
  } catch {
    // The user can still import manually if browser storage is unavailable.
  }
}

function takeImportIntent() {
  try {
    const pending = sessionStorage.getItem(resumeImportKey) === "1";
    sessionStorage.removeItem(resumeImportKey);
    return pending;
  } catch {
    return false;
  }
}

function getLedgerError(body: unknown, fallback: string): LedgerError {
  if (
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    typeof body.error === "object" &&
    body.error !== null &&
    "message" in body.error &&
    typeof body.error.message === "string"
  ) {
    return {
      message: body.error.message,
      needsConnection:
        "code" in body.error && body.error.code === "ledger_unauthorized",
    };
  }
  return { message: fallback };
}

function HoldingRow({
  account,
  holding,
  onTrack,
  onThesis,
}: {
  account: LedgerAccount;
  holding: LedgerAccount["holdings"][number];
  onTrack: StartMandate;
  onThesis: OpenIssuerThesis;
}) {
  const issuer = matchHoldingIssuer(account, holding);
  const viewThesis = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (issuer) {
        onThesis(issuer, event.currentTarget);
      }
    },
    [issuer, onThesis]
  );
  const start = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      onTrack(
        {
          name: holding.name,
          symbol: holding.symbol,
          issuer,
        },
        event.currentTarget
      );
    },
    [issuer, holding, onTrack]
  );

  return (
    <tr className="border-border border-b align-top last:border-0">
      <th className="py-3 pr-2 font-medium wrap-anywhere" scope="row">
        <span className="block">{holding.name ?? "—"}</span>
        <span className="text-muted-foreground font-mono text-xs">
          {holding.symbol}
        </span>
        <Button
          aria-label={`从 ${holding.name ?? holding.symbol} 发起跟踪委托`}
          className="mt-1 block h-auto min-h-11 max-w-full px-1 text-left wrap-anywhere whitespace-normal underline underline-offset-4"
          onClick={start}
          type="button"
          variant="link"
        >
          发起跟踪
        </Button>
        {issuer ? (
          <Button
            aria-label={`查看${issuer.name}的投资理由`}
            className="block h-auto min-h-11 max-w-full px-1 text-left whitespace-normal underline underline-offset-4"
            onClick={viewThesis}
            type="button"
            variant="link"
          >
            投资理由
          </Button>
        ) : null}
      </th>
      <td className="px-1 py-3 text-right wrap-anywhere tabular-nums">
        {holding.quantity ?? "—"}
      </td>
      <td className="py-3 pl-2 text-right wrap-anywhere tabular-nums">
        <span className="block">{holding.marketValue ?? "—"}</span>
        <span className="text-muted-foreground text-xs">
          {holding.currency ?? "—"}
        </span>
      </td>
    </tr>
  );
}

function AccountHoldings({
  account,
  onTrack,
  onThesis,
}: {
  account: LedgerAccount;
  onTrack: StartMandate;
  onThesis: OpenIssuerThesis;
}) {
  if (!account.holdingsImported) {
    return <p className="pb-4 text-sm">持仓尚未导入。请从账本同步当前持仓。</p>;
  }
  return (
    <div className="pb-4">
      <p className="text-muted-foreground mb-3 text-sm">
        账本数据时点　{account.sourceAsOf ?? "—"}
      </p>
      {account.holdings.length === 0 ? (
        <p className="py-3 text-sm">此账户当前没有持仓。</p>
      ) : (
        <table className="w-full table-fixed text-left text-sm">
          <caption className="sr-only">{account.name}的持仓</caption>
          <thead className="text-muted-foreground">
            <tr className="border-border border-y">
              <th className="w-2/5 py-2 pr-2 font-normal" scope="col">
                证券
              </th>
              <th className="px-1 py-2 text-right font-normal" scope="col">
                数量
              </th>
              <th className="py-2 pl-2 text-right font-normal" scope="col">
                市值 / 币种
              </th>
            </tr>
          </thead>
          <tbody>
            {account.holdings.map((holding) => (
              <HoldingRow
                account={account}
                holding={holding}
                key={JSON.stringify([
                  holding.symbol,
                  holding.name,
                  holding.currency,
                ])}
                onThesis={onThesis}
                onTrack={onTrack}
              />
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function GroupedHoldings({
  data,
  onTrack,
  onThesis,
}: {
  data: LedgerAccountList;
  onTrack: StartMandate;
  onThesis: OpenIssuerThesis;
}) {
  if (data.accounts.length === 0) {
    return (
      <p className="text-muted-foreground py-3 text-sm">
        账本没有返回可导入持仓的账户。你可以核对同花顺投资记账本中的账户和授权范围。
      </p>
    );
  }

  return (
    <div className="divide-border border-border divide-y border-t">
      {data.accounts.some((account) => account.holdings.length > 0) && (
        <PortfolioBreakdown accounts={data.accounts} />
      )}
      {data.accounts.map((account) => (
        <details className="group" key={account.externalId} open>
          <summary className="focus-visible:outline-ring flex min-h-12 cursor-pointer list-none items-center gap-3 rounded-sm py-4 focus-visible:outline-2 focus-visible:outline-offset-4 [&::-webkit-details-marker]:hidden">
            <ChevronDown
              aria-hidden="true"
              className="text-muted-foreground size-4 shrink-0 -rotate-90 transition-transform group-open:rotate-0 motion-reduce:transition-none"
            />
            <span className="min-w-0 flex-1">
              <span className="block font-medium wrap-anywhere">
                {account.name}
              </span>
            </span>
            <span className="text-muted-foreground shrink-0 text-xs">
              {account.holdingsImported
                ? `${account.holdings.length} 项持仓`
                : "待导入持仓"}
            </span>
          </summary>
          <AccountHoldings
            account={account}
            onThesis={onThesis}
            onTrack={onTrack}
          />
        </details>
      ))}
    </div>
  );
}

function importButtonLabel(
  pending: Operation | null,
  canImport: boolean,
  synced: boolean
) {
  if (pending === "import") {
    return "正在导入…";
  }
  if (!canImport) {
    return pending ? "正在读取…" : "重试读取";
  }
  return synced ? "更新当前持仓" : "导入当前持仓";
}

function LedgerFeedback({
  canAuthorize,
  error,
  authorizationFailed,
}: {
  canAuthorize: boolean;
  error: LedgerError | null;
  authorizationFailed: boolean;
}) {
  let message = error?.message;
  if (authorizationFailed) {
    message = canAuthorize
      ? "账本授权未完成，请重新连接。"
      : phoneAuthorizationHint;
  } else if (error?.needsConnection) {
    message = canAuthorize
      ? "请到同花顺登录并确认只读授权，返回后会继续导入。"
      : phoneAuthorizationHint;
  }
  return message ? (
    <p className="text-destructive mt-2 text-sm" role="alert">
      {message}
    </p>
  ) : null;
}

function SnapshotSummary({
  data,
  imported,
}: {
  data: LedgerAccountList | null;
  imported: boolean;
}) {
  if (!data) {
    return null;
  }
  if (!(data.importedAt || data.accounts.length)) {
    return "还没有导入过持仓快照。";
  }
  const holdings = data.accounts.reduce(
    (count, account) => count + account.holdings.length,
    0
  );
  if (
    data.accounts.length &&
    data.accounts.every((account) => !account.holdingsImported)
  ) {
    return "已读取账户目录，持仓明细待导入。";
  }
  const label = imported ? "已导入" : "当前快照";
  return (
    <span className="block">
      {label} · {data.accounts.length} 个账户 · {holdings} 项持仓
    </span>
  );
}

type HoldingsView =
  | { compact: true }
  | { onTrack: StartMandate; onThesis: OpenIssuerThesis };

function useLedgerHoldings() {
  const [expanded, setExpanded] = useState(false);
  const [canAuthorize, setCanAuthorize] = useState(false);
  const [data, setData] = useState<LedgerAccountList | null>(null);
  const [pending, setPending] = useState<Operation | null>("read");
  const [error, setError] = useState<LedgerError | null>(null);
  const [authorization, setAuthorization] = useState<
    "connected" | "error" | null
  >(null);
  const active = useRef<AbortController | null>(null);

  const request = useCallback(async (operation: Operation) => {
    if (active.current) {
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setPending(operation);
    setError(null);
    const query = operations[operation];

    try {
      const response = await fetch(query.url, {
        cache: "no-store",
        method: query.method,
        signal: controller.signal,
      });
      const body: unknown = await response.json();
      if (controller.signal.aborted) {
        return;
      }
      if (!response.ok) {
        setError(getLedgerError(body, query.error));
        return;
      }
      const result = ledgerAccountListSchema.safeParse(body);
      if (result.success) {
        setData(result.data);
        if (operation === "import") {
          setExpanded(true);
        }
      } else {
        setError({ message: "持仓数据格式异常，请稍后重试。" });
      }
    } catch {
      if (!controller.signal.aborted) {
        setError({ message: query.error });
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        setPending(null);
      }
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    async function initialize() {
      setCanAuthorize(localHosts.has(window.location.hostname));
      await request("read");
      if (disposed) {
        return;
      }
      const url = new URL(window.location.href);
      const outcome = url.searchParams.get("ledger");
      if (outcome !== "connected" && outcome !== "error") {
        takeImportIntent();
        return;
      }
      url.searchParams.delete("ledger");
      window.history.replaceState(window.history.state, "", url);
      const resume = takeImportIntent();
      if (outcome === "connected" && resume) {
        await request("import");
      } else {
        setAuthorization(outcome);
      }
    }
    initialize();
    return () => {
      disposed = true;
      active.current?.abort();
      active.current = null;
    };
  }, [request]);

  const onAction = useCallback(() => {
    setAuthorization(null);
    return request(data ? "import" : "read");
  }, [data, request]);
  const toggleDetails = useCallback(() => setExpanded((open) => !open), []);
  const hasSnapshot =
    data !== null && (data.importedAt !== null || data.accounts.length > 0);
  const synced =
    hasSnapshot &&
    (data.accounts.length === 0 ||
      data.accounts.some((account) => account.holdingsImported));

  return {
    data,
    pending,
    error,
    authorization,
    canAuthorize,
    expanded,
    toggleDetails,
    onAction,
    hasSnapshot,
    synced,
  };
}

export function LedgerHoldings(view: HoldingsView) {
  const compact = "compact" in view;
  const detailsId = useId();
  const {
    data,
    pending,
    error,
    authorization,
    canAuthorize,
    expanded,
    toggleDetails,
    onAction,
    hasSnapshot,
    synced,
  } = useLedgerHoldings();
  const showDetails = !compact && data !== null && hasSnapshot;
  return (
    <section aria-label="当前持仓" className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        {canAuthorize &&
        (error?.needsConnection || authorization === "error") ? (
          <Button
            asChild
            className="min-h-11 rounded-lg shadow-none"
            variant="outline"
          >
            <a href="/api/ledger/connect" onClick={rememberImport}>
              <ExternalLink aria-hidden="true" />
              连接投资记账本
            </a>
          </Button>
        ) : (
          <Button
            className="min-h-11 rounded-lg shadow-none"
            disabled={Boolean(pending)}
            onClick={onAction}
            type="button"
            variant="outline"
          >
            {synced ? (
              <RefreshCw aria-hidden="true" />
            ) : (
              <Download aria-hidden="true" />
            )}
            {importButtonLabel(pending, data !== null, synced)}
          </Button>
        )}
        {showDetails ? (
          <Button
            aria-controls={detailsId}
            aria-expanded={expanded}
            className="min-h-11 font-normal"
            onClick={toggleDetails}
            type="button"
            variant="ghost"
          >
            查看当前持仓
            <ChevronDown
              aria-hidden="true"
              className={expanded ? "rotate-180" : undefined}
            />
          </Button>
        ) : null}
      </div>
      <p
        aria-live="polite"
        className="text-muted-foreground mt-2 text-sm empty:hidden"
      >
        {authorization === "connected" && (
          <span className="block">投资记账本已授权，可以导入当前持仓。</span>
        )}
        {compact ? (
          <SnapshotSummary
            data={data}
            imported={expanded && !error && pending === null}
          />
        ) : null}
        {(expanded || compact) && data?.importedAt ? (
          <>
            最近导入{" "}
            <time dateTime={data.importedAt}>
              {dateFormat.format(new Date(data.importedAt))}
            </time>
          </>
        ) : null}
      </p>
      <LedgerFeedback
        authorizationFailed={authorization === "error"}
        canAuthorize={canAuthorize}
        error={error}
      />
      {showDetails ? (
        <div className="mt-2" hidden={!expanded} id={detailsId}>
          {expanded ? (
            <GroupedHoldings
              data={data}
              onThesis={view.onThesis}
              onTrack={view.onTrack}
            />
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
