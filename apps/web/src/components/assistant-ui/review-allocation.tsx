"use client";

import { type AllocationChart, allocationChartSchema } from "@milo/contracts";
import { ChevronRight } from "lucide-react";
import {
  type FormEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useRef,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { AllocationScenario } from "./allocation-scenario";
import {
  type AllocationAction,
  allocationCurrency,
  allocationOptions,
  allocationWidth,
  latestAllocation,
} from "./allocation-ui";
import { allFilings } from "./holding-filings-ui";

type Ask = AllocationAction["ask"];
type Item = AllocationChart["items"][number];
type Options = ReturnType<typeof allocationOptions>;
const importTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  dateStyle: "medium",
  timeStyle: "short",
});

function AccountNumber({ chart, ask }: { chart: AllocationChart; ask: Ask }) {
  const select = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const account = new FormData(event.currentTarget).get("account");
      ask(account ? `账户${account}` : "全部账户");
    },
    [ask]
  );
  return (
    <form
      className="col-span-full flex min-w-0 items-center gap-2"
      onSubmit={select}
    >
      <Input
        aria-label="账户序号，留空查看全部"
        className="h-11"
        defaultValue={chart.account}
        max={chart.accountCount}
        min={1}
        name="account"
        placeholder="全部账户"
        type="number"
      />
      <Button className="h-11" type="submit" variant="secondary">
        切换账户
      </Button>
    </form>
  );
}

function Filters({
  chart,
  options,
  ask,
}: {
  chart: AllocationChart;
  options: Options;
  ask: Ask;
}) {
  const { account, accounts, currencies, currency } = options;
  return (
    <div className="mt-3 grid grid-cols-2 gap-2">
      {accounts.length ? (
        <Select onValueChange={ask} value={account}>
          <SelectTrigger
            aria-label="选择持仓账户"
            className="w-full shadow-none data-[size=default]:h-11"
          >
            <SelectValue>{account}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {accounts.map((label) => (
              <SelectItem className="min-h-11" key={label} value={label}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <AccountNumber ask={ask} chart={chart} />
      )}
      <Select
        disabled={currencies.length === 1}
        onValueChange={ask}
        value={currency?.question}
      >
        <SelectTrigger
          aria-label="选择持仓币种"
          className="w-full shadow-none disabled:opacity-100 data-[size=default]:h-11"
        >
          <SelectValue>{currency?.label}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {currencies.map(({ label, question }) => (
            <SelectItem className="min-h-11" key={question} value={question}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function AccountCounts({ chart }: { chart: AllocationChart }) {
  return (
    <div className="mt-3 border-y py-3">
      <p className="text-muted-foreground text-xs">
        各账户持仓条数 · 币种未知，无法核算市值占比
      </p>
      <ul className="mt-2 max-h-44 space-y-2 overflow-y-auto">
        {chart.byAccount?.map(({ account, count }) => (
          <li className="flex items-center gap-3 text-[13px]" key={account}>
            <span>账户 {account}</span>
            <span
              aria-hidden
              className="bg-secondary h-1.5 flex-1 overflow-hidden rounded-sm"
            >
              <span
                className="bg-foreground/70 block h-full"
                style={{ width: `${(100 * count) / chart.count}%` }}
              />
            </span>
            <span className="font-mono">{count} 条</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Concentration({ chart }: { chart: AllocationChart }) {
  if (chart.byAccount) {
    return <AccountCounts chart={chart} />;
  }
  const { total, largestPercent, topThreePercent, count } = chart;
  return (
    <div className="mt-3 border-y py-3">
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs sm:grid-cols-3">
        <div className="col-span-full sm:col-span-1">
          <dt className="text-muted-foreground">
            总市值 · {allocationCurrency(chart.currency)}
          </dt>
          <dd className="mt-1 font-mono text-base">{total ?? "无法计算"}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">最大单项占比</dt>
          <dd className="mt-1 font-mono text-base">
            {largestPercent === null ? "无法计算" : `${largestPercent}%`}
          </dd>
        </div>
        {count > 1 && (
          <div>
            <dt className="text-muted-foreground">
              前 {Math.min(3, count)} 项合计
            </dt>
            <dd className="mt-1 font-mono text-base">
              {topThreePercent === null ? "无法计算" : `${topThreePercent}%`}
            </dd>
          </div>
        )}
      </dl>
      {largestPercent === null && (
        <p className="text-muted-foreground mt-2 text-xs leading-5">
          {chart.currency === "unknown"
            ? "币种未知，按原账户列出持仓，不合计市值或计算占比。"
            : "市值不完整或总市值为零，无法计算占比。"}
        </p>
      )}
    </div>
  );
}

function Holding({
  chart,
  item,
  ask,
}: {
  chart: AllocationChart;
  item: Item;
  ask: Ask | undefined;
}) {
  const selected = chart.selected === item.rank;
  const width = allocationWidth(chart, item);
  const select = useCallback(
    () => ask?.(selected ? "返回分布" : `H${item.rank}`),
    [ask, item.rank, selected]
  );
  const content = (
    <>
      <span className="flex w-full flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <span className="min-w-0">
          <span className="text-muted-foreground mr-2 font-mono text-xs">
            H{item.rank}
          </span>
          <bdi>{item.name ?? item.symbol}</bdi>
        </span>
        <span className="ml-auto inline-flex items-center gap-1 font-mono">
          {width !== null && `${item.weightPercent}%`}
          {ask !== undefined && (
            <ChevronRight
              aria-hidden
              className={cn(
                "text-muted-foreground size-3",
                selected && "rotate-90"
              )}
            />
          )}
        </span>
      </span>
      {width !== null && (
        <span
          aria-hidden
          className="bg-secondary block h-1.5 w-full overflow-hidden rounded-sm"
        >
          <span
            className={cn(
              "block h-full",
              selected || item.rank === 1 ? "bg-success" : "bg-foreground/75"
            )}
            style={{ width }}
          />
        </span>
      )}
      <span className="text-muted-foreground flex w-full flex-wrap items-baseline justify-between gap-x-2 gap-y-1 text-xs leading-5">
        <span>
          {item.account !== undefined && `账户 ${item.account} · `}
          {item.fund ? "基金" : "证券"}
          {item.name !== null && item.name !== item.symbol && (
            <bdi className="ml-1.5 font-mono">{item.symbol}</bdi>
          )}
        </span>
        <span className="ml-auto min-w-0 text-right">
          市值 <bdi className="font-mono">{item.marketValue ?? "未提供"}</bdi>
        </span>
      </span>
      {selected && (
        <span className="text-success text-[13px]">
          持有数量 <bdi className="font-mono">{item.quantity ?? "未提供"}</bdi>
        </span>
      )}
    </>
  );
  const style = cn(
    "flex h-auto w-full min-w-0 flex-col items-start gap-1 rounded-md px-2 py-2 text-left text-sm font-normal wrap-anywhere whitespace-normal sm:gap-0.5",
    selected && "bg-success/5"
  );
  return (
    <li data-allocation-selected={selected ? "" : undefined}>
      {ask ? (
        <Button
          aria-expanded={selected}
          className={style}
          onClick={select}
          type="button"
          variant="ghost"
        >
          {content}
        </Button>
      ) : (
        <div className={style}>{content}</div>
      )}
      {selected && <AllocationScenario ask={ask} chart={chart} item={item} />}
    </li>
  );
}

function AllocationFigure({
  chart,
  ask,
}: {
  chart: AllocationChart;
  ask: Ask | undefined;
}) {
  const options = allocationOptions(chart);
  const run = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => ask?.(event.currentTarget.value),
    [ask]
  );
  const { offset, count, importedAt } = chart;
  const figure = useRef<HTMLElement>(null);
  const active = ask !== undefined;
  useEffect(() => {
    if (!active) {
      return;
    }
    // The chat aligns a new answer to the bottom. Keep the filters and
    // the chosen holding in view when the full list exceeds the viewport.
    const frame = requestAnimationFrame(() => {
      const card = figure.current;
      if (card && card.getBoundingClientRect().top < 0) {
        card.scrollIntoView({ block: "start", behavior: "instant" });
      }
      // Include both actions when the row fits. On shorter screens give
      // the comparison itself priority over the original position details.
      const selected = card?.querySelector("[data-allocation-selected]");
      const align = { block: "nearest", behavior: "instant" } as const;
      selected?.scrollIntoView(align);
      selected
        ?.querySelector("[data-allocation-scenario]")
        ?.scrollIntoView(align);
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);
  return (
    <figure
      className="bg-sheet mt-4 min-w-0 scroll-mt-3 rounded-xl border p-3.5 text-sm wrap-anywhere tabular-nums sm:p-5"
      ref={figure}
    >
      <figcaption className="flex flex-wrap items-center justify-between gap-x-2">
        <div>
          <span className="font-medium">
            {chart.scenario !== undefined && "原持仓分布 · "}
            {options.account} · {allocationCurrency(chart.currency)}
          </span>
          <span className="text-muted-foreground ml-2 text-xs">
            共 {count} 项
          </span>
          <p className="text-muted-foreground mt-1 text-xs">
            <time dateTime={importedAt}>
              {importTime.format(new Date(importedAt))}
            </time>{" "}
            导入（北京时间）
          </p>
        </div>
        {ask !== undefined && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              className="h-11 px-2 text-[13px]"
              onClick={run}
              title="查看全部持仓公司的财报"
              type="button"
              value={allFilings}
              variant="secondary"
            >
              {allFilings}
            </Button>
            <Button
              aria-label={latestAllocation}
              className="text-success h-11 px-1 text-[13px]"
              onClick={run}
              type="button"
              value={latestAllocation}
              variant="link"
            >
              <span>
                查看最新<span className="hidden sm:inline">持仓分布</span>
              </span>
            </Button>
          </div>
        )}
      </figcaption>
      {ask !== undefined && (
        <Filters ask={ask} chart={chart} options={options} />
      )}
      <Concentration chart={chart} />
      <ol className="-mx-2 divide-y" start={offset + 1}>
        {chart.items.map((item) => (
          <Holding ask={ask} chart={chart} item={item} key={item.rank} />
        ))}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-x-2 border-t pt-2">
        <span className="text-muted-foreground text-xs">
          第 {offset + 1}–{offset + chart.items.length} 项，共 {count} 项
        </span>
        {ask !== undefined && (options.back || options.more) && (
          <div className="flex gap-1">
            <Button
              className="h-11 px-2 text-[13px]"
              disabled={!options.back}
              onClick={run}
              type="button"
              value="上一页"
              variant="ghost"
            >
              上一页
            </Button>
            <Button
              className="h-11 px-2 text-[13px]"
              disabled={!options.more}
              onClick={run}
              type="button"
              value="下一页"
              variant="ghost"
            >
              下一页
            </Button>
          </div>
        )}
      </div>
      {ask !== undefined && chart.selected !== undefined && (
        <Button
          className="mt-2 h-11 w-full px-2"
          onClick={run}
          type="button"
          value="返回分布"
          variant="secondary"
        >
          返回分布
        </Button>
      )}
    </figure>
  );
}

export function ReviewAllocation({
  chart,
  ask,
}: {
  chart: unknown;
  ask: Ask | undefined;
}) {
  const result = allocationChartSchema.safeParse(chart);
  return result.success ? (
    <AllocationFigure ask={ask} chart={result.data} />
  ) : null;
}
